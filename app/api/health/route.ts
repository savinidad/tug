import { NextResponse } from "next/server";
import { sql } from "../../../src/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await sql("select 1 as ok");
    return NextResponse.json({ ok: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Game server unavailable.";
    return NextResponse.json({ ok: false, error: message }, { status: 503 });
  }
}
