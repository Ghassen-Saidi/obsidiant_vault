"use client";
import {useEffect,useState} from "react";
type Credential={id:string;provider:string;label:string;is_enabled:boolean};
type Model={id:string;name:string;description?:string};
type Route={capability:string;primary_credential_id:string;primary_model:string;fallback_chain:Array<{credentialId:string;model:string}>};
const capabilities=["reasoning","text_to_speech"] as const;
const defaultVoices={"en-US":"Kore","fr-FR":"Aoede","ar-EG":"Schedar"};
export default function ModelRouteSettings({token,credentials}:{token:string;credentials:Credential[]}){
 const [routes,setRoutes]=useState<Route[]>([]),[selection,setSelection]=useState<Record<string,{credentialId:string;model:string;fallbackCredentialId:string;fallbackModel:string}>>({}),[models,setModels]=useState<Record<string,Model[]>>({}),[busy,setBusy]=useState(""),[message,setMessage]=useState("");
 async function request(url:string,method="GET",body?:unknown){const r=await fetch(url,{method,headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:body?JSON.stringify(body):undefined});const j=await r.json();if(!r.ok)throw new Error(j.error||"Request failed");return j;}
 async function load(){const j=await request("/api/ai/routes");setRoutes(j.routes||[]);}
 useEffect(()=>{if(token)void load().catch(e=>setMessage(String(e)));},[token]);
 async function loadModels(id:string){setBusy("models:"+id);try{const j=await request("/api/ai/providers/models","POST",{credentialId:id});setModels(old=>({...old,[id]:j.models||[]}));}catch(e){setMessage(String(e));}finally{setBusy("");}}
 async function save(capability:"reasoning"|"text_to_speech"){
  const s=selection[capability];if(!s?.credentialId||!s.model){setMessage("Choose a credential and model first.");return;}
  setBusy(capability);try{const fallbackChain=s.fallbackCredentialId&&s.fallbackModel?[{credentialId:s.fallbackCredentialId,model:s.fallbackModel}]:[];
   await request("/api/ai/routes","PUT",{capability,primaryCredentialId:s.credentialId,primaryModel:s.model,fallbackChain});await load();setMessage(capability==="reasoning"?"Reasoning route saved.":"Gemini TTS route saved.");
  }catch(e){setMessage(String(e));}finally{setBusy("");}
 }
 function current(cap:string){const r=routes.find(x=>x.capability===cap);return r?{credentialId:r.primary_credential_id,model:r.primary_model,fallbackCredentialId:r.fallback_chain?.[0]?.credentialId||"",fallbackModel:r.fallback_chain?.[0]?.model||""}:{credentialId:"",model:"",fallbackCredentialId:"",fallbackModel:""};}
 function get(cap:"reasoning"|"text_to_speech"){return selection[cap]??current(cap);}
 function update(cap:"reasoning"|"text_to_speech",patch:Partial<ReturnType<typeof get>>){setSelection(old=>({...old,[cap]:{...get(cap),...patch}}));}
 const eligible=(cap:string)=>credentials.filter(c=>c.is_enabled&&(cap==="text_to_speech"?c.provider==="gemini":["gemini","openrouter","groq"].includes(c.provider)));
 return <section style={{background:"#171c1b",border:"1px solid #303936",borderRadius:14,padding:20,marginTop:22,color:"#e7e9e4"}}>
 <h2 style={{marginTop:0}}>Jarvis model routes</h2><p style={{color:"#a3ad9e"}}>Choose a primary model and a controlled fallback. Keys are decrypted only on the server. OpenRouter reasoning fallbacks must use free models.</p>
 {message&&<p role="status" style={{background:"#263329",padding:10,borderRadius:8}}>{message}</p>}
 {capabilities.map(cap=>{
 const s=get(cap),options=eligible(cap);
 return <div key={cap} style={{borderTop:"1px solid #303936",paddingTop:14,marginTop:14}}>
 <h3>{cap==="reasoning"?"Reasoning":"Text-to-speech (Gemini)"}</h3>
 <label style={{display:"block",marginBottom:8}}>Primary credential<select value={s.credentialId} onChange={e=>{update(cap,{credentialId:e.target.value,model:""});if(e.target.value)void loadModels(e.target.value)}} style={field}><option value="">Select credential</option>{options.map(c=><option key={c.id} value={c.id}>{c.provider} · {c.label}</option>)}</select></label>
 <button style={button} disabled={!s.credentialId||busy==="models:"+s.credentialId} onClick={()=>void loadModels(s.credentialId)}> {busy==="models:"+s.credentialId?"Loading…":"Load available models"} </button>
 <label style={{display:"block",marginTop:8}}>Primary model<select value={s.model} onChange={e=>update(cap,{model:e.target.value})} style={field}><option value="">Select model</option>{(models[s.credentialId]||[]).map(m=><option key={m.id} value={m.id}>{m.id}</option>)}</select></label>
 {cap==="reasoning"&&<><label style={{display:"block",marginTop:8}}>OpenRouter fallback credential<select value={s.fallbackCredentialId} onChange={e=>{update(cap,{fallbackCredentialId:e.target.value,fallbackModel:""});if(e.target.value)void loadModels(e.target.value)}} style={field}><option value="">No fallback</option>{options.filter(c=>c.provider==="openrouter").map(c=><option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
 <label style={{display:"block",marginTop:8}}>Fallback model (free tier only)<select value={s.fallbackModel} onChange={e=>update(cap,{fallbackModel:e.target.value})} style={field}><option value="">Select free model</option>{(models[s.fallbackCredentialId]||[]).filter(m=>m.id.endsWith(":free")).map(m=><option key={m.id} value={m.id}>{m.id}</option>)}</select></label></>}
 {cap==="text_to_speech"&&<p style={{color:"#a3ad9e",fontSize:13}}>Language defaults: English (en-US) · {defaultVoices["en-US"]}; French (fr-FR) · {defaultVoices["fr-FR"]}; Arabic (ar-EG) · {defaultVoices["ar-EG"]}. Tunisian Arabic needs voice-quality testing.</p>}
 <button style={button} disabled={busy===cap||!s.model} onClick={()=>void save(cap)}>{busy===cap?"Saving…":"Save "+cap+" route"}</button>
 {routes.some(r=>r.capability===cap)&&<span style={{marginLeft:10,color:"#9eae8d"}}>Saved</span>}
 </div>})}
 </section>
}
const field:any={display:"block",width:"100%",background:"#0f1413",color:"#e7e9e4",border:"1px solid #414b45",padding:10,borderRadius:8,marginTop:5};
const button:any={background:"#a5b68c",color:"#121812",border:0,padding:"9px 12px",borderRadius:8,cursor:"pointer",fontWeight:650,marginTop:8};
