import { randomBytes } from "node:crypto";
import {
  applyElapsed,
  createIdleState,
  flipColor,
  pauseRound,
  resetForRematch,
  resumeRound,
  snapshotTimes,
  startRound,
  type GameState,
  type PlayerColor,
  type RoundStatus,
  type ScreenColor,
} from "../game/state";
import { sql, withTransaction } from "../lib/db";
import { PLAYER_COLORS, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } from "../shared/constants";
import type { GameSnapshot, PlayerSlot } from "../shared/protocol";

const PRESENCE_MS = 4_000;
const MAX_ROOMS = 200;
const ROOM_TTL_MS = 6 * 60 * 60 * 1000;

interface RoomRow {
  code: string;
  status: RoundStatus;
  active_color: ScreenColor;
  red_time_ms: number;
  green_time_ms: number;
  segment_started_at: number | null;
  winner: PlayerColor | null;
  p1_token: string;
  p2_token: string | null;
  p1_seen_at: number;
  p2_seen_at: number | null;
  created_at: number;
}

export interface SeatGrant {
  code: string;
  player: PlayerSlot;
  token: string;
  color: PlayerColor;
}

export interface RoomView {
  code: string;
  player: PlayerSlot;
  color: PlayerColor;
  connected: { 1: boolean; 2: boolean };
  state: GameSnapshot;
}

export async function createRoom(): Promise<SeatGrant> {
  await pruneRooms();
  const count = await sql<{ n: string }>("select count(*)::text as n from rooms");
  if (Number(count[0]?.n ?? 0) >= MAX_ROOMS) {
    throw new Error("Too many games are open right now. Try again in a minute.");
  }

  const now = Date.now();
  const token = createToken();
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const code = randomCode();
    try {
      await sql(
        `insert into rooms (
          code, status, active_color, red_time_ms, green_time_ms, segment_started_at, winner,
          p1_token, p2_token, p1_seen_at, p2_seen_at, created_at
        ) values ($1, 'idle', 'black', 0, 0, null, null, $2, null, $3, null, $3)`,
        [code, token, now],
      );
      return { code, player: 1, token, color: "red" };
    } catch {
      // Code collision; try another.
    }
  }
  throw new Error("Unable to allocate a room code.");
}

export async function joinRoom(code: string): Promise<SeatGrant> {
  return withTransaction(async (tx) => {
    const room = await lockRoom(tx, code);
    if (!room) throw new Error("Room not found.");
    const now = Date.now();
    const p2Live = isPresent(room.p2_seen_at, now) && Boolean(room.p2_token);
    if (p2Live) throw new Error("That room is already full.");

    const token = createToken();
    room.p2_token = token;
    room.p2_seen_at = now;
    const next = syncPresence(room, now);
    await saveRoom(tx, next);
    return { code: next.code, player: 2, token, color: "green" };
  });
}

export async function rejoinRoom(code: string, player: PlayerSlot, token: string): Promise<SeatGrant> {
  return withTransaction(async (tx) => {
    const room = await lockRoom(tx, code);
    if (!room) throw new Error("Room not found.");
    if (tokenFor(room, player) !== token) throw new Error("Could not rejoin that game.");
    const now = Date.now();
    touch(room, player, now);
    const next = syncPresence(room, now);
    await saveRoom(tx, next);
    return { code: next.code, player, token, color: PLAYER_COLORS[player] };
  });
}

export async function readRoom(code: string, player: PlayerSlot, token: string): Promise<RoomView> {
  return withTransaction(async (tx) => {
    const room = await lockRoom(tx, code);
    if (!room) throw new Error("Room not found.");
    if (tokenFor(room, player) !== token) throw new Error("Could not rejoin that game.");
    const now = Date.now();
    touch(room, player, now);
    const next = syncPresence(room, now);
    await saveRoom(tx, next);
    return viewOf(next, player, now);
  });
}

export async function actOnRoom(
  code: string,
  player: PlayerSlot,
  token: string,
  action: "tap" | "rematch" | "leave",
): Promise<RoomView | { left: true }> {
  return withTransaction(async (tx) => {
    const room = await lockRoom(tx, code);
    if (!room) throw new Error("Room not found.");
    if (tokenFor(room, player) !== token) throw new Error("Could not rejoin that game.");
    const now = Date.now();
    touch(room, player, now);

    if (action === "leave") {
      if (player === 1) room.p1_seen_at = 0;
      else {
        room.p2_token = null;
        room.p2_seen_at = null;
      }
      const next = syncPresence(room, now);
      await saveRoom(tx, next);
      return { left: true };
    }

    let next = syncPresence(room, now);
    const game = gameOf(next);
    if (action === "tap" && bothPresent(next, now) && game.status === "playing") {
      Object.assign(next, rowFromGame(flipColor(game, PLAYER_COLORS[player], now)));
    }
    if (action === "rematch" && bothPresent(next, now) && game.status === "finished") {
      Object.assign(next, rowFromGame(resetForRematch()));
    }
    await saveRoom(tx, next);
    return viewOf(next, player, now);
  });
}

function syncPresence(room: RoomRow, now: number): RoomRow {
  const connected = connectedMap(room, now);
  let game = gameOf(room);

  if (connected[1] && connected[2]) {
    if (game.status === "idle") game = startRound();
    else if (game.status === "paused") game = resumeRound(game, now);
    else if (game.status === "playing") game = applyElapsed(game, now);
  } else if (game.status === "playing") {
    game = pauseRound(game, now);
  }

  return { ...room, ...rowFromGame(game) };
}

function viewOf(room: RoomRow, player: PlayerSlot, now: number): RoomView {
  const game = gameOf(room);
  const times = snapshotTimes(game, now);
  const connected = connectedMap(room, now);
  return {
    code: room.code,
    player,
    color: PLAYER_COLORS[player],
    connected,
    state: {
      status: game.status === "idle" ? "waiting" : game.status,
      activeColor: game.activeColor,
      redTimeMs: times.redTimeMs,
      greenTimeMs: times.greenTimeMs,
      winner: game.winner,
      serverNow: now,
    },
  };
}

function gameOf(room: RoomRow): GameState {
  return {
    status: room.status,
    activeColor: room.active_color,
    redTimeMs: Number(room.red_time_ms),
    greenTimeMs: Number(room.green_time_ms),
    segmentStartedAt: room.segment_started_at == null ? null : Number(room.segment_started_at),
    winner: room.winner,
  };
}

function rowFromGame(game: GameState) {
  return {
    status: game.status,
    active_color: game.activeColor,
    red_time_ms: game.redTimeMs,
    green_time_ms: game.greenTimeMs,
    segment_started_at: game.segmentStartedAt,
    winner: game.winner,
  };
}

async function lockRoom(
  tx: { query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }> },
  code: string,
): Promise<RoomRow | null> {
  const rows = await tx.query<RoomRow>("select * from rooms where code = $1 for update", [normalizeCode(code)]);
  return rows.rows[0] ?? null;
}

async function saveRoom(
  tx: { query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }> },
  room: RoomRow,
): Promise<void> {
  await tx.query(
    `update rooms set
      status = $2,
      active_color = $3,
      red_time_ms = $4,
      green_time_ms = $5,
      segment_started_at = $6,
      winner = $7,
      p1_token = $8,
      p2_token = $9,
      p1_seen_at = $10,
      p2_seen_at = $11
    where code = $1`,
    [
      room.code,
      room.status,
      room.active_color,
      room.red_time_ms,
      room.green_time_ms,
      room.segment_started_at,
      room.winner,
      room.p1_token,
      room.p2_token,
      room.p1_seen_at,
      room.p2_seen_at,
    ],
  );
}

async function pruneRooms(): Promise<void> {
  await sql("delete from rooms where created_at < $1", [Date.now() - ROOM_TTL_MS]);
}

function connectedMap(room: RoomRow, now: number): { 1: boolean; 2: boolean } {
  return {
    1: isPresent(room.p1_seen_at, now),
    2: Boolean(room.p2_token) && isPresent(room.p2_seen_at, now),
  };
}

function bothPresent(room: RoomRow, now: number): boolean {
  const connected = connectedMap(room, now);
  return connected[1] && connected[2];
}

function isPresent(seenAt: number | null, now: number): boolean {
  return seenAt != null && now - Number(seenAt) <= PRESENCE_MS;
}

function touch(room: RoomRow, player: PlayerSlot, now: number): void {
  if (player === 1) room.p1_seen_at = now;
  else room.p2_seen_at = now;
}

function tokenFor(room: RoomRow, player: PlayerSlot): string | null {
  return player === 1 ? room.p1_token : room.p2_token;
}

function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

function randomCode(): string {
  const bytes = randomBytes(ROOM_CODE_LENGTH);
  let code = "";
  for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
    code += ROOM_CODE_ALPHABET[bytes[i]! % ROOM_CODE_ALPHABET.length];
  }
  return code;
}

function createToken(): string {
  return randomBytes(16).toString("hex");
}

export function idleSnapshot(): GameState {
  return createIdleState();
}
