import { z } from "zod";
import { authenticateVaultRequest, decryptCredentialForProxy, providerRequest } from "@/lib/ai/provider-vault";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const Schema=z.object({
 grantId:z.string().uuid(),
 capability:z.enum(["reasoning","classification"]),
 model:z.string().min(1).max(200),
 messages:z.array(z.object({role:z.enum(["system","user","assistant"]),content:z.string().min(1).max(20000)})).min(1).max(30),
});
function tokenCount(value:unknown){
 const usage=value as any;
 return {
  input:Number(usage?.prompt_tokens??usage?.input_tokens??usage?.promptTokenCount??0),
  output:Number(usage?.completion_tokens??usage?.output_tokens??usage?.candidatesTokenCount??0),
 };
}
export async function POST(request:Request){
 const auth=await authenticateVaultRequest(request);
 if("error"in auth)return Response.json({error:auth.error},{status:auth.status});
 const parsed=Schema.safeParse(await request.json().catch(()=>null));
 if(!parsed.success)return Response.json({error:parsed.error.issues[0]?.message??"Invalid proxy request."},{status:400});
 const {grantId,capability,model,messages}=parsed.data, db=auth.db, uid=auth.user.id;
 const {data:grant,error}=await db.from("ai_credential_grants")
  .select("id,credential_id,owner_user_id,grantee_user_id,allowed_capabilities,allowed_models,expires_at,is_active")
  .eq("id",grantId).eq("grantee_user_id",uid).eq("is_active",true).single();
 if(error||!grant)return Response.json({error:"No active grant found."},{status:403});
 if(grant.expires_at&&new Date(grant.expires_at).getTime()<=Date.now())return Response.json({error:"This grant has expired."},{status:403});
 if(!grant.allowed_capabilities.includes(capability)||!grant.allowed_models.includes(model))return Response.json({error:"Capability or model is not permitted by this grant."},{status:403});

 // Reserve a conservative token budget before contacting the provider. The database
 // function serializes reservations per grant, preventing concurrent request-limit bypass.
 const estimatedInput=Math.ceil(messages.reduce((n,m)=>n+m.content.length,0)/2);
 const reservedTokens=estimatedInput+2048;
 const {data:reservationRows,error:reserveError}=await db.rpc("reserve_ai_credential_usage",{
  p_grant_id:grant.id,p_requester_user_id:uid,p_capability:capability,p_model:model,p_reserved_tokens:reservedTokens
 });
 if(reserveError)return Response.json({error:"Quota reservation is unavailable. Apply the pending database migration before using shared credentials."},{status:503});
 const reservation=Array.isArray(reservationRows)?reservationRows[0]:reservationRows;
 if(!reservation||reservation.status!=="reserved"){
  const status=reservation?.status;
  if(status==="request_limit")return Response.json({error:"Daily request quota exceeded."},{status:429});
  if(status==="token_limit")return Response.json({error:"Daily token quota exceeded."},{status:429});
  return Response.json({error:"This grant is no longer valid for the requested model or capability."},{status:403});
 }
 const usageId=reservation.usage_id;
 try{
  const credential=await decryptCredentialForProxy(grant.credential_id,grant.owner_user_id);
  const result=await providerRequest(credential.provider,credential.apiKey,model,{messages,temperature:0.4},credential.metadata);
  const counts=tokenCount(result.usage);
  const {error:logError}=await db.from("ai_credential_usage").update({
   request_tokens:counts.input||estimatedInput,response_tokens:counts.output,outcome:"success"
  }).eq("id",usageId).eq("grant_id",grant.id);
  if(logError)return Response.json({error:"Provider succeeded but usage could not be finalized; contact the credential owner before retrying."},{status:500});
  return Response.json({text:result.text,model:result.model,usage:result.usage});
 }catch{
  await db.from("ai_credential_usage").update({outcome:"provider_error"}).eq("id",usageId).eq("grant_id",grant.id);
  return Response.json({error:"The upstream provider request failed. Check the provider credential and try again later."},{status:502});
 }
}
