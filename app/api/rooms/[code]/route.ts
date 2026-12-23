import { NextResponse } from "next/server";
import { actOnRoom, readRoom } from "../../../../src/server/store";
import type { PlayerSlot } from "../../../../src/shared/protocol";

export const dynamic = "force-dynamic";

function parseSeat(url: URL): { player: PlayerSlot; token: string } | null {
  const player = Number(url.searchParams.get("player"));
  const token = url.searchParams.get("token") ?? "";
  if ((player !== 1 && player !== 2) || token === "") return null;
  return { player, token };
}

export async function GET(request: Request, context: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await context.params;
    const seat = parseSeat(new URL(request.url));
    if (!seat) return NextResponse.json({ error: "Missing player session." }, { status: 400 });
    const view = await readRoom(code, seat.player, seat.token);
    return NextResponse.json(view);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not load that game.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function POST(request: Request, context: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await context.params;
    const body = (await request.json()) as { player?: unknown; token?: unknown; action?: unknown };
    if (
      (body.player !== 1 && body.player !== 2) ||
      typeof body.token !== "string" ||
      (body.action !== "tap" && body.action !== "rematch" && body.action !== "leave")
    ) {
      return NextResponse.json({ error: "Invalid game action." }, { status: 400 });
    }
    const result = await actOnRoom(code, body.player, body.token, body.action);
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not update that game.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
