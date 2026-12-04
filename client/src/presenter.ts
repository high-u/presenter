import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

interface PageResult {
  page: number;
  totalPages: number;
  text: string;
}

interface BrowserStatusData {
  page: number;
  totalPages: number;
  text: string;
  audioReady: boolean;
  speaking: boolean;
}

interface PageTextEntry {
  page: number;
  text: string;
}

interface AllPagesData {
  totalPages: number;
  pages: PageTextEntry[];
}

interface PlayAudioData {
  durationMs: number;
}

type WsCommand = (
  | { type: "status" }
  | { type: "getAllPages" }
  | { type: "next" }
  | { type: "prev" }
  | { type: "goto"; page: number }
  | {
      type: "playAudio";
      audioBase64: string;
      mimeType: string;
      delayMs: number;
    }
) & {
  requestId: string;
};

type WsResponse =
  | { requestId: string; ok: true; data: unknown }
  | { requestId: string; ok: false; error: string };

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface AlpineMagicRefs {
  $refs: {
    pdfCanvas?: HTMLCanvasElement;
  };
}

export interface PresenterAppData {
  loading: boolean;
  audioReady: boolean;
  speaking: boolean;
  connected: boolean;
  currentPage: number;
  totalPages: number;
  errorMessage: string;
  init(): Promise<void>;
  enableAudio(): Promise<void>;
  nextPage(): Promise<void>;
  prevPage(): Promise<void>;
  rerenderCurrentPage(): Promise<void>;
}

function isTextItem(
  item: unknown,
): item is { str: string; transform: number[]; hasEOL?: boolean } {
  return (
    typeof item === "object" &&
    item !== null &&
    "str" in item &&
    typeof item.str === "string" &&
    "transform" in item &&
    Array.isArray(item.transform)
  );
}

async function extractPageText(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
): Promise<string> {
  const page = await pdfDoc.getPage(pageNumber);
  const textContent = await page.getTextContent();

  const lines: string[] = [];
  let currentLine = "";
  let lastY: number | null = null;

  for (const item of textContent.items) {
    if (!isTextItem(item)) {
      continue;
    }

    const y = item.transform[5];
    if (lastY !== null && Math.abs(y - lastY) > 2) {
      lines.push(currentLine.trimEnd());
      currentLine = item.str;
    } else {
      currentLine += item.str;
    }

    lastY = y;

    if (item.hasEOL) {
      lines.push(currentLine.trimEnd());
      currentLine = "";
      lastY = null;
    }
  }

  if (currentLine.trim() !== "") {
    lines.push(currentLine.trimEnd());
  }

  return lines.join("\n").trim();
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i += 1) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes.buffer;
}

export function createPresenterApp(): PresenterAppData {
  let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;
  let renderTask: pdfjsLib.RenderTask | null = null;
  let audioContext: AudioContext | null = null;
  let ws: WebSocket | null = null;
  let reconnectTimer: number | null = null;
  let playbackChain: Promise<unknown> = Promise.resolve();

  return {
    loading: true,
    audioReady: false,
    speaking: false,
    connected: false,
    currentPage: 1,
    totalPages: 0,
    errorMessage: "",

    async init(this: PresenterAppData & AlpineMagicRefs): Promise<void> {
      try {
        const loadingTask = pdfjsLib.getDocument({ url: "/pdf" });
        pdfDoc = await loadingTask.promise;
        this.totalPages = pdfDoc.numPages;
        this.currentPage = 1;
        await renderPage(this, 1);
        this.loading = false;
        connectWebSocket(this);
      } catch (err) {
        this.loading = false;
        this.errorMessage = err instanceof Error ? err.message : String(err);
      }
    },

    async enableAudio(this: PresenterAppData): Promise<void> {
      try {
        if (audioContext === null) {
          audioContext = new AudioContext();
        }
        if (audioContext.state === "suspended") {
          await audioContext.resume();
        }
        this.audioReady = true;
      } catch (err) {
        this.errorMessage = err instanceof Error ? err.message : String(err);
      }
    },

    async nextPage(this: PresenterAppData & AlpineMagicRefs): Promise<void> {
      if (pdfDoc === null || this.currentPage >= this.totalPages) {
        return;
      }
      await goToPage(this, this.currentPage + 1);
    },

    async prevPage(this: PresenterAppData & AlpineMagicRefs): Promise<void> {
      if (pdfDoc === null || this.currentPage <= 1) {
        return;
      }
      await goToPage(this, this.currentPage - 1);
    },

    async rerenderCurrentPage(
      this: PresenterAppData & AlpineMagicRefs,
    ): Promise<void> {
      if (pdfDoc === null) {
        return;
      }
      await renderPage(this, this.currentPage);
    },
  };

  async function renderPage(
    app: PresenterAppData & AlpineMagicRefs,
    pageNumber: number,
  ): Promise<void> {
    if (pdfDoc === null) {
      throw new Error("PDF document is not loaded.");
    }
    const canvas = app.$refs.pdfCanvas;
    if (canvas === undefined) {
      throw new Error("Canvas element is not mounted.");
    }
    const context = canvas.getContext("2d");
    if (context === null) {
      throw new Error("Failed to get 2D rendering context.");
    }

    if (renderTask !== null) {
      renderTask.cancel();
      renderTask = null;
    }

    const page = await pdfDoc.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });
    const scaleX = window.innerWidth / baseViewport.width;
    const scaleY = window.innerHeight / baseViewport.height;
    const fitScale = Math.min(scaleX, scaleY);
    const dpr = window.devicePixelRatio || 1;

    const renderViewport = page.getViewport({ scale: fitScale * dpr });
    const cssWidth = Math.floor(baseViewport.width * fitScale);
    const cssHeight = Math.floor(baseViewport.height * fitScale);

    canvas.width = Math.floor(renderViewport.width);
    canvas.height = Math.floor(renderViewport.height);
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;

    const task = page.render({
      canvas,
      canvasContext: context,
      viewport: renderViewport,
    });
    renderTask = task;

    try {
      await task.promise;
    } catch (err) {
      if (err instanceof Error && err.name === "RenderingCancelledException") {
        return;
      }
      throw err;
    } finally {
      if (renderTask === task) {
        renderTask = null;
      }
    }
  }

  async function goToPage(
    app: PresenterAppData & AlpineMagicRefs,
    pageNumber: number,
  ): Promise<PageResult> {
    if (pdfDoc === null) {
      throw new Error("PDF document is not loaded.");
    }
    if (pageNumber < 1 || pageNumber > app.totalPages) {
      throw new Error(
        `Page number ${pageNumber} is out of range (1..${app.totalPages}).`,
      );
    }

    app.currentPage = pageNumber;
    await renderPage(app, pageNumber);
    const text = await extractPageText(pdfDoc, pageNumber);

    return {
      page: app.currentPage,
      totalPages: app.totalPages,
      text,
    };
  }

  async function playAudioBase64(
    app: PresenterAppData,
    audioBase64: string,
  ): Promise<PlayAudioData> {
    if (!app.audioReady || audioContext === null) {
      throw new Error(
        "Audio is not enabled in the browser yet. Click the start button in the viewer first.",
      );
    }
    if (audioContext.state === "suspended") {
      await audioContext.resume();
    }

    const arrayBuffer = base64ToArrayBuffer(audioBase64);
    const audioBuffer = await audioContext.decodeAudioData(arrayBuffer);

    app.speaking = true;
    const startedAt = performance.now();

    try {
      await new Promise<void>((resolve, reject) => {
        if (audioContext === null) {
          reject(new Error("AudioContext is not available."));
          return;
        }
        const source = audioContext.createBufferSource();
        source.buffer = audioBuffer;
        source.connect(audioContext.destination);
        source.onended = () => resolve();
        source.start(0);
      });
      return {
        durationMs: Math.round(performance.now() - startedAt),
      };
    } finally {
      app.speaking = false;
    }
  }

  async function handleCommand(
    app: PresenterAppData & AlpineMagicRefs,
    command: WsCommand,
  ): Promise<unknown> {
    if (pdfDoc === null) {
      throw new Error("PDF document is not loaded.");
    }

    switch (command.type) {
      case "status": {
        const text = await extractPageText(pdfDoc, app.currentPage);
        const status: BrowserStatusData = {
          page: app.currentPage,
          totalPages: app.totalPages,
          text,
          audioReady: app.audioReady,
          speaking: app.speaking,
        };
        return status;
      }

      case "getAllPages": {
        const pages: PageTextEntry[] = [];
        for (let i = 1; i <= app.totalPages; i += 1) {
          const text = await extractPageText(pdfDoc, i);
          pages.push({ page: i, text });
        }
        const result: AllPagesData = {
          totalPages: app.totalPages,
          pages,
        };
        return result;
      }

      case "next": {
        if (app.currentPage >= app.totalPages) {
          throw new Error(`Already at the last page (${app.totalPages}).`);
        }
        return goToPage(app, app.currentPage + 1);
      }

      case "prev": {
        if (app.currentPage <= 1) {
          throw new Error("Already at the first page (1).");
        }
        return goToPage(app, app.currentPage - 1);
      }

      case "goto": {
        return goToPage(app, command.page);
      }

      case "playAudio": {
        // 前の音声の再生が終わってから、指定の時間だけ待って次の音声を再生する。
        const playback = playbackChain
          .then(() => wait(command.delayMs))
          .then(() => playAudioBase64(app, command.audioBase64));
        playbackChain = playback.catch(() => undefined);
        return playback;
      }
    }
  }

  function connectWebSocket(app: PresenterAppData & AlpineMagicRefs): void {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${protocol}//${window.location.host}/ws`;
    ws = new WebSocket(wsUrl);

    ws.addEventListener("open", () => {
      app.connected = true;
    });

    ws.addEventListener("close", () => {
      app.connected = false;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      reconnectTimer = window.setTimeout(() => {
        connectWebSocket(app);
      }, 1000);
    });

    ws.addEventListener("message", (event) => {
      void (async () => {
        let command: WsCommand;
        try {
          command = JSON.parse(String(event.data)) as WsCommand;
        } catch {
          return;
        }

        let response: WsResponse;
        try {
          const data = await handleCommand(app, command);
          response = {
            requestId: command.requestId,
            ok: true,
            data,
          };
        } catch (err) {
          response = {
            requestId: command.requestId,
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }

        if (ws !== null && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(response));
        }
      })();
    });
  }
}
