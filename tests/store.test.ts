import { afterEach, describe, expect, it } from "vitest";
import { WIN_LEAD_MS } from "../src/shared/constants";
import { actOnRoom, createRoom, joinRoom, readRoom } from "../src/server/store";

describe("hosted room store", () => {
  const codes: string[] = [];

  afterEach(() => {
    codes.length = 0;
  });

  it("creates a room, syncs taps, and rematches", async () => {
    const player1 = await createRoom();
    codes.push(player1.code);
    expect(player1.player).toBe(1);
    expect(player1.color).toBe("red");

    const waiting = await readRoom(player1.code, 1, player1.token);
    expect(waiting.state.status).toBe("waiting");

    const player2 = await joinRoom(player1.code);
    expect(player2.player).toBe(2);
    expect(player2.color).toBe("green");

    const start = await readRoom(player1.code, 1, player1.token);
    expect(start.state.status).toBe("playing");
    expect(start.state.activeColor).toBe("black");
    expect(start.connected).toEqual({ 1: true, 2: true });

    const red = await actOnRoom(player1.code, 1, player1.token, "tap");
    if ("left" in red) throw new Error("unexpected leave");
    expect(red.state.activeColor).toBe("red");

    await delay(160);
    const green = await actOnRoom(player2.code, 2, player2.token, "tap");
    if ("left" in green) throw new Error("unexpected leave");
    expect(green.state.activeColor).toBe("green");
    expect(green.state.redTimeMs).toBeGreaterThan(100);

    const synced = await readRoom(player1.code, 1, player1.token);
    expect(synced.state.activeColor).toBe("green");
    expect(synced.state.redTimeMs).toBe(green.state.redTimeMs);
  });

  it("rejects a bad room code with a readable error", async () => {
    await expect(joinRoom("ZZZZ")).rejects.toThrow("Room not found.");
  });

  it("finishes a round at the win threshold and resets on rematch", async () => {
    const player1 = await createRoom();
    const player2 = await joinRoom(player1.code);
    await actOnRoom(player1.code, 1, player1.token, "tap");
    await delay(WIN_LEAD_MS + 80);
    const finished = await readRoom(player2.code, 2, player2.token);
    expect(finished.state.status).toBe("finished");
    expect(finished.state.winner).toBe("red");

    const rematch = await actOnRoom(player1.code, 1, player1.token, "rematch");
    if ("left" in rematch) throw new Error("unexpected leave");
    expect(rematch.state.status).toBe("playing");
    expect(rematch.state.activeColor).toBe("black");
    expect(rematch.state.redTimeMs).toBe(0);
    expect(rematch.state.greenTimeMs).toBe(0);
  });
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
