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
export async function POST(request:Request){
 const auth=await authenticateVaultRequest(request);
 if("error"in auth)return Response.json({error:auth.error},{status:auth.status});
 const parsed=Schema.safeParse(await request.json().catch(()=>null));
 if(!parsed.success)return Response.json({error:parsed.error.issues[0]?.message??"Invalid proxy request."},{status:400});
 const {grantId,capability,model,messages}=parsed.data, db=auth.db, uid=auth.user.id;
 const {data:grant,error}=await db.from("ai_credential_grants")
  .select("id,credential_id,owner_user_id,grantee_user_id,allowed_capabilities,allowed_models,max_requests_per_day,max_tokens_per_day,expires_at,is_active")
  .eq("id",grantId).eq("grantee_user_id",uid).eq("is_active",true).single();
 if(error||!grant)return Response.json({error:"No active grant found."},{status:403});
 if(grant.expires_at&&new Date(grant.expires_at).getTime()<=Date.now())return Response.json({error:"This grant has expired."},{status:403});
 if(!grant.allowed_capabilities.includes(capability)||!grant.allowed_models.includes(model))return Response.json({error:"Capability or model is not permitted by this grant."},{status:403});
 const since=new Date(Date.now()-86400000).toISOString();
 const {data:usage,error:usageError}=await db.from("ai_credential_usage").select("request_tokens,response_tokens").eq("grant_id",grant.id).gte("created_at",since).eq("outcome","success");
 if(usageError)return Response.json({error:"Could not validate usage quota."},{status:500});
 if(grant.max_requests_per_day!==null&&(usage?.length??0)>=grant.max_requests_per_day)return Response.json({error:"Daily request quota exceeded."},{status:429});
 const tokenCount=(usage??[]).reduce((sum:any,row:any)=>sum+Number(row.request_tokens??0)+Number(row.response_tokens??0),0);
 if(grant.max_tokens_per_day!==null&&tokenCount>=Number(grant.max_tokens_per_day))return Response.json({error:"Daily token quota exceeded."},{status:429});
 try{
  const credential=await decryptCredentialForProxy(grant.credential_id,grant.owner_user_id);
  const result=await providerRequest(credential.provider,credential.apiKey,model,{messages,temperature:0.4});
  const usageData=result.usage as any;
  const requestTokens=Number(usageData?.prompt_tokens??usageData?.input_tokens??0);
  const responseTokens=Number(usageData?.completion_tokens??usageData?.output_tokens??0);
  const {error:logError}=await db.from("ai_credential_usage").insert({
   grant_id:grant.id,credential_id:grant.credential_id,owner_user_id:grant.owner_user_id,requester_user_id:uid,
   capability,model,request_tokens:requestTokens,response_tokens:responseTokens,outcome:"success"
  });
  if(logError)return Response.json({error:"Provider succeeded but usage could not be recorded; contact the credential owner before retrying."},{status:500});
  return Response.json({text:result.text,model:result.model,usage:result.usage});
 }catch(error){
  await db.from("ai_credential_usage").insert({grant_id:grant.id,credential_id:grant.credential_id,owner_user_id:grant.owner_user_id,requester_user_id:uid,capability,model,outcome:"provider_error"});
  return Response.json({error:error instanceof Error?error.message:"Provider request failed."},{status:502});
 }
}
