import {readFile} from "node:fs/promises";
import {runInNewContext} from "node:vm";
import {test} from "node:test";
import {EventEmitter} from "node:events";
import assert from "node:assert/strict";
import {conversationMemory,openConversation,classifyDialogue} from "../conversation.mjs";

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function session(t){
  const peer=new EventEmitter(),upstream=new EventEmitter(),sent=[],events=[];
  const channel=s=>Object.assign(s,{readyState:1,close(){s.readyState=3;},send(data){
    (s===peer?events:sent).push(Buffer.isBuffer(data)?data:JSON.parse(data));
  }});
  channel(peer);channel(upstream);
  let active=0,released=0;
  const authorize=({turnId})=>({id:"a",turnId,question:"问题"+turnId,memory:"摘要"+turnId,
    current:()=>turnId===active,
    canExplain:()=>true,explain:()=>true,
    classify:async(text,pcm)=>({text,intent:conversationIntent(text)||"answer",part:{bytes:pcm.length}})
  });
  const first={turnId:0};
  openConversation({peer,first,access:authorize(first),authorize,dial:()=>upstream,release:()=>released++});
  const emit=(type,data={})=>upstream.emit("message",JSON.stringify({type,...data}));
  const client=(type,data={})=>peer.emit("message",JSON.stringify({type,...data}),false);
  const audio=()=>peer.emit("message",Buffer.alloc(20000),true);
  t.after(()=>peer.emit("close"));
  upstream.emit("open");emit("session.updated");
  return {emit,client,events,sent,audio,advance:()=>active++,released:()=>released};
}
test("智能轮次允许多次断句，绑定完整录音，跨题刷新上下文",async t=>{
  const {emit,client,events,sent,audio,advance}=session(t);
  assert.equal(sent[0].session.turn_detection.type,"smart_turn_v2");
  for(const transcript of ["我做过订单，","还有库存。"]){
    audio();emit("input_audio_buffer.speech_started");emit("input_audio_buffer.committed");
    emit("conversation.item.input_audio_transcription.completed",{transcript});
    emit("response.created");emit("response.audio.delta",{delta:"AAE="});emit("response.done",{response:{status:"completed"}});
  }
  client("finish");await tick();
  assert.equal(events.at(-1).data.text,"我做过订单，还有库存。");
  assert.equal(events.at(-1).data.part.bytes,40000);
  assert.ok(!events.some(Buffer.isBuffer));
  advance();client("begin",{turnId:1});
  assert.match(sent.at(-1).session.instructions,/摘要1.*问题1/);
  assert.ok(!sent.at(-1).session.turn_detection);
  emit("session.updated");
  assert.equal(events.at(-1).cycle,2);
});
test("打断后忽略晚到音频，复用同一题，撤回的附和声不生成答案",async t=>{
  const {emit,client,events,sent,audio}=session(t);
  audio();emit("input_audio_buffer.committed");
  emit("conversation.item.input_audio_transcription.completed",{transcript:"我说到哪了？"});
  emit("response.created");client("finish");await tick();
  emit("response.audio.delta",{delta:"AAE="});
  client("interrupt");client("begin",{turnId:0});
  assert.equal(events.at(-1).data.intent,"chat");
  emit("response.audio.delta",{delta:"AAE="});
  emit("response.done",{response:{status:"cancelled"}});
  assert.equal(events.filter(Buffer.isBuffer).length,0);
  assert.equal(events.at(-1).cycle,2);
  audio();emit("input_audio_buffer.speech_stopped",{reason:"turn_invalid"});
  assert.equal(events.at(-1).type,"ambient");
  emit("conversation.item.ambient_audio_transcription.completed",{transcript:"嗯"});
  assert.equal(events.filter(x=>x.type==="ambient").length,1);
  client("finish");await tick();
  assert.equal(events.at(-1).data.intent,"ambient");
  assert.ok(!events.at(-1).data.part);
});
test("进度已变时不能将旧录音提交至新题",async t=>{
  const {emit,client,audio,advance,events,released}=session(t);
  audio();emit("conversation.item.input_audio_transcription.completed",{transcript:"回答"});
  client("finish");advance();await tick();
  assert.equal(events.at(-1).reason,"stale");
  assert.equal(released(),1);
});
test("记忆保留开场和近期更正，过滤跳过及评分细则",()=>{
  const answers=Array.from({length:40},(_,i)=>({answer:"答"+i,question:{kind:i?"tech":"intro",question:"问"+i,rubric:"机密"}}));
  answers[38].answer="[已跳过]";answers[39].answer="刚才说错了，是订单系统";
  const memory=conversationMemory({answers});
  assert.match(memory,/答0/);assert.match(memory,/订单系统/);
  assert.doesNotMatch(memory,/机密|已跳过/);
  assert.equal(conversationIntent("我说到哪了"),"chat");
  assert.equal(conversationIntent("嗯，我负责订单模块"),null);
});

test("所有发言都交给语义模型，主语、题目和上下文参与判断，低把握和失败均要求确认",async()=>{
 const question="你如何提升系统可靠性？";
 const context={previous:[{question:"你负责什么？",answer:"订单链路"}]};
 for(const [text,expected] of [["能拿自己的小程序来讲吗？","chat"],["这里侧重具体实现还是后面的验证呢？","clarify"],
   ["你重新说一下。","repeat"],["我重新说一下。","restart"],["我会先问客户，可以接受多久的停机时间？","answer"],
   ["不对，刚才我说错了，实际上峰值是三千。","answer"],["嗯","ambient"],["回答".repeat(150),"answer"]]){
   let received;
   const r=await classifyDialogue(text,question,async(_,input)=>{
     received=JSON.parse(input);
     return {intent:expected,confidence:"high"};
   },context);
   assert.deepEqual(received,{task:"dialogue",utterance:text,question,context});
   assert.equal(r.intent,expected);
 }
 for(const model of [null,async()=>{throw Error()},async()=>({intent:"answer",confidence:"low"}),async()=>({intent:"unknown",confidence:"high"})]){
   assert.equal((await classifyDialogue("这样可以了吗？",question,model)).intent,"confirm");
 }
});

test("客户端掉线重连只回放一次，复用连接后再次失败交还整段识别",async()=>{
  const sockets=[],window={};
  class Socket{
    constructor(){sockets.push(this);this.sent=[];this.readyState=1;}
    send(raw){this.sent.push(typeof raw==="string"?JSON.parse(raw):raw);}
    close(){this.readyState=3;this.onclose();}
    message(event){this.onmessage({data:JSON.stringify(event)});}
  }
  const js=await readFile(new URL("../public/realtime.js",import.meta.url),"utf8");
  runInNewContext(js,{window,WebSocket:Socket,location:{href:"https://test.invalid"},URL,navigator:{onLine:true},document:{hidden:false},setTimeout,clearTimeout});
  const open=turnId=>window.openInterviewVoice({interviewId:"a",turnId,continuous:true});
  const first=open(0);
  first.push(new Int16Array(16000));
  sockets[0].onopen();sockets[0].message({type:"ready"});sockets[0].close();
  sockets[1].onopen();sockets[1].message({type:"ready"});
  assert.equal(sockets[1].sent.slice(1).reduce((n,a)=>n+a.byteLength,0),32000);
  const result=first.finish();
  sockets[1].message({type:"result",data:{intent:"answer",text:"回答",part:{bytes:32000}}});
  assert.equal((await result).text,"回答");
  const second=open(1);
  assert.deepEqual(sockets[1].sent.at(-1),{type:"begin",turnId:1});
  second.push(new Int16Array(16000));
  sockets[1].close();sockets[2].close();
  assert.equal(await second.finish(),null);
  assert.equal(sockets.length,3);
});
function conversationIntent(text){
  const s=text.replace(/[\s\p{P}]/gu,"");
  if(/^(?:请问|那个|不好意思)?(?:你|您|面试官)?(?:还)?(?:记得|知道|能说一下|能复述一下|可以回顾一下)我(?:刚才|之前|前面|开场时).{0,28}(?:吗|什么|哪里|哪了|哪方面|哪个项目)$/.test(s))return "chat";
  if(/^(?:嗯+|啊+|哦+|呃+|那个|唔+|噢+)$/.test(s))return "ambient";
  if(/^(?:请问|不好意思)?(?:你好|您好|听得到吗|能听清吗|你能听到我说话吗|能听到我的声音吗|刚才说到哪了|我刚才说到哪里了|我刚才说到哪了|我说到哪了|可以说说学习经历吗|可以讲个人项目吗|我可以讲自己的项目吗|我可以举个例子吗|可以用自己的项目举例吗|可以讲学校的项目吗|谢谢|谢谢你)$/.test(s))return "chat";
  if(/^(?:请问|那|所以)?(?:你|您|这题|这个问题)?(?:是想了解|想听|想问|是想问|是在问|希望我讲).{1,35}(?:还是|吗|呢|对吗)/.test(s) && !/因为|所以我|我负责/.test(s))return "clarify";
  return null;
}


test("前段延迟的转写和无效轮次不能截断正在说的新一句",async t=>{
 const {emit,client,events,audio}=session(t);
 audio();emit("input_audio_buffer.speech_started");emit("input_audio_buffer.committed");
 audio();emit("input_audio_buffer.speech_started");
 emit("conversation.item.input_audio_transcription.completed",{transcript:"想到了两个办法"});
 emit("conversation.item.ambient_audio_transcription.completed",{transcript:"啊"});
 client("finish");await tick();
 assert.ok(!events.some(e=>["boundary","result","ambient"].includes(e.type)));
 emit("input_audio_buffer.committed");
 emit("conversation.item.input_audio_transcription.completed",{transcript:"分别是甲和乙"});
 await tick();
 assert.match(events.at(-1).data.text,/两个办法，分别是甲和乙/);
});
test("作答意图与交回话轮分别判定，缺失或非法的完成信号不自动提交",async()=>{
 for(const complete of [false,true,null,undefined,"true"]){
   const r=await classifyDialogue("我做过订单系统。","项目是什么？",async()=>({intent:"answer",confidence:"high",complete}));
   assert.deepEqual(r,{intent:"answer",complete:complete===true});
 }
});
