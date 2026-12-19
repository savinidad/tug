import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import type { ClientMessage, ServerMessage } from "../shared/protocol.js";
import { RoomManager } from "./rooms.js";

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const HEARTBEAT_MS = 25_000;
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const PUBLIC_DIR = join(ROOT, "public");

type LiveSocket = WebSocket & { isAlive?: boolean };

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

export function createTugServer() {
  const rooms = new RoomManager();

  const server = createServer(async (req, res) => {
    try {
      await serveStatic(req, res);
    } catch {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end("Server error");
    }
  });

  const wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (socket) => {
    const live = socket as LiveSocket;
    live.isAlive = true;
    live.on("pong", () => {
      live.isAlive = true;
    });

    socket.on("message", (raw) => {
      const message = parseClientMessage(raw.toString());
      if (!message) {
        send(socket, { type: "error", message: "Invalid message." });
        return;
      }
      handleMessage(rooms, socket, message);
    });

    socket.on("close", () => {
      rooms.handleDisconnect(socket);
    });
  });

  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      const live = socket as LiveSocket;
      if (live.isAlive === false) {
        live.terminate();
        continue;
      }
      live.isAlive = false;
      live.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  wss.on("close", () => {
    clearInterval(heartbeat);
  });

  return { server, rooms, wss };
}

export function startServer(port = PORT) {
  const app = createTugServer();
  return new Promise<typeof app & { port: number }>((resolve) => {
    app.server.listen(port, HOST, () => {
      const address = app.server.address();
      const bound = typeof address === "object" && address ? address.port : port;
      resolve({ ...app, port: bound });
    });
  });
}

function handleMessage(rooms: RoomManager, socket: WebSocket, message: ClientMessage): void {
  switch (message.type) {
    case "create": {
      if (rooms.findSeat(socket)) {
        send(socket, { type: "error", message: "Already in a room." });
        return;
      }
      const created = rooms.createRoom(socket);
      send(socket, {
        type: "welcome",
        code: created.room.code,
        player: 1,
        token: created.token,
        color: rooms.colorFor(1),
      });
      rooms.announce(created.room);
      return;
    }
    case "join": {
      if (rooms.findSeat(socket)) {
        send(socket, { type: "error", message: "Already in a room." });
        return;
      }
      const joined = rooms.joinRoom(message.code, socket);
      if ("error" in joined) {
        send(socket, { type: "error", message: joined.error });
        return;
      }
      send(socket, {
        type: "welcome",
        code: joined.room.code,
        player: 2,
        token: joined.token,
        color: rooms.colorFor(2),
      });
      rooms.announce(joined.room);
      return;
    }
    case "rejoin": {
      const rejoined = rooms.rejoinRoom(message.code, message.player, message.token, socket);
      if ("error" in rejoined) {
        send(socket, { type: "error", message: rejoined.error });
        return;
      }
      send(socket, {
        type: "welcome",
        code: rejoined.room.code,
        player: rejoined.player,
        token: rejoined.token,
        color: rooms.colorFor(rejoined.player),
      });
      rooms.announce(rejoined.room, true);
      return;
    }
    case "tap":
      rooms.handleTap(socket);
      return;
    case "rematch":
      rooms.handleRematch(socket);
      return;
    case "leave":
      rooms.handleLeave(socket);
      return;
  }
}

function parseClientMessage(raw: string): ClientMessage | null {
  try {
    const data = JSON.parse(raw) as Partial<ClientMessage> & { code?: unknown; player?: unknown; token?: unknown };
    if (!data || typeof data !== "object" || typeof data.type !== "string") return null;
    switch (data.type) {
      case "create":
      case "tap":
      case "rematch":
      case "leave":
        return { type: data.type };
      case "join":
        if (typeof data.code !== "string" || data.code.trim().length === 0) return null;
        return { type: "join", code: data.code };
      case "rejoin":
        if (
          typeof data.code !== "string" ||
          (data.player !== 1 && data.player !== 2) ||
          typeof data.token !== "string"
        ) {
          return null;
        }
        return { type: "rejoin", code: data.code, player: data.player, token: data.token };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

async function serveStatic(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url || "/", "http://localhost");
  if (url.pathname === "/health") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("ok");
    return;
  }

  let pathname = decodeURIComponent(url.pathname);
  if (pathname === "/") pathname = "/index.html";

  const relative = normalize(pathname).replace(/^[/\\]+/, "").replace(/^(\.\.[/\\])+/, "");
  const filePath = join(PUBLIC_DIR, relative);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end("Forbidden");
    return;
  }

  try {
    const body = await readFile(filePath);
    const type = MIME[extname(filePath)] || "application/octet-stream";
    res.writeHead(200, { "content-type": type, "cache-control": "no-cache" });
    res.end(body);
  } catch {
    const index = await readFile(join(PUBLIC_DIR, "index.html"));
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" });
    res.end(index);
  }
}

function send(socket: WebSocket, message: ServerMessage): void {
  if (socket.readyState === socket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

const entry = process.argv[1] ?? "";
const isDirectRun =
  fileURLToPath(import.meta.url) === entry ||
  entry.endsWith("/src/server/index.ts") ||
  entry.endsWith("/dist/server/index.js");
if (isDirectRun) {
  startServer().then(({ port }) => {
    console.log(`Tug listening on http://localhost:${port}`);
  });
}
