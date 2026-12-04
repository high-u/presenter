import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@sinclair/typebox";

function getPresenterBaseUrl(): string {
  const raw = process.env.PRESENTER_API_BASE_URL;
  if (raw === undefined || raw.trim() === "") {
    throw new Error("Environment variable PRESENTER_API_BASE_URL is required.");
  }
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`PRESENTER_API_BASE_URL is not a valid URL: "${trimmed}"`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(
      `PRESENTER_API_BASE_URL must start with http:// or https://: "${trimmed}"`,
    );
  }
  return trimmed.replace(/\/$/, "");
}

async function callPresenterApi(
  method: "GET" | "POST",
  pathname: string,
  body: unknown,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  const baseUrl = getPresenterBaseUrl();
  const endpoint = `${baseUrl}${pathname}`;

  const response = await fetch(endpoint, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });

  const text = await response.text();
  if (!response.ok) {
    throw new Error(
      `Presenter API ${method} ${pathname} failed (${response.status}): ${text}`,
    );
  }

  return JSON.parse(text) as unknown;
}

export default function registerPresenterExtension(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "presenter_status",
    label: "Presenter Status",
    description:
      "Get the current slide page, total pages, file name, audio readiness, and current page text.",
    promptSnippet:
      "Check current presenter state (page, totalPages, text, audioReady, speaking).",
    executionMode: "sequential",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, signal) {
      const data = await callPresenterApi("GET", "/api/status", undefined, signal);
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        details: data,
      };
    },
  });

  pi.registerTool({
    name: "presenter_get_all_pages",
    label: "Presenter Get All Pages",
    description:
      "Retrieve extracted text for every page in the loaded PDF without changing the displayed slide.",
    promptSnippet:
      "Read extracted text of all PDF slides to understand the full presentation.",
    executionMode: "sequential",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, signal) {
      const data = await callPresenterApi("GET", "/api/pages", undefined, signal);
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        details: data,
      };
    },
  });

  pi.registerTool({
    name: "presenter_next",
    label: "Presenter Next Slide",
    description:
      "Advance to the next slide and return the updated page number, total pages, and extracted text.",
    promptSnippet: "Move to the next slide and get its extracted text.",
    executionMode: "sequential",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, signal) {
      const data = await callPresenterApi("POST", "/api/next", undefined, signal);
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        details: data,
      };
    },
  });

  pi.registerTool({
    name: "presenter_prev",
    label: "Presenter Previous Slide",
    description:
      "Go back to the previous slide and return the updated page number, total pages, and extracted text.",
    promptSnippet: "Move to the previous slide and get its extracted text.",
    executionMode: "sequential",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, signal) {
      const data = await callPresenterApi("POST", "/api/prev", undefined, signal);
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        details: data,
      };
    },
  });

  pi.registerTool({
    name: "presenter_goto",
    label: "Presenter Go To Slide",
    description:
      "Jump to a specific 1-based slide page and return the page info and extracted text.",
    promptSnippet:
      "Jump to a specific slide page number and get its extracted text.",
    executionMode: "sequential",
    parameters: Type.Object({
      page: Type.Integer({
        minimum: 1,
        description: "1-based page number to navigate to.",
      }),
    }),
    async execute(_toolCallId, params, signal) {
      const data = await callPresenterApi(
        "POST",
        "/api/goto",
        { page: params.page },
        signal,
      );
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        details: data,
      };
    },
  });

  pi.registerTool({
    name: "presenter_speak",
    label: "Presenter Speak",
    description:
      "Synthesize speech via speech.cpp, play it in the browser viewer tab, and wait until playback finishes.",
    promptSnippet:
      "Speak text aloud in the presenter browser tab and wait for playback to finish.",
    executionMode: "sequential",
    parameters: Type.Object({
      text: Type.String({
        minLength: 1,
        description: "Spoken narration text to synthesize and play.",
      }),
    }),
    async execute(_toolCallId, params, signal) {
      const data = await callPresenterApi(
        "POST",
        "/api/speak",
        { text: params.text },
        signal,
      );
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        details: data,
      };
    },
  });
}
