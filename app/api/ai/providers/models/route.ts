import { z } from "zod";
import { authenticateVaultRequest, listModelsForCredential } from "@/lib/ai/provider-vault";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const Input = z.object({ credentialId: z.string().uuid() });

export async function POST(request: Request) {
  try {
    const auth = await authenticateVaultRequest(request);
    if ("error" in auth) return Response.json({ error: auth.error }, { status: auth.status });
    const parsed = Input.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: "A credential ID is required." }, { status: 400 });
    const models = await listModelsForCredential(auth.user.id, parsed.data.credentialId);
    return Response.json({ models });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Model discovery failed." }, { status: 502 });
  }
}
