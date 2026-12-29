import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {sameRequest,repeatedAnswer,validatedClarification} from "../interview-context.mjs";
import {reviewGuidance} from "../interview-guidance.mjs";
import {aggregate} from "../kb.mjs";

const main={id:"A",dimension:"经历核实",question:"两位负责人的风险等级不同，您如何定级？"};
const answer="我会先确认原审批记录，并核实授权期限为七天，到期后立即收回。";
const prior="您先核对哪些信息来定级？";
const session={semantic:true,round:"r1",isFollowUp:true,questionPlan:[main],mainIndex:0,
 currentQuestion:{...main,question:prior},answers:[{question:main,answer,assessment:{version:2,level:3}}]};
test("同一题重复长段沿用前次结论，保留追问记录。改口、数字和否定参与重评",()=>{
 assert.ok(repeatedAnswer(session,answer.replace("，","")));
 for(const text of [answer.replace("七天","三天"),answer.replace("立即","不"),answer+"我说错了。","是的"])assert.ok(!repeatedAnswer(session,text));
 assert.ok(!repeatedAnswer({...session,isFollowUp:false},answer));
 const repeat={question:session.currentQuestion,answer,isFollowUp:true,assessment:{version:2,notScored:true,judge:"repeat",level:null}};
 const facts=aggregate({...session,answers:[...session.answers,repeat]});
 assert.equal(facts.summarized[0].score,3);
 assert.equal(facts.summarized[0].followUps.length,1);
});
test("换引语和加具体不能绕过澄清去重",()=>{
 const question="您说要确认原审批记录，您具体先核对哪些信息来定级？";
 assert.ok(sameRequest(prior,question));
 assert.equal(validatedClarification(session,answer,{kind:"evidence",quote:"确认原审批记录",question}),null);
 assert.ok(!sameRequest(prior,"您怎样判断整改已经完成？"));
});
test("第二问需要独立审核通过且有新信息，缺少审核结果不发问",async()=>{
 const previous={question:prior,answers:[]};
 for(const novel of [true,false,undefined,"true"]){
  const result=await reviewGuidance(main.question,["如何验证实际结果？"],async()=>({decision:"safe",novel}),answer,previous);
  assert.equal(result==="safe",novel===true);
 }
});
test("快速续面限定同一场次、同一麦克风、有效时限且有授权，设备改变自动回退",async()=>{
 const src=readFileSync(new URL("../public/preflight.js",import.meta.url),"utf8");
 const fragment=src.slice(src.indexOf("const resumeKey="),src.indexOf("function result("));
 const entry={id:"one",device:"mic",at:Date.now()};
 const sessionStorage={getItem:()=>JSON.stringify(entry),removeItem:()=>{}};
 let name="mic",permission="granted",opened=0,stopped=0,pages=0;
 const track={readyState:"live",muted:false,getSettings:()=>({deviceId:name}),stop:()=>stopped++};
 const run=runInNewContext(fragment+'interview="one";shortcut=recent("one");({recent,resumeCheck})',{
  sessionStorage,generation:1,AbortController,setTimeout,clearTimeout,document:{hidden:false},
  $:()=>({checked:true}),ready(){},next:{},dialog:{open:true},page:()=>pages++,close(){},begin:()=>opened++,
  navigator:{permissions:{query:async()=>({state:permission})},mediaDevices:{getUserMedia:async()=>({getAudioTracks:()=>[track],getTracks:()=>[track]})}},
  Voice:{refresh:async()=>{},status:()=>({asr:{ready:true}})}
 });
 assert.equal(run.recent("two"),undefined);
 await run.resumeCheck();assert.equal(opened,1);
 name="other";await run.resumeCheck();assert.equal(opened,1);assert.equal(stopped,2);assert.equal(pages,1);
 entry.at-=31*60000;assert.equal(run.recent("one"),undefined);
});
