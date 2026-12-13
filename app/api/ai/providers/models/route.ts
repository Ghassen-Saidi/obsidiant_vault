import { z } from "zod";
import { authenticateVaultRequest, listModelsForCredential } from "@/lib/ai/provider-vault";
export const runtime="nodejs";export const dynamic="force-dynamic";
export async function POST(request:Request){
 try{const auth=await authenticateVaultRequest(request);if("error"in auth)return Response.json({error:auth.error},{status:auth.status});
 const body=z.object({credentialId:z.string().uuid()}).safeParse(await request.json());if(!body.success)return Response.json({error:"Valid credential id required."},{status:400});
 const models=await listModelsForCredential(auth.user.id,body.data.credentialId);
 return Response.json({models:models.map((m: {id:string;name:string;description?:string})=>({id:m.id,name:m.name,description:m.description}))});
 }catch(e){return Response.json({error:e instanceof Error?e.message:"Could not list models."},{status:400});}
}
