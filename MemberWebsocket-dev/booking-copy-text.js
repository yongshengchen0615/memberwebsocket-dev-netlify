// One formatter shared by the management clipboard and LINE delivery.
(function (root) {
  'use strict';
  function genderLabel(gender) {
    return gender === 'male' ? '男' : gender === 'female' ? '女' : '未填';
  }
  function contactGenderLabel(salutation) {
    return genderLabel(salutation === 'mr' ? 'male' : salutation === 'ms' ? 'female' : '');
  }
  function bookingPersonSalutation(booking) {
    return String(booking?.bookingPersonSalutation ?? booking?.recordedContactSalutation ?? '');
  }
  function participantGender(participant, index, firstGender) {
    const recorded = participant?.gender;
    if (recorded === 'male' || recorded === 'female') return recorded;
    return Number(participant?.position || index + 1) === 1 && (firstGender === 'male' || firstGender === 'female') ? firstGender : '';
  }
  function format(b, clipboard = false) {
    const names = ['第一','第二','第三','第四','第五','第六','第七','第八','第九','第十'];
    const date = String(b.bookingDate || '—');
    const startDate = String(b.startAt || '').slice(0,10) || date;
    const endDate = String(b.endAt || '').slice(0,10) || date;
    const phone = String(b.phone || '—').replace(/[\s()－—-]/g,'') || '—';
    const participants = Array.isArray(b.participants) ? b.participants : [];
    const lines = clipboard
      ? [`日期：${date}`, `時間：${String(b.startTime || '—').slice(0,5)}`,
        ...(b.omitContact === true ? ['預約來源：櫃檯人員'] :
          [`預約人：${String(b.name || '未取得預約人資料')}`, `電話：${phone}`, `預約人性別：${contactGenderLabel(bookingPersonSalutation(b))}`]),
        `預約人數：${Math.max(1,Number(b.partySize || participants.length || 1))} 位`]
      : [`營業日 ${date}｜${String(b.startTime || '—').slice(0,5)}–${String(b.endTime || '—').slice(0,5)}${endDate > startDate ? '（隔日）' : ''}`,
        String(b.name || '未取得預約人資料'), `電話：${phone}`,
        `預約人數：${Math.max(1,Number(b.partySize || participants.length || 1))} 位`, ''];
    participants.forEach((p,i) => {
      const items = (Array.isArray(p.items) ? p.items : []).map(x => {
        const title = String(x.serviceTitle || '預約項目').trim();
        const quantity = Math.max(1,Number(x.quantity || 1));
        return quantity > 1 ? `${title} × ${quantity}` : title;
      }).join('、') || '—';
      lines.push(`${names[i] || `第 ${i+1} `}位預約`,...(clipboard ? [`性別：${genderLabel(participantGender(p,i,b.firstParticipantGender))}`] : []),`預約項目：${items}`,`預約技師：${String(p.technicianName || '現場安排').replace(/（主要技師）/g,'').trim() || '現場安排'}`);
      if (String(p.memberNote || '').trim()) lines.push(`個別備註：${String(p.memberNote).trim()}`);
      if(i < participants.length-1) lines.push('');
    });
    if (String(b.adminNote || '').trim()) lines.push('', `管理端說明：${String(b.adminNote).trim()}`);
    return lines.join('\n');
  }
  root.BookingCopyText = Object.freeze({format, genderLabel, contactGenderLabel, bookingPersonSalutation, participantGender, formatClipboard: (booking) => format(booking, true)});
})(globalThis);
