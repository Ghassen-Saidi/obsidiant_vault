import { z } from "zod";
import { authenticateVaultRequest, listCredentials } from "@/lib/ai/provider-vault";
import { listCapabilityRoutes, saveCapabilityRoute } from "@/lib/ai/routed-providers";
export const runtime="nodejs";export const dynamic="force-dynamic";
const Route=z.object({
 capability:z.enum(["reasoning","classification","embeddings","speech_to_text","text_to_speech"]),
 primaryCredentialId:z.string().uuid(),primaryModel:z.string().trim().min(1).max(200),
 fallbackChain:z.array(z.object({credentialId:z.string().uuid(),model:z.string().trim().min(1).max(200)})).max(8).default([])
});
export async function GET(request:Request){
 try{const auth=await authenticateVaultRequest(request);if("error"in auth)return Response.json({error:auth.error},{status:auth.status});
 const [routes,credentials]=await Promise.all([listCapabilityRoutes(auth.user.id),listCredentials(auth.user.id)]);
 return Response.json({routes,credentials});}catch(e){return Response.json({error:e instanceof Error?e.message:"Could not load model routes."},{status:500});}
}
export async function PUT(request:Request){
 try{const auth=await authenticateVaultRequest(request);if("error"in auth)return Response.json({error:auth.error},{status:auth.status});
 const parsed=Route.safeParse(await request.json());if(!parsed.success)return Response.json({error:parsed.error.issues[0]?.message??"Invalid route."},{status:400});
 await saveCapabilityRoute(auth.user.id,parsed.data);return Response.json({success:true,routes:await listCapabilityRoutes(auth.user.id)});
 }catch(e){return Response.json({error:e instanceof Error?e.message:"Could not save model route."},{status:400});}
}
