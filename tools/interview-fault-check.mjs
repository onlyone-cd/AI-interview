// 可选浏览器验收。安装 playwright-core 并使用本机 Chrome。只运行临时服务和合成音频。
import {createRequire} from "node:module";
import assert from "node:assert/strict";
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE_PATH||"playwright-core");
import {execFileSync,spawn} from "node:child_process";
import {join,resolve} from "node:path";
import {randomUUID} from "node:crypto";
import {mkdtemp,cp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {once} from "node:events";
const live=process.argv.includes("--live");
const credentials=live?{INTERVIEW_REALTIME:"1",DASHSCOPE_WORKSPACE_ID:process.env.DASHSCOPE_WORKSPACE_ID,DASHSCOPE_API_KEY:process.env.DASHSCOPE_API_KEY}:{};
if(live && (!credentials.DASHSCOPE_API_KEY||!credentials.DASHSCOPE_WORKSPACE_ID))throw Error("Missing Bailian configuration");
function synthetic(phrase){
  return execFileSync("pwsh",["-NoProfile","-Command",`
    Add-Type -AssemblyName System.Speech
    $s=[System.Speech.Synthesis.SpeechSynthesizer]::new()
    $m=[IO.MemoryStream]::new()
    $s.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::Female,[System.Speech.Synthesis.VoiceAge]::Adult,0,[cultureinfo]'zh-CN')
    $s.SetOutputToAudioStream($m,[System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000,16,1))
    $s.Speak('${phrase}')
    [Convert]::ToBase64String($m.ToArray())
  `],{windowsHide:true,encoding:"utf8",env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH}}).trim();
}
const cwd=await mkdtemp(join(tmpdir(),"apply-ui-")),password=randomUUID();
await cp("public",join(cwd,"public"),{recursive:true});
const proc=spawn(process.execPath,[resolve("server.mjs")],{cwd,windowsHide:true,env:{...credentials,SPEECH_ASR_PROVIDER:'mock',SPEECH_MOCK_TEXT:'您好，我已经准备好参加今天的面试。',SPEECH_TTS_PROVIDER:'mock',SystemRoot:process.env.SystemRoot,ADMIN_USERNAME:"tester",ADMIN_PASSWORD:password,PORT:"0"},stdio:["ignore","pipe","inherit"]});
let browser;
try{
 let base;
 for await(const chunk of proc.stdout){base=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];if(base)break;}
 browser=await chromium.launch({channel:"chrome",headless:true,env:{...process.env,DASHSCOPE_API_KEY:""}});
 const size=process.argv[2]||"390";
 const ctx=await browser.newContext({viewport:{width:Number(size),height:size==="320"?568:844}});
 const h=await ctx.newPage();
 const errors=[];
 function watch(p){p.setDefaultTimeout(5500);p.on("pageerror",e=>errors.push(e.message));p.on("dialog",async d=>{console.log(d.type());await d.accept()})}
 watch(h);
 await ctx.request.post(base+"/api/auth/login",{data:{username:"tester",password}});
 const job=await (await ctx.request.post(base+"/api/jobs",{data:{title:"Java开发工程师",jdText:"负责后台订单系统开发，要求掌握数据库事务、Java 并发和系统设计。",llmConsent:false}})).json();
 await h.setViewportSize({width:1300,height:850});
 await h.goto(base+"/admin");
 await h.click('[data-view="jobs"]');await h.click("[data-kb]");
 await h.selectOption("#publishJob","direct");
 await h.waitForSelector("#publishJob:enabled");
 if(process.argv.includes("--memory")){
    const id="memory-check";
    const first={id:1,question_text:"介绍一下项目",audio:{url:"/sample.wav",bytes:32000,durationMs:1000}};
    const fixture={role:"Java",candidateName:"测试",audio:{count:1}};
    const quote="我负责库存系统，团队有八人。";
    // 隔离的 HR 界面夹具。后端真实记忆读写另由 interview.test.mjs 验证。
    await h.route("**/api/interviews/"+id,r=>r.fulfill({json:{...fixture,
      answers:[{...first,answer:quote}],memory:[{answerId:first.id,quote,tags:["团队"],facts:[],question:first.question_text}],
      report:{roundName:"测试",verdict:{label:"待核实"},questions:[],dimensions:[],total:null}}}));
    await h.goto(base+"/admin#/reports/"+id);
    await h.click(".memory-panel summary");
    await h.fill("#memoryFilter","不存在的内容");
    await h.waitForSelector("#noMemoryMatch");
    await h.fill("#memoryFilter","库存");
    await h.click("[data-memory-row] button");
    assert.equal(await h.evaluate(()=>document.activeElement.id),"recording-"+first.id);
    assert.ok((await h.locator("#recording-"+first.id).innerText()).includes(quote));
    assert.equal(await h.locator("#recording-"+first.id+" audio").count(),1);
    console.log("HR 原文搜索与录音定位",true);
 }else{
 const p=await ctx.newPage();watch(p);
 await p.addInitScript(()=>{
  window.mode="normal";
  navigator.mediaDevices.getUserMedia=async()=>{
   if(window.mode==="deny")throw new DOMException("refused","NotAllowedError");
   if(window.mode==="wait")await new Promise(r=>window.unblock=r);
   const c=new AudioContext(),o=c.createOscillator(),g=c.createGain(),target=c.createMediaStreamDestination();
   o.connect(g);g.connect(target);o.start();g.gain.value=0;
   if(window.clip){
     target.stream.getAudioTracks()[0].getSettings=()=>({echoCancellation:true});
     const samples=new Int16Array(Uint8Array.from(atob(window.clip),x=>x.charCodeAt(0)).buffer);
     const source=c.createBufferSource();
     source.buffer=c.createBuffer(1,samples.length,16000);
     source.buffer.copyToChannel(Float32Array.from(samples,x=>x/32768),0);
     source.connect(target);source.start(c.currentTime+.35);window.clip=null;window.mode="silent";
   }else if(window.mode!=="silent")g.gain.setValueAtTime(.18,c.currentTime+(document.querySelector("#consentSheet").open?2.25:.05));
   window.micTrack=target.stream.getTracks()[0];
   return target.stream;
  };
  window.hideForTest=value=>{Object.defineProperty(document,"hidden",{configurable:true,value});document.dispatchEvent(new Event("visibilitychange"));};
 });
 await p.goto(base+"/candidate");
 await p.click("#accountRegister");await p.fill("#phone","13900000099");await p.fill("#candidateName","测试用户");
 await p.fill("#accountPassword",password); await p.click("#loginBtn");
 await p.click("#myResume summary");
 await p.setInputFiles("#resumeUpload",{name:"测试.txt",mimeType:"text/plain",buffer:Buffer.from("负责 Java 后台订单系统开发，维护数据库事务，修复重复下单和库存超卖问题。")});
 await p.click("#readResume");await p.click("#saveResume");
 await p.getByText("已保存 · V1").waitFor({state:"visible"});
 await p.click("#applicantHub details:nth-of-type(2) summary");
 await p.click("[data-apply]");
 await p.click("#interviewList button");
 await p.route("**/candidate.webmanifest",r=>r.abort(),{times:1});
 const log=(k,v)=>{
  console.log(k,JSON.stringify(v));
  if(["拒绝权限","授权途中切后台","静音","断网恢复未确认"].includes(k))assert.equal(v.enabled,false);
  if(k==="倒计时切后台")assert.equal(v.enabled,true);
  if(["授权途中切后台","静音","手动录音切后台","麦克风被拔出"].includes(k)){
   assert.equal(v.recording,false);assert.equal(v.mic,"ended");
  }
 };
 const wait=n=>p.waitForTimeout(n),click=s=>p.click("#"+s);
 const set=m=>p.evaluate(m=>window.mode=m,m);
 const hide=async()=>{await p.evaluate(()=>hideForTest(true));await wait(90);await p.evaluate(()=>hideForTest(false))};
 const status=()=>p.evaluate(()=>({enabled:!document.querySelector("#consentStart").disabled,msg:document.querySelector("#deviceResult").innerText,recording:Voice.isRecording(),mic:window.micTrack?.readyState}));
 if(live)await p.check("#liveConsent");
 await p.check("#draftConsent");await p.check("#consentCheck");await click("consentStart");
 await p.waitForFunction(()=>document.querySelector("#netResult").textContent.includes("重试"));
 assert.equal(await p.isEnabled("#consentStart"),false);
 await click("retryDevices");
 await click("testSound");await click("heard");await click("consentStart");
 await set("deny");await click("testMic");await wait(250);log("拒绝权限",await status());
 await set("wait");await click("testMic");await wait(200);await hide();await p.evaluate(()=>window.unblock());await wait(160);log("授权途中切后台",await status());
 await set("silent");await click("testMic");await wait(2800);await click("testMic");log("静音",await status());
 await set("normal");await click("testMic");await wait(3400);
 await p.route("**/api/candidate/speech/check",r=>r.abort(),{times:1});
 await click("testMic");await click("retryTrial");await p.waitForSelector("#trialConfirm");
 log("断网恢复未确认",await status());
 await p.check("#trialConfirm");await click("consentStart");await hide();log("倒计时切后台",await status());
 if(!await p.isEnabled("#consentStart")){
  await click("testMic");await wait(3400);await click("testMic");await p.check("#trialConfirm");
 }
 await click("consentStart");await p.waitForSelector("#screenLive",{timeout:10000});
 await p.waitForFunction(()=>!!document.querySelector("#skipOpening").onclick || document.querySelector("#liveProgress").textContent.includes("自我介绍"));
 if(await p.isVisible("#skipOpening"))await click("skipOpening");
 if(live){
   let partials=0,pcm=0,asr=0,connections=0;const cycles=[];
   p.on("request",r=>{if(r.url().endsWith("/speech/asr"))asr++;});
   p.on("websocket",ws=>{connections++;ws.on("framereceived",({payload})=>{
     if(typeof payload!=="string"){pcm+=payload.length;return;}
     const event=JSON.parse(payload);
     if(event.type==="ready"){cycles.push(event.cycle);log("连续连接轮次",event.cycle);}
     if(event.type==="result")log("意图",event.data.intent);
     if(event.type==="partial")partials++;
     if(event.type==="error")log("实时连接异常",event.reason);
   });});
   const say=async text=>{
     const clip=synthetic(text);
     await p.evaluate(x=>window.clip=x,clip);
     await click("micBtn");await p.waitForFunction(()=>Voice.isRecording());
     await wait(600+Buffer.from(clip,"base64").length/32);
     await click("micBtn");
   };

   const second=synthetic("我有三年软件开发经历，主要负责订单系统的开发和维护。");
   const supplement=synthetic("我补充一下，我还负责了库存模块。");
   await say("这个问题是什么意思，能换个说法吗？");
   await p.waitForFunction(()=>Voice.isSpeaking() && !Voice.isProcessing(),null,{timeout:22000});
   log("实时澄清开始",pcm);
   assert.ok((await p.locator("#liveProgress").innerText()).includes("开场"));
   assert.ok(partials>0&&pcm>0);
   const before=await p.evaluate(()=>Voice.interrupts().length);
   await p.evaluate(x=>window.clip=x,second);
   await click("autoVoice");
   await p.waitForFunction(()=>Voice.isRecording());
   assert.ok(await p.evaluate(()=>Voice.interrupts().length)>before);
   log("免按键语音打断",true);
   await p.evaluate(x=>window.clip=x,supplement);
   await p.getByText("第 1 / 6 题",{exact:true}).waitFor({timeout:21000});
   assert.equal(asr,0);
   const list=await (await ctx.request.get(base+"/api/candidates")).json();
   const detail=await (await ctx.request.get(base+"/api/interviews/"+list[0].rounds[0].interviewId)).json();
   assert.equal(detail.answers.length,1);assert.equal(detail.audio.count,1);
   log("实时语音验收",{partials,pcm,asr,answer:detail.answers[0].answer});
   assert.match(detail.answers[0].answer,/订单/);assert.match(detail.answers[0].answer,/库存/);
   await click("autoVoice");
   const previous=pcm;
   await say("您是想了解技术方面，还是业务方面？");
   await p.waitForFunction(()=>Voice.isSpeaking()&&!Voice.isProcessing(),null,{timeout:22000});
   assert.ok(pcm>previous);
   assert.equal(asr,0);
   log("跨题复用",{connections,cycles});
   assert.deepEqual(cycles,[1,2,3,4]);assert.equal(connections,1);
   await p.evaluate(()=>{
     window.closeInterviewVoice();
     const Native=window.WebSocket;
     window.WebSocket=class extends Native{constructor(...args){super(...args);this.addEventListener("open",()=>this.close());}};
     window.mode="normal";
   });
   await click("micBtn");await wait(1250);await click("micBtn");
   await p.waitForFunction(()=>!Voice.isProcessing() && !document.querySelector("#micBtn").disabled,null,{timeout:12000});
   assert.equal(asr,1);
   log("实时断开回退",true);
 }else{
 await click("micBtn");await wait(1250);await hide();log("手动录音切后台",await status());
 if(await p.isVisible("#voiceNo"))await click("voiceNo");
 if(!await p.evaluate(()=>Voice.isRecording()))await click("micBtn");
 await p.waitForFunction(()=>Voice.isRecording()&&Voice.micLevel()>.05);await wait(1400);await p.evaluate(()=>micTrack.dispatchEvent(new Event("ended")));await wait(200);
 log("麦克风被拔出",await status());
 if(size==="390"){
   await p.waitForFunction(async()=>{
     const db=await new Promise(resolve=>{const req=indexedDB.open("interview-audio-v1");req.onsuccess=()=>resolve(req.result)});
     const records=await new Promise(resolve=>{const req=db.transaction("drafts").objectStore("drafts").getAll();req.onsuccess=()=>resolve(req.result)});
     db.close();
     return records.length===1&&records[0].bytes.byteLength>10000;
   });
   await p.reload();
   await p.click("#interviewList button");
   await p.check("#draftConsent");await p.check("#consentCheck");await click("consentStart");
   await click("testSound");await click("heard");await click("consentStart");
   await click("testMic");await wait(3500);await click("testMic");await p.check("#trialConfirm");
   await click("consentStart");await p.getByText("重新识别草稿",{exact:true}).waitFor({timeout:12000});
   assert.equal(await p.evaluate(()=>Voice.hasPendingAudio()),true);
   log("刷新后恢复草稿",true);
 }
 await p.waitForSelector("#voiceYes");{
  await click("voiceYes");
  await p.waitForSelector("#voiceYes");
  if(size==="320")await ctx.setOffline(true);
  else if(size==="1280")await p.route("**/turn",route=>route.fulfill({status:200,contentType:"text/html",body:"服务暂时不可用"}),{times:1});
  else await p.route("**/turn",async route=>{await route.fetch();await route.abort()},{times:1});
  await p.getByText("提交已有回答",{exact:true}).click();
  if(size==="320"){
    await p.getByText("重试",{exact:true}).waitFor();
    await ctx.setOffline(false);
  }else await p.getByText("重试",{exact:true}).click();
  await p.waitForFunction(()=>!document.querySelector("#liveProgress").textContent.includes("开场")&&document.querySelector("#voiceOptions").hidden);
  log("回包丢失后恢复",await p.locator("#liveProgress").innerText());
  assert.equal(await p.locator("#liveProgress").innerText(),"第 1 / 6 题");
  await p.waitForFunction(async()=>{
    const db=await new Promise(resolve=>{const req=indexedDB.open("interview-audio-v1");req.onsuccess=()=>resolve(req.result)});
    const count=await new Promise(resolve=>{const req=db.transaction("drafts").objectStore("drafts").count();req.onsuccess=()=>resolve(req.result)});
    db.close();return count===0;
  });
  log("提交后草稿已清理",true);
  await click("micBtn");await wait(1100);
  await p.route("**/api/candidate/speech/asr",r=>r.fulfill({status:409,json:{code:"STALE_TURN"}}),{times:1});
  await click("micBtn");await p.waitForSelector("#voiceYes");
  log("进度冲突",await p.locator("#micHint").innerText());
  await p.getByText("刷新进度",{exact:true}).waitFor();
  const list=await (await ctx.request.get(base+"/api/candidates")).json();
  const detail=await (await ctx.request.get(base+"/api/interviews/"+list[0].rounds[0].interviewId)).json();
  assert.equal(detail.answers.length,1);assert.equal(detail.audio.count,1);
  log("最终保存回答和录音",[detail.answers.length,detail.audio.count]);
 }
 }
 }
 console.log("errors",errors);
 if(errors.length)throw Error("页面错误");
} finally{
 await browser?.close();proc.kill();if(proc.exitCode===null)await once(proc,"exit");await rm(cwd,{recursive:true,force:true,maxRetries:3});
}
