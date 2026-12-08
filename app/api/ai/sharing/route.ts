import { z } from "zod";
import { authenticateVaultRequest } from "@/lib/ai/provider-vault";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const caps = ["reasoning","classification","embeddings","speech_to_text","text_to_speech"] as const;
const RequestSchema = z.object({
  action: z.literal("request"),
  credentialId: z.string().uuid(),
  capabilities: z.array(z.enum(caps)).min(1),
  models: z.array(z.string().min(1).max(200)).min(1),
  maxRequestsPerDay: z.number().int().positive().max(100000).optional(),
  maxTokensPerDay: z.number().int().positive().max(100000000).optional(),
  expiresAt: z.string().datetime().optional(),
  message: z.string().max(1000).optional(),
});
const PolicySchema = z.object({
  action: z.literal("policy"),
  credentialId: z.string().uuid(),
  enabled: z.boolean(),
  approvalMode: z.enum(["manual","automatic","both"]),
  allowedCapabilities: z.array(z.enum(caps)).default([]),
  allowedModels: z.array(z.string().min(1).max(200)).default([]),
  maxRequestsPerDay: z.number().int().positive().max(100000).optional(),
  maxTokensPerDay: z.number().int().positive().max(100000000).optional(),
  maxDurationDays: z.number().int().min(1).max(365).optional(),
});
const DecisionSchema = z.object({
  action: z.enum(["approve","reject","revoke"]),
  requestId: z.string().uuid().optional(),
  grantId: z.string().uuid().optional(),
  capabilities: z.array(z.enum(caps)).optional(),
  models: z.array(z.string().min(1).max(200)).optional(),
  maxRequestsPerDay: z.number().int().positive().optional(),
  maxTokensPerDay: z.number().int().positive().optional(),
  expiresAt: z.string().datetime().optional(),
});

export async function GET(request: Request) {
  const auth = await authenticateVaultRequest(request);
  if ("error" in auth) return Response.json({error:auth.error},{status:auth.status});
  const db = auth.db, uid = auth.user.id;
  const [owned, incoming, outgoing, grants, discoverable] = await Promise.all([
    db.from("ai_provider_credentials").select("id,provider,label,sharing_policy,is_enabled").eq("user_id",uid),
    db.from("ai_credential_share_requests").select("id,credential_id,requester_user_id,requested_capabilities,requested_models,requested_max_requests_per_day,requested_max_tokens_per_day,requested_expires_at,message,status,created_at").eq("owner_user_id",uid).eq("status","pending").order("created_at",{ascending:false}),
    db.from("ai_credential_share_requests").select("id,credential_id,owner_user_id,requested_capabilities,requested_models,status,created_at,decided_at").eq("requester_user_id",uid).order("created_at",{ascending:false}),
    db.from("ai_credential_grants").select("id,credential_id,owner_user_id,grantee_user_id,allowed_capabilities,allowed_models,max_requests_per_day,max_tokens_per_day,expires_at,is_active,created_at,revoked_at").or("owner_user_id.eq."+uid+",grantee_user_id.eq."+uid).order("created_at",{ascending:false}),
    db.from("ai_provider_credentials").select("id,provider,label,user_id,sharing_policy").eq("is_enabled",true).eq("sharing_policy->>enabled","true"),
  ]);
  for (const r of [owned,incoming,outgoing,grants,discoverable]) if (r.error) return Response.json({error:r.error.message},{status:500});
  return Response.json({credentials:owned.data??[],incoming:incoming.data??[],outgoing:outgoing.data??[],grants:grants.data??[],discoverable:(discoverable.data??[]).filter((c:any)=>c.user_id!==uid).map((c:any)=>({id:c.id,provider:c.provider,label:c.label,owner_user_id:c.user_id,approval_mode:c.sharing_policy?.approval_mode??"manual"}))});
}

export async function POST(request: Request) {
  const auth = await authenticateVaultRequest(request);
  if ("error" in auth) return Response.json({error:auth.error},{status:auth.status});
  const body = await request.json().catch(()=>null);
  const policy = PolicySchema.safeParse(body);
  if (policy.success) {
    const p=policy.data;
    const {data:credential,error}=await auth.db.from("ai_provider_credentials").select("id,sharing_policy").eq("id",p.credentialId).eq("user_id",auth.user.id).single();
    if(error||!credential)return Response.json({error:"Credential not found."},{status:404});
    const sharing_policy={enabled:p.enabled,approval_mode:p.approvalMode,auto_approve_rules:{allowed_capabilities:p.allowedCapabilities,allowed_models:p.allowedModels,max_requests_per_day:p.maxRequestsPerDay??0,max_tokens_per_day:p.maxTokensPerDay??0,max_duration_days:p.maxDurationDays??0}};
    const {error:updateError}=await auth.db.from("ai_provider_credentials").update({sharing_policy,updated_at:new Date().toISOString()}).eq("id",p.credentialId).eq("user_id",auth.user.id);
    if(updateError)return Response.json({error:updateError.message},{status:500});
    return Response.json({success:true,sharing_policy});
  }
  const parsed=RequestSchema.safeParse(body);
  if(!parsed.success)return Response.json({error:parsed.error.issues[0]?.message??"Invalid request."},{status:400});
  const p=parsed.data;
  if (p.expiresAt && new Date(p.expiresAt).getTime() <= Date.now()) return Response.json({error:"Requested expiry must be in the future."},{status:400});
  const {data:credential,error}=await auth.db.from("ai_provider_credentials").select("id,user_id,sharing_policy,is_enabled").eq("id",p.credentialId).single();
  if(error||!credential||!credential.is_enabled||credential.user_id===auth.user.id||!credential.sharing_policy?.enabled)return Response.json({error:"This credential is not available for sharing."},{status:404});
  const rules=credential.sharing_policy.auto_approve_rules??{};
  const autoAllowed=credential.sharing_policy.approval_mode!=="manual"
    && p.capabilities.every(x=>(rules.allowed_capabilities??[]).includes(x))
    && p.models.every(x=>(rules.allowed_models??[]).includes(x))
    && (!rules.max_requests_per_day||!p.maxRequestsPerDay||p.maxRequestsPerDay<=rules.max_requests_per_day)
    && (!rules.max_tokens_per_day||!p.maxTokensPerDay||p.maxTokensPerDay<=rules.max_tokens_per_day)
    && (!rules.max_duration_days||!p.expiresAt||new Date(p.expiresAt).getTime()<=Date.now()+rules.max_duration_days*86400000);
  if(credential.sharing_policy.approval_mode==="automatic"&&!autoAllowed)return Response.json({error:"The request does not match this credential's automatic approval rules."},{status:403});
  const status=autoAllowed?"approved":"pending";
  const {data:shareRequest,error:insertError}=await auth.db.from("ai_credential_share_requests").insert({
    credential_id:p.credentialId,owner_user_id:credential.user_id,requester_user_id:auth.user.id,
    requested_capabilities:p.capabilities,requested_models:p.models,
    requested_max_requests_per_day:p.maxRequestsPerDay??null,requested_max_tokens_per_day:p.maxTokensPerDay??null,
    requested_expires_at:p.expiresAt??null,message:p.message??null,status,decided_at:autoAllowed?new Date().toISOString():null
  }).select("id,status").single();
  if(insertError)return Response.json({error:insertError.message},{status:409});
  if(autoAllowed){
    const {error:grantError}=await auth.db.from("ai_credential_grants").insert({
      credential_id:p.credentialId,source_request_id:shareRequest.id,owner_user_id:credential.user_id,grantee_user_id:auth.user.id,
      allowed_capabilities:p.capabilities,allowed_models:p.models,
      max_requests_per_day:p.maxRequestsPerDay??rules.max_requests_per_day??null,
      max_tokens_per_day:p.maxTokensPerDay??rules.max_tokens_per_day??null,
      expires_at:p.expiresAt??(rules.max_duration_days?new Date(Date.now()+rules.max_duration_days*86400000).toISOString():null)
    });
    if(grantError)return Response.json({error:grantError.message},{status:500});
  }
  return Response.json({request:shareRequest},{status:201});
}

export async function PATCH(request: Request) {
  const auth=await authenticateVaultRequest(request);
  if("error"in auth)return Response.json({error:auth.error},{status:auth.status});
  const parsed=DecisionSchema.safeParse(await request.json().catch(()=>null));
  if(!parsed.success)return Response.json({error:parsed.error.issues[0]?.message??"Invalid decision."},{status:400});
  const p=parsed.data,db=auth.db,uid=auth.user.id;
  if (p.expiresAt && new Date(p.expiresAt).getTime() <= Date.now()) return Response.json({error:"Expiry must be in the future."},{status:400});
  if(p.action==="revoke"){
    if(!p.grantId)return Response.json({error:"Grant id required."},{status:400});
    const {error}=await db.from("ai_credential_grants").update({is_active:false,revoked_at:new Date().toISOString()}).eq("id",p.grantId).eq("owner_user_id",uid).eq("is_active",true);
    if(error)return Response.json({error:error.message},{status:500});
    return Response.json({success:true});
  }
  if(!p.requestId)return Response.json({error:"Request id required."},{status:400});
  const {data:req,error}=await db.from("ai_credential_share_requests").select("*").eq("id",p.requestId).eq("owner_user_id",uid).eq("status","pending").single();
  if(error||!req)return Response.json({error:"Pending request not found."},{status:404});
  if(p.action==="reject"){
    const {error:e}=await db.from("ai_credential_share_requests").update({status:"rejected",decided_at:new Date().toISOString()}).eq("id",req.id);
    if(e)return Response.json({error:e.message},{status:500});
    return Response.json({success:true,status:"rejected"});
  }
  const capsAllowed=p.capabilities??req.requested_capabilities,modelsAllowed=p.models??req.requested_models;
  if(capsAllowed.some((x:string)=>!req.requested_capabilities.includes(x))||modelsAllowed.some((x:string)=>!req.requested_models.includes(x)))return Response.json({error:"Approval cannot exceed the requested capabilities or models."},{status:400});
  const withinRequestedLimit=(requested:number|null,approved:number|undefined)=>requested===null||requested===undefined||approved===undefined||approved<=requested;
  if (!withinRequestedLimit(req.requested_max_requests_per_day,p.maxRequestsPerDay)||!withinRequestedLimit(req.requested_max_tokens_per_day,p.maxTokensPerDay)) return Response.json({error:"Approved quotas cannot exceed the requested quotas."},{status:400});
  if (req.requested_expires_at && p.expiresAt && new Date(p.expiresAt).getTime()>new Date(req.requested_expires_at).getTime()) return Response.json({error:"Approved expiry cannot exceed the requested expiry."},{status:400});
  const limits=(requested:number|null,approved:number|undefined)=>approved??requested;
  const {error:grantError}=await db.from("ai_credential_grants").insert({
    credential_id:req.credential_id,source_request_id:req.id,owner_user_id:uid,grantee_user_id:req.requester_user_id,
    allowed_capabilities:capsAllowed,allowed_models:modelsAllowed,
    max_requests_per_day:limits(req.requested_max_requests_per_day,p.maxRequestsPerDay),
    max_tokens_per_day:limits(req.requested_max_tokens_per_day,p.maxTokensPerDay),
    expires_at:p.expiresAt??req.requested_expires_at
  });
  if(grantError)return Response.json({error:grantError.message},{status:500});
  const {error:updateError}=await db.from("ai_credential_share_requests").update({status:"approved",decided_at:new Date().toISOString()}).eq("id",req.id);
  if(updateError)return Response.json({error:updateError.message},{status:500});
  return Response.json({success:true,status:"approved"});
}
