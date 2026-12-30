import {isOaConfirmation} from './oa-confirmation.mjs';
import {hasReplyContradiction} from './reply.mjs';

// Only disambiguate the wording of a single, independently verified reply.
// A question, condition or additional clause must never match by substring.
const arranged=/^(?:這(?:一)?筆)?(?:有排到|(?:已經?|有)(?:(?:幫|為|替)[您你])?(?:排好(?:了)?|排到|保留時段|預約好了|登記好了)|(?:幫|為|替)[您你](?:排好了|留好了))(?:喔|哦|囉)?[。！!～~ ]*$/u;
// Veto explicit conflicts even on a model-reported confirmation. Ignore
// separators only for vetoes, never for a positive match or the reply digest.
const acknowledgementOnly=/^(?:好的?|已?收到(?:預約)?|ok(?:ay)?|嗯|了解|知道了|沒問題|(?:謝謝|感謝)[您你]?)+$/iu;
const unavailable=/(?:沒(?:有)?|不|未)(?:辦法|排|約到|位子|名額|時段|(?:幫|為|替)[您你])|(?:排|約|訂|留)不(?:到|下|了)|不(?:行|清楚|知道|明確)|好像|候補/u;
const alternative=/(?:改|換)(?:到|成|為|時間|時段|日期|技師|明天|下週|其他|另|\d)|(?:時間|時段|日期|須|要)(?:改|換)|改天|改派|改單|改碼/u;
const pending=/先登記再|請幫(?:我|忙)|請(?:您|你)?確認|能否|可否|請等|要等|等.{0,10}(?:確認|回覆|同意)|還要確認|才(?:算|會|可|能)|尚需|需先|之後再|稍後|後才/u;
const future=/(?:會|將|再|打算)(?:(?:幫|為|替)[您你]?)?(?:排|約|預約|登記|安排|確認|保留|處理)/u;
function conflictingWording(text){
  const normalized=text.normalize('NFKC');
  const words=normalized.replace(/[^\p{L}\p{N}]/gu,'');
  return !/\p{L}/u.test(words)||hasReplyContradiction(normalized)||hasReplyContradiction(words)||
    acknowledgementOnly.test(words)||unavailable.test(words)||alternative.test(words)||pending.test(words)||future.test(words);
}
export function replyIntent(intent,text){
  if(intent==='not_confirmed')return intent;
  if(conflictingWording(text))return 'uncertain';
  if(intent==='uncertain'&&(isOaConfirmation(text)||arranged.test(text)))return 'confirmed';
  return intent;
}
