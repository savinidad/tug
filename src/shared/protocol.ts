import type { PlayerColor, ScreenColor } from "../game/state.js";

export type PlayerSlot = 1 | 2;

export type ClientMessage =
  | { type: "create" }
  | { type: "join"; code: string }
  | { type: "rejoin"; code: string; player: PlayerSlot; token: string }
  | { type: "tap" }
  | { type: "rematch" }
  | { type: "leave" };

export type GameStatus = "waiting" | "playing" | "paused" | "finished";

export interface GameSnapshot {
  status: GameStatus;
  activeColor: ScreenColor;
  redTimeMs: number;
  greenTimeMs: number;
  winner: PlayerColor | null;
  serverNow: number;
}

export type ServerMessage =
  | {
      type: "welcome";
      code: string;
      player: PlayerSlot;
      token: string;
      color: PlayerColor;
    }
  | { type: "lobby"; code: string; connected: { 1: boolean; 2: boolean } }
  | { type: "state"; state: GameSnapshot; connected: { 1: boolean; 2: boolean } }
  | { type: "opponent_left" }
  | { type: "opponent_rejoined" }
  | { type: "error"; message: string };
