import { NextResponse } from "next/server";
import { createRoom } from "../../../src/server/store";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const created = await createRoom();
    return NextResponse.json(created);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not create a game.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
