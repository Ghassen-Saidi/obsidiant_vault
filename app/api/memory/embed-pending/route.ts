import { z } from "zod";
import { authenticateVaultRequest } from "@/lib/ai/provider-vault";
import { embedMemoryChunks } from "@/lib/ai/memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Input = z.object({
  memoryId: z.string().uuid(),
  batchSize: z.number().int().min(1).max(12).default(12),
});

export async function POST(request: Request) {
  try {
    const auth = await authenticateVaultRequest(request);
    if ("error" in auth) return Response.json({ error: auth.error }, { status: auth.status });
    const parsed = Input.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid embedding request." }, { status: 400 });

    const outcome = await embedMemoryChunks(auth.db, auth.user.id, parsed.data.memoryId, parsed.data.batchSize);
    return Response.json({ success: true, memoryId: parsed.data.memoryId, ...outcome });
  } catch (error) {
    return Response.json({ success: false, error: error instanceof Error ? error.message : "Could not embed this memory." }, { status: 502 });
  }
}
