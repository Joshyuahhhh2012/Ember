import { statSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { createChatService, isLoopbackRequest } from "./chat-server.js";
import { server as wisp } from "@mercuryworkshop/wisp-js/server";

const root = dirname(fileURLToPath(import.meta.url));
const publicPath = join(root, "public");
const require = createRequire(import.meta.url);
const scramjetPath = join(dirname(require.resolve("@mercuryworkshop/scramjet/path")), "../dist");
const scramjetControllerPath = join(dirname(require.resolve("@mercuryworkshop/scramjet-controller/path")), "../dist");
const scramjetUtilsPath = dirname(require.resolve("@mercuryworkshop/scramjet-utils"));
const libcurlPath = dirname(require.resolve("@mercuryworkshop/libcurl-transport"));
const epoxyPath = dirname(require.resolve("@mercuryworkshop/epoxy-transport"));
const defaultPort = Number(process.env.PORT || 4173);
const defaultHost = process.env.HOST || "127.0.0.1";

function validatePort(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }
}

export function createEmberServer() {
  const app = express();
  const chat = createChatService();
  app.disable("x-powered-by");
  chat.installRoutes(app);
  app.get("/", (_request, response) => response.sendFile(join(root, "index.html")));
  app.get("/__dev/version", (_request, response) => {
    if (process.env.NODE_ENV === "production") return response.sendStatus(404);

    const files = [
      join(root, "index.html"),
      join(root, "chat-server.js"),
      join(publicPath, "scramjet-sw.js"),
      join(publicPath, "games.html"),
      join(publicPath, "dev-refresh.js"),
      join(publicPath, "background-patterns.css"),
      fileURLToPath(import.meta.url),
    ];
    const version = files.map((file) => statSync(file).mtimeMs).join(":");
    response.set({
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    }).send(version);
  });
  app.get("/sw.js", (_request, response) => {
    response.set("Service-Worker-Allowed", "/").sendFile(join(publicPath, "scramjet-sw.js"));
  });
  app.use("/firefox-wasm", (_request, response, next) => {
    response.set({
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    });
    next();
  });
  // The games page runs in a sandboxed iframe (opaque origin), so its fetch of the cover map needs CORS.
  app.get("/gn-math-cover-map.json", (_request, response, next) => {
    response.set("Access-Control-Allow-Origin", "*");
    next();
  });
  app.use(express.static(publicPath));
  app.get("/firefox-wasm/", (_request, response) => {
    response.status(503).type("html").send(
      "<!doctype html><meta charset=\"utf-8\"><title>Firefox WASM is not installed</title>" +
      "<h1>Firefox WASM is not installed</h1><p>Run <code>npm run setup:vm</code> in Ember, then restart the app.</p>"
    );
  });
  app.use("/scramjet/", express.static(scramjetPath));
  app.use("/scramjet-utils/", express.static(scramjetUtilsPath));
  app.use("/controller/", express.static(scramjetControllerPath));
  app.use("/libcurl/", express.static(libcurlPath));
  app.use("/epoxy/", express.static(epoxyPath));
  app.use((_request, response) => response.status(404).send("Not found"));

  const server = createServer(app);
  server.chatService = chat;
  server.on("upgrade", (request, socket, head) => {
    if (request.url === "/wisp/" || request.url === "/firefox-wasm/wisp/") {
      if (process.env.WISP_PUBLIC === "1" || isLoopbackRequest(request) || chat.isSignedIn(request)) wisp.routeRequest(request, socket, head);
      else socket.destroy();
      return;
    }
    if (chat.handleUpgrade(request, socket, head)) return;
    socket.destroy();
  });
  server.on("close", () => chat.close());
  return server;
}

export function startEmberServer(port = defaultPort, host = defaultHost) {
  validatePort(port);
  if (typeof host !== "string" || host.trim() === "") throw new Error("HOST must be a non-empty hostname or IP address");
  const server = createEmberServer();

  return new Promise((resolveServer, rejectServer) => {
    const onError = (error) => {
      server.removeListener("listening", onListening);
      server.chatService.close();
      rejectServer(error);
    };
    const onListening = () => {
      server.removeListener("error", onError);
      console.log(`Ember is listening on ${host}:${port}`);
      resolveServer(server);
    };

    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startEmberServer().catch((error) => {
    if (error.code === "EADDRINUSE") {
      console.error(`Port ${defaultPort} is already in use. Ember keeps using this port; stop the existing server or open http://127.0.0.1:${defaultPort}.`);
    } else {
      console.error("Ember server failed:", error);
    }
    process.exitCode = 1;
  });
}
