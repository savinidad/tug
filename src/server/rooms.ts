import { randomBytes } from "node:crypto";
import type { WebSocket } from "ws";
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
} from "../game/state.js";
import {
  PLAYER_COLORS,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  STATE_TICK_MS,
} from "../shared/constants.js";
import type { GameSnapshot, PlayerSlot, ServerMessage } from "../shared/protocol.js";

export interface Seat {
  socket: WebSocket | null;
  token: string;
}

export interface Room {
  code: string;
  players: { 1: Seat | null; 2: Seat | null };
  game: GameState;
  tickTimer: ReturnType<typeof setInterval> | null;
  emptyTimer: ReturnType<typeof setTimeout> | null;
}

export class RoomManager {
  private readonly rooms = new Map<string, Room>();

  createRoom(socket: WebSocket): { room: Room; player: 1; token: string } {
    const code = this.allocateCode();
    const token = createToken();
    const room: Room = {
      code,
      players: {
        1: { socket, token },
        2: null,
      },
      game: createIdleState(),
      tickTimer: null,
      emptyTimer: null,
    };
    this.rooms.set(code, room);
    return { room, player: 1, token };
  }

  joinRoom(
    code: string,
    socket: WebSocket,
  ): { room: Room; player: 2; token: string } | { error: string } {
    const room = this.rooms.get(normalizeCode(code));
    if (!room) {
      return { error: "Room not found." };
    }
    if (isLive(room.players[2])) {
      return { error: "That room is already full." };
    }

    const token = createToken();
    room.players[2] = { socket, token };
    this.clearEmptyTimer(room);
    return { room, player: 2, token };
  }

  rejoinRoom(
    code: string,
    player: PlayerSlot,
    token: string,
    socket: WebSocket,
  ): { room: Room; player: PlayerSlot; token: string } | { error: string } {
    const room = this.rooms.get(normalizeCode(code));
    if (!room) {
      return { error: "Room not found." };
    }
    const seat = room.players[player];
    if (!seat || seat.token !== token) {
      return { error: "Could not rejoin that game." };
    }
    if (seat.socket && seat.socket !== socket && isOpen(seat.socket)) {
      seat.socket.close();
    }
    seat.socket = socket;
    this.clearEmptyTimer(room);
    return { room, player, token };
  }

  getRoom(code: string): Room | undefined {
    return this.rooms.get(normalizeCode(code));
  }

  findSeat(socket: WebSocket): { room: Room; player: PlayerSlot } | null {
    for (const room of this.rooms.values()) {
      if (room.players[1]?.socket === socket) return { room, player: 1 };
      if (room.players[2]?.socket === socket) return { room, player: 2 };
    }
    return null;
  }

  handleTap(socket: WebSocket): void {
    const seat = this.findSeat(socket);
    if (!seat) return;
    const { room, player } = seat;
    if (!bothConnected(room) || room.game.status !== "playing") return;

    room.game = flipColor(room.game, PLAYER_COLORS[player], Date.now());
    this.broadcastState(room);
    if (room.game.status === "finished") {
      this.stopTicker(room);
    } else {
      this.ensureTicker(room);
    }
  }

  handleRematch(socket: WebSocket): void {
    const seat = this.findSeat(socket);
    if (!seat) return;
    const { room } = seat;
    if (!bothConnected(room) || room.game.status !== "finished") return;

    room.game = resetForRematch();
    this.ensureTicker(room);
    this.broadcastState(room);
  }

  handleDisconnect(socket: WebSocket): void {
    const seatInfo = this.findSeat(socket);
    if (!seatInfo) return;
    const { room, player } = seatInfo;
    const seat = room.players[player];
    if (!seat || seat.socket !== socket) return;

    seat.socket = null;

    if (room.game.status === "playing") {
      room.game = pauseRound(room.game, Date.now());
      this.stopTicker(room);
    }

    const opponent = player === 1 ? 2 : 1;
    send(room.players[opponent]?.socket, { type: "opponent_left" });

    if (room.game.status === "idle") {
      this.broadcastLobby(room);
    } else {
      this.broadcastState(room);
    }

    if (!isLive(room.players[1]) && !isLive(room.players[2])) {
      this.clearEmptyTimer(room);
      room.emptyTimer = setTimeout(() => {
        const current = this.rooms.get(room.code);
        if (current && !isLive(current.players[1]) && !isLive(current.players[2])) {
          this.destroyRoom(current);
        }
      }, 30_000);
      room.emptyTimer.unref?.();
    }
  }

  handleLeave(socket: WebSocket): void {
    const seatInfo = this.findSeat(socket);
    if (!seatInfo) return;
    const { room, player } = seatInfo;
    room.players[player] = null;

    if (room.game.status === "playing") {
      room.game = pauseRound(room.game, Date.now());
      this.stopTicker(room);
    }

    const opponent = player === 1 ? 2 : 1;
    send(room.players[opponent]?.socket, { type: "opponent_left" });

    if (!room.players[1] && !room.players[2]) {
      this.destroyRoom(room);
      return;
    }

    if (room.game.status === "idle") {
      this.broadcastLobby(room);
    } else {
      this.broadcastState(room);
    }
  }

  snapshot(room: Room, now = Date.now()): GameSnapshot {
    const times = snapshotTimes(room.game, now);
    return {
      status: mapStatus(room),
      activeColor: room.game.activeColor,
      redTimeMs: times.redTimeMs,
      greenTimeMs: times.greenTimeMs,
      winner: room.game.winner,
      serverNow: now,
    };
  }

  broadcastState(room: Room): void {
    const now = Date.now();
    if (room.game.status === "playing") {
      room.game = applyElapsed(room.game, now);
      if (room.game.status === "finished") {
        this.stopTicker(room);
      }
    }
    this.broadcast(room, {
      type: "state",
      state: this.snapshot(room, now),
      connected: connectedMap(room),
    });
  }

  colorFor(player: PlayerSlot): PlayerColor {
    return PLAYER_COLORS[player];
  }

  announce(room: Room, rejoined = false): void {
    if (rejoined) {
      this.broadcast(room, { type: "opponent_rejoined" });
    }
    this.syncRoom(room);
  }

  private syncRoom(room: Room): void {
    if (bothConnected(room) && room.game.status === "idle") {
      room.game = startRound();
      this.ensureTicker(room);
      this.broadcastState(room);
      return;
    }
    if (bothConnected(room) && room.game.status === "paused") {
      room.game = resumeRound(room.game, Date.now());
      this.ensureTicker(room);
      this.broadcastState(room);
      return;
    }
    if (room.game.status === "idle") {
      this.broadcastLobby(room);
      return;
    }
    this.broadcastState(room);
  }

  private ensureTicker(room: Room): void {
    if (room.tickTimer) return;
    room.tickTimer = setInterval(() => {
      if (room.game.status !== "playing") {
        this.stopTicker(room);
        return;
      }
      this.broadcastState(room);
    }, STATE_TICK_MS);
  }

  private stopTicker(room: Room): void {
    if (room.tickTimer) {
      clearInterval(room.tickTimer);
      room.tickTimer = null;
    }
  }

  private clearEmptyTimer(room: Room): void {
    if (room.emptyTimer) {
      clearTimeout(room.emptyTimer);
      room.emptyTimer = null;
    }
  }

  private destroyRoom(room: Room): void {
    this.stopTicker(room);
    this.clearEmptyTimer(room);
    this.rooms.delete(room.code);
  }

  private broadcastLobby(room: Room): void {
    this.broadcast(room, {
      type: "lobby",
      code: room.code,
      connected: connectedMap(room),
    });
  }

  private broadcast(room: Room, message: ServerMessage): void {
    send(room.players[1]?.socket, message);
    send(room.players[2]?.socket, message);
  }

  private allocateCode(): string {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const code = randomCode();
      if (!this.rooms.has(code)) return code;
    }
    throw new Error("Unable to allocate a room code.");
  }
}

function mapStatus(room: Room): GameSnapshot["status"] {
  if (room.game.status === "idle") return "waiting";
  return room.game.status;
}

function bothConnected(room: Room): boolean {
  return isLive(room.players[1]) && isLive(room.players[2]);
}

function connectedMap(room: Room): { 1: boolean; 2: boolean } {
  return { 1: isLive(room.players[1]), 2: isLive(room.players[2]) };
}

function isLive(seat: Seat | null): boolean {
  return Boolean(seat?.socket && isOpen(seat.socket));
}

function isOpen(socket: WebSocket): boolean {
  return socket.readyState === socket.OPEN;
}

function send(socket: WebSocket | null | undefined, message: ServerMessage): void {
  if (!socket || !isOpen(socket)) return;
  socket.send(JSON.stringify(message));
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
