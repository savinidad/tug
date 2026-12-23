/** Net lead, in milliseconds, that fills the bar and wins the round. */
export const WIN_LEAD_MS = 2_000;

/** How often each client polls authoritative room state. */
export const POLL_INTERVAL_MS = 50;

/** Unambiguous room-code alphabet (no 0/O or 1/I). */
export const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const ROOM_CODE_LENGTH = 4;

export const PLAYER_COLORS = {
  1: "red",
  2: "green",
} as const;
