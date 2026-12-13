import "server-only";
import { createClient } from "@supabase/supabase-js";
import { getCapabilityConfig, providerRequest } from "@/lib/ai/provider-vault";
import { chatCompletion } from "@/lib/ai/providers";

function admin() {
  const url=process.env.NEXT_PUBLIC_SUPABASE_URL, key=process.env.SUPABASE_SECRET_KEY;
  if(!url||!key) throw new Error("Server-side Supabase secret key is not configured.");
  return createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
}

export async function routedChatCompletion(userId:string,messages:Array<{role:"system"|"user"|"assistant";content:string}>) {
  const routes=await getCapabilityConfig(userId,"reasoning");
  if(!routes?.length) return chatCompletion(messages);
  const failures:string[]=[];
  for(const route of routes) {
    try {
      const response=await providerRequest(route.provider,route.apiKey,route.model,{messages,temperature:0.4});
      return {text:response.text,model:response.model,provider:route.provider,usage:response.usage,fallbackUsed:route.credentialId!==routes[0].credentialId,attemptedModels:failures.length+1};
    } catch(error) { failures.push(route.provider+"/"+route.model+": "+(error instanceof Error?error.message:"request failed")); }
  }
  throw new Error("All configured reasoning routes failed. "+failures.join(" | "));
}

export async function routedSpeech(userId:string,text:string,voice:string,language:"en-US"|"fr-FR"|"ar-EG"|"ar-001") {
  const routes=await getCapabilityConfig(userId,"text_to_speech");
  if(!routes?.length) throw new Error("No Gemini TTS route is configured for this account.");
  const failures:string[]=[];
  for(const route of routes) {
    try {
      if(route.provider!=="gemini") throw new Error("Gemini TTS routes require a Gemini credential.");
      const response=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(route.model)+":generateContent?key="+encodeURIComponent(route.apiKey),{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({
          contents:[{parts:[{text:"Speak naturally in "+language+". Preserve the language and pronunciation of the supplied text. Text: "+text}]}],
          generationConfig:{responseModalities:["AUDIO"],speechConfig:{voiceConfig:{prebuiltVoiceConfig:{voiceName:voice}}}}
        }),
        signal:AbortSignal.timeout(90000)
      });
      if(!response.ok) throw new Error("Gemini TTS returned HTTP "+response.status+": "+(await response.text()).slice(0,250));
      const payload=await response.json() as any;
      const audio=payload.candidates?.[0]?.content?.parts?.find((part:any)=>part.inlineData?.data)?.inlineData;
      if(!audio?.data) throw new Error("Gemini TTS response did not contain audio data.");
      return {audioBase64:audio.data,mimeType:audio.mimeType??"audio/L16;rate=24000",bytes:Buffer.from(audio.data,"base64").byteLength,model:route.model,provider:route.provider,voice,language};
    } catch(error) { failures.push(route.model+": "+(error instanceof Error?error.message:"request failed")); }
  }
  throw new Error("All configured TTS routes failed. "+failures.join(" | "));
}

export async function saveCapabilityRoute(userId:string,input:{
  capability:"reasoning"|"classification"|"embeddings"|"speech_to_text"|"text_to_speech";
  primaryCredentialId:string;primaryModel:string;
  fallbackChain:Array<{credentialId:string;model:string}>;
}) {
  const db=admin();
  const ids=[input.primaryCredentialId,...input.fallbackChain.map(x=>x.credentialId)];
  const {data:credentials,error}=await db.from("ai_provider_credentials").select("id,provider,is_enabled").eq("user_id",userId).in("id",ids);
  if(error) throw new Error(error.message);
  const byId=new Map((credentials??[]).map((c:any)=>[c.id,c]));
  if(ids.some(id=>!byId.has(id)||(byId.get(id) as any).is_enabled!==true)) throw new Error("Every route credential must belong to this account and be enabled.");
  const primary=byId.get(input.primaryCredentialId) as any;
  if(input.capability==="text_to_speech" && (primary.provider!=="gemini" || !input.primaryModel.toLowerCase().includes("tts"))) throw new Error("The selected TTS route must use a Gemini TTS model.");
  if(input.capability==="reasoning") {
    for(const fallback of input.fallbackChain) {
      const c=byId.get(fallback.credentialId) as any;
      if(c.provider==="openrouter" && !fallback.model.endsWith(":free")) throw new Error("Free-budget policy: OpenRouter fallback models must use the :free model variant.");
    }
  }
  if(input.capability==="text_to_speech" && input.fallbackChain.some(x=>(byId.get(x.credentialId) as any).provider!=="gemini" || !x.model.toLowerCase().includes("tts"))) throw new Error("TTS fallbacks must use Gemini TTS models and credentials.");
  const {error:writeError}=await db.from("ai_model_routes").upsert({
    user_id:userId,capability:input.capability,primary_credential_id:input.primaryCredentialId,
    primary_model:input.primaryModel,fallback_chain:input.fallbackChain,updated_at:new Date().toISOString()
  },{onConflict:"user_id,capability"});
  if(writeError) throw new Error(writeError.message);
}

export async function listCapabilityRoutes(userId:string) {
  const db=admin();
  const {data,error}=await db.from("ai_model_routes").select("capability,primary_credential_id,primary_model,fallback_chain,updated_at").eq("user_id",userId);
  if(error) throw new Error(error.message);
  return data??[];
}
