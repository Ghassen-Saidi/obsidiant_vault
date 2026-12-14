"use client";
import {useEffect,useState} from "react";
import {useRouter} from "next/navigation";
import {getSupabase} from "@/lib/supabase";
import ProviderCredentialTests from "./provider-credential-tests";
import ProviderRoutingPanel from "./provider-routing";
const supabase=getSupabase();
type Credential={id:string;provider:string;label:string;is_enabled:boolean;priority:number;sharing_policy:any;metadata?:Record<string,any>};
export default function AISettings(){
 const router=useRouter(),[token,setToken]=useState(""),[credentials,setCredentials]=useState<Credential[]>([]),[incoming,setIncoming]=useState<any[]>([]),[grants,setGrants]=useState<any[]>([]),[discover,setDiscover]=useState<any[]>([]),[requestModels,setRequestModels]=useState<Record<string,string>>({}),[policyDraft,setPolicyDraft]=useState<Record<string,any>>({}),[provider,setProvider]=useState("openrouter"),[label,setLabel]=useState(""),[apiKey,setApiKey]=useState(""),[accountId,setAccountId]=useState(""),[baseUrl,setBaseUrl]=useState(""),[accountDraft,setAccountDraft]=useState<Record<string,string>>({}),[labelDraft,setLabelDraft]=useState<Record<string,string>>({}),[priorityDraft,setPriorityDraft]=useState<Record<string,string>>({}),[keyDraft,setKeyDraft]=useState<Record<string,string>>({}),[baseUrlDraft,setBaseUrlDraft]=useState<Record<string,string>>({}),[enabledDraft,setEnabledDraft]=useState<Record<string,boolean>>({}),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 async function api(method="GET",body?:any){const r=await fetch("/api/ai/sharing",{method,headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:body?JSON.stringify(body):undefined});const j=await r.json();if(!r.ok)throw new Error(j.error||"Request failed");return j;}
 async function load(t:string){setToken(t);const headers={Authorization:"Bearer "+t};const [c,s]=await Promise.all([fetch("/api/ai/providers",{headers}).then(r=>r.json()),fetch("/api/ai/sharing",{headers}).then(r=>r.json())]);setCredentials(c.credentials||[]);setIncoming(s.incoming||[]);setGrants(s.grants||[]);setDiscover(s.discoverable||[]);}
 useEffect(()=>{supabase.auth.getSession().then(({data})=>{if(data.session?.access_token)void load(data.session.access_token);else router.replace("/")});},[router]);
 async function addCredential(e:React.FormEvent){e.preventDefault();setBusy(true);try{const r=await fetch("/api/ai/providers",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify({provider,label,apiKey,accountId:provider==="cloudflare"?accountId:undefined,metadata:provider==="openai-compatible"?{baseUrl}:undefined})});const j=await r.json();if(!r.ok)throw new Error(j.error);setApiKey("");setLabel("");setAccountId("");setBaseUrl("");await load(token);setMessage("Credential saved encrypted.");}catch(e){setMessage(String(e));}finally{setBusy(false)}}
 async function saveAccountId(c:Credential){const value=(accountDraft[c.id]??c.metadata?.accountId??"").trim();if(!/^[a-f0-9]{32}$/i.test(value)){setMessage("Cloudflare Account ID must be exactly 32 hexadecimal characters.");return;}try{const r=await fetch("/api/ai/providers",{method:"PATCH",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify({id:c.id,accountId:value})});const j=await r.json();if(!r.ok)throw new Error(j.error||"Could not save Account ID.");await load(token);setMessage("Cloudflare Account ID saved securely.");}catch(e){setMessage(String(e));}}
 async function saveCredential(c:Credential){
  const labelValue=(labelDraft[c.id]??c.label).trim();
  const priorityValue=Number(priorityDraft[c.id]??c.priority??100);
  if(!labelValue||labelValue.length>100||!Number.isInteger(priorityValue)||priorityValue<1||priorityValue>999){setMessage("Label must be 1–100 characters and priority must be between 1 and 999.");return;}
  const body:any={id:c.id,label:labelValue,priority:priorityValue,is_enabled:enabledDraft[c.id]??c.is_enabled};
  const replacementKey=(keyDraft[c.id]??"").trim();
  if(replacementKey)body.apiKey=replacementKey;
  if(c.provider==="cloudflare")body.accountId=(accountDraft[c.id]??c.metadata?.accountId??"").trim();
  if(c.provider==="openai-compatible")body.baseUrl=(baseUrlDraft[c.id]??c.metadata?.baseUrl??"").trim();
  try{
   const r=await fetch("/api/ai/providers",{method:"PATCH",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(body)});
   const j=await r.json();if(!r.ok)throw new Error(j.error||"Could not update credential.");
   setKeyDraft(v=>({...v,[c.id]:""}));await load(token);setMessage("Credential updated. The API key is only replaced when you entered a new one.");
  }catch(e){setMessage(e instanceof Error?e.message:String(e));}
 }
 async function deleteCredential(c:Credential){
  if(!window.confirm("Permanently delete the credential “"+c.label+"”? This cannot be undone."))return;
  try{
   const r=await fetch("/api/ai/providers",{method:"DELETE",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify({id:c.id})});
   const j=await r.json();if(!r.ok)throw new Error(j.error||"Could not delete credential.");
   await load(token);setMessage("Credential deleted.");
  }catch(e){setMessage(e instanceof Error?e.message:String(e));}
 }
 async function savePolicy(c:Credential){const d=policyDraft[c.id]||{};try{await api("POST",{action:"policy",credentialId:c.id,enabled:d.enabled??!!c.sharing_policy?.enabled,approvalMode:d.mode??c.sharing_policy?.approval_mode??"manual",allowedCapabilities:(d.capabilities??c.sharing_policy?.auto_approve_rules?.allowed_capabilities??[]),allowedModels:(d.models??c.sharing_policy?.auto_approve_rules?.allowed_models??[]),maxRequestsPerDay:d.requests!==undefined?(d.requests?Number(d.requests):undefined):(c.sharing_policy?.auto_approve_rules?.max_requests_per_day||undefined),maxTokensPerDay:d.tokens!==undefined?(d.tokens?Number(d.tokens):undefined):(c.sharing_policy?.auto_approve_rules?.max_tokens_per_day||undefined),maxDurationDays:d.days!==undefined?(d.days?Number(d.days):undefined):(c.sharing_policy?.auto_approve_rules?.max_duration_days||undefined)});await load(token);setMessage("Sharing policy updated.");}catch(e){setMessage(String(e));}}
 async function decide(action:string,requestId:string){try{await api("PATCH",{action,requestId});await load(token);setMessage("Request "+action+"d.");}catch(e){setMessage(String(e));}}
 async function requestAccess(c:any){try{const models=(requestModels[c.id]||"").split(",").map(x=>x.trim()).filter(Boolean);if(!models.length)throw new Error("Enter at least one model ID.");await api("POST",{action:"request",credentialId:c.id,capabilities:["reasoning"],models,message:"Requesting shared model access"});await load(token);setMessage("Access request submitted.");}catch(e){setMessage(String(e));}}
 async function revoke(grantId:string){try{await api("PATCH",{action:"revoke",grantId});await load(token);setMessage("Grant revoked.");}catch(e){setMessage(String(e));}}
 return <main style={{maxWidth:980,margin:"40px auto",padding:24,color:"#e7e9e4",fontFamily:"system-ui"}}>
 <button onClick={()=>router.push("/")} style={{background:"none",color:"#a7b28e",border:0,cursor:"pointer"}}>← Back to vault</button>
 <h1 style={{fontSize:32,marginBottom:6}}>AI providers & sharing</h1><p style={{color:"#9da59b"}}>Your API keys stay private. Shared access is proxied through the Vault and never reveals the key.</p><p><a href="/provider-lab" style={{color:"#a5b68c",fontWeight:650}}>Open Provider Lab → Send text, voice and files to your Vault for testing</a></p>
 {message&&<p role="status" style={{background:"#263329",padding:12,borderRadius:8}}>{message}</p>}
 <section style={{background:"#171c1b",border:"1px solid #303936",borderRadius:14,padding:20,marginTop:22}}>
 <h2>Add a provider credential</h2><form onSubmit={addCredential} style={{display:"grid",gap:10,gridTemplateColumns:"1fr 1fr"}}>
 <select value={provider} onChange={e=>setProvider(e.target.value)} style={field}><option value="openrouter">OpenRouter</option><option value="gemini">Google Gemini</option><option value="groq">Groq</option><option value="cloudflare">Cloudflare Workers AI</option><option value="openai-compatible">OpenAI-compatible</option></select>
 <input placeholder="Label (e.g. personal key)" value={label} onChange={e=>setLabel(e.target.value)} style={field} required/>
 <input placeholder="API key" type="password" autoComplete="off" value={apiKey} onChange={e=>setApiKey(e.target.value)} style={{...field,gridColumn:"1/-1"}} required/>{provider==="openai-compatible"&&<input placeholder="Public HTTPS API base URL (e.g. https://api.example.com/v1)" type="url" value={baseUrl} onChange={e=>setBaseUrl(e.target.value)} style={{...field,gridColumn:"1/-1"}} required/>}{provider==="cloudflare"&&<input placeholder="Cloudflare Account ID (32 hex characters)" value={accountId} onChange={e=>setAccountId(e.target.value.trim())} style={{...field,gridColumn:"1/-1"}} pattern="[a-fA-F0-9]{32}" title="Enter the 32-character Cloudflare Account ID" required/>}
 <button disabled={busy} style={button}>Save encrypted credential</button></form></section>
 <ProviderCredentialTests token={token} credentials={credentials}/>
 <ProviderRoutingPanel token={token} credentials={credentials}/>
 <section style={{marginTop:24}}><h2>Your credentials</h2>{credentials.map(c=><article key={c.id} style={panel}>
 <strong>{c.label}</strong> · {c.provider} <span style={{color:"#a3ad9e"}}> · {c.is_enabled?"Enabled":"Disabled"}</span>
 <div style={{display:"grid",gridTemplateColumns:"2fr 1fr",gap:8,marginTop:12}}>
  <label>Credential label<input value={labelDraft[c.id]??c.label} onChange={e=>setLabelDraft(v=>({...v,[c.id]:e.target.value}))} maxLength={100} style={field}/></label>
  <label>Priority (lower runs first)<input type="number" min="1" max="999" value={priorityDraft[c.id]??String(c.priority??100)} onChange={e=>setPriorityDraft(v=>({...v,[c.id]:e.target.value}))} style={field}/></label>
  <label style={{gridColumn:"1/-1"}}>Replace API key (leave blank to keep current key)<input type="password" autoComplete="new-password" value={keyDraft[c.id]??""} onChange={e=>setKeyDraft(v=>({...v,[c.id]:e.target.value}))} placeholder="New API key" style={field}/></label>
  {c.provider==="openai-compatible"&&<label style={{gridColumn:"1/-1"}}>Public HTTPS base URL<input type="url" value={baseUrlDraft[c.id]??c.metadata?.baseUrl??""} onChange={e=>setBaseUrlDraft(v=>({...v,[c.id]:e.target.value}))} style={field}/></label>}
  {c.provider==="cloudflare"&&<label style={{gridColumn:"1/-1"}}>Cloudflare Account ID<input value={accountDraft[c.id]??c.metadata?.accountId??""} onChange={e=>setAccountDraft(v=>({...v,[c.id]:e.target.value.trim()}))} pattern="[a-fA-F0-9]{32}" style={field}/></label>}
  <label style={{gridColumn:"1/-1"}}><input type="checkbox" checked={enabledDraft[c.id]??c.is_enabled} onChange={e=>setEnabledDraft(v=>({...v,[c.id]:e.target.checked}))}/> Enable this credential for model routes</label>
  <div style={{gridColumn:"1/-1",display:"flex",gap:8,flexWrap:"wrap"}}>
   <button style={button} onClick={()=>void saveCredential(c)}>Save credential changes</button>
   <button style={{...button,background:"#3a2c2c",color:"#f1c6c6"}} onClick={()=>void deleteCredential(c)}>Delete credential</button>
  </div>
 </div>
 <div style={{display:"grid",gap:10,marginTop:12}}>
 <label><input type="checkbox" checked={policyDraft[c.id]?.enabled??!!c.sharing_policy?.enabled} onChange={e=>setPolicyDraft(v=>({...v,[c.id]:{...v[c.id],enabled:e.target.checked}}))}/> Allow sharing requests</label>
 <select value={policyDraft[c.id]?.mode??c.sharing_policy?.approval_mode??"manual"} onChange={e=>setPolicyDraft(v=>({...v,[c.id]:{...v[c.id],mode:e.target.value}}))} style={field}><option value="manual">Manual approval</option><option value="automatic">Automatic (rules)</option><option value="both">Both (automatic when rules match, otherwise manual)</option></select>
 <label>Auto-approval capabilities (comma separated)<input value={(policyDraft[c.id]?.capabilities??c.sharing_policy?.auto_approve_rules?.allowed_capabilities??[]).join(",")} onChange={e=>setPolicyDraft(v=>({...v,[c.id]:{...v[c.id],capabilities:e.target.value.split(",").map(x=>x.trim()).filter(Boolean)}}))} placeholder="reasoning, classification" style={field}/></label>
 <label>Auto-approval model IDs (comma separated)<input value={(policyDraft[c.id]?.models??c.sharing_policy?.auto_approve_rules?.allowed_models??[]).join(",")} onChange={e=>setPolicyDraft(v=>({...v,[c.id]:{...v[c.id],models:e.target.value.split(",").map(x=>x.trim()).filter(Boolean)}}))} placeholder="provider/model-id" style={field}/></label>
 <div style={{display:"grid",gridTemplateColumns:"repeat(3,minmax(0,1fr))",gap:8}}>
 <label>Max requests/day<input type="number" min="1" value={policyDraft[c.id]?.requests??(c.sharing_policy?.auto_approve_rules?.max_requests_per_day||"")} onChange={e=>setPolicyDraft(v=>({...v,[c.id]:{...v[c.id],requests:e.target.value}}))} style={field}/></label>
 <label>Max tokens/day<input type="number" min="1" value={policyDraft[c.id]?.tokens??(c.sharing_policy?.auto_approve_rules?.max_tokens_per_day||"")} onChange={e=>setPolicyDraft(v=>({...v,[c.id]:{...v[c.id],tokens:e.target.value}}))} style={field}/></label>
 <label>Max duration (days)<input type="number" min="1" max="365" value={policyDraft[c.id]?.days??(c.sharing_policy?.auto_approve_rules?.max_duration_days||"")} onChange={e=>setPolicyDraft(v=>({...v,[c.id]:{...v[c.id],days:e.target.value}}))} style={field}/></label>
 </div>
 <button style={button} onClick={()=>savePolicy(c)}>Save sharing policy</button>
 </div></article>)}{!credentials.length&&<p style={{color:"#a0a99e"}}>No credentials added yet.</p>}</section>
 <section style={{marginTop:24}}><h2>Discover shared credentials</h2>{discover.map(c=><article key={c.id} style={panel}><strong>{c.label}</strong> · {c.provider}<p style={{color:"#a3ad9e"}}>Owner: {c.owner_user_id} · approval: {c.approval_mode}</p><input value={requestModels[c.id]||""} onChange={e=>setRequestModels(v=>({...v,[c.id]:e.target.value}))} placeholder="Allowed model IDs, comma separated" style={field}/><button style={button} onClick={()=>requestAccess(c)}>Request access</button></article>)}{!discover.length&&<p style={{color:"#a0a99e"}}>No credentials are currently shared.</p>}</section>
 <section style={{marginTop:24}}><h2>Incoming access requests</h2>{incoming.map(r=><article key={r.id} style={panel}><strong>{r.requester_user_id}</strong><p>Capabilities: {r.requested_capabilities.join(", ")} · Models: {r.requested_models.join(", ")}</p><button style={button} onClick={()=>decide("approve",r.id)}>Approve</button> <button style={button} onClick={()=>decide("reject",r.id)}>Reject</button></article>)}{!incoming.length&&<p style={{color:"#a0a99e"}}>No pending requests.</p>}</section>
 <section style={{marginTop:24}}><h2>Active grants</h2>{grants.map(g=><article key={g.id} style={panel}>{g.owner_user_id=== (undefined)?"":""}<p>Credential {g.credential_id} · {g.grantee_user_id===undefined?"":g.grantee_user_id===g.grantee_user_id?"Shared access":""}</p><p>{g.allowed_capabilities.join(", ")} · {g.allowed_models.join(", ")}</p>{g.is_active&&<button style={button} onClick={()=>revoke(g.id)}>Revoke</button>}</article>)}{!grants.length&&<p style={{color:"#a0a99e"}}>No active grants.</p>}</section>
 </main>
}
const field:any={background:"#0f1413",color:"#e7e9e4",border:"1px solid #414b45",padding:11,borderRadius:8,minWidth:0};
const button:any={background:"#a5b68c",color:"#121812",border:0,padding:"10px 14px",borderRadius:8,cursor:"pointer",fontWeight:650};
const panel:any={background:"#171c1b",border:"1px solid #303936",borderRadius:12,padding:16,marginTop:10};
