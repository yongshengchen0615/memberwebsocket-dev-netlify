const root='/workspace/scratch/b74308b1-ui/source/MemberWebsocket-dev/tests/browser';
const config=require(root+'/playwright.config.cjs');
config.use.launchOptions.executablePath='/usr/bin/chromium';
config.reporter=[['list']]; config.use.video='off';
config.outputDir='/workspace/scratch/b74308b1-ui/reply-results';
module.exports=config;
