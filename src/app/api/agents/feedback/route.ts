import { NextResponse } from "next/server";
import { readAgentFeedback } from "@/lib/agentReputationServer";
import { parseDirectoryAgentId } from "@/lib/directoryServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const id = parseDirectoryAgentId(new URL(request.url).searchParams.get("id") ?? "");
  if (id === null) return NextResponse.json({ error: "Invalid agent ID." }, { status: 400 });

  try {
    return NextResponse.json(await readAgentFeedback(id));
  } catch {
    return NextResponse.json({ error: "Could not load feedback. Try again shortly." }, { status: 503 });
  }
}
