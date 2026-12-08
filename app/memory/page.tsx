"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getSupabase } from "@/lib/supabase";

type ApprovalSettings = {\n require_sensitive_review:boolean; require_personal_review:boolean; require_project_review:boolean; require_episodic_review:boolean;\n require_low_confidence_review:boolean; require_untrusted_source_review:boolean; require_document_review:boolean; require_conversation_review:boolean;\n require_trusted_assessment:boolean; minimum_auto_approval_confidence:number;\n};\ntype Memory = {
 id:string; title:string; memory_type:string; content:string; summary:string|null; confidence:number;
 status:string; source_type:string; source_ref:string|null; source_note_id:string|null; tags:string[];
 created_at:string; updated_at:string; reviewed_at:string|null;
};
const supabase=getSupabase();
const types=["all","personal","knowledge","project","episodic","operational"];
const statuses=["all","draft","active","archived","superseded"];
const styles:Record<string,React.CSSProperties>={
 page:{minHeight:"100vh",background:"#0b0d10",color:"#e9edf1",padding:"clamp(20px,5vw,56px)",maxWidth:1120,margin:"0 auto",fontFamily:"Arial,sans-serif"},
 panel:{background:"#11161b",border:"1px solid #252c34",borderRadius:13,padding:20,marginTop:18},
 button:{border:0,borderRadius:8,background:"#c5f36b",color:"#11170a",padding:"9px 13px",fontWeight:700,cursor:"pointer"},
 secondary:{border:"1px solid #39434c",borderRadius:8,background:"#171c22",color:"#d4dce2",padding:"8px 12px",cursor:"pointer"},
 input:{width:"100%",background:"#0c1014",border:"1px solid #2a333c",borderRadius:8,color:"#fff",padding:11,outline:"none"},
 muted:{color:"#89939f",fontSize:13,lineHeight:1.6},
 card:{border:"1px solid #252c34",borderRadius:10,padding:16,marginTop:10,background:"#0e1318"},
};
export default function MemoryPage(){
 const [userId,setUserId]=useState<string|null>(null);
 const [memories,setMemories]=useState<Memory[]>([]);
 const [loading,setLoading]=useState(true);
 const [busy,setBusy]=useState<string|null>(null);
 const [message,setMessage]=useState("");
 const [search,setSearch]=useState("");
 const [status,setStatus]=useState("draft");
 const [type,setType]=useState("all");
 const [uploading,setUploading]=useState(false);
 const [captureTitle,setCaptureTitle]=useState("");
 const [captureContent,setCaptureContent]=useState("");
 const [capturing,setCapturing]=useState(false);\n const [approvalSettings,setApprovalSettings]=useState<ApprovalSettings|null>(null);\n const [savingSettings,setSavingSettings]=useState(false);
 const load=useCallback(async()=>{
  const {data}=await supabase.auth.getSession();const user=data.session?.user;
  if(!user){setUserId(null);setMemories([]);setLoading(false);return;}
  setUserId(user.id);
  const token=data.session?.access_token;
  if(token){const response=await fetch("/api/memory/approval-settings",{headers:{Authorization:"Bearer "+token}});if(response.ok){const payload=await response.json();setApprovalSettings(payload.settings);}}
  const {data:rows,error}=await supabase.from("memory_items").select("id,title,memory_type,content,summary,confidence,status,source_type,source_ref,source_note_id,tags,created_at,updated_at,reviewed_at").eq("user_id",user.id).order("updated_at",{ascending:false}).limit(500);
  if(error)setMessage(error.message);else setMemories((rows??[]) as Memory[]);
  setLoading(false);
 },[]);
 useEffect(()=>{void load();const {data:listener}=supabase.auth.onAuthStateChange(()=>{void load();});return()=>listener.subscription.unsubscribe();},[load]);
 const visible=useMemo(()=>memories.filter(m=>(status==="all"||m.status===status)&&(type==="all"||m.memory_type===type)&&(!search||[m.title,m.content,m.summary??"",m.tags.join(" ")].join(" ").toLowerCase().includes(search.toLowerCase()))),[memories,status,type,search]);
 const saveApprovalSettings=async(next:ApprovalSettings)=>{\n  setSavingSettings(true);setMessage("");\n  try{const {data}=await supabase.auth.getSession();const token=data.session?.access_token;if(!token)throw new Error("Sign in again to change approval settings.");\n   const response=await fetch("/api/memory/approval-settings",{method:"PUT",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(next)});const payload=await response.json();if(!response.ok)throw new Error(payload.error||"Could not save settings.");setApprovalSettings(payload.settings);setMessage("Approval settings saved.");\n  }catch(error){setMessage(error instanceof Error?error.message:"Could not save settings.");}finally{setSavingSettings(false);}\n };\n const toggleApprovalRule=(key:keyof ApprovalSettings,value:boolean)=>{if(!approvalSettings)return;const next={...approvalSettings,[key]:value};setApprovalSettings(next);void saveApprovalSettings(next);};\n const uploadDocument=async(file:File)=>{
  setUploading(true);setMessage("");
  try{const {data}=await supabase.auth.getSession();const token=data.session?.access_token;if(!token)throw new Error("Sign in again to upload.");
   const body=new FormData();body.append("file",file);
   const response=await fetch("/api/ingest/document",{method:"POST",headers:{Authorization:"Bearer "+token},body});
   const payload=await response.json();if(!response.ok)throw new Error(payload.error||"Document upload failed.");
   setMessage("Document uploaded and extracted. It is saved as a draft for your review.");await load();
  }catch(error){setMessage(error instanceof Error?error.message:"Document upload failed.");}finally{setUploading(false);}
 };
 const captureConversation=async()=>{
  setCapturing(true);setMessage("");
  try{const {data}=await supabase.auth.getSession();const token=data.session?.access_token;if(!token)throw new Error("Sign in again to save a conversation.");
   const response=await fetch("/api/ingest/conversation",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify({title:captureTitle,content:captureContent,memoryType:"episodic",confidence:0.8})});
   const payload=await response.json();if(!response.ok)throw new Error(payload.error||"Conversation capture failed.");
   setCaptureTitle("");setCaptureContent("");setMessage("Conversation memory saved as a draft for your review.");await load();
  }catch(error){setMessage(error instanceof Error?error.message:"Conversation capture failed.");}finally{setCapturing(false);}
 };
 const review=async(m:Memory,next:"active"|"archived")=>{
  if(!userId)return;setBusy(m.id);setMessage("");
  const {error}=await supabase.from("memory_items").update({status:next,reviewed_at:new Date().toISOString()}).eq("id",m.id).eq("user_id",userId);
  setBusy(null);if(error)setMessage(error.message);else{setMessage(next==="active"?"Memory approved and activated.":"Memory archived.");await load();}
 };
 if(loading)return <main style={styles.page}>Loading memory…</main>;
 if(!userId)return <main style={styles.page}><section style={styles.panel}><h1>Sign in required</h1><p style={styles.muted}>Sign in to review your vault memories.</p><Link href="/">Return to vault</Link></section></main>;
 return <main style={styles.page}>
  <header style={{display:"flex",justifyContent:"space-between",alignItems:"flex-end",gap:16,flexWrap:"wrap"}}>
   <div><Link href="/" style={{color:"#c5f36b",textDecoration:"none"}}>← Back to vault</Link><p style={{fontSize:11,letterSpacing:2,color:"#c5f36b",marginTop:22}}>JARVIS / MEMORY ENGINE</p><h1 style={{fontSize:34,margin:"8px 0"}}>Memory review</h1><p style={styles.muted}>Inspect what agents remember, approve useful facts, and archive outdated information.</p></div>
   <Link href="/agents" style={{color:"#b7c3cc"}}>Agent settings →</Link>
  </header>
  {message&&<p role="status" style={{...styles.panel,borderColor:"#52683d"}}>{message}</p>}
  <section style={styles.panel}>
   <h2 style={{fontSize:19,marginTop:0}}>Approval and security rules</h2>
   <p style={styles.muted}>Each requirement can be independently enabled. Changes affect new memories; existing drafts remain drafts.</p>
   {!approvalSettings?<p style={styles.muted}>Loading settings…</p>:<>
    {([
      ["require_sensitive_review","Sensitive information"],["require_personal_review","Personal memories"],
      ["require_project_review","Project memories"],["require_episodic_review","Episodic memories"],
      ["require_low_confidence_review","Low-confidence memories"],["require_untrusted_source_review","Untrusted sources"],
      ["require_document_review","Uploaded documents"],["require_conversation_review","Conversation captures"],
      ["require_trusted_assessment","Trusted classifier assessment"],
    ] as Array<[keyof ApprovalSettings,string]>).map(([key,label])=><label key={key} style={{display:"flex",justifyContent:"space-between",padding:"10px 0",gap:12,borderBottom:"1px solid #252c34"}}><span>{label}</span><input type="checkbox" checked={Boolean(approvalSettings[key])} disabled={savingSettings} onChange={e=>toggleApprovalRule(key,e.target.checked)}/></label>)}
    <label style={{display:"block",paddingTop:14}}>Minimum classifier confidence: {Math.round(approvalSettings.minimum_auto_approval_confidence*100)}%
     <input type="range" min="0.5" max="1" step="0.01" value={approvalSettings.minimum_auto_approval_confidence} disabled={savingSettings} onChange={e=>{const next={...approvalSettings,minimum_auto_approval_confidence:Number(e.target.value)};setApprovalSettings(next);}} onMouseUp={()=>approvalSettings&&void saveApprovalSettings(approvalSettings)} onTouchEnd={()=>approvalSettings&&void saveApprovalSettings(approvalSettings)} style={{width:"100%"}}/>
    </label>
   </>}
  </section>
  <section style={styles.panel}>
   <div style={{display:"flex",gap:10,flexWrap:"wrap",marginBottom:12}}>
    <div style={{flex:"2 1 220px"}}><input style={styles.input} value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search memories…"/></div>
    <select style={{...styles.input,flex:"1 1 130px"}} value={status} onChange={e=>setStatus(e.target.value)}>{statuses.map(v=><option key={v} value={v}>{v==="all"?"All statuses":v}</option>)}</select>
    <select style={{...styles.input,flex:"1 1 150px"}} value={type} onChange={e=>setType(e.target.value)}>{types.map(v=><option key={v} value={v}>{v==="all"?"All categories":v}</option>)}</select>
   </div>
   <p style={styles.muted}>{visible.length} memories · {memories.filter(m=>m.status==="draft").length} awaiting review</p>
   {visible.length===0?<p style={styles.muted}>No memories match these filters. Agents can save new memories through the memory MCP endpoint.</p>:visible.map(m=><article key={m.id} style={styles.card}>
    <div style={{display:"flex",justifyContent:"space-between",gap:12,flexWrap:"wrap"}}>
     <div><span style={{fontSize:10,color:"#c5f36b",textTransform:"uppercase",letterSpacing:1}}>{m.memory_type}</span><h2 style={{fontSize:18,margin:"6px 0"}}>{m.title}</h2></div>
     <span style={{fontSize:11,color:m.status==="draft"?"#f1c56b":"#aab5bf"}}>{m.status.toUpperCase()}</span>
    </div>
    <p style={{whiteSpace:"pre-wrap",lineHeight:1.65,fontSize:13,color:"#c5cdd5"}}>{m.content}</p>
    {m.summary&&<p style={styles.muted}>Summary: {m.summary}</p>}
    <p style={styles.muted}>Confidence {Math.round(Number(m.confidence)*100)}% · Source: {m.source_type}{m.source_ref?" · "+m.source_ref:""} · Updated {new Date(m.updated_at).toLocaleString()}</p>
    {m.tags?.length>0&&<p style={{fontSize:11,color:"#9caf87"}}>{m.tags.map(t=>"#"+t).join("  ")}</p>}
    <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:12}}>
     {m.status!=="active"&&<button style={styles.button} disabled={busy===m.id} onClick={()=>void review(m,"active")}>{busy===m.id?"Saving…":m.status==="draft"?"Approve memory":"Restore memory"}</button>}
     {m.status!=="archived"&&<button style={styles.secondary} disabled={busy===m.id} onClick={()=>void review(m,"archived")}>Archive</button>}
     {m.source_note_id&&<span style={{...styles.muted,alignSelf:"center"}}>Linked to source note {m.source_note_id}</span>}
    </div>
   </article>)}
  </section>
 </main>;
}
