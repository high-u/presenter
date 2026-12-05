import http from "node:http";
import { loadConfig } from "./config.ts";
import { createRequestHandler } from "./http.ts";
import { WsBridge } from "./ws-bridge.ts";

function main(): void {
  const config = loadConfig(process.argv);
  const bridge = new WsBridge();
  const server = http.createServer(createRequestHandler(config, bridge));

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/ws") {
      bridge.handleUpgrade(req, socket, head);
      return;
    }
    socket.destroy();
  });

  server.listen(config.port, "0.0.0.0", () => {
    console.log(`Presenter server listening on http://0.0.0.0:${config.port}`);
    console.log(`Slides: ${config.slidesDir}`);
    console.log(`Speech API: ${config.speechApiBaseUrl}`);
  });

  const shutdown = (): void => {
    bridge.close();
    server.closeAllConnections();
    server.close(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

try {
  main();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Failed to start presenter server: ${message}`);
  process.exit(1);
}
