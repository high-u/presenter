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
): Promise<unknown> {
  const endpoint = `${getPresenterBaseUrl()}${pathname}`;

  const response = await fetch(endpoint, {
    method,
    headers:
      body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await response.text();
  if (!response.ok) {
    throw new Error(
      `Presenter API ${method} ${pathname} failed (${response.status}): ${text}`,
    );
  }

  return JSON.parse(text) as unknown;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

function parsePositiveInt(
  command: string,
  name: string,
  raw: string | undefined,
): number {
  if (raw === undefined || !/^\d+$/.test(raw)) {
    throw new Error(
      `${command} requires a positive integer ${name}: "${raw ?? ""}"`,
    );
  }
  const value = Number.parseInt(raw, 10);
  if (value < 1) {
    throw new Error(`${command} requires a positive integer ${name}: "${raw}"`);
  }
  return value;
}

const USAGE =
  "Usage: presenter.ts <slides|open <slide>|status|pages|next|prev|goto <page>|speak>  (speak reads text from stdin)";

async function run(args: string[]): Promise<unknown> {
  const [command, ...rest] = args;
  switch (command) {
    case "slides":
      return callPresenterApi("GET", "/api/slides", undefined);
    case "open":
      return callPresenterApi("POST", "/api/open", {
        slide: parsePositiveInt("open", "slide", rest[0]),
      });
    case "status":
      return callPresenterApi("GET", "/api/status", undefined);
    case "pages":
      return callPresenterApi("GET", "/api/pages", undefined);
    case "next":
      return callPresenterApi("POST", "/api/next", undefined);
    case "prev":
      return callPresenterApi("POST", "/api/prev", undefined);
    case "goto":
      return callPresenterApi("POST", "/api/goto", {
        page: parsePositiveInt("goto", "page", rest[0]),
      });
    case "speak": {
      const text = (await readStdin()).trim();
      if (text === "") {
        throw new Error("speak requires non-empty text on stdin.");
      }
      return callPresenterApi("POST", "/api/speak", { text });
    }
    default:
      throw new Error(USAGE);
  }
}

run(process.argv.slice(2)).then(
  (data) => {
    console.log(JSON.stringify(data, null, 2));
  },
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  },
);
