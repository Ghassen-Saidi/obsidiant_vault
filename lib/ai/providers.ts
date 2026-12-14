import "server-only";
import {
  getCapabilityConfig, providerRequest, validateProviderBaseUrl,
  type Capability, type RouteCandidate,
} from "@/lib/ai/provider-vault";

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
function endpoint(base: string, path: string) { return base.replace(/\/$/, "") + path; }
function configured(base?: string, key?: string) {
  if (!base || !key) throw new Error("Provider is not configured. Add its server-side API base URL and key in Vercel.");
  return { base: base.replace(/\/$/, ""), key };
}
function listModels(value?: string) {
  return [...new Set((value || "").split(",").map(item => item.trim()).filter(Boolean))];
}
function reasoningConfig() {
  const provider = (process.env.LLM_PROVIDER || "openai-compatible").toLowerCase();
  if (provider === "openrouter") {
    const c = configured("https://openrouter.ai/api/v1", process.env.OPENROUTER_API_KEY);
    const model = process.env.OPENROUTER_MODEL || process.env.LLM_MODEL;
    if (!model) throw new Error("OPENROUTER_MODEL (or LLM_MODEL) is not configured.");
    return { ...c, model, models: [model, ...listModels(process.env.OPENROUTER_FALLBACK_MODELS).filter(item => item !== model)], provider, headers: {
      "HTTP-Referer": process.env.OPENROUTER_SITE_URL || process.env.NEXT_PUBLIC_SITE_URL || "https://obsidiant-vault.vercel.app",
      "X-Title": process.env.OPENROUTER_APP_NAME || "Obsidian't Vault JARVIS",
    }};
  }
  const c = configured(process.env.LLM_API_BASE_URL, process.env.LLM_API_KEY);
  const model = process.env.LLM_MODEL;
  if (!model) throw new Error("LLM_MODEL is not configured.");
  return { ...c, model, models: [model], provider, headers: {} as Record<string, string> };
}
export function reasoningProviderStatus() {
  const provider = (process.env.LLM_PROVIDER || "openai-compatible").toLowerCase();
  if (provider === "openrouter") {
    const primary = process.env.OPENROUTER_MODEL || process.env.LLM_MODEL || null;
    const fallbacks = listModels(process.env.OPENROUTER_FALLBACK_MODELS).filter(item => item !== primary);
    return { provider, model: primary, fallbackModels: fallbacks, fallbackEnabled: fallbacks.length > 0, configured: Boolean(process.env.OPENROUTER_API_KEY && primary), keyPresent: Boolean(process.env.OPENROUTER_API_KEY) };
  }
  return { provider, model: process.env.LLM_MODEL || null, fallbackModels: [], fallbackEnabled: false, configured: Boolean(process.env.LLM_API_BASE_URL && process.env.LLM_API_KEY && process.env.LLM_MODEL), keyPresent: Boolean(process.env.LLM_API_KEY) };
}
async function jsonRequest(url: string, key: string, body: unknown, extraHeaders: Record<string, string> = {}) {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + key, ...extraHeaders }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error("AI provider returned HTTP " + response.status + ": " + (await response.text()).slice(0, 500));
  return response.json() as Promise<Record<string, any>>;
}

async function routedChat(messages: ChatMessage[], userId: string, capability: "reasoning" | "classification") {
  const candidates = await getCapabilityConfig(userId, capability);
  if (candidates === null) return null;
  if (!candidates.length) throw new Error("Your saved " + capability + " route has no available credentials.");
  const failures: string[] = [];
  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index];
    try {
      const response = await providerRequest(candidate.provider, candidate.apiKey, candidate.model, {
        messages, temperature: capability === "classification" ? 0 : 0.4,
        ...(capability === "classification" ? { response_format: { type: "json_object" } } : {}),
      }, candidate.metadata);
      if (!response.text.trim()) throw new Error("Provider returned an empty response.");
      return {
        ...response, provider: candidate.provider, fallbackUsed: index > 0,
        attemptedModels: index + 1, fallbackCount: index,
      };
    } catch (error) {
      failures.push(candidate.provider + "/" + candidate.model + ": " + (error instanceof Error ? error.message : "request failed"));
    }
  }
  throw new Error("Every configured " + capability + " route failed. " + failures.join(" | "));
}

export async function chatCompletion(messages: ChatMessage[], userId?: string) {
  if (userId) {
    const routed = await routedChat(messages, userId, "reasoning");
    if (routed) return routed;
  }
  // Legacy environment configuration is retained as a migration fallback only when no user route exists.
  const c = reasoningConfig(), failures: string[] = [];
  for (const model of c.models) {
    try {
      const payload = await jsonRequest(endpoint(c.base, "/chat/completions"), c.key, { model, messages, temperature: 0.4 }, c.headers);
      const text = payload.choices?.[0]?.message?.content;
      if (typeof text !== "string") throw new Error("Chat completion response did not contain message content.");
      return { text, model: payload.model ?? model, provider: c.provider, usage: payload.usage ?? null, fallbackUsed: model !== c.model, attemptedModels: failures.length + 1 };
    } catch (error) { failures.push(model + ": " + (error instanceof Error ? error.message : "request failed")); }
  }
  throw new Error("All configured reasoning models failed. " + failures.join(" | "));
}

function decodeAudioResponse(payload: any): { audioBase64: string; mimeType: string; bytes: number } | null {
  const encoded = typeof payload === "string"
    ? payload
    : payload?.audio ?? payload?.result?.audio ?? payload?.result?.audio_base64 ??
      (typeof payload?.result === "string" ? payload.result : undefined) ??
      payload?.candidates?.[0]?.content?.parts?.find((part: any) => part.inlineData)?.inlineData?.data;
  if (typeof encoded !== "string" || !encoded) return null;
  const buffer = Buffer.from(encoded, "base64");
  if (!buffer.length) return null;
  const mimeType = payload?.mimeType ?? payload?.result?.mimeType ??
    payload?.candidates?.[0]?.content?.parts?.find((part: any) => part.inlineData)?.inlineData?.mimeType ?? "audio/mpeg";
  return { audioBase64: buffer.toString("base64"), mimeType, bytes: buffer.byteLength };
}

function pcm16ToWav(pcm: Buffer, sampleRate = 24000, channels = 1): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * channels * 2;
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(channels * 2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function synthesizeWithCandidate(text: string, voice: string | undefined, candidate: RouteCandidate) {
  const { provider, apiKey, model, metadata } = candidate;
  if (provider === "gemini") {
    // Gemini's documented TTS API uses /v1beta/interactions and returns PCM audio.
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        model,
        input: [{ type: "user_input", content: [{ type: "text", text }] }],
        response_format: { type: "audio" },
        generation_config: { speech_config: [{ voice: voice || "Kore" }] },
      }),
      redirect: "error",
      signal: AbortSignal.timeout(90000),
    });
    if (!response.ok) throw new Error("Gemini TTS returned HTTP " + response.status + ": " + (await response.text()).slice(0, 250));
    const payload = await response.json() as any;
    const encoded = payload.output_audio?.data;
    if (typeof encoded !== "string" || !encoded) throw new Error("Gemini TTS response did not contain output_audio data.");
    const wav = pcm16ToWav(Buffer.from(encoded, "base64"));
    return { audioBase64: wav.toString("base64"), mimeType: "audio/wav", bytes: wav.byteLength, model, provider };
  }
  if (provider === "cloudflare") {
    const accountId = typeof metadata.accountId === "string" ? metadata.accountId : "";
    if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new Error("Cloudflare Account ID is missing.");
    const url = "https://api.cloudflare.com/client/v4/accounts/" + accountId + "/ai/run/" + model.split("/").map(encodeURIComponent).join("/");
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ text, speaker: voice || "luna", encoding: "mp3" }),
      redirect: "error",
      signal: AbortSignal.timeout(90000),
    });
    if (!response.ok) throw new Error("Cloudflare TTS returned HTTP " + response.status + ": " + (await response.text()).slice(0, 250));
    const contentType = response.headers.get("content-type") ?? "audio/mpeg";
    if (contentType.includes("json")) {
      const payload = await response.json() as any;
      const audio = decodeAudioResponse(payload.result ?? payload);
      if (!audio) throw new Error("Cloudflare TTS JSON response did not contain audio.");
      return { ...audio, model, provider };
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length) throw new Error("Cloudflare TTS returned an empty audio file.");
    return { audioBase64: bytes.toString("base64"), mimeType: contentType, bytes: bytes.byteLength, model, provider };
  }
  const base = provider === "openrouter" ? "https://openrouter.ai/api/v1"
    : provider === "groq" ? "https://api.groq.com/openai/v1"
    : validateProviderBaseUrl(metadata.baseUrl);
  const response = await fetch(endpoint(base, "/audio/speech"), {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
    body: JSON.stringify({ model, input: text, voice: voice || "alloy", response_format: "mp3" }),
    redirect: "error", signal: AbortSignal.timeout(90000),
  });
  if (!response.ok) throw new Error("TTS provider returned HTTP " + response.status + ": " + (await response.text()).slice(0, 250));
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) throw new Error("TTS provider returned an empty audio file.");
  return { audioBase64: bytes.toString("base64"), mimeType: response.headers.get("content-type") ?? "audio/mpeg", bytes: bytes.byteLength, model, provider };
}

export async function synthesizeSpeech(text: string, voice?: string, userId?: string) {
  if (userId) {
    const candidates = await getCapabilityConfig(userId, "text_to_speech");
    if (candidates !== null) {
      if (!candidates.length) throw new Error("Your saved text-to-speech route has no available credentials.");
      const failures: string[] = [];
      for (let index = 0; index < candidates.length; index++) {
        try { return { ...await synthesizeWithCandidate(text, voice, candidates[index]), fallbackUsed: index > 0, attemptedModels: index + 1 }; }
        catch (error) { failures.push(candidates[index].provider + "/" + candidates[index].model + ": " + (error instanceof Error ? error.message : "request failed")); }
      }
      throw new Error("Every configured text-to-speech route failed. " + failures.join(" | "));
    }
  }
  const c = configured(process.env.TTS_API_BASE_URL, process.env.TTS_API_KEY);
  const model = process.env.TTS_MODEL;
  if (!model) throw new Error("TTS_MODEL is not configured.");
  const response = await fetch(endpoint(c.base, "/audio/speech"), { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + c.key }, body: JSON.stringify({ model, input: text, voice: voice ?? process.env.TTS_VOICE ?? "alloy", response_format: "mp3" }), signal: AbortSignal.timeout(90000) });
  if (!response.ok) throw new Error("TTS provider returned HTTP " + response.status + ".");
  const bytes = Buffer.from(await response.arrayBuffer());
  return { audioBase64: bytes.toString("base64"), mimeType: response.headers.get("content-type") ?? "audio/mpeg", bytes: bytes.byteLength, model };
}

async function transcribeWithCandidate(audioBase64: string, filename: string, mimeType: string, language: string | undefined, candidate: RouteCandidate) {
  const { provider, apiKey, model, metadata } = candidate;
  if (provider === "gemini") {
    const url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(apiKey);
    const response = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [
          { text: "Transcribe the supplied audio accurately. Preserve the spoken language and code-switching. Do not translate. Return only the transcript." + (language ? " Expected language hint: " + language + "." : "") },
          { inlineData: { mimeType: mimeType || "audio/webm", data: audioBase64 } },
        ] }],
        generationConfig: { temperature: 0 },
      }), redirect: "error", signal: AbortSignal.timeout(120000),
    });
    if (!response.ok) throw new Error("Gemini transcription returned HTTP " + response.status + ": " + (await response.text()).slice(0, 250));
    const payload = await response.json() as any;
    const transcript = payload.candidates?.[0]?.content?.parts?.map((part: any) => part.text ?? "").join("").trim();
    if (!transcript) throw new Error("Gemini returned no transcript.");
    return { text: transcript, language: language ?? null, duration: null, model, provider };
  }
  if (provider === "cloudflare") {
    const accountId = typeof metadata.accountId === "string" ? metadata.accountId : "";
    if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new Error("Cloudflare Account ID is missing.");
    const bytes = Buffer.from(audioBase64, "base64");
    const url = "https://api.cloudflare.com/client/v4/accounts/" + accountId + "/ai/run/" + model.split("/").map(encodeURIComponent).join("/");
    const response = await fetch(url, {
      method: "POST", headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ audio: Array.from(bytes) }), redirect: "error", signal: AbortSignal.timeout(120000),
    });
    if (!response.ok) throw new Error("Cloudflare transcription returned HTTP " + response.status + ": " + (await response.text()).slice(0, 250));
    const payload = await response.json() as any;
    const transcript = payload.result?.text ?? payload.result?.transcription;
    if (typeof transcript !== "string" || !transcript.trim()) throw new Error("Cloudflare returned no transcript.");
    return { text: transcript, language: payload.result?.language ?? language ?? null, duration: payload.result?.duration ?? null, model, provider };
  }

  const base = provider === "openrouter" ? "https://openrouter.ai/api/v1"
    : provider === "groq" ? "https://api.groq.com/openai/v1"
    : validateProviderBaseUrl(metadata.baseUrl);
  const bytes = Buffer.from(audioBase64, "base64");
  const form = new FormData();
  form.append("model", model);
  if (language) form.append("language", language);
  form.append("file", new Blob([bytes], { type: mimeType || "application/octet-stream" }), filename || "audio.webm");
  const response = await fetch(endpoint(base, "/audio/transcriptions"), { method: "POST", headers: { Authorization: "Bearer " + apiKey }, body: form, redirect: "error", signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error("STT provider returned HTTP " + response.status + ": " + (await response.text()).slice(0, 250));
  const payload = await response.json() as { text?: string; language?: string; duration?: number };
  if (typeof payload.text !== "string" || !payload.text.trim()) throw new Error("Transcription response did not contain text.");
  return { text: payload.text, language: payload.language ?? language ?? null, duration: payload.duration ?? null, model, provider };
}

export async function transcribeAudio(audioBase64: string, filename: string, mimeType: string, language?: string, userId?: string) {
  const bytes = Buffer.from(audioBase64, "base64");
  if (bytes.length < 16 || bytes.length > 20 * 1024 * 1024) throw new Error("Audio must be between 16 bytes and 20 MB.");
  if (userId) {
    const candidates = await getCapabilityConfig(userId, "speech_to_text");
    if (candidates !== null) {
      if (!candidates.length) throw new Error("Your saved speech-to-text route has no available credentials.");
      const failures: string[] = [];
      for (let index = 0; index < candidates.length; index++) {
        try { return { ...await transcribeWithCandidate(audioBase64, filename, mimeType, language, candidates[index]), fallbackUsed: index > 0, attemptedModels: index + 1 }; }
        catch (error) { failures.push(candidates[index].provider + "/" + candidates[index].model + ": " + (error instanceof Error ? error.message : "request failed")); }
      }
      throw new Error("Every configured speech-to-text route failed. " + failures.join(" | "));
    }
  }
  const c = configured(process.env.STT_API_BASE_URL, process.env.STT_API_KEY), model = process.env.STT_MODEL;
  if (!model) throw new Error("STT_MODEL is not configured.");
  const form = new FormData();
  form.append("model", model);
  if (language) form.append("language", language);
  form.append("file", new Blob([bytes], { type: mimeType || "application/octet-stream" }), filename || "audio.webm");
  const response = await fetch(endpoint(c.base, "/audio/transcriptions"), { method: "POST", headers: { Authorization: "Bearer " + c.key }, body: form, signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error("STT provider returned HTTP " + response.status + ".");
  const payload = await response.json() as { text?: string; language?: string; duration?: number };
  if (typeof payload.text !== "string") throw new Error("Transcription response did not contain text.");
  return { text: payload.text, language: payload.language ?? language ?? null, duration: payload.duration ?? null, model };
}
