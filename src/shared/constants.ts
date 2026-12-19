/** Net lead, in milliseconds, that fills the bar and wins the round. */
export const WIN_LEAD_MS = 10_000;

/** How often the server broadcasts live time while a color is active. */
export const STATE_TICK_MS = 50;

/** Unambiguous room-code alphabet (no 0/O or 1/I). */
export const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const ROOM_CODE_LENGTH = 4;

export const PLAYER_COLORS = {
  1: "red",
  2: "green",
} as const;
