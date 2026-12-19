import { WIN_LEAD_MS } from "../shared/constants.js";

export type PlayerColor = "red" | "green";
export type ScreenColor = "black" | PlayerColor;
export type RoundStatus = "idle" | "playing" | "paused" | "finished";

export interface GameState {
  status: RoundStatus;
  activeColor: ScreenColor;
  redTimeMs: number;
  greenTimeMs: number;
  /** Server timestamp when the current accumulation segment began. */
  segmentStartedAt: number | null;
  winner: PlayerColor | null;
}

export interface TimeSnapshot {
  redTimeMs: number;
  greenTimeMs: number;
}

export interface BarShares {
  redShare: number;
  greenShare: number;
  netMs: number;
}

export function createIdleState(): GameState {
  return {
    status: "idle",
    activeColor: "black",
    redTimeMs: 0,
    greenTimeMs: 0,
    segmentStartedAt: null,
    winner: null,
  };
}

/** Start a fresh round: black screen, zeroed clocks, 50/50 bar. */
export function startRound(): GameState {
  return {
    status: "playing",
    activeColor: "black",
    redTimeMs: 0,
    greenTimeMs: 0,
    segmentStartedAt: null,
    winner: null,
  };
}

export function timeDifferenceMs(redTimeMs: number, greenTimeMs: number): number {
  return redTimeMs - greenTimeMs;
}

/**
 * Map the red/green time difference onto bar shares.
 * A net lead of `winLeadMs` fills the bar completely for the leader.
 */
export function barShares(
  redTimeMs: number,
  greenTimeMs: number,
  winLeadMs: number = WIN_LEAD_MS,
): BarShares {
  const netMs = timeDifferenceMs(redTimeMs, greenTimeMs);
  const t = winLeadMs <= 0 ? 0 : clamp(netMs / winLeadMs, -1, 1);
  const redShare = 0.5 + t * 0.5;
  return { redShare, greenShare: 1 - redShare, netMs };
}

/** Left-side share for a player: each player always sees their own color on the left. */
export function leftShareForPlayer(
  player: 1 | 2,
  redTimeMs: number,
  greenTimeMs: number,
  winLeadMs: number = WIN_LEAD_MS,
): number {
  const { redShare, greenShare } = barShares(redTimeMs, greenTimeMs, winLeadMs);
  return player === 1 ? redShare : greenShare;
}

export function snapshotTimes(state: GameState, now: number): TimeSnapshot {
  if (
    state.status !== "playing" ||
    state.segmentStartedAt == null ||
    state.activeColor === "black"
  ) {
    return { redTimeMs: state.redTimeMs, greenTimeMs: state.greenTimeMs };
  }

  const elapsed = Math.max(0, now - state.segmentStartedAt);
  if (state.activeColor === "red") {
    return { redTimeMs: state.redTimeMs + elapsed, greenTimeMs: state.greenTimeMs };
  }
  return { redTimeMs: state.redTimeMs, greenTimeMs: state.greenTimeMs + elapsed };
}

export function applyElapsed(state: GameState, now: number): GameState {
  if (state.status !== "playing") {
    return state;
  }

  const times = snapshotTimes(state, now);
  const accumulating = state.activeColor !== "black";
  const next: GameState = {
    ...state,
    redTimeMs: times.redTimeMs,
    greenTimeMs: times.greenTimeMs,
    segmentStartedAt: accumulating ? now : null,
  };
  return settleWin(next);
}

export function flipColor(state: GameState, color: PlayerColor, now: number): GameState {
  if (state.status !== "playing") {
    return state;
  }

  const settled = applyElapsed(state, now);
  if (settled.status !== "playing") {
    return settled;
  }
  if (settled.activeColor === color) {
    return settled;
  }

  return {
    ...settled,
    activeColor: color,
    segmentStartedAt: now,
  };
}

export function pauseRound(state: GameState, now: number): GameState {
  if (state.status !== "playing") {
    return state;
  }
  const settled = applyElapsed(state, now);
  if (settled.status !== "playing") {
    return settled;
  }
  return {
    ...settled,
    status: "paused",
    segmentStartedAt: null,
  };
}

export function resumeRound(state: GameState, now: number): GameState {
  if (state.status !== "paused") {
    return state;
  }
  return {
    ...state,
    status: "playing",
    segmentStartedAt: state.activeColor === "black" ? null : now,
  };
}

export function resetForRematch(): GameState {
  return startRound();
}

export function winnerFromTimes(
  redTimeMs: number,
  greenTimeMs: number,
  winLeadMs: number = WIN_LEAD_MS,
): PlayerColor | null {
  const net = timeDifferenceMs(redTimeMs, greenTimeMs);
  if (net >= winLeadMs) return "red";
  if (-net >= winLeadMs) return "green";
  return null;
}

function settleWin(state: GameState, winLeadMs: number = WIN_LEAD_MS): GameState {
  const winner = winnerFromTimes(state.redTimeMs, state.greenTimeMs, winLeadMs);
  if (!winner) {
    return state;
  }

  if (winner === "red") {
    return {
      ...state,
      status: "finished",
      winner: "red",
      redTimeMs: state.greenTimeMs + winLeadMs,
      segmentStartedAt: null,
    };
  }

  return {
    ...state,
    status: "finished",
    winner: "green",
    greenTimeMs: state.redTimeMs + winLeadMs,
    segmentStartedAt: null,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
