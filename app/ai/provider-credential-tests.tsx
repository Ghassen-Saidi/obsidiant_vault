"use client";
import {useState} from "react";
type Credential={id:string;provider:string;label:string;is_enabled:boolean;metadata?:Record<string,any>;last_test_status?:string|null;last_tested_at?:string|null};
export default function ProviderCredentialTests({token,credentials}:{token:string;credentials:Credential[]}){
 const [busy,setBusy]=useState(false),[results,setResults]=useState<Record<string,{success:boolean;message:string;modelCount?:number;testedModel?:string}>>({}),[summary,setSummary]=useState("");
 async function test(c:Credential){
  const response=await fetch("/api/ai/providers/test",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify({id:c.id})});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||"Test request failed.");
  const result={success:!!data.success,message:data.success?data.message:data.error||"Provider test failed.",modelCount:data.modelCount,testedModel:data.testedModel};
  setResults(old=>({...old,[c.id]:result}));
  return result;
 }
 async function testAll(){
  const eligible=credentials.filter(c=>c.is_enabled&&["openrouter","gemini","groq","cloudflare","openai-compatible"].includes(c.provider));
  setBusy(true);setSummary("");
  let passed=0,failed=0;
  for(let i=0;i<eligible.length;i++){
   const c=eligible[i];
   try{const r=await test(c);if(r.success)passed++;else failed++;}
   catch(e){failed++;setResults(old=>({...old,[c.id]:{success:false,message:e instanceof Error?e.message:"Test failed."}}));}
   setSummary("Testing "+(i+1)+" of "+eligible.length+" · "+passed+" passed · "+failed+" failed");
  }
  setSummary("Completed: "+passed+" passed, "+failed+" failed. Each test includes model discovery and a small inference request where a text model is available.");
  setBusy(false);
 }
 return <section style={{background:"#171c1b",border:"1px solid #303936",borderRadius:14,padding:20,marginTop:22}}>
  <h2 style={{marginTop:0}}>Provider connectivity tests</h2>
  <p style={{color:"#a3ad9e"}}>Tests each enabled credential independently. For Cloudflare, the test checks Account ID/token access, discovers a text-generation model, and sends a small inference request. For every provider, this also attempts a small live text-generation request. It validates one credential and one compatible model, not the full capability routes or fallback order.</p>
  <button disabled={busy||!credentials.some(c=>c.is_enabled&&["openrouter","gemini","groq","cloudflare"].includes(c.provider))} onClick={()=>void testAll()} style={{background:"#a5b68c",color:"#121812",border:0,padding:"10px 14px",borderRadius:8,cursor:"pointer",fontWeight:650,opacity:busy ? 0.6 : 1}}>{busy?"Testing…":"Test all enabled provider credentials"}</button>
  {summary&&<p role="status" style={{color:"#cbd5c0"}}>{summary}</p>}
  <div style={{display:"grid",gap:8,marginTop:14}}>
   {credentials.map(c=><div key={c.id} style={{display:"flex",gap:12,alignItems:"center",justifyContent:"space-between",borderTop:"1px solid #303936",paddingTop:9}}>
    <div><strong>{c.label}</strong><div style={{fontSize:12,color:"#a3ad9e"}}>{c.provider} · {results[c.id]?(results[c.id].success?"Passed · "+results[c.id].testedModel+" · "+results[c.id].modelCount+" models":"Failed · "+results[c.id].message):c.last_test_status?("Last test: "+c.last_test_status):"Not tested"}</div></div>
    <button disabled={busy||!c.is_enabled||!["openrouter","gemini","groq","cloudflare"].includes(c.provider)} onClick={async()=>{setBusy(true);try{await test(c)}catch(e){setResults(old=>({...old,[c.id]:{success:false,message:e instanceof Error?e.message:"Test failed."}}))}finally{setBusy(false)}}} style={{background:"#28332c",color:"#dce7d7",border:"1px solid #53614f",padding:"7px 10px",borderRadius:7,cursor:"pointer",opacity:(busy||!c.is_enabled||!["openrouter","gemini","groq","cloudflare"].includes(c.provider)) ? 0.5 : 1}}>Test key</button>
   </div>)}
  </div>
 </section>
}
