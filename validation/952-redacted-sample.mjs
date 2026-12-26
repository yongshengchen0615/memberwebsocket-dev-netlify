// Fixture for the independent, attested crop policy. The synthetic border and
// lower right corner act as unrelated content. Never pass real screenshots.
import {redactFrame} from './952-private-frames.mjs';

export function syntheticFrames(entry,seed=1){
  for(const [i,key] of ['first','second'].entries()){
    const frame=entry.pair[key];
    const rgb=new Uint8Array(4*3*3).fill(249);
    for(const p of [5,6,9])rgb.fill((seed*10+i)%230+1,p*3,p*3+3);
    frame.raster={width:4,height:3,rgb};
    frame.redaction={verified:true,frameId:frame.id,operationId:frame.operationId,kind:frame.kind,
      crop:{x:1,y:1,w:2,h:2},sensitive:[{x:2,y:2,w:1,h:1}]};
    frame.sha256=entry.vision[key].sha256=redactFrame(frame).sha256;
    delete frame.receipt;
  }
  return entry;
}

export async function saveSyntheticPair(store,entry,seed=1){
  const {pair}=syntheticFrames(entry,seed);
  try{
    const saved=await store.save(pair);
    if(!saved?.first||!saved.second)throw Error('SYNTHETIC_PAIR_WAS_NOT_STORED');
    pair.first.receipt=saved.first;
    pair.second.receipt=saved.second;
    return saved;
  }finally{
    for(const frame of [pair.first,pair.second]){
      frame.raster.rgb.fill(0);
      delete frame.raster;
      delete frame.redaction;
    }
  }
}
