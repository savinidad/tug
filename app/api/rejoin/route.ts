import { NextResponse } from "next/server";
import { rejoinRoom } from "../../../src/server/store";
import type { PlayerSlot } from "../../../src/shared/protocol";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { code?: unknown; player?: unknown; token?: unknown };
    if (
      typeof body.code !== "string" ||
      (body.player !== 1 && body.player !== 2) ||
      typeof body.token !== "string"
    ) {
      return NextResponse.json({ error: "Could not rejoin that game." }, { status: 400 });
    }
    const rejoined = await rejoinRoom(body.code, body.player as PlayerSlot, body.token);
    return NextResponse.json(rejoined);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not rejoin that game.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
