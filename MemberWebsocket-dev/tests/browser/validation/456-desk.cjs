// Measure the live record and its nested text, not the surrounding day or workload counters.
const {expect}=require('playwright/test');
const {checkTone}=require('../booking-tone.cjs');
const palette={
 pending:{light:['#fff4d9','#a07923','#765817'],dark:['#2b2617','#bd9c48','#e5c675']},
 no_show:{light:['#f9dedc','#b45444','#9c3d31'],dark:['#3b1916','#d27969','#ff9f90']},
};
module.exports=async function checkRecord(card,tone=null,{workload=false}={}){
 const page=card.page();
 await expect(card).toBeVisible();
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.keyboard.press('Tab'); // Enter keyboard modality before checking :focus-visible.
 for(const width of [320,390,768,1280]){
  await page.setViewportSize({width,height:844});
  for(const theme of ['light','dark']){
   await page.evaluate(mode=>window.LumenTheme.set(mode),theme);
   if(tone)await checkTone(card,tone,'.frontdesk-badge,.shared-badge',theme,width);
   const result=await card.evaluate((record,workload)=>{
    const ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
    const paint=(...colors)=>{
     ctx.fillStyle='#fff';ctx.fillRect(0,0,1,1);
     for(const c of colors){ctx.fillStyle=c;ctx.fillRect(0,0,1,1);}
     return [...ctx.getImageData(0,0,1,1).data].slice(0,3);
    };
    const hex=c=>'#'+paint(c).map(x=>x.toString(16).padStart(2,'0')).join('');
    const luminance=rgb=>rgb.map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4)
      .reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
    const ratio=(el,fg)=>{
     const layers=[];
     for(let n=el;n;n=n.parentElement)layers.unshift(getComputedStyle(n).backgroundColor);
     const a=luminance(paint(...layers)),b=luminance(paint(...layers,fg));
     return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
    };
    const text=[],focus=[];
    for(const el of [record,...record.querySelectorAll('*')]){
     if(!el.getClientRects().length)continue;
     if([...el.childNodes].some(n=>n.nodeType===3&&n.textContent.trim()))text.push(ratio(el,getComputedStyle(el).color));
     if(el.matches('a[href],button:enabled')){
      el.focus({preventScroll:true});
      const css=getComputedStyle(el);
      focus.push(css.outlineStyle==='none'?0:ratio(el.parentElement,css.outlineColor));
      el.blur();
     }
    }
    const css=getComputedStyle(record);
    const colors=[css.backgroundColor,css.borderTopColor,css.color].map(hex);
    const counters=workload?['new','confirmed','modification'].map(status=>[
     '.technician-tab-count[data-status="'+status+'"]','.frontdesk-status-tabs [data-view="'+status+'"]'
    ].map(selector=>hex(getComputedStyle(document.querySelector(selector)).backgroundColor))):null;
    return {text,focus,colors,counters,tone:record.getAttribute('data-booking-tone'),overflow:record.scrollWidth-record.clientWidth};
   },workload);
   const label=theme+' '+width+' '+(tone||'unchanged');
   if(tone)expect(result.colors,label).toEqual(palette[tone][theme]);
   else for(const colors of Object.values(palette))expect(result.colors[0],label).not.toBe(colors[theme][0]);
   expect(result.tone,label).toBe(tone);
   expect(result.text.length,label).toBeGreaterThan(0);
   expect(Math.min(...result.text),label).toBeGreaterThanOrEqual(4.5);
   if(result.focus.length)expect(Math.min(...result.focus),label).toBeGreaterThanOrEqual(3);
   expect(result.overflow,label).toBeLessThanOrEqual(1);
   if(workload)expect(result.counters,label).toEqual(['#9c3d31','#176047','#f3cc66'].map(c=>[c,c]));
  }
 }
};
