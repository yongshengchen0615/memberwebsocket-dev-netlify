// Internal aid for the authenticated ordinary relay worker, never a public
// booking endpoint. Database chooses the configured route and reference,
// and independently rechecks the current job, receipt, route and lease.
import {relayHeading} from './display-reference.mjs';
import {validRelayDestination} from '../_shared/mobilerun-route-input.mjs';
const validScope=s=>validRelayDestination(s?.chat)&&s?.officialAccountId==null&&
  Boolean(relayHeading({eventKind:'created',replyReference:s?.reference}))&&
  Number.isSafeInteger(s?.remainingMs)&&s.remainingMs>0&&s.remainingMs<=45000;
const validDigest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function createLlmSourceCapture({call,phone}){
  return {
    async prepareSource(lease,job,reference,digest){
      if(!relayHeading({eventKind:'created',replyReference:reference})||!validDigest(digest))return false;
      return await call('prepare',lease,job,null,reference,digest)===true;
    },
    async sealSource(lease,job,task){
      const read=()=>call('scope',lease,job,task,null,null);
      const row=await read();if(!validScope(row))return false;
      const scope=Object.freeze({chat:row.chat,references:Object.freeze([row.reference])});
      const current=async()=>{
        const fresh=await read();
        return validScope(fresh)&&fresh.chat===scope.chat&&
          fresh.reference===scope.references[0]?fresh:null;
      };
      const evidence=await phone.verifySentConversationContinuity(scope,async()=>Boolean(await current()),async()=>(await current())?.remainingMs??null);
      if(evidence?.reference!==scope.references[0]||!validDigest(evidence.messageSha256)||!validDigest(evidence.conversationSha256)||!await current())return false;
      return await call('seal',lease,job,task,evidence.reference,evidence.messageSha256,evidence.conversationSha256)===true;
    }
  };
}
