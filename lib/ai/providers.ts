import "server-only";

type ChatMessage = { role: "system"|"user"|"assistant"; content: string };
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
  return { ...c, model, models: [model], provider, headers: {} as Record<string,string> };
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
async function jsonRequest(url: string, key: string, body: unknown, extraHeaders: Record<string,string> = {}) {
  const response = await fetch(url, { method:"POST", headers:{"Content-Type":"application/json",Authorization:"Bearer "+key,...extraHeaders}, body:JSON.stringify(body), signal:AbortSignal.timeout(60000) });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 500);
    throw new Error("AI provider returned HTTP "+response.status+": "+detail);
  }
  return response.json() as Promise<Record<string, any>>;
}
export async function chatCompletion(messages: ChatMessage[]) {
  const c=reasoningConfig();
  const failures: string[] = [];
  for (const model of c.models) {
    try {
      const payload=await jsonRequest(endpoint(c.base,"/chat/completions"),c.key,{model,messages,temperature:0.4},c.headers);
      const text=payload.choices?.[0]?.message?.content;
      if(typeof text!=="string") throw new Error("Chat completion response did not contain message content.");
      return {text,model:payload.model??model,provider:c.provider,usage:payload.usage??null,fallbackUsed:model!==c.model,attemptedModels:failures.length+1};
    } catch(error) {
      failures.push(model+": "+(error instanceof Error?error.message:"request failed"));
    }
  }
  throw new Error("All configured reasoning models failed. "+failures.join(" | "));
}
export async function synthesizeSpeech(text: string, voice?: string) {
  const c=configured(process.env.TTS_API_BASE_URL,process.env.TTS_API_KEY);
  const model=process.env.TTS_MODEL;
  if(!model) throw new Error("TTS_MODEL is not configured.");
  const response=await fetch(endpoint(c.base,"/audio/speech"),{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+c.key},body:JSON.stringify({model,input:text,voice:voice??process.env.TTS_VOICE??"alloy",response_format:"mp3"}),signal:AbortSignal.timeout(90000)});
  if(!response.ok) throw new Error("TTS provider returned HTTP "+response.status+".");
  const bytes=Buffer.from(await response.arrayBuffer());
  return {audioBase64:bytes.toString("base64"),mimeType:response.headers.get("content-type")??"audio/mpeg",bytes:bytes.byteLength,model};
}
export async function transcribeAudio(audioBase64: string, filename: string, mimeType: string, language?: string) {
  const c=configured(process.env.STT_API_BASE_URL,process.env.STT_API_KEY);
  const model=process.env.STT_MODEL;
  if(!model) throw new Error("STT_MODEL is not configured.");
  const bytes=Buffer.from(audioBase64,"base64");
  if(bytes.length<16 || bytes.length>20*1024*1024) throw new Error("Audio must be between 16 bytes and 20 MB.");
  const form=new FormData();
  form.append("model",model);
  if(language) form.append("language",language);
  form.append("file",new Blob([bytes],{type:mimeType||"application/octet-stream"}),filename||"audio.webm");
  const response=await fetch(endpoint(c.base,"/audio/transcriptions"),{method:"POST",headers:{Authorization:"Bearer "+c.key},body:form,signal:AbortSignal.timeout(120000)});
  if(!response.ok) throw new Error("STT provider returned HTTP "+response.status+".");
  const payload=await response.json() as {text?:string;language?:string;duration?:number};
  if(typeof payload.text!=="string") throw new Error("Transcription response did not contain text.");
  return {text:payload.text,language:payload.language??language??null,duration:payload.duration??null,model};
}
