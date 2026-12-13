import { authenticateVaultRequest, testCredentialForUser } from "@/lib/ai/provider-vault";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function POST(request:Request){
 try{
  const auth=await authenticateVaultRequest(request);
  if("error" in auth)return Response.json({error:auth.error},{status:auth.status});
  const body=await request.json().catch(()=>null) as {id?:unknown}|null;
  if(!body||typeof body.id!=="string"||body.id.length>100)return Response.json({error:"A valid credential id is required."},{status:400});
  const result=await testCredentialForUser(auth.user.id,body.id);
  return Response.json(result,{status:200});
 }catch(error){
  return Response.json({error:error instanceof Error?error.message:"Could not test provider credential."},{status:500});
 }
}
