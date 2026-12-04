import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/* PANSAMANTALA: diagnostic ng Firebase sa Vercel. Buburahin. */
export async function GET(request: Request) {
  if (new URL(request.url).searchParams.get("t") !== "617399789de2c37f7668997e") return new NextResponse(null, { status: 404 });
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT ?? "";
  const info: Record<string, unknown> = {
    envLength: raw.length,
    envStartsWithBrace: raw.trim().startsWith("{"),
    envFirst4: raw.trim().slice(0, 4),
  };
  try {
    const { db } = await import("@/lib/db");
    const snap = await db().collection("hero_videos").limit(1).get();
    info.ok = true;
    info.docs = snap.size;
  } catch (error) {
    const e = error as Error & { code?: unknown };
    info.ok = false;
    info.name = e?.name;
    info.code = e?.code;
    info.message = String(e?.message ?? error).replace(/-----BEGIN[\s\S]*?-----END[^-]*-----/g, "[key]").slice(0, 600);
    info.stack = String(e?.stack ?? "").split("\n").slice(0, 6).join("\n");
  }
  return NextResponse.json(info);
}
