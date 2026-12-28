import { createClient } from "npm:@supabase/supabase-js@2";

const env = (k: string) => Deno.env.get(k) || "";
const keys = (() => { try { return JSON.parse(env("SUPABASE_SECRET_KEYS") || "{}"); } catch { return {}; } })();
const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY") || keys.default || "";
const db = createClient(env("SUPABASE_URL"), serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
const cors = { "Access-Control-Allow-Origin":"*", "Access-Control-Allow-Headers":"authorization, apikey, content-type, x-session-token", "Access-Control-Allow-Methods":"POST, OPTIONS", "Content-Type":"application/json" };
const reply = (data: unknown, status=200) => new Response(JSON.stringify(data), { status, headers:cors });
const enc = new TextEncoder();
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
const unb64 = (s:string) => Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-s.length%4)%4)), c=>c.charCodeAt(0));

async function signingKey() {
  const secret=env("MAKRAB_SESSION_SECRET");
  if(secret.length<32) throw new Error("MAKRAB_SESSION_SECRET belum diatur (minimal 32 karakter).");
  return crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
}
async function makeToken(uid:string) {
  const p=b64(enc.encode(JSON.stringify({uid,exp:Math.floor(Date.now()/1000)+43200})));
  return p+"."+b64(new Uint8Array(await crypto.subtle.sign("HMAC",await signingKey(),enc.encode(p))));
}
async function session(req:Request) {
  const parts=(req.headers.get("x-session-token")||"").split(".");
  if(parts.length!==2) throw new Error("Sesi tidak valid. Silakan masuk kembali.");
  if(!await crypto.subtle.verify("HMAC",await signingKey(),unb64(parts[1]),enc.encode(parts[0]))) throw new Error("Sesi tidak valid.");
  const p=JSON.parse(new TextDecoder().decode(unb64(parts[0])));
  if(!p.uid||p.exp<Math.floor(Date.now()/1000)) throw new Error("Sesi kedaluwarsa. Silakan masuk kembali.");
  const {data,error}=await db.from("tabungan_members").select("*").eq("uid",p.uid).maybeSingle();
  if(error||!data) throw new Error("Akun tidak ditemukan.");
  return data;
}
const feeCalc=(net:number,method:string)=>{
  const n=Math.round(net),m=String(method||"QRIS").toUpperCase();
  if(!m.includes("QRIS")||n<10000)return {net:n,fee:0,gross:n};
  const first=Math.ceil((n+300)/.993),gross=first>=100000?Math.ceil(n/.99):first;
  return {net:n,fee:gross-n,gross};
};
async function borderpay(path:string,method="GET",payload?:unknown) {
  const key=env("BORDERPAY_API_KEY");
  if(!key) throw new Error("BORDERPAY_API_KEY belum terpasang pada Edge Function.");
  const base=(env("BORDERPAY_BASE_URL")||"https://borderpay.id").replace(/\/+$/,"").replace(/\/api\/v1$/i,"");
  const normalizedPath=path.startsWith("/api/v1/")?path:"/api/v1"+(path.startsWith("/")?path:"/"+path);
  const url=base+normalizedPath;
  let r:Response;
  try {
    r=await fetch(url,{method,headers:{Authorization:"Bearer "+key,"Content-Type":"application/json",Accept:"application/json"},body:payload?JSON.stringify(payload):undefined});
  } catch(e) {
    console.error("BorderPay network error", {path:normalizedPath,message:e instanceof Error?e.message:"network error"});
    throw new Error("Tidak dapat terhubung ke BorderPay. Periksa koneksi layanan atau coba lagi.");
  }
  const raw=await r.text();
  let d:any;
  try { d=raw?JSON.parse(raw):{}; } catch {
    console.error("BorderPay invalid JSON", {path:normalizedPath,status:r.status});
    throw new Error("BorderPay mengirim respons yang tidak dikenali (HTTP "+r.status+").");
  }
  if(!r.ok) {
    const code=d?.error?.code||d?.code||"";
    const message=d?.error?.message||d?.message||"Permintaan BorderPay ditolak.";
    console.error("BorderPay API error", {path:normalizedPath,status:r.status,code,message});
    throw new Error("BorderPay HTTP "+r.status+(code?" ("+code+")":"")+": "+message);
  }
  return d;
}
async function admin(member:any,pin:string) {
  if(member.role!=="admin")throw new Error("Akses khusus Bendahara/Admin.");
  if(!env("MAKRAB_ADMIN_PIN"))throw new Error("MAKRAB_ADMIN_PIN belum dikonfigurasi.");
  if(String(pin||"").trim()!==env("MAKRAB_ADMIN_PIN"))throw new Error("PIN Admin salah.");
}
async function recalc(uid:string) { const {error}=await db.rpc("recalc_member_paid",{p_uid:uid});if(error)throw error; }
async function getTx(orderId:string,member:any) {
  const {data,error}=await db.from("tabungan_transactions").select("*").eq("order_id",orderId).maybeSingle();
  if(error||!data)throw new Error("Transaksi tidak ditemukan.");
  if(member.role!=="admin"&&data.member_uid!==member.uid)throw new Error("Akses transaksi ditolak.");
  return data;
}
async function action(b:any,m:any) {
  switch(b.action) {
    case "getPaymentMethods": {
      try { const x=await borderpay("/api/v1/payment-methods");const a=x.data||x.payment_methods||x;if(Array.isArray(a)&&a.length)return {success:true,methods:a}; } catch {}
      return {success:true,methods:[{code:"QRIS",name:"QRIS (Semua E-Wallet & M-Banking)",type:"qris"},{code:"BCA_VA",name:"BCA Virtual Account",type:"va"},{code:"BRI_VA",name:"BRI Virtual Account",type:"va"},{code:"BNI_VA",name:"BNI Virtual Account",type:"va"},{code:"MANDIRI_VA",name:"Mandiri Virtual Account",type:"va"}]};
    }
    case "getDashboard": {
      const qs=await Promise.all([
        db.from("tabungan_settings").select("*").eq("id",1).maybeSingle(),
        db.from("tabungan_members").select("uid,nama,target_amount,total_paid").eq("role","member").order("uid"),
        m.role==="admin"?db.from("tabungan_transactions").select("*").order("created_at",{ascending:false}).limit(50):db.from("tabungan_transactions").select("*").eq("member_uid",m.uid).order("created_at",{ascending:false}).limit(30),
        db.from("tabungan_transactions").select("amount,payment_method").eq("status","PAID"),
        db.from("tabungan_expenses").select("*").order("created_at",{ascending:false}).limit(50),
        db.from("tabungan_payouts").select("*").order("created_at",{ascending:false})
      ]);
      for(const q of qs)if(q.error)throw q.error;
      const [settings,membersQ,txQ,paidQ,expensesQ,payoutsQ]=qs, members=membersQ.data||[],paid=paidQ.data||[],expenses=expensesQ.data||[],payouts=payoutsQ.data||[];
      const cash=paid.filter((x:any)=>String(x.payment_method).toUpperCase()==="TUNAI").reduce((s:number,x:any)=>s+Number(x.amount||0),0);
      const noncash=paid.filter((x:any)=>String(x.payment_method).toUpperCase()!=="TUNAI").reduce((s:number,x:any)=>s+Number(x.amount||0),0);
      const collected=members.reduce((s:number,x:any)=>s+Number(x.total_paid||0),0),expensesTotal=expenses.reduce((s:number,x:any)=>s+Number(x.amount||0),0);
      const payoutTotal=payouts.filter((x:any)=>String(x.status).toLowerCase()!=="failed").reduce((s:number,x:any)=>s+Number(x.total_deducted||x.amount||0),0);
      let balance=null;
      if(m.role==="admin"){
        try {
          const x=await borderpay("/api/v1/balance");
          const payload=x?.balance||x?.data?.balance||x?.data||x;
          const available=Number(payload?.available),pending=Number(payload?.pending);
          if(!Number.isFinite(available)||!Number.isFinite(pending)) throw new Error("Format respons saldo BorderPay tidak sesuai. Pastikan API key dan endpoint menggunakan akun yang benar.");
          balance={available,pending,total:available+pending,currency:payload?.currency||"IDR",checked_at:new Date().toISOString()};
        } catch(e) {
          balance={error:e instanceof Error?e.message:"Saldo BorderPay tidak tersedia"};
        }
      }
      const latestPayouts=payouts.slice(0,30);
      const visiblePayouts=m.role==="admin"?latestPayouts:latestPayouts.map((p:any)=>({...p,account_number:p.account_number?String(p.account_number).replace(/.(?=.{4})/g,"•"):null}));
      return {success:true,settings:settings.data||{},me:m,summary:{total_collected:collected,total_target:Number(settings.data?.total_target||7500000),total_cash:cash,total_non_cash:noncash,total_expenses:expensesTotal,net_balance:collected-expensesTotal,total_payout:payoutTotal,project_non_cash_remaining:Math.max(0,noncash-payoutTotal),member_count:members.length,lunas_count:members.filter((x:any)=>Number(x.total_paid)>=Number(x.target_amount)).length},bp_balance:balance,payouts:visiblePayouts,expenses,members,transactions:txQ.data||[]};
    }
    case "createPayment": {
      const uid=String(b.uid||"").trim().toUpperCase(),amount=Math.round(Number(b.amount||0)),method=String(b.payment_method||"QRIS");
      if(uid!==m.uid)throw new Error("UID tidak sesuai sesi.");if(amount<10000||amount>100000000)throw new Error("Setoran minimal Rp10.000 dan maksimal Rp100.000.000.");
      const c=feeCalc(amount,method),order="TAB-"+uid.replace(/[^A-Z0-9]/g,"")+"-"+crypto.randomUUID();
      const x=await borderpay("/api/v1/payments","POST",{reference_id:order,order_id:order,amount:c.gross,payment_method:method,customer_name:m.nama,description:"Tabungan Sekampung - "+m.nama+" ("+uid+")"});
      const d=x.data||x.payment||x,p=d.payment||d.detail||d;
      const row={order_id:order,borderpay_id:d.id||d.payment_id||d.transaction_id||p.id||null,member_uid:uid,amount:c.net,payment_method:method,status:"PENDING",payment_url:p.payment_url||p.checkout_url||p.pay_url||p.redirect_url||d.payment_url||d.checkout_url||null,qr_string:p.qr_string||p.qr_code||p.qr_content||p.qris_string||p.qr_url||p.qris_url||d.qr_string||d.qr_url||null,va_number:p.va_number||p.account_number||p.payment_code||p.payment_number||d.va_number||d.payment_number||null,expired_at:d.expired_at||d.expires_at||p.expired_at||null,notes:c.fee>0?"Tabungan Rp "+c.net.toLocaleString("id-ID")+" + Admin/MDR Rp "+c.fee.toLocaleString("id-ID"):"Tabungan Rp "+c.net.toLocaleString("id-ID")+" (Biaya VA di checkout BorderPay)"};
      const {data,error}=await db.from("tabungan_transactions").insert(row).select("*").single();if(error)throw error;return {success:true,transaction:data,fee_detail:c};
    }
    case "checkStatus": {
      const tx=await getTx(String(b.order_id||""),m);if(tx.status==="PAID")return {success:true,transaction:tx};
      const x=await borderpay("/api/v1/payments/"+encodeURIComponent(tx.borderpay_id||tx.order_id)),d=x.data||x.payment||x,s=String(d.status||"").toUpperCase();
      const next=["PAID","SETTLED","SUCCESS","COMPLETED"].includes(s)?"PAID":s==="EXPIRED"?"EXPIRED":["CANCELLED","CANCELED","FAILED"].includes(s)?"CANCELLED":tx.status;
      if(next!==tx.status){const patch:any={status:next};if(next==="PAID")patch.paid_at=new Date().toISOString();const {error}=await db.from("tabungan_transactions").update(patch).eq("order_id",tx.order_id);if(error)throw error;if(next==="PAID")await recalc(tx.member_uid);tx.status=next;}
      return {success:true,transaction:tx};
    }
    case "cancelPayment": {
      const tx=await getTx(String(b.order_id||""),m);if(tx.status!=="PENDING")throw new Error("Hanya transaksi PENDING yang bisa dibatalkan.");
      try{await borderpay("/api/v1/payments/"+encodeURIComponent(tx.borderpay_id||tx.order_id)+"/cancel","POST",{});}catch{}
      const {error}=await db.from("tabungan_transactions").update({status:"CANCELLED"}).eq("order_id",tx.order_id).eq("status","PENDING");if(error)throw error;return {success:true,message:"Transaksi dibatalkan."};
    }
    case "manualCash": {
      await admin(m,b.admin_pin);const uid=String(b.target_uid||"").trim().toUpperCase(),amount=Math.round(Number(b.amount||0));
      if(amount<1000||amount>100000000)throw new Error("Nominal tunai tidak valid.");
      const {data:target}=await db.from("tabungan_members").select("uid").eq("uid",uid).maybeSingle();if(!target)throw new Error("Anggota tidak ditemukan.");
      const {error}=await db.from("tabungan_transactions").insert({order_id:"CASH-"+uid+"-"+crypto.randomUUID(),member_uid:uid,amount,payment_method:"TUNAI",status:"PAID",paid_at:new Date().toISOString(),notes:b.notes||"Setoran Tunai via Bendahara"});if(error)throw error;await recalc(uid);return {success:true,message:"Setoran tunai berhasil dicatat."};
    }
    case "addExpense": {
      await admin(m,b.admin_pin);const title=String(b.title||"").trim(),amount=Math.round(Number(b.amount||0));if(!title||title.length>160||amount<1000||amount>100000000)throw new Error("Judul atau nominal pengeluaran tidak valid.");
      const {data,error}=await db.from("tabungan_expenses").insert({title,category:String(b.category||"Operasional").slice(0,80),amount,source:String(b.source||"NON_TUNAI").toUpperCase(),notes:String(b.notes||"").slice(0,500),admin_uid:m.uid}).select("*").single();if(error)throw error;return {success:true,message:"Kas keluar berhasil dicatat.",expense:data};
    }
    case "deleteExpense": {
      await admin(m,b.admin_pin);const {error}=await db.from("tabungan_expenses").delete().eq("id",String(b.expense_id||""));if(error)throw error;return {success:true,message:"Catatan kas keluar dihapus."};
    }
    case "createPayout": {
      await admin(m,b.admin_pin);const amount=Math.round(Number(b.amount||0)),bank=String(b.bank_code||"").trim().toUpperCase(),account=String(b.account_number||"").replace(/\D/g,""),name=String(b.account_name||"").trim();
      if(amount<10000||amount>100000000||!bank||account.length<6||account.length>20||!name||name.length>100)throw new Error("Data pencairan/rekening tidak valid.");
      const [p,t]=await Promise.all([db.from("tabungan_payouts").select("amount,total_deducted,status"),db.from("tabungan_transactions").select("amount,payment_method").eq("status","PAID")]);if(p.error)throw p.error;if(t.error)throw t.error;
      const noncash=(t.data||[]).filter((x:any)=>String(x.payment_method).toUpperCase()!=="TUNAI").reduce((s:number,x:any)=>s+Number(x.amount||0),0),used=(p.data||[]).filter((x:any)=>String(x.status).toLowerCase()!=="failed").reduce((s:number,x:any)=>s+Number(x.total_deducted||x.amount||0),0);
      if(amount>Math.max(0,noncash-used))throw new Error("Saldo hak project tidak mencukupi.");
      const ref="PO-"+crypto.randomUUID(),x=await borderpay("/api/v1/disbursements","POST",{amount,bank_code:bank,account_number:account,account_name:name,reference_id:ref}),d=x.data||x;
      const row={reference_id:d.reference_id||ref,borderpay_id:d.id||null,admin_uid:m.uid,amount:Number(d.amount||amount),fee:Number(d.fee||0),total_deducted:Number(d.total_deducted||amount),bank_code:d.bank_code||bank,account_number:d.account_number||account,account_name:d.account_name||name,status:d.status||"pending",mode:d.mode||null,fail_reason:d.fail_reason||null};
      const {data,error}=await db.from("tabungan_payouts").insert(row).select("*").single();if(error)throw error;return {success:true,message:"Pencairan berhasil dibuat ("+row.status+").",payout:data};
    }
    default: throw new Error("Action tidak dikenal.");
  }
}
const attempts=new Map<string,{count:number,until:number}>();
Deno.serve(async(req:Request)=>{
  if(req.method==="OPTIONS")return new Response("ok",{headers:cors});if(req.method!=="POST")return reply({success:false,message:"Method tidak diizinkan."},405);
  try{
    if(!serviceKey)throw new Error("Supabase secret key belum tersedia.");
    const b=await req.json();
    if(b.action==="login"){
      const ip=req.headers.get("x-forwarded-for")?.split(",")[0]?.trim()||"unknown",now=Date.now(),a=attempts.get(ip);
      if(a&&a.until>now&&a.count>=8)return reply({success:false,message:"Terlalu banyak percobaan. Coba lagi beberapa menit."},429);
      if(!a||a.until<now)attempts.set(ip,{count:1,until:now+300000});else a.count++;
      const uid=String(b.uid||"").trim().toUpperCase();if(!uid||uid.length>32)return reply({success:false,message:"UID wajib diisi."},400);
      const {data,error}=await db.from("tabungan_members").select("*").eq("uid",uid).maybeSingle();if(error||!data)return reply({success:false,message:"UID tidak terdaftar."},401);
      return reply({success:true,member:data,session_token:await makeToken(uid),expires_in:43200});
    }
    if(b.action==="getPaymentMethods")return reply(await action(b,null));
    return reply(await action(b,await session(req)));
  }catch(e){const msg=e instanceof Error?e.message:"Kesalahan server.";return reply({success:false,message:msg},/sesi|akses|PIN|tidak sesuai/i.test(msg)?401:400);}
});
