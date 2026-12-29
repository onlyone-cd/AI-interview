import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {runInNewContext} from "node:vm";
import {speechReceipt, verifiedAnswer} from "../spoken.mjs";

const src=await readFile(new URL("../public/voice.js",import.meta.url),"utf8");
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function device(t,{echo=true,deny=false,pcm=false}={}) {
  let processor,utterance,context;
  const streams=[];
  const calls=[],events=[],tracks=[],errors=[];
  const window={
    AudioContext:class {
      constructor(){context=this;}
      sampleRate=16000;
      state="running";currentTime=0;
      async suspend(){this.state="suspended";}
      async resume(){this.state="running";}
      createAnalyser(){return {connect(){},disconnect(){},getFloatTimeDomainData(){}};}
      createBuffer(){return {copyToChannel(){},duration:.05};}
      createBufferSource(){return {start(){},stop(){},connect(){},disconnect(){}};}
      createMediaStreamSource(){return {connect(){}};}
      createScriptProcessor(){return processor={connect(){},disconnect(){}};}
      close(){}
    },
    speechSynthesis:{speak(x){utterance=x;},cancel(){}}
  };
  const mediaDevices={async getUserMedia(){
    if(deny)throw Error("permission");
    const track={stop(){this.stopped=true;},getSettings:()=>({echoCancellation:echo})};
    tracks.push(track);
    return {getAudioTracks:()=>[track],getTracks:()=>[track]};
  }};
  runInNewContext(src,{window,Response,AbortController,AbortSignal,document:{hidden:false},navigator:{mediaDevices},Blob,setInterval,clearInterval,setTimeout,clearTimeout,
    SpeechSynthesisUtterance:class{},
    FileReader:class{async readAsDataURL(blob){this.result=Buffer.from(await blob.arrayBuffer()).toString("base64");this.onload();}},
    fetch:async(path,opt)=>path==="/api/capabilities"?{json:()=>({speech:{tts:{ready:pcm}}})}:
      path.endsWith("/tts/stream")?(streams.push(path),new Response(new Uint8Array(4096))):new Promise(resolve=>{
      const bytes=Buffer.from(JSON.parse(opt.body).audio,"base64");
      calls.push((text,intent="answer",complete=true)=>resolve({ok:!!text,json:()=>({text,intent,complete,part:speechReceipt("i",3,text,bytes)})}));
    })
  });
  const v=window.Voice;
  await v.init({onTranscript:(...args)=>events.push(args),onAutoFailure:()=>errors.push("auto"),onFailure:()=>errors.push("asr")});
  v.setInterview("i");v.setTurn(3);
  t.after(()=>v.reset());
  const feed=(ms,volume=0,size=320)=>{
    const frame=Float32Array.from({length:size},(_,i)=>volume*Math.sin(i*.1));
    for(let i=0;i<ms;i+=size/16)processor.onaudioprocess?.({
      inputBuffer:{getChannelData:()=>frame},outputBuffer:{getChannelData:()=>new Float32Array(size)}
    });
  };
  return {v,window,streams,calls,events,tracks,errors,feed,context:()=>context,end:()=>utterance.onend()};
}
test("手动录音跨过四分钟的最后一帧只截尾，保留整段并能验签",async t=>{
  const {v,feed,calls,events}=await device(t);
  await v.toggle();feed(240100,.2,4096);await tick();
  assert.equal(v.isRecording(),false);
  assert.equal(calls.length,1);
  calls.shift()("完整长回答");await tick();
  assert.equal(events[0][3],"limit");
  assert.equal(v.answerClip().durationMs,240000);
  const audio=Buffer.from(await v.answerClip().blob.arrayBuffer()).toString("base64");
  assert.equal(verifiedAnswer("i",{turnId:3,audio,parts:v.parts()}).answer,"完整长回答");
});
test("免按键待机不占用剩余时长，补答在累计上限停止并保留前后两段",async t=>{
  const {v,feed,calls,events,tracks}=await device(t);
  await v.toggle();feed(238000,.2);v.toggle();await tick();
  calls.shift()("前半段");await tick();
  await v.listen();feed(5000);assert.ok(v.listening());
  feed(2300,.2,1024);await tick();
  assert.equal(v.isRecording(),false);
  calls.shift()("补答");await tick();
  assert.equal(events.at(-1)[3],"limit");
  assert.equal(v.answerClip().durationMs,240000);
  const audio=Buffer.from(await v.answerClip().blob.arrayBuffer()).toString("base64");
  assert.equal(verifiedAnswer("i",{turnId:3,audio,parts:v.parts()}).answer,"前半段\n补答");
  await v.listen();await v.toggle();
  assert.equal(tracks.length,2);
});
test("免按键打断保留首字，停顿时预转写，继续回答按顺序合并且原有验签通过",async t=>{
  const {v,feed,calls,events,tracks}=await device(t);
  v.speak("请介绍一下自己");
  await v.listen();
  feed(600);feed(80,.3);feed(600);
  assert.ok(v.isSpeaking());assert.equal(calls.length,0);
  feed(800,.2);
  assert.ok(v.isRecording());assert.equal(v.interrupts().length,1);
  feed(700);await tick();assert.equal(calls.length,1);
  feed(500,.15);
  calls.shift()("第一段");await tick();feed(1200);await tick();
  assert.equal(events.length,0);assert.equal(calls.length,1);
  calls.shift()("第二段");await tick();
  feed(1400);
  assert.equal(events[0][0],"第一段，第二段");assert.ok(tracks[0].stopped);
  const bytes=Buffer.from(await v.answerClip().blob.arrayBuffer());
  assert.ok(bytes.readInt16LE(44+Math.round(.18*16000)*2+8)!==0);
  assert.equal(verifiedAnswer("i",{turnId:3,audio:bytes.toString("base64"),parts:v.parts()}).answer,"第一段\n第二段");
});
test("无回声消除时阻止播报误触，重复请求不进入答案",async t=>{
  const {v,feed,calls,events,end}=await device(t,{echo:false});
  v.speak("请介绍一下自己");await v.listen();feed(1400,.3);
  assert.ok(v.isSpeaking());assert.equal(v.isRecording(),false);
  end();await tick();feed(400);feed(800,.2);feed(700);await tick();
  calls.shift()("请再说一遍","repeat");await tick();feed(300);
  assert.equal(events[0][2],"repeat");assert.equal(v.hasClip(),false);
});
test("识别失败回退整段重试，离开时释放麦克风且迟到结果无效",async t=>{
  const {v,feed,calls,events,tracks}=await device(t);
  await v.listen();feed(800,.2);feed(700);await tick();
  calls.shift()("");await tick();feed(2000);await tick();
  calls.shift()("完整录音");await tick();assert.equal(events.length,1);
  await v.listen();feed(800,.2);feed(700);await tick();v.reset();
  calls.shift()("上一题");await tick();
  assert.equal(events.length,1);assert.ok(tracks.every(x=>x.stopped));
});
test("权限不可用时回退手动，不自动提交",async t=>{
  const {v,errors,events}=await device(t,{deny:true});
  await v.listen();assert.deepEqual(errors,["auto"]);assert.equal(events.length,0);
});


test("未完句延长等待，主动停用时不提交，重试保留录音",async t=>{
  const {v,feed,calls,events,tracks}=await device(t);
  await v.listen();feed(900,.2);feed(800);await tick();
  calls.shift()("第一点是客户满意度。","answer",false);await tick();feed(2400);
  assert.ok(v.isRecording());assert.equal(events.length,0);
  feed(720,.18);v.pause();
  assert.equal(events.length,0);assert.ok(tracks[0].stopped);
  const retry=v.retry();await tick();calls.shift()("第一点是客户");
  await retry;assert.equal(events[0][3],"pause");
  assert.ok(v.hasClip());
});
test("关闭待机模式立即释放设备，手动模式仍可正常回答",async t=>{
  const {v,feed,calls,events,tracks}=await device(t);
  await v.listen();feed(1000);v.disarm();
  assert.ok(tracks[0].stopped);assert.equal(calls.length,0);
  await v.toggle();feed(800,.2);v.toggle();await tick();
  calls.shift()("手动提交");await tick();
  assert.equal(events[0][3],"manual");assert.ok(tracks[1].stopped);
});

test("手动录音被来电或耳机断开打断，保留首段且等待明确操作",async t=>{
  const {v,feed,tracks,events,calls,errors}=await device(t);
  await v.toggle();feed(1100,.2);
  tracks[0].onended();
  assert.ok(tracks[0].stopped&&v.hasPendingAudio());
  assert.equal(v.isRecording(),false);assert.equal(calls.length,0);
  await v.listen();await v.toggle();assert.equal(tracks.length,1);
  const retry=v.retry();await tick();calls.shift()("恢复的回答");await retry;
  assert.equal(events[0][3],"pause");
  assert.equal(v.parts().length,1);assert.equal(v.hasPendingAudio(),false);
  await v.toggle();feed(1300,.2);v.pause();
  assert.ok(v.hasPendingAudio());assert.equal(errors.length,2);
  v.discardFailed();assert.equal(v.parts().length,1);
  assert.ok(tracks.every(x=>x.stopped));
});

test("手机音频上下文中断不会自动上传，恢复后允许重录",async t=>{
  const {v,feed,context,tracks,calls}=await device(t);
  await v.toggle();feed(1200,.2);
  const ctx=context();
  ctx.state="interrupted";ctx.onstatechange();
  assert.ok(tracks[0].stopped && v.hasPendingAudio());
  assert.equal(calls.length,0);
  v.discardFailed();await v.toggle();feed(1100,.2);
  ctx.onstatechange();
  assert.ok(v.isRecording());
});
test("耳机瞬时静音允许恢复，持续静音时保留回答释放设备",async t=>{
  const {v,feed,tracks,calls}=await device(t);
  await v.toggle();feed(1000,.2);
  const track=tracks[0];
  track.muted=true;track.onmute();track.muted=false;
  await new Promise(resolve=>setTimeout(resolve,1250));
  assert.ok(v.isRecording());
  track.muted=true;track.onmute();
  await new Promise(resolve=>setTimeout(resolve,1250));
  assert.ok(track.stopped && v.hasPendingAudio());
  assert.equal(calls.length,0);
});

test("实时免按键保留自然音节间隔，短脉冲不打断",async t=>{
  const {v,feed}=await device(t);
  await v.init({realtime:true});
  v.speak("请介绍项目经历");
  await v.listen();
  feed(80,.2);feed(480);
  assert.equal(v.isRecording(),false);
  feed(100,.2);feed(60);feed(100,.2);
  assert.equal(v.isRecording(),true);
  assert.equal(v.interrupts().length,1);
});

test("播报中短噪声自动恢复，连续误触两次后保护本次播报，仍可手动打断",async t=>{
 const {v,feed,events,calls}=await device(t);
 let recovered=0;
 await v.init({onRecovered:()=>recovered++});
 v.speak("请说明最近一次改善流程的经历。");
 for(let i=1;i<=2;i++){
   await v.listen();feed(240,.24);assert.ok(v.isRecording());
   feed(680);await tick();
   assert.equal(recovered,i);assert.ok(v.isSpeaking());assert.ok(!v.hasClip());
 }
 await v.listen();feed(700,.24);
 assert.equal(v.isRecording(),false);assert.equal(calls.length,0);assert.equal(events.length,0);
 v.toggle();assert.ok(v.isRecording());assert.ok(!v.isSpeaking());
});
test("普通识别路径过滤附和声和请继续，保留真实短答和原有片段",async t=>{
 const {v,feed,events,calls}=await device(t);
 await v.listen();feed(900,.2);feed(750);await tick();calls.shift()("第一段");await tick();feed(1600);
 for(const text of ["嗯。","请您继续说吧","我负责回访"]){
   v.speak("您当时负责什么？");
   await v.listen();feed(720,.2);feed(740);await tick();calls.shift()(text,text==="我负责回访"?"answer":"ambient");await tick();feed(1600);await tick();
 }
 assert.deepEqual(Array.from(v.parts(),p=>p.text),["第一段","我负责回访"]);
 assert.equal(events.length,2);assert.equal(v.isSpeaking(),false);
});
test("实时识别环境声不提交，正常回答和重听指令不恢复旧题",async t=>{
 const {v,window,feed,events}=await device(t);
 const indicators=[];
 await v.init({realtime:true,continuous:true,onRecognizing:active=>indicators.push(active)});
 for(const intent of ["ambient","repeat","answer"]){
   window.openInterviewVoice=()=>({push(){},cancel(){},finish:async()=>({intent,text:intent==="ambient"?"嗯":intent==="repeat"?"请再读一遍":"我用过缓存"})});
   v.speak("您如何处理缓存过期？");await v.listen();
   feed(760,.2);feed(3600);await tick();
   assert.equal(v.isSpeaking(),intent==="ambient");
   assert.deepEqual(indicators.splice(0),[true,false]);
 }
 assert.deepEqual(events.map(x=>x[2]),["repeat","answer"]);assert.equal(v.parts().length,1);
 assert.equal(v.interrupts().length,3);
 v.setInterview("next");
 assert.equal(v.interrupts().length,0);
});

test("PCM 暂停超过原定结束时间，环境音后从同一音频时钟续播，不重复合成",async t=>{
 const {v,feed,streams,context,calls,events}=await device(t,{pcm:true});
 const done=v.speak("请举例说明。");
 await tick();
 const playback=context();
 await v.listen();feed(800,.22);feed(750);await tick();
 assert.equal(playback.state,"suspended");
 await new Promise(r=>setTimeout(r,150));
 calls.shift()("嗯","ambient");await tick();feed(1600);await tick();
 assert.equal(playback.state,"running");assert.equal(v.isSpeaking(),true);
 assert.equal(streams.length,1);assert.equal(events.length,0);
 playback.currentTime=1;await done;
 assert.equal(v.isSpeaking(),false);
});
test("录音识别超时不当作噪音丢弃，切题后迟到的环境音不能重播",async t=>{
 const {v,feed,calls,errors}=await device(t);
 v.speak("原题");await v.listen();feed(820,.22);feed(780);await tick();
 calls.shift()("");await tick();feed(1800);await tick();calls.shift()("");await tick();
 assert.equal(errors.length,1);assert.ok(v.hasPendingAudio());
 v.discardFailed();v.speak("第二题");await v.listen();feed(820,.22);feed(780);await tick();
 v.clearClips();v.setTurn(4);calls.shift()("嗯","ambient");await tick();
 assert.equal(v.isSpeaking(),false);assert.equal(v.hasClip(),false);
});


test("普通和实时语音按语义路由重听本题，保留已有录音，不追加指令",async t=>{
 const {v,window,feed,events,calls}=await device(t);
 await v.init();
 await v.listen();feed(840,.2);feed(800);await tick();calls.shift()("已完成的回答");await tick();feed(1600);
 const before=v.parts()[0];
 await v.listen();feed(850,.2);feed(750);await tick();calls.shift()("你重新说一下。","repeat");await tick();feed(400);
 assert.equal(events.at(-1)[2],"repeat");
 await v.init({realtime:true,continuous:true});
 window.openInterviewVoice=()=>({push(){},cancel(){},finish:async()=>({intent:"repeat",text:"重新说一下题目"})});
 v.speak("面试问题");await v.listen();feed(900,.2);feed(3600);await tick();
 assert.equal(events.length,3);assert.equal(events.at(-1)[2],"repeat");
 assert.equal(v.parts().length,1);assert.equal(v.parts()[0],before);
});

test("百炼判定为无效轮次后快速续播，无需等待整段静音超时",async t=>{
 const {v,window,feed,events}=await device(t);
 let emit,finished=0;
 await v.init({realtime:true,continuous:true});
 window.openInterviewVoice=o=>{emit=o;return {push(){},cancel(){},finish:async()=>{finished++;return {intent:"ambient",text:"嗯"};}};};
 v.speak("如何处理订单？");await v.listen();
 feed(720,.25);feed(160);emit.ambient();await tick();
 assert.equal(finished,1);assert.ok(v.isSpeaking());assert.equal(events.length,0);
 assert.equal(v.hasClip(),false);
});
test("环境音后真人接话不被吞掉，旧环境事件不影响新语句",async t=>{
 const {v,window,feed,events}=await device(t);
 let emit;
 await v.init({realtime:true,continuous:true});
 window.openInterviewVoice=o=>{emit=o;return {push(){},cancel(){},finish:async()=>({intent:"answer",text:"第一项是订单。",complete:false})};};
 v.speak("请介绍项目");await v.listen();
 feed(640,.22);emit.ambient();feed(400,.22);emit.boundary(false);feed(400);
 assert.ok(v.isRecording());
 emit.boundary(true,"第一项是订单。");emit.ambient();feed(300);await tick();
 assert.equal(events[0][7],false);assert.equal(v.parts().length,1);
});
test("相同句尾可由语义判为已完成或未完成，不靠结束词决定等待",async t=>{
 const {v,feed,calls,events}=await device(t);
 for(const complete of [false,true]){
   await v.listen();feed(850,.2);feed(750);await tick();
   calls.shift()("我接着介绍了项目。","answer",complete);await tick();feed(1600);
   assert.equal(v.isRecording(),!complete);
   if(!complete)feed(2100);
   assert.equal(events.at(-1)[7],complete);
 }
});
