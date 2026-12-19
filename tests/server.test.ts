import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startServer } from "../src/server/index.js";
import type { ServerMessage } from "../src/shared/protocol.js";

type App = Awaited<ReturnType<typeof startServer>>;

let app: App | null = null;

afterEach(async () => {
  if (!app) return;
  await closeApp(app);
  app = null;
});

describe("two-player sync", () => {
  it("creates a room, syncs color flips, pauses on disconnect, and rematches", async () => {
    app = await startServer(0);
    const url = `ws://127.0.0.1:${app.port}/ws`;

    const player1 = await TestClient.connect(url);
    player1.send({ type: "create" });
    const welcome1 = await player1.waitFor((msg) => msg.type === "welcome");
    if (welcome1.type !== "welcome") throw new Error("expected welcome");
    expect(welcome1.player).toBe(1);
    expect(welcome1.color).toBe("red");

    const player2 = await TestClient.connect(url);
    player2.send({ type: "join", code: welcome1.code });
    const welcome2 = await player2.waitFor((msg) => msg.type === "welcome");
    if (welcome2.type !== "welcome") throw new Error("expected welcome");
    expect(welcome2.player).toBe(2);
    expect(welcome2.color).toBe("green");

    const start1 = await player1.waitFor((msg) => msg.type === "state" && msg.state.status === "playing");
    const start2 = await player2.waitFor((msg) => msg.type === "state" && msg.state.status === "playing");
    if (start1.type !== "state" || start2.type !== "state") throw new Error("expected state");
    expect(start1.state.activeColor).toBe("black");
    expect(start2.state.activeColor).toBe("black");
    expect(start1.state.redTimeMs).toBe(0);
    expect(start1.state.greenTimeMs).toBe(0);

    player1.drain();
    player2.drain();
    player1.send({ type: "tap" });
    const red1 = await player1.waitFor((msg) => msg.type === "state" && msg.state.activeColor === "red");
    const red2 = await player2.waitFor((msg) => msg.type === "state" && msg.state.activeColor === "red");
    if (red1.type !== "state" || red2.type !== "state") throw new Error("expected red state");

    await delay(180);
    player1.drain();
    player2.drain();
    player2.send({ type: "tap" });
    const green1 = await player1.waitFor((msg) => msg.type === "state" && msg.state.activeColor === "green");
    const green2 = await player2.waitFor((msg) => msg.type === "state" && msg.state.activeColor === "green");
    if (green1.type !== "state" || green2.type !== "state") throw new Error("expected green state");
    expect(green1.state.redTimeMs).toBeGreaterThan(100);
    expect(green2.state.redTimeMs).toBe(green1.state.redTimeMs);

    const health = await fetch(`http://127.0.0.1:${app.port}/health`).then((res) => res.text());
    expect(health).toBe("ok");

    player2.send({ type: "tap" });
    await delay(40);

    player2.drain();
    player1.socket.close();
    const paused = await player2.waitFor((msg) => msg.type === "state" && msg.state.status === "paused");
    if (paused.type !== "state") throw new Error("expected paused");
    expect(paused.connected[1]).toBe(false);

    const player1b = await TestClient.connect(url);
    player1b.send({
      type: "rejoin",
      code: welcome1.code,
      player: 1,
      token: welcome1.token,
    });
    await player1b.waitFor((msg) => msg.type === "welcome");
    player2.drain();
    const resumed = await player2.waitFor(
      (msg) => msg.type === "state" && msg.state.status === "playing" && msg.connected[1] && msg.connected[2],
    );
    if (resumed.type !== "state") throw new Error("expected resume");
    expect(resumed.state.activeColor).toBe("green");

    // Drive a win by holding red long enough, then rematch.
    player1b.drain();
    player2.drain();
    player1b.send({ type: "tap" });
    await player1b.waitFor((msg) => msg.type === "state" && msg.state.activeColor === "red");
    const won = await player2.waitFor(
      (msg) => msg.type === "state" && msg.state.status === "finished",
      15_000,
    );
    if (won.type !== "state") throw new Error("expected win");
    expect(won.state.winner).toBe("red");

    player1b.drain();
    player2.drain();
    player2.send({ type: "rematch" });
    const rematch = await player1b.waitFor(
      (msg) => msg.type === "state" && msg.state.status === "playing" && msg.state.activeColor === "black",
    );
    if (rematch.type !== "state") throw new Error("expected rematch");
    expect(rematch.state.redTimeMs).toBe(0);
    expect(rematch.state.greenTimeMs).toBe(0);
    expect(rematch.state.winner).toBeNull();
  });
});

class TestClient {
  readonly queue: ServerMessage[] = [];
  private waiters: Array<(message: ServerMessage) => void> = [];

  private constructor(readonly socket: WebSocket) {
    socket.on("message", (raw) => {
      const message = JSON.parse(String(raw)) as ServerMessage;
      const waiter = this.waiters.shift();
      if (waiter) waiter(message);
      else this.queue.push(message);
    });
  }

  static connect(url: string): Promise<TestClient> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.once("open", () => resolve(new TestClient(socket)));
      socket.once("error", reject);
    });
  }

  send(message: object): void {
    this.socket.send(JSON.stringify(message));
  }

  drain(): void {
    this.queue.length = 0;
  }

  waitFor(
    predicate: (message: ServerMessage) => boolean,
    timeoutMs = 3000,
  ): Promise<ServerMessage> {
    const queuedIndex = this.queue.findIndex(predicate);
    if (queuedIndex >= 0) {
      const [message] = this.queue.splice(queuedIndex, 1);
      return Promise.resolve(message!);
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("Timed out waiting for server message"));
      }, timeoutMs);

      const check = (message: ServerMessage) => {
        if (predicate(message)) {
          clearTimeout(timer);
          resolve(message);
          return;
        }
        this.queue.push(message);
        this.waiters.push(check);
      };
      this.waiters.push(check);
    });
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function closeApp(current: App): Promise<void> {
  for (const client of current.wss.clients) {
    client.terminate();
  }
  await new Promise<void>((resolve, reject) => {
    current.wss.close((err) => (err ? reject(err) : resolve()));
  });
  await new Promise<void>((resolve, reject) => {
    current.server.close((err) => (err ? reject(err) : resolve()));
  });
}
