import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import type { ServerConfig } from "./config.ts";
import { listSlides, resolveSlidePath, type SlideEntry } from "./slides.ts";
import { splitSentences, synthesizeSpeech } from "./tts.ts";
import { BrowserNotConnectedError, type WsBridge } from "./ws-bridge.ts";

interface PageResult {
  page: number;
  totalPages: number;
  text: string;
}

interface OpenResult extends PageResult {
  slide: number;
  file: string;
}

interface BrowserStatusData {
  slide: number | null;
  file: string | null;
  page: number | null;
  totalPages: number | null;
  text: string | null;
  audioReady: boolean;
  speaking: boolean;
}

interface StatusResponse extends BrowserStatusData {
  connected: boolean;
}

interface AllPagesData {
  slide: number;
  file: string;
  totalPages: number;
  pages: Array<{ page: number; text: string }>;
}

interface SlidesResponse {
  slides: SlideEntry[];
}

interface PlayAudioData {
  durationMs: number;
}

interface SpeakResponse {
  ok: true;
  text: string;
  durationMs: number;
}

interface ErrorResponse {
  error: string;
}

const COMMAND_TIMEOUT_MS = 15_000;
const ALL_PAGES_TIMEOUT_MS = 30_000;
const SPEAK_TIMEOUT_MS = 180_000;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
};

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  const json = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(json),
  });
  res.end(json);
}

function sendError(
  res: http.ServerResponse,
  statusCode: number,
  message: string,
): void {
  const body: ErrorResponse = { error: message };
  sendJson(res, statusCode, body);
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  if (raw === "") {
    throw new Error("Request body must not be empty.");
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("Request body must be valid JSON.");
  }
}

function serveStaticFile(res: http.ServerResponse, filePath: string): void {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext];
  if (contentType === undefined) {
    sendError(res, 415, `Unsupported static file extension: ${ext}`);
    return;
  }

  const stat = fs.statSync(filePath);
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": stat.size,
  });
  fs.createReadStream(filePath).pipe(res);
}

function resolveStaticPath(
  clientPublicDir: string,
  pathname: string,
): string | null {
  const relative =
    pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const resolved = path.resolve(clientPublicDir, relative);
  if (
    !resolved.startsWith(`${clientPublicDir}${path.sep}`) &&
    resolved !== clientPublicDir
  ) {
    return null;
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    return null;
  }
  return resolved;
}

interface SpeechState {
  speaking: boolean;
}

export function createRequestHandler(
  config: ServerConfig,
  bridge: WsBridge,
): http.RequestListener {
  const speech: SpeechState = { speaking: false };
  return (req, res) => {
    void handleRequest(req, res, config, bridge, speech);
  };
}

async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  config: ServerConfig,
  bridge: WsBridge,
  speech: SpeechState,
): Promise<void> {
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", "http://localhost");
  const pathname = url.pathname;

  try {
    if (method === "GET" && pathname.startsWith("/slides/")) {
      let file: string;
      try {
        file = decodeURIComponent(pathname.slice("/slides/".length));
      } catch {
        sendError(res, 400, `Invalid slide path: ${pathname}`);
        return;
      }
      const slidePath = resolveSlidePath(config.slidesDir, file);
      if (slidePath === null) {
        sendError(res, 404, `Slide file not found: ${file}`);
        return;
      }
      const stat = fs.statSync(slidePath);
      res.writeHead(200, {
        "Content-Type": "application/pdf",
        "Content-Length": stat.size,
        "Content-Disposition": "inline",
        "Cache-Control": "no-store",
      });
      fs.createReadStream(slidePath).pipe(res);
      return;
    }

    if (method === "GET" && pathname === "/api/slides") {
      const response: SlidesResponse = {
        slides: listSlides(config.slidesDir),
      };
      sendJson(res, 200, response);
      return;
    }

    if (method === "POST" && pathname === "/api/open") {
      const body = await readJsonBody(req);
      if (
        typeof body !== "object" ||
        body === null ||
        !("slide" in body) ||
        typeof body.slide !== "number" ||
        !Number.isInteger(body.slide) ||
        body.slide < 1
      ) {
        sendError(res, 400, 'Body must be JSON with positive integer "slide".');
        return;
      }
      const slideNumber = body.slide;
      const entry = listSlides(config.slidesDir).find(
        (s) => s.slide === slideNumber,
      );
      if (entry === undefined) {
        sendError(res, 404, `Slide ${slideNumber} not found.`);
        return;
      }
      const data = await bridge.sendCommand<OpenResult>(
        {
          type: "open",
          slide: entry.slide,
          file: entry.file,
          url: `/slides/${encodeURIComponent(entry.file)}`,
        },
        COMMAND_TIMEOUT_MS,
      );
      sendJson(res, 200, data);
      return;
    }

    if (method === "GET" && pathname === "/api/status") {
      const data = await bridge.sendCommand<BrowserStatusData>(
        { type: "status" },
        COMMAND_TIMEOUT_MS,
      );
      const response: StatusResponse = {
        ...data,
        speaking: speech.speaking,
        connected: true,
      };
      sendJson(res, 200, response);
      return;
    }

    if (method === "GET" && pathname === "/api/pages") {
      const data = await bridge.sendCommand<AllPagesData>(
        { type: "getAllPages" },
        ALL_PAGES_TIMEOUT_MS,
      );
      sendJson(res, 200, data);
      return;
    }

    if (method === "POST" && pathname === "/api/next") {
      const data = await bridge.sendCommand<PageResult>(
        { type: "next" },
        COMMAND_TIMEOUT_MS,
      );
      sendJson(res, 200, data);
      return;
    }

    if (method === "POST" && pathname === "/api/prev") {
      const data = await bridge.sendCommand<PageResult>(
        { type: "prev" },
        COMMAND_TIMEOUT_MS,
      );
      sendJson(res, 200, data);
      return;
    }

    if (method === "POST" && pathname === "/api/goto") {
      const body = await readJsonBody(req);
      if (
        typeof body !== "object" ||
        body === null ||
        !("page" in body) ||
        typeof body.page !== "number" ||
        !Number.isInteger(body.page) ||
        body.page < 1
      ) {
        sendError(res, 400, 'Body must be JSON with positive integer "page".');
        return;
      }
      const data = await bridge.sendCommand<PageResult>(
        { type: "goto", page: body.page },
        COMMAND_TIMEOUT_MS,
      );
      sendJson(res, 200, data);
      return;
    }

    if (method === "POST" && pathname === "/api/speak") {
      const body = await readJsonBody(req);
      if (
        typeof body !== "object" ||
        body === null ||
        !("text" in body) ||
        typeof body.text !== "string" ||
        body.text.trim() === ""
      ) {
        sendError(res, 400, 'Body must be JSON with non-empty string "text".');
        return;
      }

      if (speech.speaking) {
        sendError(res, 409, "Speech is already in progress.");
        return;
      }
      if (!bridge.isConnected()) {
        throw new BrowserNotConnectedError();
      }

      speech.speaking = true;
      try {
        // 1 文ずつ合成し、できた順にブラウザへ送る。
        // ブラウザは届いた順に再生し、各文の再生が終わったときに応答する。
        const playbacks: Promise<PlayAudioData>[] = [];
        for (const sentence of splitSentences(body.text)) {
          const wavBuffer = await synthesizeSpeech(
            sentence,
            config.speechApiBaseUrl,
          );
          const playback = bridge.sendCommand<PlayAudioData>(
            {
              type: "playAudio",
              audioBase64: wavBuffer.toString("base64"),
              mimeType: "audio/wav",
              // 文の間をあける。最初の文は待たずに再生する。
              delayMs: playbacks.length === 0 ? 0 : config.sentencePauseMs,
            },
            SPEAK_TIMEOUT_MS,
          );
          // 途中で合成に失敗した場合、送信済みの再生結果は待たない。
          // そのとき未処理の reject にならないようにしておく。
          playback.catch(() => undefined);
          playbacks.push(playback);
        }
        const results = await Promise.all(playbacks);

        const response: SpeakResponse = {
          ok: true,
          text: body.text.trim(),
          durationMs: results.reduce((sum, r) => sum + r.durationMs, 0),
        };
        sendJson(res, 200, response);
      } finally {
        speech.speaking = false;
      }
      return;
    }

    if (method === "GET") {
      const staticPath = resolveStaticPath(config.clientPublicDir, pathname);
      if (staticPath !== null) {
        serveStaticFile(res, staticPath);
        return;
      }
    }

    sendError(res, 404, `Not found: ${method} ${pathname}`);
  } catch (err) {
    if (err instanceof BrowserNotConnectedError) {
      sendError(res, 503, err.message);
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    sendError(res, 500, message);
  }
}
