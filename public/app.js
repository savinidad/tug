(() => {
  // src/shared/constants.ts
  var WIN_LEAD_MS = 1e4;

  // src/game/state.ts
  function timeDifferenceMs(redTimeMs, greenTimeMs) {
    return redTimeMs - greenTimeMs;
  }
  function barShares(redTimeMs, greenTimeMs, winLeadMs = WIN_LEAD_MS) {
    const netMs = timeDifferenceMs(redTimeMs, greenTimeMs);
    const t = winLeadMs <= 0 ? 0 : clamp(netMs / winLeadMs, -1, 1);
    const redShare = 0.5 + t * 0.5;
    return { redShare, greenShare: 1 - redShare, netMs };
  }
  function leftShareForPlayer(player, redTimeMs, greenTimeMs, winLeadMs = WIN_LEAD_MS) {
    const { redShare, greenShare } = barShares(redTimeMs, greenTimeMs, winLeadMs);
    return player === 1 ? redShare : greenShare;
  }
  function snapshotTimes(state, now) {
    if (state.status !== "playing" || state.segmentStartedAt == null || state.activeColor === "black") {
      return { redTimeMs: state.redTimeMs, greenTimeMs: state.greenTimeMs };
    }
    const elapsed = Math.max(0, now - state.segmentStartedAt);
    if (state.activeColor === "red") {
      return { redTimeMs: state.redTimeMs + elapsed, greenTimeMs: state.greenTimeMs };
    }
    return { redTimeMs: state.redTimeMs, greenTimeMs: state.greenTimeMs + elapsed };
  }
  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  // src/client/main.ts
  var lobbyEl = document.querySelector("#lobby");
  var waitingEl = document.querySelector("#waiting");
  var gameEl = document.querySelector("#game");
  var playfieldEl = document.querySelector("#playfield");
  var barEl = document.querySelector("#bar");
  var barLeftEl = document.querySelector("#bar-left");
  var barRightEl = document.querySelector("#bar-right");
  var statusEl = document.querySelector("#status");
  var waitingCodeEl = document.querySelector("#waiting-code");
  var shareUrlEl = document.querySelector("#share-url");
  var copyBtn = document.querySelector("#copy-link");
  var overlayEl = document.querySelector("#overlay");
  var overlayTitleEl = document.querySelector("#overlay-title");
  var overlayBodyEl = document.querySelector("#overlay-body");
  var rematchBtn = document.querySelector("#rematch");
  var lobbyErrorEl = document.querySelector("#lobby-error");
  var joinCodeEl = document.querySelector("#join-code");
  var createBtn = document.querySelector("#create-game");
  var joinForm = document.querySelector("#join-form");
  var backLobbyBtn = document.querySelector("#back-lobby");
  var socket = null;
  var session = loadSession();
  var live = null;
  var connected = { 1: false, 2: false };
  var rafId = 0;
  var pendingJoinCode = readRoomFromUrl();
  var pendingCreate = false;
  var pendingJoin = null;
  var reconnectTimer = 0;
  function gameSocketUrl() {
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${location.host}/ws`;
  }
  function connect() {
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
      const message = JSON.parse(String(event.data));
      onServerMessage(message);
    });
    next.addEventListener("close", () => {
      if (socket !== next) return;
      statusEl.textContent = "Reconnecting\u2026";
      window.clearTimeout(reconnectTimer);
      reconnectTimer = window.setTimeout(connect, 600);
    });
  }
  function onServerMessage(message) {
    switch (message.type) {
      case "welcome":
        session = {
          code: message.code,
          player: message.player,
          token: message.token,
          color: message.color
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
  function renderFromState(state) {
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
  function updateStatus(state) {
    if (!session) return;
    const you = session.color === "red" ? "Red" : "Green";
    if (state.status === "playing" && state.activeColor === "black") {
      statusEl.textContent = `Room ${session.code} \xB7 You are ${you} \xB7 Tap to start`;
    } else if (state.status === "playing") {
      statusEl.textContent = `Room ${session.code} \xB7 You are ${you}`;
    } else if (state.status === "paused") {
      statusEl.textContent = `Room ${session.code} \xB7 Opponent disconnected`;
    } else if (state.status === "finished") {
      statusEl.textContent = `Room ${session.code}`;
    }
  }
  function interpolatedTimes() {
    if (!live) return { redTimeMs: 0, greenTimeMs: 0 };
    const { snapshot, receivedAt } = live;
    if (snapshot.status !== "playing" || snapshot.activeColor === "black") {
      return { redTimeMs: snapshot.redTimeMs, greenTimeMs: snapshot.greenTimeMs };
    }
    const elapsed = Math.max(0, performance.now() - receivedAt);
    const fake = {
      status: "playing",
      activeColor: snapshot.activeColor,
      redTimeMs: snapshot.redTimeMs,
      greenTimeMs: snapshot.greenTimeMs,
      segmentStartedAt: 0,
      winner: snapshot.winner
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
  function paintBar(times) {
    if (!session) return;
    const left = leftShareForPlayer(session.player, times.redTimeMs, times.greenTimeMs, WIN_LEAD_MS);
    barLeftEl.style.width = `${left * 100}%`;
    barRightEl.style.width = `${(1 - left) * 100}%`;
  }
  function tick() {
    if (live && gameEl.hidden === false) {
      paintBar(interpolatedTimes());
    }
    rafId = requestAnimationFrame(tick);
  }
  function showLobby() {
    lobbyEl.hidden = false;
    waitingEl.hidden = true;
    gameEl.hidden = true;
    hideOverlay();
  }
  function showWaiting(code) {
    lobbyEl.hidden = true;
    waitingEl.hidden = false;
    gameEl.hidden = true;
    hideOverlay();
    waitingCodeEl.textContent = code;
    shareUrlEl.value = `${location.origin}/?room=${code}`;
  }
  function showGame() {
    lobbyEl.hidden = true;
    waitingEl.hidden = true;
    gameEl.hidden = false;
  }
  function showWinOverlay(winner) {
    overlayEl.hidden = false;
    overlayEl.dataset.kind = "win";
    const youWon = session?.color === winner;
    overlayTitleEl.textContent = youWon ? "You win" : "You lose";
    overlayBodyEl.textContent = winner === "red" ? "Red filled the bar." : "Green filled the bar.";
    rematchBtn.hidden = false;
    backLobbyBtn.hidden = true;
  }
  function showDisconnectOverlay() {
    overlayEl.hidden = false;
    overlayEl.dataset.kind = "disconnect";
    overlayTitleEl.textContent = "Opponent disconnected";
    overlayBodyEl.textContent = "The round is paused. They can reopen the same link to continue.";
    rematchBtn.hidden = true;
    backLobbyBtn.hidden = false;
  }
  function hideOverlay() {
    overlayEl.hidden = true;
  }
  function applyPlayerTheme() {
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
  function send(message) {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }
  function saveSession(value) {
    sessionStorage.setItem("tug-session", JSON.stringify(value));
  }
  function loadSession() {
    try {
      const raw = sessionStorage.getItem("tug-session");
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
  function clearSession() {
    sessionStorage.removeItem("tug-session");
  }
  function readRoomFromUrl() {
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
})();
//# sourceMappingURL=app.js.map
