// This only classifies the reply to an independently verified native quote.
// Match the whole statement. A question, date, condition, alternative,
// cancellation or unknown extra clause must never become a confirmation.
const greeting=/^(?:您好|你好|收到|好的|好)(?:[，,！!。～~ ]+)/u;
const courtesy=/(?:[，,。！! ～~]+(?:請準時(?:到店|抵達|前來)|謝謝(?:您|你)?|感謝(?:您|你)?|到時見|到時候見)){1,2}$/u;
const subject=/^(?:(?:您|你)的)?(?:這(?:一)?筆)?(?:預約時段|預約|時段)/u;
const completed=/^(?:已經?|業已)(?:(?:幫|為|替)[您你])?(?:完成(?:預約|登記|安排|確認)|確認預約|保留時段|(?:預約|登記|安排|確認|保留)(?:成功|完成|好了?|妥當|妥)?|成立)$/u;
// Completed reservations in colloquial Traditional Chinese. Avoid accepting
// a request, ability, future intent or a generic acknowledgement.
const reserved=/^(?:已經?|業已)(?:(?:幫|替|為)[您你])?(?:訂好|預訂好|留好|排好|約好|訂妥|排妥|預留好|預留了)(?:了)?(?:預約時段|時段|時間|位置|座位)?$/u;
const done=/^(?:(?:幫|為|替)[您你])?(?:預約|登記|安排|確認|保留)(?:成功|完成|好了|妥當|妥)$/u;

export function isOaConfirmation(text){
  if(typeof text!=='string'||text.length>120||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text))return false;
  const sentence=text.trim().replace(greeting,'').replace(/[。！! ～~🙏👍✅]+$/u,'')
    .replace(courtesy,'').replace(/[。！! ～~]+$/u,'').replace(/[喔哦囉啦]$/u,'');
  if(sentence==='確認預約'||sentence==='預約成功'||sentence==='預約成立')return true;
  const statement=sentence.replace(subject,'');
  if(statement!==sentence&&/^(?:已經?完成|已經?確定|確定了|確認了|成立了|成功了)$/u.test(statement))return true;
  return reserved.test(statement)||completed.test(statement)||done.test(statement)||done.test(sentence);
}
