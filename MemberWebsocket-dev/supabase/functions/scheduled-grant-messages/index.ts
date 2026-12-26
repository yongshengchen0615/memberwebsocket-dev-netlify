import { businessContext, memberSystemFooter } from '../_shared/business-scope.ts';
import { processNotificationBatches } from '../_shared/notification-batches.mjs';
import { dispatchMemberJoinAdminNotices } from './member-join-admin-notices.mjs';
import { withBusinessModule, businessEnv, businessFetch as fetch, serveBusiness } from '../_shared/business-runtime.ts';
import { createClient, SupabaseClient } from '../_shared/business-runtime.ts';
import { buildDirectEventAwardFlex } from "./direct-event-award.ts";
import { buildLineFlexNotice } from "../_shared/line-flex.ts";
import { replaceCurrentGrantSections } from "../_shared/grant-message-sections.ts";
import { buildLatestAvailableOffersSection } from "../_shared/latest-available-offers.ts";

type Json = Record<string, unknown>;

const TIER_LABELS: Record<string,string> = { general:"銅級會員",silver:"銀級會員",gold:"金級會員",platinum:"白金會員" };
const DEFAULT_EVENT_LIFF_URL = "https://liff.line.me/2010787602-tuapstY3";

function env(name: string): string { return (businessEnv(name) || "").trim(); }
function asText(value: unknown, max = 5000): string { return String(value ?? "").trim().slice(0,max); }
function dbClient(): SupabaseClient {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Supabase server configuration missing");
  return createClient(url,key,{ auth:{ persistSession:false,autoRefreshToken:false } });
}
function secureEqual(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a[index] ^ b[index];
  return diff === 0;
}
function resolveTier(settings: any[], minutes: number): any {
  const ordered = [...settings].sort((a,b) => Number(a.required_service_minutes || 0) - Number(b.required_service_minutes || 0));
  let selected = ordered[0] || { tier_key:"general",tier_label:"銅級會員" };
  for (const row of ordered) if (minutes >= Number(row.required_service_minutes || 0)) selected = row;
  return selected;
}
function isFixedTicketNotification(row: any): boolean {
  return row?.created_by === "fixed-ticket-automation" && typeof row.request_id === "string" &&
    row.request_id.startsWith("FIXED-") && row.schedule_id === row.request_id;
}

// A verified operator supplies request_id, but only the writer chooses
// schedule_id and created_by. Do not route by an operator-controlled prefix.
// A future source needs its own claim and eligibility contract first.
function supportedGrantNotice(row: any): boolean {
  if (isFixedTicketNotification(row)) return true;
  if (typeof row?.created_by !== "string" || typeof row.schedule_id !== "string" ||
      typeof row.request_id !== "string" || !row.request_id) return false;
  if (/^U[0-9a-f]{32}$/.test(row.created_by)) return /^SGM-[0-9a-f]{32}$/.test(row.schedule_id);
  if (row.schedule_id !== row.request_id) return false;
  if (isFriendCouponNotification(row)) return row.request_id.startsWith(FRIEND_COUPON_NOTICE_PREFIX);
  if (isDirectEventAwardNotification(row)) return row.request_id.startsWith(DIRECT_EVENT_AWARD_NOTICE_PREFIX);
  return false;
}
const FRIEND_COUPON_NOTICE_PREFIX = "FRIEND-COUPON-";
function isFriendCouponNotification(row: any): boolean {
  return row?.created_by === "friend-coupon-automation";
}
async function canDeliverFriendCoupon(supabase: SupabaseClient, row: any): Promise<boolean> {
  const key = String(row.request_id || "");
  const claimId = key.slice(FRIEND_COUPON_NOTICE_PREFIX.length);
  if (row.schedule_id !== key ||
      !key.startsWith(FRIEND_COUPON_NOTICE_PREFIX) || !claimId ||
      !/^U[0-9a-f]{32}$/.test(String(row.line_user_id || ""))) return false;

  // Both reads are constrained to the current merchant's database client.
  const [member, claim] = await Promise.all([
    supabase.from("members").select("line_user_id,status,membership_status,is_test_account").eq("id",row.member_id).maybeSingle(),
    supabase.from("event_ticket_claims").select("claim_id,member_id,ticket_type,status").eq("claim_id",claimId).eq("member_id",row.member_id).maybeSingle(),
  ]);
  if (member.error || claim.error) throw new Error("FRIEND_COUPON_NOTICE_CHECK_FAILED");
  return member.data?.line_user_id === row.line_user_id && member.data?.status === "active" &&
    member.data?.membership_status === "active" && member.data?.is_test_account === false &&
    claim.data?.claim_id === claimId && claim.data?.member_id === row.member_id &&
    claim.data?.ticket_type === "referral" && claim.data?.status === "claimed";
}

const DIRECT_EVENT_AWARD_NOTICE_PREFIX = "DIRECT-EVENT-AWARD-";
function isDirectEventAwardNotification(row: any): boolean {
  return row?.created_by === "direct-event-award-automation";
}
async function directEventAwardForDelivery(supabase: SupabaseClient, row: any): Promise<{ticket_title:string;expires_at:string|null} | null> {
  const key = String(row.request_id || "");
  const claimId = key.slice(DIRECT_EVENT_AWARD_NOTICE_PREFIX.length);
  if(row.schedule_id !== key || !key.startsWith(DIRECT_EVENT_AWARD_NOTICE_PREFIX)
    || !/^EC-[a-f0-9]{32}$/i.test(claimId) || !/^U[0-9a-f]{32}$/.test(String(row.line_user_id || ""))) return null;
  const [member,claim] = await Promise.all([
    supabase.from("members").select("line_user_id,status,membership_status,is_test_account").eq("id",row.member_id).maybeSingle(),
    supabase.from("event_ticket_claims").select("claim_id,member_id,administrator_issued,status,ticket_title,expires_at")
      .eq("claim_id",claimId).eq("member_id",row.member_id).maybeSingle(),
  ]);
  if(member.error || claim.error)throw new Error("DIRECT_EVENT_AWARD_NOTICE_CHECK_FAILED");
  return member.data?.line_user_id === row.line_user_id && member.data?.status === "active"
    && member.data?.membership_status === "active" && member.data?.is_test_account === false
    && claim.data?.claim_id === claimId && claim.data?.member_id === row.member_id
    && claim.data?.administrator_issued === true && claim.data?.status === "claimed" ? claim.data : null;
}

function removeUriButtons(node: any, uri: string): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node.contents)) {
    node.contents = node.contents.filter((item: any) =>
      !(item?.type === "button" && item?.action?.type === "uri" && item?.action?.uri === uri)
    );
    for (const child of node.contents) removeUriButtons(child, uri);
  }
  if (node.header) removeUriButtons(node.header, uri);
  if (node.body) removeUriButtons(node.body, uri);
  if (node.footer) removeUriButtons(node.footer, uri);
}
function addEventTicketAction(message: any, eventLiffUrl: string): void {
  const bubble = message?.contents;
  const footer = bubble?.footer;
  if (!bubble || !footer || footer.type !== "box" || !Array.isArray(footer.contents)) return;

  removeUriButtons(bubble.body, eventLiffUrl);
  removeUriButtons(footer, eventLiffUrl);

  const accent = /^#[0-9a-f]{6}$/i.test(String(bubble?.header?.backgroundColor || ""))
    ? String(bubble.header.backgroundColor)
    : "#315D50";
  footer.spacing = "sm";
  footer.contents.unshift({
    type:"button",
    style:"primary",
    height:"sm",
    color:accent,
    action:{
      type:"uri",
      label:"開啟活動票券",
      uri:eventLiffUrl,
    },
  });
}
async function lineToken(supabase: SupabaseClient): Promise<string> {
  const result = await supabase.rpc("get_line_messaging_token");
  return result.error ? "" : asText(result.data,10000);
}
async function lineSetting(supabase: SupabaseClient, key: string, fallback = ""): Promise<string> {
  const result = await supabase.rpc("get_line_setting", { p_key: key });
  if (result.error) return fallback;
  return asText(result.data,2000) || fallback;
}
async function dispatchSecret(supabase: SupabaseClient): Promise<string> {
  const result = await supabase.rpc("get_grant_dispatch_secret");
  return result.error ? "" : asText(result.data,500);
}
async function availableTicketsSection(supabase: SupabaseClient, memberId: string, tierKey: string): Promise<string> {
  return await buildLatestAvailableOffersSection(supabase,memberId,tierKey,{ strict:true });
}
async function refreshScheduledMessage(supabase: SupabaseClient, row: any): Promise<string> {
  const memberId = String(row.member_id || "");
  if (!memberId) throw new Error("Scheduled grant member is missing");

  const service = await supabase.rpc("member_service_minute_totals",{p_member_ids:[memberId]});
  if (service.error) throw service.error;
  const totalMinutes = Number(service.data?.[0]?.total_minutes || 0);

  const tiers = await supabase.from("membership_tier_settings").select("tier_key,tier_label,required_service_minutes").order("required_service_minutes",{ ascending:true });
  if (tiers.error) throw tiers.error;
  const tier:any = resolveTier(tiers.data || [],totalMinutes);
  const statusSection = "【目前會員狀態】\n・累積服務時間：" + totalMinutes + " 分鐘\n・會員等級：" + String(tier.tier_label || TIER_LABELS[tier.tier_key] || "銅級會員");
  const ticketSection = await availableTicketsSection(supabase,memberId,String(tier.tier_key || "general"));

  return replaceCurrentGrantSections(row.message_text,statusSection,ticketSection);
}
async function isTestMember(supabase: SupabaseClient, row: any): Promise<boolean> {
  const memberId = String(row?.member_id || "").trim();
  if (!memberId) return false;
  const member = await supabase.from("members").select("is_test_account").eq("id",memberId).maybeSingle();
  if (member.error) throw member.error;
  return member.data?.is_test_account === true;
}

async function writeAudit(supabase: SupabaseClient, row: any, result: string, detail: Json): Promise<void> {
  await supabase.from("audit_logs").insert({
    audit_id:"AUD-" + crypto.randomUUID().replaceAll("-",""),
    actor_line_user_id:"system",
    actor_role:"system",
    action:"line.push.grant.scheduled",
    target_type:"member",
    target_id:String(row.line_user_id || ""),
    result,
    detail:{ requestId:row.request_id,scheduleId:row.schedule_id,...detail },
  });
}
async function dispatchOne(supabase: SupabaseClient, token: string, row: any, eventLiffUrl: string): Promise<{ sent:boolean;lineRequestId:string;error:string;suppressed?:boolean;action?:string;scheduledFor?:string }> {
  try {
    const isFriendCoupon = isFriendCouponNotification(row);
    if (isFriendCoupon && !await canDeliverFriendCoupon(supabase,row)) {
      return { sent:false,lineRequestId:"",error:"FRIEND_COUPON_NOTICE_INELIGIBLE",suppressed:true,action:"cancel" };
    }
    const isDirectEventAward = isDirectEventAwardNotification(row);
    const directAward = isDirectEventAward ? await directEventAwardForDelivery(supabase,row) : null;
    if (isDirectEventAward && !directAward) {
      return { sent:false,lineRequestId:"",error:"DIRECT_EVENT_AWARD_NOTICE_INELIGIBLE",suppressed:true,action:"cancel" };
    }
    const message = directAward
      ? buildDirectEventAwardFlex(directAward.ticket_title, directAward.expires_at, memberSystemFooter())
      : isFriendCoupon ? { type:"text", text:String(row.message_text) }
      : buildLineFlexNotice(await refreshScheduledMessage(supabase,row),{
        title:"會員權益通知",
        eyebrow:"MEMBER BENEFITS",
        footer:memberSystemFooter(),
      });
    if (isFixedTicketNotification(row)) addEventTicketAction(message, eventLiffUrl);

    if (isFixedTicketNotification(row)) {
      const check = await supabase.rpc("fixed_ticket_notification_delivery", { p_message_id:row.id });
      if (check.error || !check.data?.action) throw new Error("FIXED_NOTIFICATION_CHECK_FAILED");
      if (check.data.action !== "send") return {
        sent:false,lineRequestId:"",error:asText(check.data.reason || "FIXED_NOTIFICATION_DEFERRED",100),
        suppressed:true,action:String(check.data.action),scheduledFor:check.data.scheduledFor,
      };
    }

    const response = await fetch("https://api.line.me/v2/bot/message/push",{
      method:"POST",
      headers:{
        "Authorization":"Bearer " + token,
        "Content-Type":"application/json",
        "X-Line-Retry-Key":String(row.id),
      },
      body:JSON.stringify({ to:String(row.line_user_id),messages:[message] }),
      signal:AbortSignal.timeout(10000),
    });
    const acceptedId = response.headers.get("x-line-accepted-request-id") || "";
    const lineRequestId = acceptedId || response.headers.get("x-line-request-id") || "";
    if (response.ok || response.status === 409 && acceptedId) return { sent:true,lineRequestId,error:"" };
    return { sent:false,lineRequestId,error:"LINE HTTP " + response.status };
  } catch (error) {
    return { sent:false,lineRequestId:"",error:asText((error as Error)?.message || "dynamic_refresh_error",500) };
  }
}

serveBusiness('scheduled-grant-messages',async (request: Request) => {
  if (request.method !== "POST") return new Response(JSON.stringify({ ok:false,error:"METHOD_NOT_ALLOWED" }),{ status:405,headers:{ "Content-Type":"application/json" } });

  const supabase = dbClient();
  const expectedSecret = env("GRANT_MESSAGE_DISPATCH_SECRET") || await dispatchSecret(supabase);
  const suppliedSecret = request.headers.get("x-dispatch-secret") || "";
  if (!expectedSecret || !secureEqual(expectedSecret,suppliedSecret)) {
    return new Response(JSON.stringify({ ok:false,error:"UNAUTHORIZED" }),{ status:401,headers:{ "Content-Type":"application/json","Cache-Control":"no-store" } });
  }

  // Run the separate first-join administrator queue only after the same
  // dispatch-secret gate and inside a verified merchant context. It does
  // not consume or rewrite the customer-grant queue, and errors are isolated.
  const joinContext=businessContext();
  const joinNotice=joinContext?.id&&joinContext.features?.membership===true
    ? dispatchMemberJoinAdminNotices(supabase,{
        context:businessContext,
        withAdminScope:(run:()=>Promise<void>)=>withBusinessModule('booking',run),
        // Only a loaded, explicit admin custom credential; no member fallback.
        adminToken:()=>businessContext()?.notificationCredentials?.admin || '',
        fetchImpl:fetch,
      }).catch(()=>({queued:0,claimed:0,sent:0,failed:1,cancelled:0,retry:0,uncertain:0}))
    : Promise.resolve(null);
  const withJoinResult=async(body:Json)=>{
    const memberJoinNotices=await joinNotice;
    return memberJoinNotices ? {...body,memberJoinNotices} : body;
  };

  // The SQL-first rollout leaves legacy dispatchers on the one-argument RPC.
  const claim = await supabase.rpc("claim_due_grant_messages",{ p_limit:20,p_include_friend_coupon:true,
    ...(businessContext()?{p_include_direct_event_award:true}:{}) });
  if (claim.error) return new Response(JSON.stringify(await withJoinResult({ ok:false,error:"CLAIM_FAILED" })),{ status:500,headers:{ "Content-Type":"application/json" } });
  const rows:any[] = Array.isArray(claim.data) ? claim.data : [];
  if (!rows.length) return new Response(JSON.stringify(await withJoinResult({ ok:true,claimed:0,sent:0,failed:0 })),{ status:200,headers:{ "Content-Type":"application/json","Cache-Control":"no-store" } });

  const legacyToken = rows.some(supportedGrantNotice) ? await lineToken(supabase) : "";
  const eventLiffUrl = rows.some(isFixedTicketNotification)
    ? await lineSetting(supabase, "event_ticket_liff_url", DEFAULT_EVENT_LIFF_URL) : "";
  let sent = 0;
  let failed = 0;

  await processNotificationBatches(rows, 4, async (row: any) => {
    if (!supportedGrantNotice(row)) {
      const rejected = await supabase.from("scheduled_grant_messages").update({
        status:"cancelled",last_error:"UNSUPPORTED_GRANT_NOTICE_SOURCE",updated_at:new Date().toISOString(),
      }).eq("id",row.id).eq("status","sending").eq("attempt_count",row.attempt_count);
      if (rejected.error) { failed++; return; }
      await writeAudit(supabase,row,"failed",{ reason:"unsupported_grant_notice_source",skipped:true });
      return;
    }
    try {
      if (await isTestMember(supabase,row)) {
        await supabase.from("scheduled_grant_messages").update({
          status:"cancelled",
          last_error:"TEST_ACCOUNT_LINE_DISABLED",
          updated_at:new Date().toISOString(),
        }).eq("id",row.id).eq("status","sending");
        await writeAudit(supabase,row,"success",{ reason:"test_account_line_disabled",skipped:true });
        return;
      }
    } catch (error) {
      await supabase.from("scheduled_grant_messages").update({
        status:"pending",
        scheduled_for:new Date(Date.now() + 2 * 60 * 1000).toISOString(),
        last_error:"TEST_ACCOUNT_CHECK_FAILED",
        updated_at:new Date().toISOString(),
      }).eq("id",row.id).eq("status","sending");
      failed += 1;
      return;
    }

    const friendCoupon = isFriendCouponNotification(row);
    const directEventAward = isDirectEventAwardNotification(row);
    const context = businessContext();
    // A direct activity-ticket award follows the merchant's activity-ticket
    // notification policy, not the independent membership-card switch.
    const module = friendCoupon ? "membership"
      : directEventAward || isFixedTicketNotification(row) ? "events"
      : context?.features?.membership === false ? "points" : "membership";
    if (((friendCoupon || directEventAward) && (context?.features?.membership !== true || context?.features?.events !== true)) ||
        context?.module_line?.[module]?.notifications?.member?.mode === 'disabled') {
      const suppressed=await supabase.from('scheduled_grant_messages').update({status:'cancelled',last_error:'NOTIFICATIONS_DISABLED',updated_at:new Date().toISOString()})
        .eq('id',row.id).eq('status','sending');
      if(suppressed.error){failed++;return;}
      await writeAudit(supabase,row,'success',{reason:'notifications_disabled',skipped:true});
      return;
    }
    const token = await withBusinessModule(module, () => lineToken(supabase)).catch(() => "") || (businessContext() ? "" : legacyToken);
    if (!token) {
      const attempts = Number(row.attempt_count || 0);
      const terminal = attempts >= 3;
      await supabase.from("scheduled_grant_messages").update({
        status:terminal ? "failed" : "pending",
        scheduled_for:terminal ? row.scheduled_for : new Date(Date.now() + 2 * 60 * 1000).toISOString(),
        last_error:"LINE 通知尚未設定。",
        updated_at:new Date().toISOString(),
      }).eq("id",row.id).eq("status","sending");
      await writeAudit(supabase,row,"failed",{ reason:"token_missing",terminal,attemptCount:attempts });
      failed += 1;
      return;
    }

    const result = await withBusinessModule(module, () => dispatchOne(supabase,token,row,eventLiffUrl));
    if (result.suppressed) {
      if (result.action !== "skip") await supabase.from("scheduled_grant_messages").update({
        status:result.action === "defer" ? "pending" : "cancelled",last_error:result.error,
        ...(result.scheduledFor ? {scheduled_for:result.scheduledFor} : {}),updated_at:new Date().toISOString(),
      }).eq("id",row.id).eq("status","sending");
      await writeAudit(supabase,row,"success",{ skipped:true,reason:result.error });
      return;
    }
    if (result.sent) {
      await supabase.from("scheduled_grant_messages").update({
        status:"sent",sent_at:new Date().toISOString(),line_request_id:result.lineRequestId,last_error:"",updated_at:new Date().toISOString(),
      }).eq("id",row.id).eq("status","sending");
      await writeAudit(supabase,row,"success",{ lineRequestId:result.lineRequestId,attemptCount:Number(row.attempt_count || 0),dynamicSectionsRefreshed:!friendCoupon });
      sent += 1;
    } else {
      const attempts = Number(row.attempt_count || 0);
      const terminal = attempts >= 3;
      await supabase.from("scheduled_grant_messages").update({
        status:terminal ? "failed" : "pending",
        scheduled_for:terminal ? row.scheduled_for : new Date(Date.now() + 2 * 60 * 1000).toISOString(),
        last_error:result.error.slice(0,500),line_request_id:result.lineRequestId,updated_at:new Date().toISOString(),
      }).eq("id",row.id).eq("status","sending");
      await writeAudit(supabase,row,"failed",{ reason:result.error,lineRequestId:result.lineRequestId,terminal,attemptCount:attempts,dynamicSectionsRefreshed:false });
      failed += 1;
    }
  }, (row: any) => String(row.line_user_id || ''));

  return new Response(JSON.stringify(await withJoinResult({ ok:true,claimed:rows.length,sent,failed })),{ status:200,headers:{ "Content-Type":"application/json","Cache-Control":"no-store" } });
});
