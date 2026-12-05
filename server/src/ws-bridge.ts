import crypto from "node:crypto";
import type http from "node:http";
import type stream from "node:stream";
import { type RawData, WebSocket, WebSocketServer } from "ws";

export type WsCommandPayload =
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
    };

type WsCommand = WsCommandPayload & {
  requestId: string;
};

type WsResponse =
  | { requestId: string; ok: true; data: unknown }
  | { requestId: string; ok: false; error: string };

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

export class BrowserNotConnectedError extends Error {
  constructor() {
    super("Browser viewer is not connected via WebSocket.");
    this.name = "BrowserNotConnectedError";
  }
}

export class WsBridge {
  private readonly wss: WebSocketServer;
  private activeClient: WebSocket | null = null;
  private readonly pending = new Map<string, PendingRequest>();

  constructor() {
    this.wss = new WebSocketServer({ noServer: true });
    this.wss.on("connection", (socket) => {
      this.handleConnection(socket);
    });
  }

  handleUpgrade(
    req: http.IncomingMessage,
    socket: stream.Duplex,
    head: Buffer,
  ): void {
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit("connection", ws, req);
    });
  }

  isConnected(): boolean {
    return (
      this.activeClient !== null &&
      this.activeClient.readyState === WebSocket.OPEN
    );
  }

  async sendCommand<T>(
    payload: WsCommandPayload,
    timeoutMs: number,
  ): Promise<T> {
    if (!this.isConnected() || this.activeClient === null) {
      throw new BrowserNotConnectedError();
    }

    const requestId = crypto.randomUUID();
    const command: WsCommand = { ...payload, requestId };

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(
          new Error(
            `Browser command "${payload.type}" timed out after ${timeoutMs}ms.`,
          ),
        );
      }, timeoutMs);

      this.pending.set(requestId, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });

      this.activeClient?.send(JSON.stringify(command), (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(requestId);
          reject(err);
        }
      });
    });
  }

  close(): void {
    this.rejectAllPending("Server is shutting down.");
    for (const client of this.wss.clients) {
      client.terminate();
    }
    this.activeClient = null;
    this.wss.close();
  }

  private handleConnection(socket: WebSocket): void {
    if (this.activeClient !== null && this.activeClient !== socket) {
      this.rejectAllPending("Replaced by a newer browser connection.");
      this.activeClient.close(1000, "Replaced by newer connection");
    }

    this.activeClient = socket;

    socket.on("message", (raw: RawData) => {
      this.handleMessage(raw);
    });

    socket.on("close", () => {
      if (this.activeClient === socket) {
        this.activeClient = null;
        this.rejectAllPending("Browser connection closed.");
      }
    });

    socket.on("error", (err) => {
      if (this.activeClient === socket) {
        this.rejectAllPending(`Browser WebSocket error: ${err.message}`);
      }
    });
  }

  private handleMessage(raw: RawData): void {
    let parsed: WsResponse;
    try {
      parsed = JSON.parse(raw.toString("utf-8")) as WsResponse;
    } catch {
      return;
    }

    if (typeof parsed.requestId !== "string") {
      return;
    }

    const entry = this.pending.get(parsed.requestId);
    if (!entry) {
      return;
    }

    clearTimeout(entry.timer);
    this.pending.delete(parsed.requestId);

    if (parsed.ok) {
      entry.resolve(parsed.data);
    } else {
      entry.reject(new Error(parsed.error));
    }
  }

  private rejectAllPending(message: string): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(message));
      this.pending.delete(id);
    }
  }
}
