const {expect} = require('playwright/test');

// Check rendered geometry in viewport coordinates. An outline by itself, an
// opaque sheet or one large hole around the form must not satisfy this check.
async function spotlight(page, target, covered) {
  const layer=page.locator('[data-practice-spotlight]');
  await expect(layer).toHaveCount(1);
  await expect(layer).toBeVisible();
  await target.scrollIntoViewIfNeeded();
  const open=locator=>locator.evaluate(node=>{
    const r=node.getBoundingClientRect(), x=r.left+r.width/2, y=r.top+r.height/2;
    const mask=document.querySelector('[data-practice-spotlight]');
    const shade=mask?.querySelector('[data-practice-shade]');
    const color=shade&&getComputedStyle(shade).fill;
    if(!color?.match(/^rgba\(.+, 0\.\d+\)$/))return false;
    const bounds=mask.getBoundingClientRect();
    if(bounds.left>1||bounds.top>1||bounds.right<innerWidth-1||bounds.bottom<innerHeight-1)return false;
    return Array.from(mask.querySelectorAll('[data-practice-hole]')).some(hole=>{
      const get=name=>Number(hole.getAttribute(name));
      return get('x')<=x && x<=get('x')+get('width') && get('y')<=y && y<=get('y')+get('height');
    });
  });
  await expect.poll(()=>open(target)).toBe(true);
  if(covered){
    await covered.scrollIntoViewIfNeeded();
    await expect.poll(()=>open(covered)).toBe(false);
    await covered.focus();
    await expect(covered).not.toBeFocused();
  }
}
module.exports={spotlight};
