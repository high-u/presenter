import fs from "node:fs";
import path from "node:path";

export interface ServerConfig {
  port: number;
  speechApiBaseUrl: string;
  slidesDir: string;
  clientPublicDir: string;
  sentencePauseMs: number;
}

const DEFAULT_SENTENCE_PAUSE_MS = 700;

function parseSentencePauseMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_SENTENCE_PAUSE_MS;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `SPEECH_SENTENCE_PAUSE_MS must be a non-negative integer: "${trimmed}"`,
    );
  }
  return Number.parseInt(trimmed, 10);
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    throw new Error(`Environment variable ${name} is required.`);
  }
  return value.trim();
}

function parsePort(raw: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new Error(`PRESENTER_PORT must be an integer: "${raw}"`);
  }
  const port = Number.parseInt(raw, 10);
  if (port < 1 || port > 65535) {
    throw new Error(`PRESENTER_PORT must be between 1 and 65535: ${port}`);
  }
  return port;
}

function normalizeServerUrl(label: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} is not a valid URL: "${value}"`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${label} must start with http:// or https://: "${value}"`);
  }
  return value.replace(/\/$/, "");
}

function resolveSlidesDir(argv: string[]): string {
  const rawPath = argv[2];
  if (rawPath === undefined || rawPath.trim() === "") {
    throw new Error(
      "Slides folder path argument is required. Usage: node server/src/index.ts <path-to-slides-folder>",
    );
  }
  const slidesDir = path.resolve(rawPath);
  if (!fs.existsSync(slidesDir)) {
    throw new Error(`Slides folder does not exist: ${slidesDir}`);
  }
  if (!fs.statSync(slidesDir).isDirectory()) {
    throw new Error(`Slides path is not a folder: ${slidesDir}`);
  }
  return slidesDir;
}

function resolveClientPublicDir(rawDir: string): string {
  const clientPublicDir = path.resolve(rawDir);
  const indexHtmlPath = path.join(clientPublicDir, "index.html");
  if (!fs.existsSync(indexHtmlPath)) {
    throw new Error(`Static site entry not found at ${indexHtmlPath}.`);
  }
  return clientPublicDir;
}

export function loadConfig(argv: string[] = process.argv): ServerConfig {
  const port = parsePort(requireEnv("PRESENTER_PORT"));
  const speechApiBaseUrl = normalizeServerUrl(
    "SPEECH_API_BASE_URL",
    requireEnv("SPEECH_API_BASE_URL"),
  );
  const slidesDir = resolveSlidesDir(argv);
  const clientPublicDir = resolveClientPublicDir(
    requireEnv("CLIENT_PUBLIC_DIR"),
  );
  const sentencePauseMs = parseSentencePauseMs(
    process.env.SPEECH_SENTENCE_PAUSE_MS,
  );

  return {
    port,
    speechApiBaseUrl,
    slidesDir,
    clientPublicDir,
    sentencePauseMs,
  };
}
