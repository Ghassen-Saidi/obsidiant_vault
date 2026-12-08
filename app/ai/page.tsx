"use client";
import {useEffect,useState} from "react";
import {useRouter} from "next/navigation";
import {getSupabase} from "@/lib/supabase";
const supabase=getSupabase();
type Credential={id:string;provider:string;label:string;is_enabled:boolean;sharing_policy:any};
export default function AISettings(){
 const router=useRouter(),[token,setToken]=useState(""),[credentials,setCredentials]=useState<Credential[]>([]),[incoming,setIncoming]=useState<any[]>([]),[grants,setGrants]=useState<any[]>([]),[discover,setDiscover]=useState<any[]>([]),[requestModels,setRequestModels]=useState<Record<string,string>>({}),[provider,setProvider]=useState("openrouter"),[label,setLabel]=useState(""),[apiKey,setApiKey]=useState(""),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 async function api(method="GET",body?:any){const r=await fetch("/api/ai/sharing",{method,headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:body?JSON.stringify(body):undefined});const j=await r.json();if(!r.ok)throw new Error(j.error||"Request failed");return j;}
 async function load(t:string){setToken(t);const headers={Authorization:"Bearer "+t};const [c,s]=await Promise.all([fetch("/api/ai/providers",{headers}).then(r=>r.json()),fetch("/api/ai/sharing",{headers}).then(r=>r.json())]);setCredentials(c.credentials||[]);setIncoming(s.incoming||[]);setGrants(s.grants||[]);setDiscover(s.discoverable||[]);}
 useEffect(()=>{supabase.auth.getSession().then(({data})=>{if(data.session?.access_token)void load(data.session.access_token);else router.replace("/")});},[router]);
 async function addCredential(e:React.FormEvent){e.preventDefault();setBusy(true);try{const r=await fetch("/api/ai/providers",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify({provider,label,apiKey})});const j=await r.json();if(!r.ok)throw new Error(j.error);setApiKey("");setLabel("");await load(token);setMessage("Credential saved encrypted.");}catch(e){setMessage(String(e));}finally{setBusy(false)}}
 async function savePolicy(c:Credential,enabled:boolean,mode:string){try{await api("POST",{action:"policy",credentialId:c.id,enabled,approvalMode:mode,allowedCapabilities:["reasoning"],allowedModels:[]});await load(token);setMessage("Sharing policy updated.");}catch(e){setMessage(String(e));}}
 async function decide(action:string,requestId:string){try{await api("PATCH",{action,requestId});await load(token);setMessage("Request "+action+"d.");}catch(e){setMessage(String(e));}}
 async function requestAccess(c:any){try{const models=(requestModels[c.id]||"").split(",").map(x=>x.trim()).filter(Boolean);if(!models.length)throw new Error("Enter at least one model ID.");await api("POST",{action:"request",credentialId:c.id,capabilities:["reasoning"],models,message:"Requesting shared model access"});await load(token);setMessage("Access request submitted.");}catch(e){setMessage(String(e));}}
 async function revoke(grantId:string){try{await api("PATCH",{action:"revoke",grantId});await load(token);setMessage("Grant revoked.");}catch(e){setMessage(String(e));}}
 return <main style={{maxWidth:980,margin:"40px auto",padding:24,color:"#e7e9e4",fontFamily:"system-ui"}}>
 <button onClick={()=>router.push("/")} style={{background:"none",color:"#a7b28e",border:0,cursor:"pointer"}}>← Back to vault</button>
 <h1 style={{fontSize:32,marginBottom:6}}>AI providers & sharing</h1><p style={{color:"#9da59b"}}>Your API keys stay private. Shared access is proxied through the Vault and never reveals the key.</p>
 {message&&<p role="status" style={{background:"#263329",padding:12,borderRadius:8}}>{message}</p>}
 <section style={{background:"#171c1b",border:"1px solid #303936",borderRadius:14,padding:20,marginTop:22}}>
 <h2>Add a provider credential</h2><form onSubmit={addCredential} style={{display:"grid",gap:10,gridTemplateColumns:"1fr 1fr"}}>
 <select value={provider} onChange={e=>setProvider(e.target.value)} style={field}><option value="openrouter">OpenRouter</option><option value="gemini">Google Gemini</option><option value="groq">Groq</option><option value="cloudflare">Cloudflare Workers AI</option><option value="openai-compatible">OpenAI-compatible</option></select>
 <input placeholder="Label (e.g. personal key)" value={label} onChange={e=>setLabel(e.target.value)} style={field} required/>
 <input placeholder="API key" type="password" autoComplete="off" value={apiKey} onChange={e=>setApiKey(e.target.value)} style={{...field,gridColumn:"1/-1"}} required/>
 <button disabled={busy} style={button}>Save encrypted credential</button></form></section>
 <section style={{marginTop:24}}><h2>Your credentials</h2>{credentials.map(c=><article key={c.id} style={panel}>
 <strong>{c.label}</strong> · {c.provider} <span style={{color:"#a3ad9e"}}> · {c.is_enabled?"Enabled":"Disabled"}</span>
 <div style={{display:"flex",gap:12,alignItems:"center",flexWrap:"wrap",marginTop:12}}>
 <label><input type="checkbox" checked={!!c.sharing_policy?.enabled} onChange={e=>savePolicy(c,e.target.checked,c.sharing_policy?.approval_mode||"both")}/> Allow sharing requests</label>
 <select value={c.sharing_policy?.approval_mode||"manual"} onChange={e=>savePolicy(c,!!c.sharing_policy?.enabled,e.target.value)} style={field}><option value="manual">Manual approval</option><option value="automatic">Automatic (rules)</option><option value="both">Both</option></select>
 </div></article>)}{!credentials.length&&<p style={{color:"#a0a99e"}}>No credentials added yet.</p>}</section>
 <section style={{marginTop:24}}><h2>Discover shared credentials</h2>{discover.map(c=><article key={c.id} style={panel}><strong>{c.label}</strong> · {c.provider}<p style={{color:"#a3ad9e"}}>Owner: {c.owner_user_id} · approval: {c.approval_mode}</p><input value={requestModels[c.id]||""} onChange={e=>setRequestModels(v=>({...v,[c.id]:e.target.value}))} placeholder="Allowed model IDs, comma separated" style={field}/><button style={button} onClick={()=>requestAccess(c)}>Request access</button></article>)}{!discover.length&&<p style={{color:"#a0a99e"}}>No credentials are currently shared.</p>}</section>
 <section style={{marginTop:24}}><h2>Incoming access requests</h2>{incoming.map(r=><article key={r.id} style={panel}><strong>{r.requester_user_id}</strong><p>Capabilities: {r.requested_capabilities.join(", ")} · Models: {r.requested_models.join(", ")}</p><button style={button} onClick={()=>decide("approve",r.id)}>Approve</button> <button style={button} onClick={()=>decide("reject",r.id)}>Reject</button></article>)}{!incoming.length&&<p style={{color:"#a0a99e"}}>No pending requests.</p>}</section>
 <section style={{marginTop:24}}><h2>Active grants</h2>{grants.map(g=><article key={g.id} style={panel}>{g.owner_user_id=== (undefined)?"":""}<p>Credential {g.credential_id} · {g.grantee_user_id===undefined?"":g.grantee_user_id===g.grantee_user_id?"Shared access":""}</p><p>{g.allowed_capabilities.join(", ")} · {g.allowed_models.join(", ")}</p>{g.is_active&&<button style={button} onClick={()=>revoke(g.id)}>Revoke</button>}</article>)}{!grants.length&&<p style={{color:"#a0a99e"}}>No active grants.</p>}</section>
 </main>
}
const field:any={background:"#0f1413",color:"#e7e9e4",border:"1px solid #414b45",padding:11,borderRadius:8,minWidth:0};
const button:any={background:"#a5b68c",color:"#121812",border:0,padding:"10px 14px",borderRadius:8,cursor:"pointer",fontWeight:650};
const panel:any={background:"#171c1b",border:"1px solid #303936",borderRadius:12,padding:16,marginTop:10};
