import { describe, expect, it } from "vitest";
import {
  applyElapsed,
  barShares,
  createIdleState,
  flipColor,
  leftShareForPlayer,
  pauseRound,
  resetForRematch,
  resumeRound,
  startRound,
  timeDifferenceMs,
  winnerFromTimes,
} from "../src/game/state";
import { WIN_LEAD_MS } from "../src/shared/constants";

describe("time-difference calculation", () => {
  it("starts at a zero net lead", () => {
    const state = startRound();
    expect(timeDifferenceMs(state.redTimeMs, state.greenTimeMs)).toBe(0);
    expect(barShares(0, 0)).toEqual({ redShare: 0.5, greenShare: 0.5, netMs: 0 });
  });

  it("uses a 2 second lead to fill the bar", () => {
    expect(WIN_LEAD_MS).toBe(2_000);
  });

  it("maps a positive red lead onto a larger red share", () => {
    const shares = barShares(1_500, 500);
    expect(shares.netMs).toBe(1_000);
    expect(shares.redShare).toBeCloseTo(0.75);
    expect(shares.greenShare).toBeCloseTo(0.25);
  });

  it("clamps the bar at a full win lead", () => {
    expect(barShares(WIN_LEAD_MS, 0).redShare).toBe(1);
    expect(barShares(0, WIN_LEAD_MS).greenShare).toBe(1);
  });

  it("puts each player's own color on the left", () => {
    expect(leftShareForPlayer(1, 1_600, 400)).toBeCloseTo(0.8);
    expect(leftShareForPlayer(2, 1_600, 400)).toBeCloseTo(0.2);
  });
});

describe("color flipping", () => {
  it("does not accumulate time while the screen is black", () => {
    const started = startRound();
    const later = applyElapsed(started, 4_000);
    expect(later.activeColor).toBe("black");
    expect(later.redTimeMs).toBe(0);
    expect(later.greenTimeMs).toBe(0);
  });

  it("starts the tapped player's clock on the first flip", () => {
    const flipped = flipColor(startRound(), "red", 1_000);
    expect(flipped.activeColor).toBe("red");
    expect(flipped.segmentStartedAt).toBe(1_000);

    const after = applyElapsed(flipped, 1_400);
    expect(after.redTimeMs).toBe(400);
    expect(after.greenTimeMs).toBe(0);
    expect(timeDifferenceMs(after.redTimeMs, after.greenTimeMs)).toBe(400);
  });

  it("banks the previous color before switching", () => {
    let state = flipColor(startRound(), "red", 0);
    state = flipColor(state, "green", 1_200);
    expect(state.redTimeMs).toBe(1_200);
    expect(state.activeColor).toBe("green");

    state = applyElapsed(state, 1_700);
    expect(state.greenTimeMs).toBe(500);
    expect(timeDifferenceMs(state.redTimeMs, state.greenTimeMs)).toBe(700);
  });

  it("ignores a tap that keeps the same color", () => {
    const red = flipColor(startRound(), "red", 100);
    const again = flipColor(red, "red", 250);
    expect(again.activeColor).toBe("red");
    expect(again.redTimeMs).toBe(150);
    expect(applyElapsed(again, 400).redTimeMs).toBe(300);
  });
});

describe("win condition", () => {
  it("declares red the winner at the named lead threshold", () => {
    expect(winnerFromTimes(WIN_LEAD_MS, 0)).toBe("red");
    expect(winnerFromTimes(WIN_LEAD_MS - 1, 0)).toBeNull();
  });

  it("declares green the winner at the named lead threshold", () => {
    expect(winnerFromTimes(1_000, 1_000 + WIN_LEAD_MS)).toBe("green");
  });

  it("finishes the round when elapsed time reaches the lead", () => {
    const red = flipColor(startRound(), "red", 0);
    const finished = applyElapsed(red, WIN_LEAD_MS);
    expect(finished.status).toBe("finished");
    expect(finished.winner).toBe("red");
    expect(finished.redTimeMs).toBe(WIN_LEAD_MS);
    expect(finished.segmentStartedAt).toBeNull();
    expect(barShares(finished.redTimeMs, finished.greenTimeMs).redShare).toBe(1);
  });

  it("does not accept taps after the round is finished", () => {
    const finished = applyElapsed(flipColor(startRound(), "green", 0), WIN_LEAD_MS);
    const tapped = flipColor(finished, "red", WIN_LEAD_MS + 50);
    expect(tapped.status).toBe("finished");
    expect(tapped.winner).toBe("green");
    expect(tapped.activeColor).toBe("green");
  });
});

describe("reset and rematch", () => {
  it("returns to black and a 50/50 bar", () => {
    const finished = applyElapsed(flipColor(startRound(), "red", 0), WIN_LEAD_MS);
    expect(finished.status).toBe("finished");

    const rematch = resetForRematch();
    expect(rematch).toEqual(startRound());
    expect(rematch.activeColor).toBe("black");
    expect(rematch.redTimeMs).toBe(0);
    expect(rematch.greenTimeMs).toBe(0);
    expect(rematch.winner).toBeNull();
    expect(barShares(rematch.redTimeMs, rematch.greenTimeMs).redShare).toBe(0.5);
  });

  it("pauses without losing banked time and resumes cleanly", () => {
    const playing = applyElapsed(flipColor(startRound(), "red", 0), 800);
    const paused = pauseRound(playing, 800);
    expect(paused.status).toBe("paused");
    expect(paused.redTimeMs).toBe(800);

    const stillPaused = applyElapsed(paused, 5_000);
    expect(stillPaused.redTimeMs).toBe(800);

    const resumed = resumeRound(paused, 5_000);
    const later = applyElapsed(resumed, 5_250);
    expect(later.status).toBe("playing");
    expect(later.redTimeMs).toBe(1_050);
  });

  it("keeps an idle room from looking like a live round", () => {
    expect(createIdleState().status).toBe("idle");
  });
});
