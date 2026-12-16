import { authorizeDirectoryCron } from "@/lib/cronAuth";
import { indexDirectory } from "@/lib/directoryIndex";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const options = { headers: { "Cache-Control": "no-store" } };

export async function GET(request: Request) {
  const status = await authorizeDirectoryCron(request, "/api/cron/directory");
  if (status !== 200) {
    return Response.json({ error: status === 401 ? "Unauthorized." : "Directory indexing is not configured." }, { ...options, status });
  }

  try {
    return Response.json(await indexDirectory(), options);
  } catch {
    return Response.json({ error: "Could not update the directory index." }, { ...options, status: 503 });
  }
}
