import bookingApi from "../booking-api/index.ts";
import memberApi from "../api/index.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.0";

// Synthetic LINE verification plus local responses at the PostgREST boundary.
// Exercise the actual booking API, trusted admin context and group slot reader.
Deno.test("AC429 verify proxy actor, member-only slot selection, current prices and write identity", async () => {
  const actor = "U" + "a".repeat(32);
  const tenantId = "10000000-0000-4000-8000-000000000001";
  const memberId = "20000000-0000-4000-8000-000000000002";
  const lineUserId = "U" + "b".repeat(32);
  const technicianId = "30000000-0000-4000-8000-000000000003";
  const serviceId = "40000000-0000-4000-8000-000000000004";
  const bookingId = "50000000-0000-4000-8000-000000000005";
  const schema = "business_" + tenantId.replaceAll("-", "");
  const business = "proxy-merchant";
  const token = "e30." + btoa(JSON.stringify({ sub: actor })) + ".signature";
  const today = new Date().toLocaleDateString("sv-SE", {timeZone:"Asia/Taipei"});
  const bookingDate = new Date(Date.parse(today+"T00:00:00Z")+86400000).toISOString().slice(0,10);
  const participants = [{ gender:"female",technicianId,items:[{ serviceId,quantity:1 }] }];
  const proposal = {memberId,bookingDate,participants};
  const requestId = "PROXY-" + crypto.randomUUID();
  const expectedPrices = [{serviceId,priceVersion:crypto.randomUUID(),priceAmount:100}];
  const paths:string[] = [], violations:string[] = [], commands:string[] = [];
  let writes = 0, dispatches = 0, recordsOnly = false, lookups = 0;
  let operatorGrants: string[] | null = null;
  const oldEnv = Deno.env.get, oldFetch = globalThis.fetch;
  const check = (ok:unknown, message:string) => { if (!ok) throw new Error(message); };
  const oldUrl = "https://runtime-fixture.supabase.co";
  Deno.env.get = (k:string)=>({ SUPABASE_URL:oldUrl, SUPABASE_PUBLIC_URL:"https://bmwhojszsnxliekkhrka.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY:"fixture" } as Record<string,string>)[k];
  globalThis.fetch = (async (input:RequestInfo|URL,init?:RequestInit)=>{
    const url = new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url);
    const route = url.pathname.split("/").at(-1) || "";
    const headers = new Headers(init?.headers);
    paths.push(route);
    if (route==="platform_default_admin_login_get") return Response.json({adminLiffId:"2010791619-TestAdmin",version:1});
    if (route==="config.json") return Response.json({supabaseUrl:"https://bmwhojszsnxliekkhrka.supabase.co",
      supabaseFunctionUrl:"https://bmwhojszsnxliekkhrka.supabase.co/functions/v1/api",
      adminLiffId:"2010791619-TestAdmin",platformLiffId:"2012065297-TestRoot"});
    if (route==="verify") {
      const form = new URLSearchParams(init?.body as string);
      if (form.get("id_token")!==token||form.get("client_id")!=="2010791619") violations.push("identity mismatch");
      return Response.json({sub:actor,aud:form.get("client_id"),iss:"https://access.line.me",
        iat:Math.floor(Date.now()/1000)-5,exp:Math.floor(Date.now()/1000)+300});
    }
    if (route==="platform_operator_authorization") return Response.json(operatorGrants && {
      membership:true,booking:true,_grantVersion:4,_actionGrants:operatorGrants,
    });
    if (route==="platform_business_context_v2") return Response.json({
      id:tenantId,slug:business,name:"Shop",status:"active",runtime_schema:schema,
      owner_line_user_id:operatorGrants?"U"+"d".repeat(32):actor,owner_qualification_status:"approved",admin_access_revoked_before:null,
      owner_admin_permissions:recordsOnly?{version:3,featureGrants:{membership:true,booking:true},
        actionGrants:["membership.records-scoped","membership.records"]}:null,
      features:{membership:true,booking:true},line_config:{},credentials_configured:false,
    });
    if(route==="members"&&url.searchParams.get("line_user_id")==="eq."+lineUserId){
      lookups++;
      if (headers.get("accept-profile")!==schema) violations.push("wrong 360 merchant");
      return Response.json([{id:memberId,line_user_id:lineUserId,member_code:"AB00025",display_name:"陳小姐",is_test_account:false}]);
    }
    if(["members","member_removal_jobs","test_mode_settings"].includes(route))return Response.json([]);
    if(route==="consume_api_rate_limit") return Response.json(true);
    if(route==="admins") return Response.json([{line_user_id:actor,role:"admin",status:"active"}]);
    if(route==="platform_dispatch_booking") {
      dispatches++;
      return Response.json(true);
    }
    if (route==="platform_admin_member_booking") {
      const args = JSON.parse(String(init?.body));
      const op = args.p_input.operation;
      commands.push(op);
      if (args.p_actor!==actor||args.p_tenant_id!==tenantId||!args.p_issued_at||
        (op!=="members"&&args.p_input.memberId!==memberId)) violations.push("RPC authority mismatch");
      if (op==="members") {
        const row={memberId,memberCode:"AB00025",displayName:"陳小姐"};
        if (args.p_input.page) {
          if (args.p_input.after!=="AB00020") violations.push("wrong cursor");
          return Response.json({members:[row],nextCursor:null});
        }
        if (args.p_input.memberId) {
          if (args.p_input.memberId!==memberId) violations.push("wrong member");
          return Response.json({members:[{...row,salutation:"ms"}],activeTechnicianIds:[technicianId]});
        }
        return Response.json({members:[row]});
      }
      if (op==="create") {
        writes++;
        if (headers.get("x-booking-price-check")!=="1"||
            headers.get("x-booking-price-quote")!==JSON.stringify([{serviceId,priceAmount:100,priceVersion:expectedPrices[0].priceVersion}]))
          violations.push("price header mismatch");
        return Response.json({bookingId,status:"pending",replayed:false});
      }
      return Response.json({member:{id:memberId,salutation:"ms",booking_allowed_technician_ids:[technicianId]}});
    }
    if(route==="platform_member_booking_active_technicians")
      return Response.json([{id:technicianId,is_active:true,gender:"female",allowed_service_ids:null}]);
    if(route==="platform_technician_booking_availability") return Response.json({});
    if(headers.get("accept-profile")!==schema && headers.get("content-profile")!==schema) violations.push("unscoped "+route);
    if(route==="member_booking_tier_privileges")return Response.json({minOnlineBookingDays:1,maxOnlineBookingDays:30});
    if(route==="booking_settings") return Response.json({max_party_size:2,primary_technician_id:technicianId,
      primary_technician_ids:[technicianId],require_primary_technician:true,work_start_time:"09:00:00",work_end_time:"17:00:00",
      slot_interval_minutes:30,technician_hours_enabled:false,min_advance_days:3,max_advance_days:90});
    if(route==="booking_services_priced")return Response.json([
      {id:serviceId,is_active:true,duration_minutes:30,price_amount:100},
      {id:"00000000-0000-4000-8000-000000000010",is_active:true,duration_minutes:10,price_amount:0},
    ]);
    if(["bookings","calendar_items","booking_participant_reservations","booking_completion_settlements",
      "point_entries","point_tickets","event_ticket_claims","automation_test_cases","audit_logs"].includes(route))return Response.json([]);
    violations.push("unexpected path "+route);
    throw Error("unexpected route");
  }) as typeof fetch;
  const send = async (operation:string,payload:Record<string,unknown>)=>{
    const response = await bookingApi.fetch(new Request(oldUrl+"/functions/v1/booking-api",{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"admin.booking.proxy."+operation,
        business,clientType:"admin",idToken:token,pricePublishing:true,expectedPrices:operation==="members"?[]:expectedPrices,...payload})}));
    return await response.json();
  };
  try {
    // AC429 round 2. Both workspaces already read the same single member
    // in 360. Their identifier must be usable without loading a directory.
    const records = async () => (await memberApi.fetch(new Request(oldUrl+"/functions/v1/api",{method:"POST",
      headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"admin.member-records.list",
        business,clientType:"admin",idToken:token,lineUserId})}))).json();
    const selected=(await records()).data?.member;
    check(selected?.memberId===memberId&&selected.lineUserId===lineUserId&&selected.memberCode==="AB00025",
      "360 member identity missing or wrong: "+paths.join(","));
    const nativeDb=createClient(oldUrl,"fixture",{auth:{persistSession:false,autoRefreshToken:false}}).schema(schema);
    const read=memberApi.readNativeAdminMemberWorkspace;
    const native=await read(nativeDb as unknown as Parameters<typeof read>[0],"admin.member-records.list",
      {lineUserId},{membership:true,booking:true});
    const row=("member" in native?native.member:null) as Record<string,unknown>|null;
    check(row?.memberId===memberId&&row.memberCode===selected.memberCode,"native 360 identity mismatch");
    check(lookups===2&&commands.length===0,"360 must not load an additional directory");
    recordsOnly=true;
    const restricted=await records();
    check(restricted.ok&&restricted.data.member.memberCode===selected.memberCode&&!("memberId" in restricted.data.member),
      "records-only access must retain the display identity without a booking identifier");
    for (const [operation,data] of [["members",{memberId}],["slots",proposal],["create",{...proposal,startTime:"10:00",requestId}]] as const){
      const response=await send(operation,data);
      check(response.error?.code==="OPERATOR_ACTION_FORBIDDEN","records-only actor reached "+operation);
    }
    check(commands.length===0,"records-only actor reached a booking RPC");
    recordsOnly=false;
    operatorGrants=["booking.edit","membership.records-scoped"];
    check((await records()).error?.code==="OPERATOR_ACTION_FORBIDDEN","booking permission alone exposed 360");
    check((await send("members",{memberId})).error?.code==="OPERATOR_ACTION_FORBIDDEN"&&commands.length===0,
      "operator missing 360 access reached a booking RPC");
    operatorGrants.push("membership.records");
    check((await records()).data?.member.memberId===memberId,"authorized operator could not open 360");
    const exact=await send("members",{memberId:selected.memberId});
    check(exact.data?.members.length===1&&exact.data.members[0].memberId===memberId&&
      exact.data.members[0].memberCode===selected.memberCode&&commands.join(",")==="members","360 exact lookup failed");
    operatorGrants=null;
    const found = await send("members",{query:"Synthetic"});
    check(found.data?.members[0].memberId===memberId,JSON.stringify({found,paths}));
    const page = await send("members",{page:true,after:"AB00020"});
    check(page.data?.members[0].memberCode==="AB00025"&&page.data.nextCursor===null,JSON.stringify({page,paths}));
    const pick = await send("members",{memberId});
    check(pick.data?.members[0].memberId===memberId&&pick.data.activeTechnicianIds[0]===technicianId,JSON.stringify({pick,paths}));
    const denied = await send("slots",{...proposal,clientType:"member"});
    check(denied.ok===false,"member access accepted");
    const invalid = await send("slots",{...proposal,participants:[{...participants[0],technicianId:bookingId}]});
    check(invalid.error?.code==="MEMBER_TECHNICIAN_RESTRICTED",JSON.stringify({invalid,paths}));
    const quote = await send("slots",proposal);
    check(quote.data?.slots?.some((row:{startTime:string;available:boolean})=>row.startTime==="10:00"&&row.available)
      && quote.data.storeServiceMinutes===10&&quote.data.totalDurationMinutes===40,JSON.stringify({quote,paths}));
    const created = await send("create",{...proposal,startTime:"10:00",requestId,expectedPrices});
    check(created.data?.bookingId===bookingId&&created.data.status==="pending",JSON.stringify({created,paths}));
    check(commands.join(",")==="members,members,members,members,profile,profile,inspect,create"&&writes===1&&dispatches===1,JSON.stringify({commands,writes,dispatches}));
    check(!violations.length,violations.join(","));
  } finally {
    Deno.env.get = oldEnv;
    globalThis.fetch = oldFetch;
  }
});
