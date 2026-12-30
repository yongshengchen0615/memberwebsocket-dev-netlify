// Read the rendered card, not just its status tag. Fixtures use local data.
const {expect}=require('playwright/test');
function ratio(a,b){
 const luminance=rgb=>rgb.match(/\d+/g).slice(0,3).map(n=>Number(n)/255)
  .map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4)
  .reduce((total,c,i)=>total+c*[.2126,.7152,.0722][i],0);
 const [x,y]=[luminance(a),luminance(b)].sort((x,y)=>x-y);
 return (y+.05)/(x+.05);
}
async function checkTone(card,tone,label,theme,width){
 const sample=async()=>card.evaluate((element,selector)=>{
  const box=element.getBoundingClientRect();
  const css=getComputedStyle(element), tag=element.querySelector(selector);
  return {background:css.backgroundColor,border:css.borderTopColor,borderWidth:css.borderTopWidth,
   ink:tag&&getComputedStyle(tag).color,overflow:box.left < -1||box.right>innerWidth+1||element.scrollWidth>element.clientWidth+2};
 },label);
 const palette=theme==='dark'
  ? {pending:'rgb(43, 38, 23)',no_show:'rgb(59, 25, 22)'}
  : {pending:'rgb(255, 244, 217)',no_show:'rgb(249, 222, 220)'};
 const expected=palette[tone];
 await expect.poll(async()=>(await sample()).background,{message:theme+' '+width+'px '+tone+' card fill',timeout:2000}).toBe(expected);
 const current=await sample();
 await expect(card.locator(label)).toBeVisible();
 await expect(card.locator(label)).toContainText(tone==='pending'?(label.includes('booking-item-top')?'等待管理端確認':'待確認'):'爽約');
 expect(current.overflow).toBe(false);
 expect(parseFloat(current.borderWidth)).toBeGreaterThanOrEqual(1);
 expect(ratio(current.border,current.background)).toBeGreaterThanOrEqual(3);
 expect(ratio(current.ink,current.background)).toBeGreaterThanOrEqual(4.5);
}
async function setTheme(page,theme){
 await page.evaluate(value=>{document.documentElement.dataset.theme=value;},theme);
}

// Check actual glyphs and their containers. Page width alone misses a tag
// clipped by a collapsed card, or by the received-history disclosure.
async function checkMemberStatus(labels, minimumSize){
 const samples=await labels.evaluateAll(nodes=>nodes.map(node=>{
  const css=getComputedStyle(node), box=node.getBoundingClientRect();
  const range=document.createRange();range.selectNodeContents(node);
  const row=node.closest('.booking-date-item,.booking-item,li'), bounds=row.getBoundingClientRect();
  let surface=node;
  while(surface.parentElement&&getComputedStyle(surface).backgroundColor==='rgba(0, 0, 0, 0)')surface=surface.parentElement;
  return {text:node.textContent,size:parseFloat(css.fontSize),weight:Number(css.fontWeight),
   ink:css.color,fill:getComputedStyle(surface).backgroundColor,
   fits:row.scrollWidth<=row.clientWidth+1&&box.width>0&&box.height>0&&box.left>=Math.max(0,bounds.left)-1&&box.right<=Math.min(innerWidth,bounds.right)+1
    &&[...range.getClientRects()].every(rect=>rect.left>=box.left-1&&rect.right<=box.right+1&&rect.top>=box.top-1&&rect.bottom<=box.bottom+1)};
 }));
 expect(samples.length).toBeGreaterThan(0);
 for(const sample of samples){
  expect(sample.size,sample.text).toBeGreaterThanOrEqual(minimumSize);
  expect(sample.weight,sample.text).toBeGreaterThanOrEqual(900);
  expect(sample.fits,sample.text).toBe(true);
  expect(ratio(sample.ink,sample.fill),sample.text).toBeGreaterThanOrEqual(4.5);
 }
}
module.exports={checkTone,setTheme,checkMemberStatus,ratio};
