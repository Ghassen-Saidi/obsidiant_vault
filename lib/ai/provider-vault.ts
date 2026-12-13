import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

export type ProviderName="openrouter"|"gemini"|"groq"|"cloudflare"|"openai-compatible";
export type Capability="reasoning"|"classification"|"embeddings"|"speech_to_text"|"text_to_speech";
function admin(){
 const url=process.env.NEXT_PUBLIC_SUPABASE_URL,key=process.env.SUPABASE_SECRET_KEY;
 if(!url||!key)throw new Error("Server-side Supabase secret key is not configured.");
 return createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
}
function encryptionKey(){
 const value=process.env.AI_CREDENTIALS_ENCRYPTION_KEY||"";
 if(!/^[a-f0-9]{64}$/i.test(value))throw new Error("AI_CREDENTIALS_ENCRYPTION_KEY must be a 32-byte (64-character hex) key. Generate one with: openssl rand -hex 32");
 return Buffer.from(value,"hex");
}
export function encryptSecret(secret:string){
 const iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",encryptionKey(),iv);
 const encrypted=Buffer.concat([cipher.update(secret,"utf8"),cipher.final()]);
 return{encrypted_secret:encrypted.toString("base64"),encryption_iv:iv.toString("base64"),encryption_tag:cipher.getAuthTag().toString("base64")};
}
function decryptSecret(row:{encrypted_secret:string;encryption_iv:string;encryption_tag:string}){
 const decipher=createDecipheriv("aes-256-gcm",encryptionKey(),Buffer.from(row.encryption_iv,"base64"));
 decipher.setAuthTag(Buffer.from(row.encryption_tag,"base64"));
 return Buffer.concat([decipher.update(Buffer.from(row.encrypted_secret,"base64")),decipher.final()]).toString("utf8");
}
export async function authenticateVaultRequest(request:Request){
 const token=request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
 if(!token) return {error:"Sign in required.",status:401 as const};
 const url=process.env.NEXT_PUBLIC_SUPABASE_URL,key=process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
 if(!url||!key)return{error:"Supabase is not configured.",status:503 as const};
 const authClient=createClient(url,key,{global:{headers:{Authorization:"Bearer "+token}},auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
 const {data,error}=await authClient.auth.getUser(token);
 if(error||!data.user)return{error:"Invalid or expired session.",status:401 as const};
 return{user:data.user,db:admin()};
}
export async function listCredentials(userId:string){
 const {data,error}=await admin().from("ai_provider_credentials").select("id,provider,label,is_enabled,priority,metadata,last_tested_at,last_test_status,created_at,updated_at").eq("user_id",userId).order("provider").order("priority");
 if(error)throw new Error(error.message);return data??[];
}
export async function getCapabilityConfig(userId:string,capability:Capability){
 const db=admin();
 const {data:route,error}=await db.from("ai_model_routes").select("primary_credential_id,primary_model,fallback_chain").eq("user_id",userId).eq("capability",capability).maybeSingle();
 if(error)throw new Error(error.message);if(!route)return null;
 const ids=[route.primary_credential_id,...(Array.isArray(route.fallback_chain)?route.fallback_chain.map((x:any)=>x.credentialId).filter(Boolean):[])];
 const {data:rows,error:credError}=await db.from("ai_provider_credentials").select("id,provider,encrypted_secret,encryption_iv,encryption_tag,is_enabled").eq("user_id",userId).in("id",ids).eq("is_enabled",true);
 if(credError)throw new Error(credError.message);
 const byId=new Map((rows??[]).map((r:any)=>[r.id,r]));
 const primary:any=byId.get(route.primary_credential_id);if(!primary)return null;
 const ordered=[{credential:primary,model:route.primary_model},...(route.fallback_chain??[]).map((f:any)=>({credential:byId.get(f.credentialId),model:f.model})).filter((x:any)=>x.credential&&x.model)];
 return ordered.map((item:any)=>({provider:item.credential.provider as ProviderName,apiKey:decryptSecret(item.credential),model:item.model,credentialId:item.credential.id}));
}
export async function callProviderModels(provider:ProviderName,apiKey:string,accountId?:string){
 let url="",headers:Record<string,string>={Authorization:"Bearer "+apiKey};
 if(provider==="openrouter")url="https://openrouter.ai/api/v1/models";
 else if(provider==="groq")url="https://api.groq.com/openai/v1/models";
 else if(provider==="openai-compatible")throw new Error("For a custom OpenAI-compatible provider, enter its base URL in the provider settings.");
 else if(provider==="gemini"){url="https://generativelanguage.googleapis.com/v1beta/models?key="+encodeURIComponent(apiKey);headers={};}
 else {if(!accountId)throw new Error("Cloudflare account ID is required.");url="https://api.cloudflare.com/client/v4/accounts/"+encodeURIComponent(accountId)+"/ai/models/search";headers={Authorization:"Bearer "+apiKey};}
 const response=await fetch(url,{headers,signal:AbortSignal.timeout(20000)});
 if(!response.ok)throw new Error("Provider model listing failed (HTTP "+response.status+").");
 const payload=await response.json() as any;
 if(provider==="gemini")return(payload.models??[]).filter((m:any)=>m.supportedGenerationMethods?.includes("generateContent")).map((m:any)=>({id:String(m.name).replace(/^models\//,""),name:m.displayName??m.name,description:m.description??""}));
 if(provider==="cloudflare")return(payload.result??[]).map((m:any)=>({id:m.name,name:m.name,description:m.description??"",task:m.task?.name??m.task??""}));
 return(payload.data??[]).map((m:any)=>({id:m.id,name:m.name??m.id,description:m.description??"",contextLength:m.context_length??null}));
}
export async function providerRequest(provider:ProviderName,apiKey:string,model:string,body:Record<string,unknown>){
 let url="",headers:Record<string,string>={"Content-Type":"application/json",Authorization:"Bearer "+apiKey};
 if(provider==="openrouter")url="https://openrouter.ai/api/v1/chat/completions";
 else if(provider==="groq")url="https://api.groq.com/openai/v1/chat/completions";
 else if(provider==="gemini"){url="https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(model)+":generateContent?key="+encodeURIComponent(apiKey);headers={"Content-Type":"application/json"};}
 else throw new Error("This provider is not yet enabled for chat completions.");
 const response=await fetch(url,{method:"POST",headers,body:JSON.stringify(provider==="gemini"?{contents:[{parts:[{text:String((body.messages as any[])?.map(m=>m.content).join("\n")??"")}]}],generationConfig:{maxOutputTokens:2048}}:{...body,model,max_tokens:2048}),signal:AbortSignal.timeout(60000)});
 if(!response.ok)throw new Error("Provider request failed (HTTP "+response.status+"): "+(await response.text()).slice(0,300));
 const payload=await response.json() as any;
 if(provider==="gemini")return{text:payload.candidates?.[0]?.content?.parts?.map((p:any)=>p.text??"").join("")??"",model,usage:payload.usageMetadata??null};
 const text=payload.choices?.[0]?.message?.content;if(typeof text!=="string")throw new Error("Provider response did not contain message content.");
 return{text,model:payload.model??model,usage:payload.usage??null};
}

export async function testCredentialForUser(userId:string,credentialId:string){
 const db=admin();
 const {data:row,error}=await db.from("ai_provider_credentials")
  .select("id,provider,encrypted_secret,encryption_iv,encryption_tag,is_enabled,metadata")
  .eq("id",credentialId).eq("user_id",userId).single();
 if(error||!row)throw new Error("Credential not found.");
 if(!row.is_enabled)throw new Error("Credential is disabled.");
 const provider=row.provider as ProviderName;
 
 if(provider==="openai-compatible")throw new Error("Custom OpenAI-compatible provider testing is not supported yet.");
 const testedAt=new Date().toISOString();
 try{
  const apiKey=decryptSecret(row);
  const accountId=provider==="cloudflare"&&typeof row.metadata?.accountId==="string"?row.metadata.accountId:undefined;
  if(provider==="cloudflare"&&!accountId)throw new Error("Cloudflare Account ID is missing. Save it in the credential settings first.");
  const models=await callProviderModels(provider,apiKey,accountId);
  if(provider==="cloudflare"){
   // The model catalog can include paid-only models. Use known Workers Free-compatible
   // text models first instead of whichever text model happens to be returned first.
   const freeModelIds=["@cf/zai-org/glm-4.7-flash","@cf/google/gemma-4-26b-a4b-it"];
   const candidates=freeModelIds.map((id:string)=>models.find((m:any)=>m.id===id)).filter(Boolean);
   if(!candidates.length)throw new Error("Cloudflare accepted the token, but no supported Workers Free text model was found in this account's model catalog.");
   let lastModelError="";
   let inferenceSucceeded=false;
   for(const textModel of candidates){
    const response=await fetch("https://api.cloudflare.com/client/v4/accounts/"+encodeURIComponent(accountId!)+"/ai/run/"+String(textModel.id).split("/").map((segment:string)=>encodeURIComponent(segment)).join("/"),{method:"POST",headers:{Authorization:"Bearer "+apiKey,"Content-Type":"application/json"},body:JSON.stringify({messages:[{role:"user",content:"Reply with exactly: VAULT_CLOUDFLARE_TEST_OK"}],prompt:"Reply with exactly: VAULT_CLOUDFLARE_TEST_OK",max_tokens:24}),signal:AbortSignal.timeout(45000)});
    if(!response.ok){
     const detail=(await response.text()).slice(0,250);
     lastModelError="Cloudflare model "+textModel.id+" failed (HTTP "+response.status+"): "+detail;
     // A model-level plan restriction should not invalidate the whole credential.
     if(response.status===403||response.status===404)continue;
     throw new Error(lastModelError);
    }
    const output=await response.json() as any;
    if(output.success===false||!output.result){lastModelError="Cloudflare model "+textModel.id+" returned no inference result.";continue;}
    const generated=output.result.response??output.result.generated_text??output.result.text??JSON.stringify(output.result);
    if(typeof generated!=="string"||!generated.trim()){lastModelError="Cloudflare model "+textModel.id+" returned an empty inference response.";continue;}
    inferenceSucceeded=true;
    break;
   }
   if(!inferenceSucceeded)throw new Error(lastModelError||"No Workers Free-compatible Cloudflare text model completed inference.");
  }
  const {error:updateError}=await db.from("ai_provider_credentials").update({last_tested_at:testedAt,last_test_status:"success",updated_at:testedAt}).eq("id",credentialId).eq("user_id",userId);
  if(updateError)throw new Error("Provider responded, but test status could not be saved.");
  return{success:true,provider,modelCount:models.length,testedAt,message:provider==="cloudflare"?"Account ID and token accepted; model discovery and a live inference request succeeded.":"API key accepted; model-list endpoint responded successfully."};
 }catch(error){
  const {error:updateError}=await db.from("ai_provider_credentials").update({last_tested_at:testedAt,last_test_status:"failed",updated_at:testedAt}).eq("id",credentialId).eq("user_id",userId);
  const message=error instanceof Error?error.message:"Provider test failed.";
  return{success:false,provider,testedAt,error:updateError?"Test failed; status could not be saved.":message};
 }
}

export async function decryptCredentialForProxy(credentialId:string, ownerId:string){
 const {data,error}=await admin().from("ai_provider_credentials")
  .select("id,provider,encrypted_secret,encryption_iv,encryption_tag,is_enabled")
  .eq("id",credentialId).eq("user_id",ownerId).eq("is_enabled",true).single();
 if(error||!data)throw new Error("Shared credential is unavailable.");
 return {provider:data.provider as ProviderName,apiKey:decryptSecret(data)};
}

export async function listModelsForCredential(userId:string,credentialId:string){
 const {data,error}=await admin().from("ai_provider_credentials").select("id,provider,encrypted_secret,encryption_iv,encryption_tag,is_enabled,metadata").eq("id",credentialId).eq("user_id",userId).single();
 if(error||!data||!data.is_enabled)throw new Error("Enabled credential not found.");
 const accountId=typeof data.metadata?.accountId==="string"?data.metadata.accountId:undefined;
 return callProviderModels(data.provider as ProviderName,decryptSecret(data),accountId);
}
