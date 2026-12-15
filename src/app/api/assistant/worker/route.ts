import { workerAuth } from "@/lib/auth";
import { assistantStore } from "@/lib/assistant-storage";
import { learningAiCapability } from "@/lib/learning-ai";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function POST(req:Request){
  if(!workerAuth(req))return Response.json({error:"Unauthorized"},{status:401});
  try{
    const text=await req.text();if(text.length>70000)throw Error();const body=JSON.parse(text);
    // Ordinary turns still use protocol 2. Learning turns require an explicit capability.
    if(body.action==="claim"){
      const capability=body.capability===learningAiCapability?learningAiCapability:undefined;
      const result=body.protocol===2?await assistantStore({op:"claim",capability}):{request:null};
      return Response.json(result,{headers:{"Cache-Control":"no-store"}});
    }
    return Response.json(await assistantStore({op:"update",id:body.id,leaseToken:body.leaseToken,action:body.action,answer:body.answer}),{headers:{"Cache-Control":"no-store"}});
  }catch{return Response.json({error:"Invalid assistant update."},{status:400});}
}
