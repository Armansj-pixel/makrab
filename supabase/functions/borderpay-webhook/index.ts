import { createClient } from "npm:@supabase/supabase-js@2";
const keys=(()=>{try{return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS")||"{}")}catch{return {}}})();
const key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||keys.default||"";
const db=createClient(Deno.env.get("SUPABASE_URL")!,key,{auth:{persistSession:false,autoRefreshToken:false}});
const headers={"Content-Type":"application/json"};
Deno.serve(async(req:Request)=>{
 if(req.method!=="POST")return new Response(JSON.stringify({received:false,error:"Method not allowed"}),{status:405,headers});
 try{
  const token=Deno.env.get("BORDERPAY_WEBHOOK_TOKEN")||"";
  if(!token||req.headers.get("x-borderpay-token")!==token)return new Response(JSON.stringify({received:false,error:"Unauthorized"}),{status:401,headers});
  const payload=await req.json(),d=payload.data||payload.payment||payload,order=String(d.reference_id||d.order_id||""),bp=String(d.id||d.payment_id||""),s=String(d.status||"").toUpperCase();
  if(!order&&!bp)return new Response(JSON.stringify({received:true,ignored:true}),{headers});
  let q=db.from("tabungan_transactions").select("*");q=order?q.eq("order_id",order):q.eq("borderpay_id",bp);
  const {data:tx,error}=await q.maybeSingle();if(error)throw error;if(!tx)return new Response(JSON.stringify({received:true,matched:false}),{headers});
  const next=["PAID","SETTLED","SUCCESS","COMPLETED"].includes(s)?"PAID":s==="EXPIRED"?"EXPIRED":["CANCELLED","CANCELED","FAILED"].includes(s)?"CANCELLED":null;
  if(next&&next!==tx.status){const patch:any={status:next};if(next==="PAID")patch.paid_at=new Date().toISOString();
   const {error:updateError}=await db.from("tabungan_transactions").update(patch).eq("order_id",tx.order_id).neq("status","PAID");if(updateError)throw updateError;
   if(next==="PAID"){const {error:rpcError}=await db.rpc("recalc_member_paid",{p_uid:tx.member_uid});if(rpcError)throw rpcError;}
  }
  return new Response(JSON.stringify({received:true,order_id:tx.order_id,status:next||tx.status}),{headers});
 }catch(e){return new Response(JSON.stringify({received:false,error:e instanceof Error?e.message:"Webhook error"}),{status:500,headers});}
});
