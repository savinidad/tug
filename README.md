# Tug

Two-player real-time tug-of-war. Player 1 is **Red**, Player 2 is **Green**. Tap the main screen to claim your color; the bottom bar fills toward whoever has spent more time on their color.

A round is won when one player builds a net lead of `WIN_LEAD_MS` (2 seconds). That constant lives in `src/shared/constants.ts`. Clients poll room state every `POLL_INTERVAL_MS` (50 ms) so the faster bar stays in sync.

## Requirements

- Node.js 20 or newer

## Install

```bash
npm install
```

## Run locally

```bash
npm run build
npm start
```

Then open [http://localhost:3000](http://localhost:3000).

For development:

```bash
npm run dev
```

The published app talks to HTTP APIs (`/api/rooms`, `/api/join`, and room polling) so Create Game, Join Game, and taps work on hosts that serve the frontend without a raw WebSocket upgrade. Local development uses the same APIs. Room state is stored in Postgres when `DATABASE_URL` is set, and in a local database otherwise.

### How to play

1. Player 1 clicks **Create Game** and shares the room code or link.
2. Player 2 opens the link (auto-joins) or enters the code with **Join Game**.
3. The round starts on a black screen with a 50/50 bar. Each player sees their own color on the left.
4. Tap or click the main area to flip the screen to your color. Time only counts while a color is showing.
5. When the bar fills, use **Rematch** to reset both players to black and 50/50.

If the game server cannot be reached, the lobby shows a connecting or error message instead of leaving the buttons silent.

## Test

```bash
npm test
```

Unit tests cover time-difference math, color flips, the win condition, rematch/reset, and the hosted room store.
