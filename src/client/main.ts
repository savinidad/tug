import {
  barShares,
  leftShareForPlayer,
  snapshotTimes,
  type GameState,
  type PlayerColor,
} from "../game/state.js";
import { WIN_LEAD_MS } from "../shared/constants.js";
import type { GameSnapshot, PlayerSlot, ServerMessage } from "../shared/protocol.js";

interface Session {
  code: string;
  player: PlayerSlot;
  token: string;
  color: PlayerColor;
}

interface LiveState {
  snapshot: GameSnapshot;
  receivedAt: number;
}

const lobbyEl = document.querySelector<HTMLElement>("#lobby")!;
const waitingEl = document.querySelector<HTMLElement>("#waiting")!;
const gameEl = document.querySelector<HTMLElement>("#game")!;
const playfieldEl = document.querySelector<HTMLElement>("#playfield")!;
const barEl = document.querySelector<HTMLElement>("#bar")!;
const barLeftEl = document.querySelector<HTMLElement>("#bar-left")!;
const barRightEl = document.querySelector<HTMLElement>("#bar-right")!;
const statusEl = document.querySelector<HTMLElement>("#status")!;
const waitingCodeEl = document.querySelector<HTMLElement>("#waiting-code")!;
const shareUrlEl = document.querySelector<HTMLInputElement>("#share-url")!;
const copyBtn = document.querySelector<HTMLButtonElement>("#copy-link")!;
const overlayEl = document.querySelector<HTMLElement>("#overlay")!;
const overlayTitleEl = document.querySelector<HTMLElement>("#overlay-title")!;
const overlayBodyEl = document.querySelector<HTMLElement>("#overlay-body")!;
const rematchBtn = document.querySelector<HTMLButtonElement>("#rematch")!;
const lobbyErrorEl = document.querySelector<HTMLElement>("#lobby-error")!;
const joinCodeEl = document.querySelector<HTMLInputElement>("#join-code")!;
const createBtn = document.querySelector<HTMLButtonElement>("#create-game")!;
const joinForm = document.querySelector<HTMLFormElement>("#join-form")!;
const backLobbyBtn = document.querySelector<HTMLButtonElement>("#back-lobby")!;

let socket: WebSocket | null = null;
let session: Session | null = loadSession();
let live: LiveState | null = null;
let connected = { 1: false, 2: false };
let rafId = 0;
let pendingJoinCode: string | null = readRoomFromUrl();
let pendingCreate = false;
let pendingJoin: string | null = null;
let reconnectTimer = 0;

function gameSocketUrl(): string {
  // Same host the browser loaded, including HTTPS pages served through a reverse proxy.
  const protocol = location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${location.host}/ws`;
}

function connect(): void {
  const next = new WebSocket(gameSocketUrl());
  socket = next;

  next.addEventListener("open", () => {
    if (socket !== next) return;
    if (session && (!pendingJoinCode || session.code === pendingJoinCode)) {
      send({ type: "rejoin", code: session.code, player: session.player, token: session.token });
      return;
    }
    if (pendingJoinCode) {
      send({ type: "join", code: pendingJoinCode });
      return;
    }
    if (pendingCreate) {
      pendingCreate = false;
      send({ type: "create" });
      return;
    }
    if (pendingJoin) {
      const code = pendingJoin;
      pendingJoin = null;
      send({ type: "join", code });
    }
  });

  next.addEventListener("message", (event) => {
    if (socket !== next) return;
    const message = JSON.parse(String(event.data)) as ServerMessage;
    onServerMessage(message);
  });

  next.addEventListener("close", () => {
    if (socket !== next) return;
    statusEl.textContent = "Reconnecting…";
    window.clearTimeout(reconnectTimer);
    reconnectTimer = window.setTimeout(connect, 600);
  });
}

function onServerMessage(message: ServerMessage): void {
  switch (message.type) {
    case "welcome":
      session = {
        code: message.code,
        player: message.player,
        token: message.token,
        color: message.color,
      };
      saveSession(session);
      pendingJoinCode = null;
      applyPlayerTheme();
      history.replaceState(null, "", `/?room=${message.code}`);
      return;
    case "lobby":
      connected = message.connected;
      live = null;
      showWaiting(message.code || session?.code || "");
      return;
    case "state":
      connected = message.connected;
      live = { snapshot: message.state, receivedAt: performance.now() };
      renderFromState(message.state);
      return;
    case "opponent_left":
      if (live) {
        live.snapshot = { ...live.snapshot, status: live.snapshot.status === "finished" ? "finished" : "paused" };
      }
      showDisconnectOverlay();
      return;
    case "opponent_rejoined":
      hideOverlay();
      return;
    case "error":
      if (!session) {
        lobbyErrorEl.textContent = message.message;
        showLobby();
      } else {
        clearSession();
        session = null;
        lobbyErrorEl.textContent = message.message;
        showLobby();
      }
      return;
  }
}

function renderFromState(state: GameSnapshot): void {
  if (state.status === "waiting") {
    showWaiting(session?.code ?? "");
    return;
  }

  showGame();
  playfieldEl.dataset.color = state.activeColor;
  updateStatus(state);

  if (state.status === "finished" && state.winner) {
    showWinOverlay(state.winner);
  } else if (state.status === "paused" || !connected[1] || !connected[2]) {
    showDisconnectOverlay();
  } else {
    hideOverlay();
  }

  paintBar(interpolatedTimes());
}

function updateStatus(state: GameSnapshot): void {
  if (!session) return;
  const you = session.color === "red" ? "Red" : "Green";
  if (state.status === "playing" && state.activeColor === "black") {
    statusEl.textContent = `Room ${session.code} · You are ${you} · Tap to start`;
  } else if (state.status === "playing") {
    statusEl.textContent = `Room ${session.code} · You are ${you}`;
  } else if (state.status === "paused") {
    statusEl.textContent = `Room ${session.code} · Opponent disconnected`;
  } else if (state.status === "finished") {
    statusEl.textContent = `Room ${session.code}`;
  }
}

function interpolatedTimes(): { redTimeMs: number; greenTimeMs: number } {
  if (!live) return { redTimeMs: 0, greenTimeMs: 0 };
  const { snapshot, receivedAt } = live;
  if (snapshot.status !== "playing" || snapshot.activeColor === "black") {
    return { redTimeMs: snapshot.redTimeMs, greenTimeMs: snapshot.greenTimeMs };
  }

  const elapsed = Math.max(0, performance.now() - receivedAt);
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

function paintBar(times: { redTimeMs: number; greenTimeMs: number }): void {
  if (!session) return;
  const left = leftShareForPlayer(session.player, times.redTimeMs, times.greenTimeMs, WIN_LEAD_MS);
  barLeftEl.style.width = `${left * 100}%`;
  barRightEl.style.width = `${(1 - left) * 100}%`;
}

function tick(): void {
  if (live && gameEl.hidden === false) {
    paintBar(interpolatedTimes());
  }
  rafId = requestAnimationFrame(tick);
}

function showLobby(): void {
  lobbyEl.hidden = false;
  waitingEl.hidden = true;
  gameEl.hidden = true;
  hideOverlay();
}

function showWaiting(code: string): void {
  lobbyEl.hidden = true;
  waitingEl.hidden = false;
  gameEl.hidden = true;
  hideOverlay();
  waitingCodeEl.textContent = code;
  shareUrlEl.value = `${location.origin}/?room=${code}`;
}

function showGame(): void {
  lobbyEl.hidden = true;
  waitingEl.hidden = true;
  gameEl.hidden = false;
}

function showWinOverlay(winner: PlayerColor): void {
  overlayEl.hidden = false;
  overlayEl.dataset.kind = "win";
  const youWon = session?.color === winner;
  overlayTitleEl.textContent = youWon ? "You win" : "You lose";
  overlayBodyEl.textContent = winner === "red" ? "Red filled the bar." : "Green filled the bar.";
  rematchBtn.hidden = false;
  backLobbyBtn.hidden = true;
}

function showDisconnectOverlay(): void {
  overlayEl.hidden = false;
  overlayEl.dataset.kind = "disconnect";
  overlayTitleEl.textContent = "Opponent disconnected";
  overlayBodyEl.textContent = "The round is paused. They can reopen the same link to continue.";
  rematchBtn.hidden = true;
  backLobbyBtn.hidden = false;
}

function hideOverlay(): void {
  overlayEl.hidden = true;
}

function applyPlayerTheme(): void {
  if (!session) return;
  barEl.dataset.player = String(session.player);
  if (session.player === 1) {
    barLeftEl.dataset.color = "red";
    barRightEl.dataset.color = "green";
  } else {
    barLeftEl.dataset.color = "green";
    barRightEl.dataset.color = "red";
  }
}

function send(message: object): void {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

function saveSession(value: Session): void {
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

function clearSession(): void {
  sessionStorage.removeItem("tug-session");
}

function readRoomFromUrl(): string | null {
  const code = new URLSearchParams(location.search).get("room");
  return code ? code.trim().toUpperCase() : null;
}

createBtn.addEventListener("click", () => {
  lobbyErrorEl.textContent = "";
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    pendingCreate = true;
    return;
  }
  send({ type: "create" });
});

joinForm.addEventListener("submit", (event) => {
  event.preventDefault();
  lobbyErrorEl.textContent = "";
  const code = joinCodeEl.value.trim().toUpperCase();
  if (!code) {
    lobbyErrorEl.textContent = "Enter a room code.";
    return;
  }
  if (!socket || socket.readyState !== WebSocket.OPEN) {
    pendingJoin = code;
    return;
  }
  send({ type: "join", code });
});

copyBtn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(shareUrlEl.value);
    copyBtn.textContent = "Copied";
    window.setTimeout(() => {
      copyBtn.textContent = "Copy link";
    }, 1200);
  } catch {
    shareUrlEl.select();
  }
});

playfieldEl.addEventListener("pointerdown", (event) => {
  event.preventDefault();
  if (!live || live.snapshot.status !== "playing") return;
  send({ type: "tap" });
});

rematchBtn.addEventListener("click", () => {
  send({ type: "rematch" });
});

backLobbyBtn.addEventListener("click", () => {
  send({ type: "leave" });
  clearSession();
  session = null;
  live = null;
  history.replaceState(null, "", "/");
  showLobby();
});

document.addEventListener("gesturestart", (event) => event.preventDefault());

applyPlayerTheme();
showLobby();
connect();
rafId = requestAnimationFrame(tick);
void rafId;
