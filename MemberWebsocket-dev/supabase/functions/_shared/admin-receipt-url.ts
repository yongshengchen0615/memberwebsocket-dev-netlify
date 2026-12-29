import type { SupabaseClient } from "./business-runtime.ts";

type Json = Record<string, unknown>;
type ErrorFactory = (status:number, code:string, message:string) => Error;
type SignReceipt = (relativePath:string, expires:number) => Promise<{data:{signedUrl:string}|null,error:unknown}>;
const asText=(value:unknown,max:number)=>String(value??"").trim().slice(0,max);

export async function adminUrl(supabase:Pick<SupabaseClient,"from">,body:Json,sign:SignReceipt,apiError:ErrorFactory):Promise<Json>{
  const bookingId=asText(body.bookingId,80);
  const receiptId=asText(body.receiptId,80);
  if(!bookingId&&receiptId) {
    const receipt=await supabase.from("booking_receipts").select("object_path,receipt_id,booking_id,status")
      .eq("receipt_id",receiptId)
      .eq("submission_mode","accessible")
      .in("status",["awaiting_review","bound"])
      .maybeSingle();
    if(receipt.error) throw apiError(500,"DATABASE_ERROR","收據快照暫時無法讀取。");
    if(!receipt.data) throw apiError(404,"RECEIPT_NOT_FOUND","找不到可查看的快照收據快照。");
    const signed=await sign(receipt.data.object_path,120);
    if(signed.error||!signed.data?.signedUrl) throw apiError(503,"RECEIPT_VIEW_UNAVAILABLE","目前無法建立安全檢視連結。");
    return {
      receiptId:receipt.data.receipt_id,
      bookingId:String(receipt.data.booking_id||""),
      status:String(receipt.data.status||""),
      signedUrl:signed.data.signedUrl,
      expiresInSeconds:120
    };
  }
  const result=await supabase.from("booking_receipts").select("receipt_id,object_path,status,created_at,bound_at")
    .eq("booking_id",bookingId).in("status",["awaiting_review","bound"])
    .order("created_at",{ascending:false}).limit(1).maybeSingle();
  if(result.error) throw apiError(500,"DATABASE_ERROR","收據快照暫時無法讀取。");
  if(!result.data) throw apiError(404,"RECEIPT_NOT_FOUND","此預約沒有可查看的收據快照。");

  const bookingResult=await supabase.from("bookings")
    .select("id,member_id,booking_date,start_time,end_time,starts_next_day,status,completed_at,updated_at")
    .eq("id",bookingId).maybeSingle();
  if(bookingResult.error||!bookingResult.data) throw apiError(500,"DATABASE_ERROR","預約核對資料暫時無法讀取。");

  const [memberResult,itemsResult]=await Promise.all([
    supabase.from("members").select("member_code,display_name,surname,salutation").eq("id",bookingResult.data.member_id).maybeSingle(),
    supabase.from("booking_items").select("service_title,quantity,unit_price_amount,service_type").eq("booking_id",bookingId).order("created_at",{ascending:true}),
  ]);
  if(memberResult.error||itemsResult.error) throw apiError(500,"DATABASE_ERROR","預約核對資料暫時無法讀取。");

  const signed=await sign(String(result.data.object_path),120);
  if(signed.error||!signed.data?.signedUrl) throw apiError(503,"RECEIPT_VIEW_UNAVAILABLE","目前無法建立安全檢視連結。");

  const member:any=memberResult.data||{};
  return {
    receiptId:result.data.receipt_id,
    signedUrl:signed.data.signedUrl,
    expiresInSeconds:120,
    boundAt:result.data.bound_at,
    booking:{
      bookingId:String(bookingResult.data.id||""),
      bookingDate:String(bookingResult.data.booking_date||""),
      startTime:String(bookingResult.data.start_time||"").slice(0,5),
      endTime:String(bookingResult.data.end_time||"").slice(0,5),
      startsNextDay:Boolean(bookingResult.data.starts_next_day),
      status:String(bookingResult.data.status||""),
      completedAt:bookingResult.data.completed_at,
      updatedAt:bookingResult.data.updated_at,
      member:{
        memberCode:String(member.member_code||""),
        displayName:String(member.display_name||""),
        surname:String(member.surname||""),
        salutation:String(member.salutation||""),
      },
      items:(itemsResult.data||[]).map((item:any)=>({
        title:String(item.service_title||"預約項目"),
        quantity:Math.max(1,Number(item.quantity||1)),
        unitPriceAmount:Math.max(0,Number(item.unit_price_amount||0)),
        serviceType:String(item.service_type||""),
      })),
    },
  };
}
