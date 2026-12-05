import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

interface PageResult {
  page: number;
  totalPages: number;
  text: string;
}

interface SlideEntry {
  slide: number;
  file: string;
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

interface PageTextEntry {
  page: number;
  text: string;
}

interface AllPagesData {
  slide: number;
  file: string;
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
  | { type: "open"; slide: number; file: string; url: string }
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
    slideList?: HTMLElement;
  };
  $nextTick(): Promise<void>;
}

const THUMBNAIL_WIDTH = 512;

export interface PresenterAppData {
  loading: boolean;
  audioReady: boolean;
  speaking: boolean;
  connected: boolean;
  currentPage: number;
  totalPages: number;
  errorMessage: string;
  slides: SlideEntry[];
  openedSlide: number | null;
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
  // 開いているスライドだけを保持する。
  let pdfLoadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
  let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;
  let openedFile: string | null = null;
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
    slides: [],
    openedSlide: null,

    async init(this: PresenterAppData & AlpineMagicRefs): Promise<void> {
      try {
        const response = await fetch("/api/slides");
        if (!response.ok) {
          throw new Error(
            `Failed to load slide list (${response.status}): ${await response.text()}`,
          );
        }
        const data = (await response.json()) as { slides: SlideEntry[] };
        this.slides = data.slides;
        this.loading = false;
        connectWebSocket(this);
        await this.$nextTick();
        await renderThumbnails(this);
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

  async function renderThumbnails(
    app: PresenterAppData & AlpineMagicRefs,
  ): Promise<void> {
    const list = app.$refs.slideList;
    if (list === undefined) {
      throw new Error("Slide list element is not mounted.");
    }
    const canvases =
      list.querySelectorAll<HTMLCanvasElement>("canvas[data-file]");
    for (const canvas of canvases) {
      const file = canvas.dataset.file;
      if (file === undefined) {
        continue;
      }
      const task = pdfjsLib.getDocument({
        url: `/slides/${encodeURIComponent(file)}`,
      });
      const doc = await task.promise;
      try {
        const page = await doc.getPage(1);
        const baseViewport = page.getViewport({ scale: 1 });
        const scale = THUMBNAIL_WIDTH / baseViewport.width;
        const dpr = window.devicePixelRatio || 1;
        const viewport = page.getViewport({ scale: scale * dpr });
        const context = canvas.getContext("2d");
        if (context === null) {
          throw new Error("Failed to get 2D rendering context.");
        }
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${THUMBNAIL_WIDTH}px`;
        canvas.style.height = `${Math.floor(baseViewport.height * scale)}px`;
        await page.render({ canvas, canvasContext: context, viewport }).promise;
      } finally {
        await task.destroy();
      }
    }
  }

  async function openSlide(
    app: PresenterAppData & AlpineMagicRefs,
    slide: number,
    file: string,
    url: string,
  ): Promise<OpenResult> {
    const task = pdfjsLib.getDocument({ url });
    const doc = await task.promise;
    if (pdfLoadingTask !== null) {
      await pdfLoadingTask.destroy();
    }
    pdfLoadingTask = task;
    pdfDoc = doc;
    openedFile = file;
    app.openedSlide = slide;
    app.totalPages = doc.numPages;
    const result = await goToPage(app, 1);
    return { slide, file, ...result };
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
    if (command.type === "status") {
      const opened = pdfDoc !== null && app.openedSlide !== null;
      const status: BrowserStatusData = {
        slide: opened ? app.openedSlide : null,
        file: opened ? openedFile : null,
        page: opened ? app.currentPage : null,
        totalPages: opened ? app.totalPages : null,
        text:
          pdfDoc !== null && opened
            ? await extractPageText(pdfDoc, app.currentPage)
            : null,
        audioReady: app.audioReady,
        speaking: app.speaking,
      };
      return status;
    }

    if (command.type === "open") {
      return openSlide(app, command.slide, command.file, command.url);
    }

    if (command.type === "playAudio") {
      // 前の音声の再生が終わってから、指定の時間だけ待って次の音声を再生する。
      const playback = playbackChain
        .then(() => wait(command.delayMs))
        .then(() => playAudioBase64(app, command.audioBase64));
      playbackChain = playback.catch(() => undefined);
      return playback;
    }

    if (pdfDoc === null || app.openedSlide === null || openedFile === null) {
      throw new Error("No slide is open. Open a slide first.");
    }

    switch (command.type) {
      case "getAllPages": {
        const pages: PageTextEntry[] = [];
        for (let i = 1; i <= app.totalPages; i += 1) {
          const text = await extractPageText(pdfDoc, i);
          pages.push({ page: i, text });
        }
        const result: AllPagesData = {
          slide: app.openedSlide,
          file: openedFile,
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
