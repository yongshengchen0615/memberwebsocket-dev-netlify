const {defineConfig}=require('playwright/test');
const lane=process.env.BROWSER_FILE_LANE||'';
if(!['','admin-human','remaining'].includes(lane))throw Error('UNKNOWN_BROWSER_FILE_LANE');
const adminHuman='**/admin-human.spec.cjs';
const partition=lane==='admin-human'?{testMatch:adminHuman}:lane==='remaining'?{testIgnore:adminHuman}:{};
if(lane==='remaining'){
  // Playwright assigns whole files in project order. Put the expensive
  // merchant workspace just before the portal suites, past platform-access.
  // Complementary selectors keep new specs in the pool exactly once.
  const later=['**/merchant-workspace-v2.spec.cjs','**/portal-*.spec.cjs','**/product-*.spec.cjs','**/[q-z]*.spec.cjs'];
  partition.projects=[
    {testIgnore:[adminHuman,...later]},
    {testMatch:later},
  ];
}
module.exports=defineConfig({
  testDir:__dirname,testMatch:'*.spec.cjs',timeout:20000,workers:1,fullyParallel:false,...partition,
  reporter:[['list'],['junit',{outputFile:'browser-results.xml'}],['html',{outputFolder:'playwright-report',open:'never'}]],
  use:{permissions:['clipboard-read','clipboard-write'],serviceWorkers:'block',browserName:'chromium',headless:true,trace:'retain-on-failure',screenshot:'only-on-failure',video:'retain-on-failure',
    launchOptions:{args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']}},
});
