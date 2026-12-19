import { NextResponse } from "next/server";
import { joinRoom } from "../../../src/server/store";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { code?: unknown };
    if (typeof body.code !== "string" || body.code.trim() === "") {
      return NextResponse.json({ error: "Enter a room code." }, { status: 400 });
    }
    const joined = await joinRoom(body.code);
    return NextResponse.json(joined);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not join that game.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
