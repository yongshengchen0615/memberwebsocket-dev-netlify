/* Isolated same-page practice. Synthetic examples only; no live payload, request, storage or media. */
(function(root,factory){
  const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.MemberPractice=api;
})(typeof window!=='undefined'?window:globalThis,function(){
  'use strict';
  const choice=(key,label,options,extra={})=>({key,label,options,type:'choice',required:true,...extra});
  const input=(key,label,placeholder,extra={})=>({key,label,placeholder,type:'text',required:true,...extra});
  const check=(key,label)=>({key,label,type:'checkbox',required:true});
  const act=(id,title,description,action,extra={})=>({id,title,description,action,...extra});
  const fields=(id,title,description,fields,extra={})=>({id,title,description,fields,...extra});
  const result=(id,title,description)=>act(id,title,description,'查看模擬結果',{result:true});
  const otp=id=>fields(id,'簡訊驗證','先按發送練習驗證碼，再輸入畫面上的六位數。',[input('otp','驗證碼','6 位數',{pattern:/^123456$/,inputMode:'numeric',maxLength:6})],{sendCode:true});
  // Evaluate only the existing public edit rules against a synthetic future booking.
  // No member booking or transaction is read or created by this capability.
  function canPracticeOnlineEdit({settings,today,now,canModifyOnline}={}){
    const minimum=Number(settings?.minAdvanceDays??0);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(String(today||''))||!Number.isFinite(now)||typeof canModifyOnline!=='function'||!Number.isInteger(minimum)||minimum<0||minimum>365)return false;
    const date=new Date(today+'T00:00:00Z');if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==today)return false;
    date.setUTCDate(date.getUTCDate()+Math.max(1,minimum));
    return canModifyOnline({status:'confirmed',bookingDate:date.toISOString().slice(0,10),startTime:'10:00'},settings,today,now)===true;
  }
  // Keep only the shape of the public booking rule. No live names, IDs or
  // rosters enter a practice journey, including after an explicit clear.
  function bookingTechnicianCapabilities(settings){
    const ids=Array.isArray(settings?.primaryTechnicianIds)?settings.primaryTechnicianIds:[settings?.primaryTechnicianId];
    const count=new Set(ids.filter(id=>typeof id==='string'&&id.trim())).size;
    return {
      primaryConfigured:count>0,
      primarySingle:count===1,
      primaryRequired:count>0&&settings.requirePrimaryTechnician!==false&&settings.memberPrimaryOptional!==true
    };
  }
  function buildPracticeJourney(surface,enabled=()=>false){
    const out=[],add=(...steps)=>out.push(...steps),has=key=>enabled(key);
    const monthly=()=>{if(has('tiers'))add(act('monthly','本月階級優惠','查看示例中的活動時間、階級與適用服務。','展開查看說明',{details:'示例：完成60分鐘服務，可加贈12分鐘。符合活動條件才有優惠。'}));};
    const profileFields=[
      input('surname','姓氏','例如：王',{maxLength:40}),
      choice('salutation','稱謂',[['mr','先生'],['ms','小姐']],{type:'select'}),
      input('birthday',has('birthdayRequired')?'生日':'生日（選填）','例如：1990-06-15',{type:surface==='memberSetup'?'birthday-picker':'date',required:has('birthdayRequired'),pattern:/^\d{4}-\d{2}-\d{2}$/}),
      choice('country','國碼',[['tw','台灣 +886'],['cn','中國 +86'],['hk','香港 +852'],['mo','澳門 +853'],['sg','新加坡 +65'],['my','馬來西亞 +60']],{type:'select'}),
      input('phone','聯絡電話（練習）','例如：0912000000',{inputMode:'tel',maxLength:24,pattern:/^[0-9+() -]{6,24}$/})
    ];
    const person=(id,title)=>{
      const mandatory=has('primaryRequired');
      const required=mandatory&&id!=='booking-companion';
      const configured=has('primaryConfigured')||mandatory;
      const exclusive=configured?[['ten','活動專屬技師10（男）']]:[];
      if(configured&&!has('primarySingle'))exclusive.push(['twelve','活動專屬技師12（女）']);
      const options=required?exclusive:[['onsite','現場安排'],['woman','現場安排女技師'],
        configured?['sixteen','16（男）']:['ten','10（男）'],...exclusive];
      const keys=options.map(([key])=>key);
      const fixed=required&&keys.length===1?keys[0]:'';
      const description=fixed?'本例已固定一位活動專屬技師，請選性別及服務項目。':'先選性別、技師，再從服務類型加入項目。';
      return fields(id,title,description,[
        choice('gender','預約人性別',[['male','男性'],['female','女性']]),
        choice('technician','預約技師',options,{depends:'gender',filter:{male:keys,female:keys},fixed}),
        choice('category','項目類型',[['foot','腳底按摩'],['body','身體指壓']],{requiresPrior:'gender'}),
        choice('service','可選預約項目',[['40','腳底40分鐘　NT 800　增加'],['60','全身60分鐘　NT 1100　增加'],['female','女客女技師60分鐘　NT 1100　增加']],{depends:'category',filter:{foot:['40'],body:['60','female']},service:true}),
        input('note','備註（選填）','練習備註',{required:false,maxLength:500})
      ]);
    };
    const benefits=id=>fields(id,'本次可使用優惠','選擇優惠或不使用優惠，再模擬送出。',[choice('benefit','優惠',[['none','不使用優惠'],...(has('benefits')?[['demo','練習優惠：折抵100元']]:[])])],{action:'送出預約（模擬）'});
    const time=(id,options)=>fields(id,'選擇可預約時間','點選示例時間。',[choice('time','可預約時間',options),...(has('reminder')?[choice('reminder','LINE 預約提醒',[['none','不提醒'],['hour','提前一小時']])]:[]),input('note','備註（選填）','練習預約',{required:false,maxLength:500})]);
    switch(surface){
    case 'memberSetup':
      add(fields('setup-profile','填寫會員資料','以下是練習資料，不要輸入自己的真實電話。',profileFields));if(has('setupOtp'))add(otp('setup-verify'));
      add(fields('setup-terms','閱讀會員條款','閱讀練習條款後勾選，不會同意正式條款。',[check('agree','我已閱讀並同意上述版本的條款')],{details:'示例條款：請確認會員資料及預約規則。正式加入前請閱讀店家的實際條款。'}),act('setup-submit','確認會員資料','核對練習稱呼及電話。','加入會員並開啟會員卡（模擬）',{reviewFrom:'setup-profile'}),result('setup-result','模擬加入成功','練習會員卡已開啟，未建立正式會員。'));break;
    case 'memberTerms':
      add(fields('terms-read','確認新版條款','展開閱讀練習條款後勾選。',[check('agree','我已閱讀並同意上述版本的條款')],{details:'示例條款：請遵守店家預約、取消與優惠規則。'}),act('terms-submit','同意新版條款','只練習同意動作。','同意並繼續（模擬）'),result('terms-result','模擬同意完成','未變更正式同意紀錄。'));break;
    case 'member':
      add(act('member-pass','會員卡','查看示例會員卡、稱呼、會員編號。','查看會員卡',{details:'練習會員 王先生・會員編號 DEMO-001'}));
      if(has('tierProgress'))add(act('tier-progress','會員階級與升等','查看累積服務分鐘與下一級特權。','查看升等進度',{details:'銅級480分鐘；距離銀級尚差120分鐘。'}));
      if(has('profileEdit')){
        add(act('member-edit-open','個人資料','點選修改入口。','一次修改會員資料'),fields('member-edit','一次修改會員資料','輸入練習資料。',profileFields));
        if(has('editOtp'))add(otp('member-verify'));
        add(fields('member-reason','再次修改原因','填寫至少5個字的練習修改原因。',[input('reason','修改原因','例如：練習更正電話',{minLength:5,maxLength:500})]),act('member-edit-submit','確認修改','核對所有練習欄位。','確認全部修改（模擬）',{reviewFrom:'member-edit'}),result('member-edit-result','模擬修改完成','正式個人資料未更改。'));
      }else add(act('member-edit-locked','檢視會員資料','目前這個入口不提供修改；仍可查看會員資料。','查看說明',{details:'依店家目前的會員資料修改規則。'}));
      add(act('member-code','會員編號','練習複製自己的會員編號。','複製會員編號（模擬）',{details:'示例會員編號 DEMO-001，不會寫入剪貼簿。'}));
      if(has('friends'))add(act('friends-open','好友中心','先開啟好友中心。','好友中心'),fields('friend-lookup','查找好友','輸入練習會員編號 DEMO-002。',[input('friendCode','會員編號','DEMO-002',{pattern:/^DEMO-002$/})],{action:'查找好友'}),act('friend-confirm','確認好友','示例好友：小林。','送出邀請（模擬）'),result('friend-result','模擬邀請已送出','未新增好友，也未傳送邀請通知。'),...['accept','remove','block','unblock'].flatMap((id,i)=>[act('friend-'+id,'好友與邀請','操作另一筆練習好友資料。',['接受','移除','封鎖','解除封鎖'][i]+'（模擬）'),result('friend-'+id+'-result','模擬操作完成','未變更正式好友關係。')]));
      if(has('receivedHistory'))add(act('member-received','過往受預約紀錄','展開練習受預約服務紀錄。','查看過往受預約紀錄',{details:'示例：明日09:30・已完成。'}));
      monthly();add(result('member-done','會員卡練習完成','未變更任何正式會員資料。'));break;
    case 'points':
      monthly();add(fields('points-tab','切換集點卡','點選想查看的練習卡片。',[choice('card','選擇集點卡',[['foot','腳底集點卡'],['body','身體集點卡']])]),act('points-progress','查看集點進度','查看示例點數、期限及使用說明。','查看使用與優惠說明',{details:'練習點數6點，5點可折抵100元。'}),act('points-code','會員編號','練習查看會員編號。','複製會員編號（模擬）',{details:'DEMO-001；不會寫入剪貼簿。'}));
      if(has('pointTransfer'))add(act('points-transfer-open','點數轉贈','使用練習點數餘額6點。','點數轉贈'),fields('points-lookup','確認收件會員','輸入練習會員編號 DEMO-002，或從好友名單選擇。',[input('friendCode','收件會員編號','DEMO-002',{type:'member-recipient',pattern:/^DEMO-002$/})],{action:'確認收件會員'}),fields('points-transfer','確認收件會員及轉贈點數','收件會員：練習好友 小林。只能輸入1到6點。',[input('amount','轉贈點數','1',{type:'number',inputMode:'numeric',pattern:/^[1-6]$/})]),act('points-transfer-submit','確認轉贈','核對練習好友與點數。','確認轉贈（模擬）',{reviewFrom:'points-lookup'}),result('points-transfer-result','模擬轉贈完成','正式點數沒有被扣除，好友未收到通知。'));
      add(act('points-ticket','本張集點卡票券','先查看另一張獨立練習卡的優惠及適用條件。','查看票券',{details:'示例：5點折抵100元，僅示意。'}),fields('points-ticket-select','勾選使用票券','選擇練習票券，確認符合的已確認預約。',[check('ticket','腳底集點卡折抵100元'),choice('reservation','已確認預約',[['booking1','明日10:00・腳底按摩']])]),act('points-use','使用與預約','練習確認使用。','確認使用（模擬）'),result('points-use-result','模擬使用完成','無點數、票券或預約變動。'),act('points-history','票券使用紀錄','展開練習使用紀錄。','查看所有使用紀錄',{details:'示例：腳底集點卡折抵100元・練習紀錄'}),result('points-done','集點卡練習完成','正式點數不變。'));break;
    case 'event':
      monthly();add(act('event-view','活動與票券','查看練習票券名稱、期間、條件。','查看並使用',{details:'示例票券：滿千折百。需符合有效期限、服務條件與會員資格。'}),act('event-issued','自動發放票券','符合條件由系統發放，不需手動領取。','查看已發放票券',{details:'示例：滿千折百票券已發放。'}),fields('event-booking','選擇符合條件的預約','核對練習已確認預約。',[choice('reservation','選擇預約',[['booking1','明日10:00・已確認・腳底按摩']])]));
      if(has('ticketBinding'))add(act('event-bind','綁定已有預約','把另一張示例已發放票券綁定至已確認預約。','綁定至選取的預約（模擬）'),result('event-bind-result','模擬綁定完成','未綁定正式預約。'));
      if(has('ticketGps'))add(act('event-location','確認使用地點','只模擬定位結果，不要求定位權限。','重新檢查是否位於可使用地點（模擬）',{details:'示例結果：地點符合使用條件。'}));
      add(act('event-use','確認使用票券','使用後顯示練習核銷結果。','確認使用（模擬）'),result('event-use-result','模擬核銷完成','未核銷正式票券。'));
      if(has('ticketLottery'))add(act('event-lottery','活動抽獎券','選擇另一張示例已發放抽獎券後使用。','確認使用抽獎券（模擬）'),result('event-lottery-result','模擬抽獎結果','示例：折抵100元，沒有正式抽獎或發獎。'));
      if(has('ticketTransfer'))add(fields('event-transfer','轉贈好友','使用另一張示例可轉贈票券。',[choice('recipient','選擇好友',[['demo2','練習好友 小林']])]),act('event-transfer-submit','核對轉贈','確認收件好友。','確認轉贈好友（模擬）'),result('event-transfer-result','模擬轉贈完成','未轉贈正式票券。'));
      add(act('event-history','票券使用紀錄','查看已使用與已轉贈練習紀錄。','展開票券使用紀錄',{details:'示例：已使用滿千折百票券'}),result('event-done','活動票券練習完成','未領取、核銷或轉贈正式票券。'));break;
    case 'calendar':
      monthly();add(fields('calendar-month','切換月份','用左右按鈕切換練習月份。',[choice('month','月份切換',[['prev','‹ 上一個月'],['next','下一個月 ›']])]),fields('calendar-date','查看休假日與活動','點選日期卡片，查看練習活動。',[choice('date','有活動的日期',[['15','15日・會員活動'],['20','20日・公休']],{disabledValues:['20']})]),act('calendar-details','日期活動','查看當日活動與休假資訊。','查看日期說明',{details:'示例：會員活動依適用時間與服務條件；公休日無預約。'}),act('calendar-today','回本月','回到練習本月。','回到本月'),result('calendar-done','日曆練習完成','正式日曆沒有變動。'));break;
    case 'booking':
      monthly();
      if(has('noShowPolicy'))add(act('booking-no-show-policy','爽約制度','先閱讀店家本頁規定，再查看練習情境。','查看爽約制度',{details:'寬限時間與累計限制依本頁店家設定。示例：超過寬限時間後不能自行取消，需等待管理員審核；不是由會員自行標記爽約。'}));
      if(!has('bookingBlocked')){
        add(act('booking-notice','預約說明','先閱讀練習預約規則。','確認',{details:'示例：預約日期、項目及服務時間由店家確認。'}),fields('booking-date','選擇預約日期','從練習日期卡片選擇，不占用名額。',[choice('date','可預約日期',[['tomorrow','明日・可預約'],['later','後日・可預約']])]),act('booking-day','日期預約資料','這一天尚有練習名額。','線上預約'),person('booking-person','第一位預約人（本人）'));
        if(has('groupBooking'))add(act('booking-add','多人預約','練習增加第二位預約人，逐位選擇。','增加預約人'),person('booking-companion','第二位預約人'));
        add(time('booking-time',[['10','10:00'],['14','14:00']]),act('booking-review','確認預約內容','核對每位練習預約人、服務、日期與時間。','下一步：選擇優惠',{reviewFrom:'booking-date'}),benefits('booking-benefits'),result('booking-result','模擬預約已送出','未占用名額、未扣點、未發出 LINE 通知。'));
      }else add(act('booking-blocked','目前無法新增預約','查看店家設定的限制原因。','查看原因',{details:has('noShowRestricted')?'示例：因爽約次數達限制，暫時無法線上預約；既有預約仍可查詢。':'示例：待確認預約已達上限，現有預約仍可查詢。'}));
      add(act('booking-history','我的預約','查看練習日期中的預約紀錄。','查看預約資料',{details:'示例：明日10:00・已確認・腳底按摩'}));
      if(has('noShowHistory'))add(fields('booking-no-show-history','爽約紀錄','點選練習日期查看紀錄。',[choice('date','爽約日期',[['past','昨日・爽約']])]),act('booking-no-show-record','查看爽約資料','查看練習紀錄；不變更正式狀態。','查看預約資料',{details:'示例：已過預約日期、由管理員確認為爽約；可查看原預約資料。'}));
      if(has('modifyBooking'))add(act('booking-edit-open','修改預約','開啟允許修改的示例預約。','修改預約'),person('booking-edit-person','修改預約項目'),time('booking-edit-time',[['14','14:00'],['15','15:00']]),act('booking-edit-review','確認修改內容','核對修改後的練習預約。','下一步：選擇優惠',{reviewFrom:'booking-edit-person'}),benefits('booking-edit-submit'),result('booking-edit-result','模擬改約完成','正式預約不受影響。'));
      if(has('cancelBooking'))add(act('booking-cancel-open','取消預約','開啟允許取消的示例預約。','取消預約'),act('booking-cancel-submit','確認取消預約','核對示例預約。','確認取消（模擬）'),result('booking-cancel-result','模擬取消完成','未取消正式預約或通知任何人。'));
      if(has('bookingReceipt'))add(act('booking-receipt-open','拍攝收據送出審核','在示例已確認預約中開啟收據。','拍攝收據送出審核'),act('booking-receipt-photo','拍攝收據','使用示例收據，不啟用相機。','拍攝收據（模擬）',{details:'示例收據：腳底按摩800元。'}),act('booking-receipt-submit','確認送出審核','已核對示例收據。','送出審核（模擬）'),result('booking-receipt-result','模擬收據送審完成','未上傳相片或變更預約。'));
      if(has('snapshot')){
        add(act('booking-snapshot-open','快照模式','練習切換現場快照模式。','開啟快照模式'));
        if(has('snapshotLocation'))add(act('booking-snapshot-location','確認使用地點','使用示例定位，不開啟定位。','重新定位（模擬）',{details:'模擬結果：位於可使用地點。'}));
        else if(has('snapshotLocationUnknown'))add(act('booking-snapshot-policy-unknown','確認定位規則','暫時無法確認店家定位設定，本輪不模擬送審；請稍後重新開啟使用教學。','了解後繼續',{details:'如果店家要求定位，需允許裝置定位並確認位於可使用地點。'}));
        if(!has('snapshotLocationUnknown'))add(act('booking-snapshot-photo','拍攝收據','這裡使用示例收據，不開啟相機。','拍攝收據（模擬）',{details:'示例收據・服務40分鐘・800元'}),act('booking-snapshot-submit','送出審核','只使用示例收據。','送出審核（模擬）'),result('booking-snapshot-result','模擬送審完成','未拍照、定位或上傳任何資料。'),act('booking-snapshot-refresh','更新登記狀態','查看練習收據送審狀態。','更新登記狀態',{details:'示例：等待管理員審核。'}),act('booking-snapshot-recapture','重新拍攝收據','練習取代等待登記的示例收據。','重新拍攝（模擬）'),act('booking-snapshot-recapture-submit','確認重拍','送出新的示例收據。','送出審核（模擬）'),result('booking-snapshot-recapture-result','模擬替換完成','未覆蓋正式收據。'),act('booking-snapshot-withdraw','撤回登記','等待審核時練習撤回。','撤回登記'),act('booking-snapshot-withdraw-confirm','確認撤回登記','未核准票券不會核銷。','確認撤回（模擬）'),result('booking-snapshot-withdraw-result','模擬撤回完成','正式收據與票券不受影響。'),act('booking-snapshot-tickets','我的可用票券','向現場管理員出示示例票券。','查看可用票券',{details:'示例：腳底集點卡優惠。'}));
      }
      add(result('booking-done','預約練習完成','所有操作只使用示例資料。'));break;
    }
    return out;
  }
  function allowedChoice(field,key,values,ownerTechnician){
    if(field.depends&&!field.filter[values[field.depends]]?.includes(key))return false;
    if(field.key==='technician'&&key===ownerTechnician&&!['onsite','woman'].includes(key))return false;
    return !field.service||key!=='female'||(values.gender==='female'&&['woman','twelve'].includes(values.technician));
  }
  function validatePracticeStep(step,values,ownerTechnician){
    if(!step)return false;if(step.sendCode&&values.sent!==true)return false;
    if(step.details&&step.fields&&values.read!==true)return false;
    return (step.fields||[]).every(field=>{
      const raw=values[field.key],value=typeof raw==='string'?raw.trim():raw;
      if(field.type==='checkbox')return value===true;if(value==null||value==='')return !field.required;
      if(field.type==='date'||field.type==='birthday-picker'){const actual=new Date(value+'T00:00:00Z');if(!Number.isFinite(actual.getTime())||actual.toISOString().slice(0,10)!==value)return false;}
      if(field.options){
        if(!field.options.some(([k])=>k===value)||field.disabledValues?.includes(value))return false;
        if(!allowedChoice(field,value,values,ownerTechnician))return false;
      }
      return (!field.pattern||field.pattern.test(value))&&(!field.minLength||String(value).length>=field.minLength)&&(!field.maxLength||String(value).length<=field.maxLength);
    });
  }
  function mount(container,journey,onExit,onStep){
    const doc=container.ownerDocument;let position=0,records=journey.map(()=>Object.create(null));
    const make=(tag,label,cls)=>{const el=doc.createElement(tag);if(label)el.textContent=label;if(cls)el.className=cls;return el;};
    function render(){
      const step=journey[position],values=records[position];if(!step){onExit();return;}
      const ownerTechnician=step.id==='booking-companion'?records[journey.findIndex(s=>s.id==='booking-person')]?.technician:null;
      container.replaceChildren();container.dataset.step=step.id;onStep(step,position+1,journey.length);
      function set(key,value){
        if(values[key]!==value){
          values[key]=value;
          // Changes to an earlier mandatory step invalidate dependent later practice actions.
          for(let i=position+1;i<records.length;i++)records[i]=Object.create(null);
        }
      }
      const body=make('div','','member-practice-body'),error=make('p','','member-practice-error');error.setAttribute('role','alert');
      const btn=(text,handler,cls='button button-dark')=>{const b=make('button',text,cls);b.type='button';b.addEventListener('click',handler);return b;};
      if(step.result){
        let summary='✓ 模擬操作完成';
        if(step.id==='booking-result')summary='✓ 待確認預約・練習編號 DEMO-BOOK-01';
        if(step.id==='booking-edit-result')summary='✓ 已送出修改・等待重新確認';
        if(step.id==='booking-cancel-result')summary='✓ 預約已取消（練習）';
        if(step.id==='points-transfer-result'){const amount=Number(records[journey.findIndex(s=>s.id==='points-transfer')]?.amount||0);summary='✓ 已轉贈 '+amount+' 點・此練習卡剩 '+(6-amount)+' 點';}
        if(step.id==='points-use-result')summary='✓ 此獨立練習卡扣5點・原6點、剩1點・折抵100元';
        const status=make('p',summary,'member-practice-example');status.setAttribute('role','status');body.append(status);
      }
      if(step.reviewFrom){
        const start=Math.max(0,journey.findIndex(s=>s.id===step.reviewFrom)),list=make('ul','','member-practice-review');
        for(let index=start;index<position;index++)for(const f of journey[index].fields||[]){
          if(!records[index][f.key]||f.key==='otp'||f.type==='checkbox')continue;
          list.append(make('li',f.label+'：'+(f.options?.find(([k])=>k===records[index][f.key])?.[1]||records[index][f.key])));
        }
        if(['booking-review','booking-edit-review'].includes(step.id)){
          const selected=records.slice(start,position).filter(v=>v.service),duration=selected.map(v=>v.service==='40'?40:60),total=selected.reduce((sum,v)=>sum+(v.service==='40'?800:1100),0);
          list.append(make('li','總服務時間：'+Math.max(...duration,0)+'分鐘（各預約人最長服務時間）'),make('li','總金額：NT '+total));
        }body.append(list);
      }
      if(step.details){const d=make('details','','member-practice-example');d.open=!!values.read;const summary=make('summary','查看完整說明');summary.tabIndex=0;d.append(summary,make('p',step.details));d.addEventListener('toggle',()=>{if(d.open)set('read',true);});body.append(d);}
      if(step.sendCode){const code=make('p',values.sent?'練習驗證碼：123456':'','member-practice-example');code.setAttribute('aria-live','polite');body.append(btn('發送簡訊驗證碼（模擬）',()=>{set('sent',true);code.textContent='練習驗證碼：123456';}),code);}
      function makeInput(field){const c=make('input');c.type=field.type==='member-recipient'?'text':field.type;c.autocomplete='off';c.placeholder=field.placeholder||'';c.setAttribute('aria-label',field.label);if(field.required)c.required=true;if(field.inputMode)c.inputMode=field.inputMode;if(field.maxLength)c.maxLength=field.maxLength;if(field.type==='checkbox')c.checked=!!values[field.key];else c.value=values[field.key]||'';c.addEventListener('input',()=>{set(field.key,field.type==='checkbox'?c.checked:field.type==='member-recipient'?c.value.trim().toUpperCase():c.value);error.textContent='';});return c;}
      for(const field of step.fields||[]){
        const layout=field.key==='time'?' slot-grid':field.key==='card'?' card-tabs':field.key==='date'?' booking-date-cards':'';
        const label=make('fieldset','','member-practice-field'+layout);label.append(make('legend',field.label));label.dataset.field=field.key;
        if(field.type==='birthday-picker'){
          const picker=make('div','','member-practice-picker');picker.hidden=true;picker.dataset.practiceBirthdayPicker='';
          const launch=btn(values[field.key]||'選擇生日',()=>{picker.hidden=false;const parts=(values[field.key]||'').split('-');year.value=parts[0]||'';month.value=parts[1]||'';fillDays(parts[2]||'');confirm.disabled=!valid();year.focus({preventScroll:true});},'date-picker-trigger');launch.dataset.birthdayOpen='';
          const dropdown=(part,title,options)=>{const wrap=make('label',title),sel=make('select');sel.dataset.datePart=part;sel.setAttribute('aria-label',title);const blank=make('option','請選擇');blank.value='';sel.append(blank);for(const val of options){const o=make('option',val);o.value=val;sel.append(o);}wrap.append(sel);picker.append(wrap);return sel;};
          const year=dropdown('year','年份',Array.from({length:new Date().getFullYear()-1899},(_,i)=>String(1900+i)).reverse()),month=dropdown('month','月份',Array.from({length:12},(_,i)=>String(i+1).padStart(2,'0'))),day=dropdown('day','日期',[]);
          function fillDays(wanted=''){const size=year.value&&month.value?new Date(Date.UTC(Number(year.value),Number(month.value),0)).getUTCDate():0;day.replaceChildren();const blank=make('option','請選擇');blank.value='';day.append(blank);for(let n=1;n<=size;n++){const val=String(n).padStart(2,'0'),o=make('option',val);o.value=val;day.append(o);}day.value=[...day.options].some(o=>o.value===wanted)?wanted:'';}
          const valid=()=>!!(year.value&&month.value&&day.value);
          const confirm=btn('✓ 完成',()=>{if(!valid())return;set(field.key,[year.value,month.value,day.value].join('-'));launch.textContent=values[field.key];picker.hidden=true;launch.focus({preventScroll:true});});confirm.dataset.birthdayConfirm='';confirm.disabled=true;
          for(const c of [year,month,day])c.addEventListener('change',()=>{if(c!==day)fillDays(day.value);confirm.disabled=!valid();});
          picker.append(confirm,btn('取消',()=>{picker.hidden=true;launch.focus({preventScroll:true});},'button button-outline'));label.append(launch,picker);
        }else if(field.type==='member-recipient'){
          const code=makeInput(field),picker=make('div','','member-practice-picker');picker.hidden=true;picker.dataset.practiceRecipientPicker='';
          const friends=make('select');friends.dataset.recipientFriend='';friends.setAttribute('aria-label','已接受的好友');const blank=make('option','請選擇好友'),friend=make('option','練習好友 小林');blank.value='';friend.value='DEMO-002';friends.append(blank,friend);
          const choose=btn('從好友名單選擇會員編號',()=>{friends.value='';use.disabled=true;picker.hidden=false;friends.focus({preventScroll:true});},'button button-outline');choose.dataset.recipientChoose='';
          const use=btn('使用選取的好友',()=>{if(!friends.value)return;code.value=friends.value;set(field.key,friends.value);picker.hidden=true;code.focus({preventScroll:true});});use.dataset.recipientUse='';use.disabled=true;
          friends.addEventListener('change',()=>use.disabled=!friends.value);picker.append(friends,use,btn('取消',()=>{picker.hidden=true;choose.focus({preventScroll:true});},'button button-outline'));label.append(code,choose,picker);
        }else if(field.type==='select'){
          const sel=make('select');sel.setAttribute('aria-label',field.label);if(field.required)sel.required=true;const blank=make('option','請選擇');blank.value='';sel.append(blank);
          for(const [key,text] of field.options){const o=make('option',text);o.value=key;sel.append(o);}sel.value=values[field.key]||'';sel.addEventListener('change',()=>{set(field.key,sel.value);error.textContent='';});label.append(sel);
        }else if(field.type==='choice'){
          for(const [key,text] of field.options){const b=btn(text,()=>{set(field.key,key);for(const other of step.fields)if(other.depends===field.key||other.requiresPrior===field.key||other.service&&['gender','technician'].includes(field.key))delete values[other.key];refreshChoices();},'button button-outline member-practice-choice'+(field.key==='time'?' slot-button':''));b.dataset.value=key;b.disabled=!!field.disabledValues?.includes(key);label.append(b);}
          if(field.service){const selected=make('p','尚未選擇預約項目','member-practice-example');selected.dataset.selectedService='';const remove=btn('移除',()=>{set(field.key,'');refreshChoices();},'button button-outline');remove.dataset.removeService='';remove.hidden=true;label.append(selected,remove);}
        }else{const wrap=make('label',field.type==='checkbox'?field.label:'');wrap.append(makeInput(field));label.append(wrap);}
        body.append(label);
      }
      let primaryAction=null;
      function refreshChoices(){
        for(const f of step.fields||[])if(f.options&&f.type==='choice'){
          const group=body.querySelector('[data-field="'+f.key+'"]');
          group.hidden=!!(f.requiresPrior&&!values[f.requiresPrior]||f.depends&&!values[f.depends]);
          if(f.fixed&&values[f.depends])set(f.key,f.fixed);
          for(const b of group.querySelectorAll('button[data-value]')){
            b.hidden=!allowedChoice(f,b.dataset.value,values,ownerTechnician);
            if(f.key==='technician')b.disabled=Boolean(f.fixed)||b.hidden;
            b.setAttribute('aria-pressed',String(values[f.key]===b.dataset.value));
          }
          if(f.service){const selected=f.options.find(([key])=>key===values[f.key]);group.querySelector('[data-selected-service]').textContent=selected?'目前選擇：'+selected[1].replace('　增加',''):'尚未選擇預約項目';group.querySelector('[data-remove-service]').hidden=!selected;}
        }
        if(['booking-benefits','booking-edit-submit'].includes(step.id)&&primaryAction)primaryAction.textContent=values.benefit==='demo'?'確認使用優惠送出預約（模擬）':'不使用優惠送出預約（模擬）';
        error.textContent='';
      }
      const actions=make('div','','member-practice-actions');body.append(error);
      if(position>0)actions.append(btn('上一步',()=>{position--;render();},'button button-outline'));
      primaryAction=btn(step.action||'下一步',()=>{
        if(body.querySelector('[data-practice-birthday-picker]:not([hidden]),[data-practice-recipient-picker]:not([hidden])')){error.textContent='請先完成目前選擇，或點取消返回。';return;}
        if(body.querySelector('details[open]'))set('read',true);
        if(step.details&&!step.fields&&!values.read){body.querySelector('details').open=true;set('read',true);return;}
        if(!validatePracticeStep(step,values,ownerTechnician)){error.textContent='請先完成本步驟的必要操作，並確認練習資料正確。';body.querySelector('input:not(:disabled),select:not(:disabled),button:not([hidden])')?.focus({preventScroll:true});return;}
        if(position===journey.length-1){onExit();return;}position++;render();
      });actions.append(primaryAction);refreshChoices();container.append(body,actions);
    }
    render();return()=>{records=[];container.replaceChildren();delete container.dataset.step;};
  }
  return {buildPracticeJourney,validatePracticeStep,canPracticeOnlineEdit,bookingTechnicianCapabilities,mount};
});
