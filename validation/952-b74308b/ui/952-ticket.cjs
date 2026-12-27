const config=require('/workspace/line/MemberWebsocket-dev/tests/browser/playwright.config.cjs');
config.use.launchOptions.executablePath='/usr/bin/chromium';
config.reporter=[['list']]; config.use.video='off';
config.outputDir='/workspace/scratch/results-952-ticket';
module.exports=config;
