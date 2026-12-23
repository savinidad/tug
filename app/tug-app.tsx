"use client";

import { useEffect, useRef, useState } from "react";
import {
  barShares,
  leftShareForPlayer,
  snapshotTimes,
  type GameState,
  type PlayerColor,
} from "../src/game/state";
import { POLL_INTERVAL_MS, WIN_LEAD_MS } from "../src/shared/constants";
import type { GameSnapshot, PlayerSlot } from "../src/shared/protocol";
import type { RoomView, SeatGrant } from "../src/server/store";

interface Session {
  code: string;
  player: PlayerSlot;
  token: string;
  color: PlayerColor;
}

type Screen = "lobby" | "waiting" | "game";

export function TugApp() {
  const [screen, setScreen] = useState<Screen>("lobby");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusLine, setStatusLine] = useState("Connecting to the game server…");
  const [error, setError] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [view, setView] = useState<RoomView | null>(null);
  const [shareUrl, setShareUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const leftBar = useRef<HTMLDivElement>(null);
  const rightBar = useRef<HTMLDivElement>(null);
  const viewRef = useRef<RoomView | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const receivedAt = useRef(0);

  viewRef.current = view;
  sessionRef.current = session;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const health = await fetchJson<{ ok: boolean; error?: string }>("/api/health");
        if (!health.ok) throw new Error(health.error || "Game server unavailable.");
        if (cancelled) return;
        setReady(true);
        setStatusLine("");

        const saved = loadSession();
        const roomFromUrl = readRoomFromUrl();
        if (saved && (!roomFromUrl || saved.code === roomFromUrl)) {
          await enterSeat(await postJson<SeatGrant>("/api/rejoin", saved));
          return;
        }
        if (roomFromUrl) {
          await enterSeat(await postJson<SeatGrant>("/api/join", { code: roomFromUrl }));
        }
      } catch (err) {
        if (cancelled) return;
        setReady(false);
        setStatusLine("");
        setError(messageOf(err, "Could not reach the game server. Check your connection and reload."));
      }
    })();
    return () => {
      cancelled = true;
    };
    // Boot once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!session) return;
    let stopped = false;
    let timer = 0;

    const poll = async () => {
      try {
        const next = await fetchJson<RoomView>(
          `/api/rooms/${session.code}?player=${session.player}&token=${encodeURIComponent(session.token)}`,
        );
        if (stopped) return;
        applyView(next);
        setError("");
      } catch (err) {
        if (stopped) return;
        setError(messageOf(err, "Lost connection to the game. Retrying…"));
      } finally {
        if (!stopped) timer = window.setTimeout(poll, POLL_INTERVAL_MS);
      }
    };

    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [session]);

  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const current = viewRef.current;
      const seat = sessionRef.current;
      if (current && seat && leftBar.current && rightBar.current) {
        const times = interpolatedTimes(current.state, receivedAt.current);
        const left = leftShareForPlayer(seat.player, times.redTimeMs, times.greenTimeMs, WIN_LEAD_MS);
        leftBar.current.style.width = `${left * 100}%`;
        rightBar.current.style.width = `${(1 - left) * 100}%`;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  async function enterSeat(grant: SeatGrant) {
    const next = {
      code: grant.code,
      player: grant.player,
      token: grant.token,
      color: grant.color,
    };
    saveSession(next);
    setSession(next);
    history.replaceState(null, "", `/?room=${grant.code}`);
    setShareUrl(`${location.origin}/?room=${grant.code}`);
  }

  function applyView(next: RoomView) {
    receivedAt.current = performance.now();
    setView(next);
    if (next.state.status === "waiting") setScreen("waiting");
    else setScreen("game");
  }

  async function createGame() {
    if (!ready || busy) {
      if (!ready) setError("Still connecting to the game server. Try again in a moment.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await enterSeat(await postJson<SeatGrant>("/api/rooms", {}));
    } catch (err) {
      setError(messageOf(err, "Could not create a game."));
    } finally {
      setBusy(false);
    }
  }

  async function joinGame(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || busy) {
      if (!ready) setError("Still connecting to the game server. Try again in a moment.");
      return;
    }
    const code = joinCode.trim().toUpperCase();
    if (!code) {
      setError("Enter a room code.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await enterSeat(await postJson<SeatGrant>("/api/join", { code }));
    } catch (err) {
      setError(messageOf(err, "Could not join that game."));
    } finally {
      setBusy(false);
    }
  }

  async function sendAction(action: "tap" | "rematch" | "leave") {
    const seat = sessionRef.current;
    if (!seat) return;
    try {
      const result = await postJson<RoomView | { left: true }>(`/api/rooms/${seat.code}`, {
        player: seat.player,
        token: seat.token,
        action,
      });
      if ("left" in result) {
        clearSession();
        setSession(null);
        setView(null);
        setScreen("lobby");
        history.replaceState(null, "", "/");
        return;
      }
      applyView(result);
    } catch (err) {
      setError(messageOf(err, "Could not send that move."));
    }
  }

  const state = view?.state;
  const opponentMissing = Boolean(view && (!view.connected[1] || !view.connected[2]));
  const you = session?.color === "red" ? "Red" : "Green";
  const leftColor = session?.player === 2 ? "green" : "red";
  const rightColor = session?.player === 2 ? "red" : "green";

  return (
    <>
      {screen === "lobby" && (
        <main className="screen lobby">
          <div className="card">
            <p className="eyebrow">Two players · one screen</p>
            <h1>Tug</h1>
            <p className="lede">Tap to claim the color. Hold the lead to fill the bar.</p>
            <button className="primary" type="button" onClick={() => void createGame()} disabled={!ready || busy}>
              {busy ? "Creating…" : "Create Game"}
            </button>
            <div className="divider">
              <span>or join</span>
            </div>
            <form className="join-row" onSubmit={(event) => void joinGame(event)}>
              <input
                value={joinCode}
                onChange={(event) => setJoinCode(event.target.value)}
                maxLength={8}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder="CODE"
                aria-label="Room code"
              />
              <button type="submit" disabled={!ready || busy}>
                Join Game
              </button>
            </form>
            {statusLine ? <p className="status-line">{statusLine}</p> : null}
            {error ? (
              <p className="error" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        </main>
      )}

      {screen === "waiting" && session && (
        <section className="screen waiting">
          <div className="card">
            <p className="eyebrow">Waiting for Player 2</p>
            <h1>{session.code}</h1>
            <p className="lede">Share this link. It joins automatically as Green.</p>
            <div className="share-row">
              <input readOnly value={shareUrl} />
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(shareUrl);
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1200);
                  } catch {
                    setError("Copy failed. Select the link and copy it manually.");
                  }
                }}
              >
                {copied ? "Copied" : "Copy link"}
              </button>
            </div>
            {error ? (
              <p className="error" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        </section>
      )}

      {screen === "game" && session && state && (
        <section className="game">
          <div
            className="playfield"
            data-color={state.activeColor}
            onPointerDown={(event) => {
              event.preventDefault();
              if (state.status !== "playing") return;
              void sendAction("tap");
            }}
          >
            <p className="status">{gameStatusText(session.code, you, state, opponentMissing)}</p>
          </div>
          <div className="bar" data-player={String(session.player)} aria-hidden="true">
            <div ref={leftBar} className="bar-side" data-color={leftColor} />
            <div ref={rightBar} className="bar-side" data-color={rightColor} />
          </div>
          {(state.status === "finished" && state.winner) || state.status === "paused" || opponentMissing ? (
            <div className="overlay">
              <div className="overlay-card">
                {state.status === "finished" && state.winner ? (
                  <>
                    <h2>{session.color === state.winner ? "You win" : "You lose"}</h2>
                    <p>{state.winner === "red" ? "Red filled the bar." : "Green filled the bar."}</p>
                    <button className="primary" type="button" onClick={() => void sendAction("rematch")}>
                      Rematch
                    </button>
                  </>
                ) : (
                  <>
                    <h2>Opponent disconnected</h2>
                    <p>The round is paused. They can reopen the same link to continue.</p>
                    <button type="button" onClick={() => void sendAction("leave")}>
                      Back to lobby
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : null}
          {error ? (
            <p className="error floating-error" role="alert">
              {error}
            </p>
          ) : null}
        </section>
      )}
    </>
  );
}

function gameStatusText(
  code: string,
  you: string,
  state: GameSnapshot,
  opponentMissing: boolean,
): string {
  if (state.status === "paused" || opponentMissing) return `Room ${code} · Opponent disconnected`;
  if (state.status === "playing" && state.activeColor === "black") {
    return `Room ${code} · You are ${you} · Tap to start`;
  }
  if (state.status === "playing") return `Room ${code} · You are ${you}`;
  return `Room ${code}`;
}

function interpolatedTimes(snapshot: GameSnapshot, received: number) {
  if (snapshot.status !== "playing" || snapshot.activeColor === "black") {
    return { redTimeMs: snapshot.redTimeMs, greenTimeMs: snapshot.greenTimeMs };
  }
  const elapsed = Math.max(0, performance.now() - received);
  const fake: GameState = {
    status: "playing",
    activeColor: snapshot.activeColor,
    redTimeMs: snapshot.redTimeMs,
    greenTimeMs: snapshot.greenTimeMs,
    segmentStartedAt: 0,
    winner: snapshot.winner,
  };
  const times = snapshotTimes(fake, elapsed);
  const shares = barShares(times.redTimeMs, times.greenTimeMs, WIN_LEAD_MS);
  if (shares.netMs >= WIN_LEAD_MS) {
    return { redTimeMs: times.greenTimeMs + WIN_LEAD_MS, greenTimeMs: times.greenTimeMs };
  }
  if (shares.netMs <= -WIN_LEAD_MS) {
    return { redTimeMs: times.redTimeMs, greenTimeMs: times.redTimeMs + WIN_LEAD_MS };
  }
  return times;
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store", credentials: "same-origin" });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

async function postJson<T>(url: string, body: object): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function saveSession(value: Session) {
  sessionStorage.setItem("tug-session", JSON.stringify(value));
}

function loadSession(): Session | null {
  try {
    const raw = sessionStorage.getItem("tug-session");
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

function clearSession() {
  sessionStorage.removeItem("tug-session");
}

function readRoomFromUrl(): string | null {
  const code = new URLSearchParams(location.search).get("room");
  return code ? code.trim().toUpperCase() : null;
}
