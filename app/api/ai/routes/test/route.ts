import { z } from "zod";
import { authenticateVaultRequest, getCapabilityConfig, type Capability } from "@/lib/ai/provider-vault";
import { chatCompletion, synthesizeSpeech, transcribeAudio } from "@/lib/ai/providers";
import { createEmbedding } from "@/lib/ai/embeddings";
import { classifyMemoryText } from "@/lib/ai/memory-classifier";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const capabilities = ["reasoning", "classification", "embeddings", "speech_to_text", "text_to_speech"] as const;
const Input = z.object({
  capability: z.enum(capabilities),
  audioBase64: z.string().min(16).max(4_300_000).optional(),
  filename: z.string().max(200).optional(),
  mimeType: z.string().max(150).optional(),
  language: z.string().max(40).optional(),
});

export async function POST(request: Request) {
  try {
    const auth = await authenticateVaultRequest(request);
    if ("error" in auth) return Response.json({ error: auth.error }, { status: auth.status });
    const parsed = Input.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid route test request." }, { status: 400 });
    const { capability, audioBase64, filename, mimeType, language } = parsed.data;
    const candidates = await getCapabilityConfig(auth.user.id, capability as Capability);
    if (candidates === null) return Response.json({ error: "Save this capability route before testing it." }, { status: 409 });
    if (!candidates.length) return Response.json({ error: "This route has no available credentials." }, { status: 409 });
    if (capability === "speech_to_text" && !audioBase64) {
      return Response.json({ error: "Choose a short audio sample to test speech-to-text." }, { status: 400 });
    }

    let tested: { model?: string; provider?: string; fallbackUsed?: boolean; attemptedModels?: number; details?: Record<string, unknown> };
    if (capability === "reasoning") {
      const result = await chatCompletion([{ role: "user", content: "Reply with exactly: VAULT_ROUTE_TEST_OK" }], auth.user.id);
      if (!result.text?.trim()) throw new Error("The reasoning route returned an empty response.");
      tested = { model: result.model, provider: result.provider, fallbackUsed: result.fallbackUsed, attemptedModels: result.attemptedModels };
    } else if (capability === "classification") {
      const result = await classifyMemoryText({
        title: "Provider route test",
        content: "This is a short test record for checking the configured classification model. It contains no personal or secret data.",
        requestedCategory: "knowledge",
        userId: auth.user.id,
      });
      if (result.status !== "complete" || result.provider === "deterministic-fallback") {
        throw new Error(result.reason || "The configured classification provider did not return a validated model result.");
      }
      tested = { model: result.model ?? undefined, provider: result.provider, details: { classificationStatus: result.status, confidence: result.confidence } };
    } else if (capability === "embeddings") {
      const result = await createEmbedding("Obsidian't Vault provider routing test.", undefined, auth.user.id);
      if (!Array.isArray(result.vector) || result.vector.length !== 1024) throw new Error("The embeddings route returned an invalid vector dimension.");
      tested = { model: result.model, provider: result.provider, details: { dimensions: result.vector.length } };
    } else if (capability === "text_to_speech") {
      const result = await synthesizeSpeech("This is a short Obsidian't Vault speech route test.", undefined, auth.user.id);
      if (!result.audioBase64 || result.bytes <= 0) throw new Error("The text-to-speech route returned no audio.");
      tested = { model: result.model, provider: "provider" in result ? result.provider : "legacy-config", fallbackUsed: "fallbackUsed" in result ? result.fallbackUsed : false, attemptedModels: "attemptedModels" in result ? result.attemptedModels : 1, details: { mimeType: result.mimeType, bytes: result.bytes } };
    } else {
      const result = await transcribeAudio(
        audioBase64!,
        filename || "route-test-audio",
        mimeType || "application/octet-stream",
        language,
        auth.user.id,
      );
      if (!result.text?.trim()) throw new Error("The speech-to-text route returned no transcript.");
      tested = { model: result.model, provider: "provider" in result ? result.provider : "legacy-config", fallbackUsed: "fallbackUsed" in result ? result.fallbackUsed : false, attemptedModels: "attemptedModels" in result ? result.attemptedModels : 1, details: { language: result.language, transcriptCharacters: result.text.length } };
    }

    return Response.json({
      success: true,
      capability,
      testedAt: new Date().toISOString(),
      routeCandidates: candidates.length,
      ...tested,
    });
  } catch (error) {
    return Response.json({
      success: false,
      error: error instanceof Error ? error.message : "The capability route test failed.",
    }, { status: 502 });
  }
}
