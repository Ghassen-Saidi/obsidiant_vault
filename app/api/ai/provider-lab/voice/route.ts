import { z } from "zod";
import { authenticateVaultRequest } from "@/lib/ai/provider-vault";
import { transcribeAudio } from "@/lib/ai/providers";
import { ingestMemoryText, embedMemoryChunks } from "@/lib/ai/memory";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Input = z.object({
  audioBase64: z.string().min(16).max(7_000_000),
  filename: z.string().max(200).default("recording.webm"),
  mimeType: z.string().max(150).default("audio/webm"),
  language: z.string().max(40).optional(),
  title: z.string().max(240).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await authenticateVaultRequest(request);
    if ("error" in auth) return Response.json({ error: auth.error }, { status: auth.status });
    const parsed = Input.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid audio submission." }, { status: 400 });
    const { audioBase64, filename, mimeType, language, title } = parsed.data;
    const transcript = await transcribeAudio(audioBase64, filename, mimeType, language, auth.user.id);
    if (!transcript.text?.trim()) return Response.json({ error: "The speech route returned an empty transcript." }, { status: 422 });
    const memory = await ingestMemoryText(auth.db, auth.user.id, {
      title: title?.trim() || ("Voice note - " + new Date().toLocaleString("en-GB", { timeZone: "UTC" })),
      content: transcript.text.trim(),
      memoryType: "episodic",
      sourceType: "conversation",
      tags: ["provider-lab", "voice-capture"],
      forceReview: true,
    });
    let embedding: unknown = { embedded: 0, reason: "Embedding was not attempted." };
    try { embedding = await embedMemoryChunks(auth.db, auth.user.id, memory.id); }
    catch (error) { embedding = { embedded: 0, error: error instanceof Error ? error.message : "Embedding failed." }; }
    return Response.json({
      success: true,
      transcript: transcript.text,
      speech: { provider: "provider" in transcript ? transcript.provider : "configured-route", model: transcript.model ?? null, language: transcript.language ?? language ?? null },
      memory,
      embedding,
      review: "Saved as a draft for your review. Voice submissions are never auto-approved by this testing page.",
    }, { status: 201 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Voice ingestion failed." }, { status: 502 });
  }
}
