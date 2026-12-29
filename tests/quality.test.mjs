import test from "node:test";
import assert from "node:assert/strict";
import {library,matchTech,referenceFor} from "../tech-bank.mjs";
import {jobRounds,roleBank} from "../roles.mjs";
import {ROUNDS,selectQuestions} from "../kb.mjs";
import {correctTerms} from "../speech.mjs";

import {evaluate,initial,dialogue,finalAssessment} from "../semantic-score.mjs";
test("通俗原话可得满分，关键词堆砌和反向结论受限，虚构原话、分歧与转写疑问待复核",async()=>{
 const question=library.find(g=>g.key==="java").questions[1];
 const plain="两个人都拿到数字五，各自写回六，最终少算一次，轮流修改就行。";
 const list="可见性、原子、递增、CAS";
 const wrong="volatile 使递增具有原子性";
 const assess=async(answer,concern="none",evidence=answer,second=4)=>{
   let count=0;
   return evaluate({items:[{question,answer}],model:async()=>({scores:{correctness:++count===1?4:second},confidence:"high",comment:"解释依据",evidence:[evidence],concern})});
 };
 const r=await assess(plain);
 assert.equal(r.level,4);assert.ok(r.reviewed);
 assert.equal((await assess(list,"listing")).level,1);
 assert.equal((await assess(wrong,"incorrect")).level,1);
 assert.equal((await assess(plain,"none","虚构依据")).level,null);
 assert.equal((await assess(plain,"asr")).level,null);
 assert.equal((await assess(plain,"none",plain,2)).level,null);
 const uncertain=await evaluate({items:[{question,answer:plain}],model:async()=>({
   scores:{correctness:3},confidence:"medium",comment:"解释依据",evidence:[plain],concern:"none"
 })});
 assert.equal(uncertain.level,3);
 assert.ok(uncertain.consensus);
 assert.equal(initial("[已跳过]").level,0);
 const main={question,answer:wrong,assessment:{level:1}};
 const fix={question,answer:plain,isFollowUp:true,assessment:r};
 assert.deepEqual(dialogue([{},main,fix],fix),[main,fix]);
 assert.equal(finalAssessment(main,[fix,{answer:"[已跳过]"}]).level,4);
});
test("真实语音回放中业务唯一键仅按项目语境纠正",()=>{
 const s="以业务为一键原子落库";
 assert.equal(correctTerms(s).text,s);
 assert.equal(correctTerms(s,["业务唯一键"]).text,"以业务唯一键原子落库");
 assert.equal(correctTerms("业务为一键下单",["业务唯一键"]).text,"业务为一键下单");
});
test("按技术职能和业务背景组合匹配，保留非技术岗位界限",()=>{
 for(const [name,key] of Object.entries({"AI客服系统开发工程师":"rag","电商运营平台Java开发":"java","React Native工程师":"rn","AI客服":undefined,"Java销售工程师":undefined,"大模型产品经理":undefined})){
   assert.equal(matchTech({},name),key,name);
 }
 assert.equal(matchTech({mustHave:["计算机视觉"]},"AI工程师"),"cv");
 for(const title of ["Java全栈开发","Java + Vue 全栈工程师"]){
   const rounds=jobRounds({},title,ROUNDS),roundInfo=rounds[0];
   const picks=selectQuestions({items:roleBank({},title,rounds).items,roundInfo,round:"r1",count:4});
   assert.ok(picks.some(p=>p.bankId.startsWith("java-")));
   assert.ok(picks.some(p=>/^(web|vue)-/.test(p.bankId)));
 }
});
test("所有技术岗同难度连续三轮，主问题不重叠，每轮覆盖四个维度和岗位专项",()=>{
 for(const g of library.filter(g=>g.key!=="common"))for(const level of [1,2,3]){
   const jd={roundPlan:[1,2,3].map(()=>({track:"tech",level,count:6,minutes:20,followUps:1}))};
   const rounds=jobRounds(jd,g.title,ROUNDS);
   const items=roleBank(jd,g.title,rounds).items;
   const history=[];
   for(const roundInfo of rounds){
     const picks=selectQuestions({items,roundInfo,round:roundInfo.id,count:8,history}).slice(0,6);
     const label=g.key+level+roundInfo.id;
     assert.equal(picks.length,6,label);
     assert.equal(new Set(picks.map(p=>p.dimension)).size,4,label);
     assert.ok(picks.some(p=>p.bankId.startsWith(g.key+"-")),label);
     history.push(...picks);
   }
   for(const field of ["topic","bankId","question"])assert.equal(new Set(history.map(p=>p[field])).size,18);
 }
});

test("逐题参考与题号关联，保留 HR 自定义内容，浅层响应案例分级准确",()=>{
 const bank=library.flatMap(g=>g.questions);
 assert.equal(bank.length,2490);
 for(const q of bank){
   const r=referenceFor(q);
   assert.equal(r.answer,q.guide);
   assert.ok([r.plain,r.alternate,r.wrong,r.bonus].every(x=>x.trim().length>=5));
   assert.notEqual(r.wrong,r.plain);
   assert.equal(referenceFor({...q,rubric:{3:"HR 新评分要求"}}),undefined);
   assert.equal(referenceFor({...q,question:"已换题"}),undefined);
 }
 for(const [level,re] of [["基础",/shallowRef/],["进阶",/新对象/],["专家",/复制|结构共享/]]){
   assert.match(bank.find(q=>q.topic==="浅层响应·"+level).guide,re);
 }
});
test("只计题目涉及的维度，复核故障或置信度不足不发布分数",async()=>{
 const items=[{question:{question:"解释原因",keywords:["术语"]},answer:"两次更新发生覆盖"}];
 const raw={scores:{correctness:4,reasoning:2,application:null},confidence:"high",evidence:["发生覆盖"],comment:"符合解释",concern:"none"};
 const score=async model=>evaluate({items,model});
 assert.equal((await score(async()=>raw)).level,3);
 assert.equal((await score(async()=>({...raw,confidence:"low"}))).level,null);
 let count=0;
 assert.equal((await score(async()=>{if(count++)throw Error("timeout");return raw})).level,null);
 assert.equal((await score(async()=>({...raw,evidence:["发生覆盖","凭空编造"]}))).level,null);
 for(const evidence of [["发生覆盖",3],["发生覆盖",""],Array(4).fill("发生覆盖")]){
   assert.equal((await score(async()=>({...raw,evidence}))).level,null);
 }
 assert.equal((await score(async()=>({...raw,comment:"   "}))).level,null);
});

test("按编号提取主答和追问原话，保留数字和否定，长句不切断代理对",async()=>{
 const first="甲".repeat(119)+"😀并没有重复扣款。";
 const last="我核对了五千元差额。";
 const question={dimension:"经历核实",question:"简历里提到「库存和扣款」。结合这段经历，请选一个功能。"};
 const items=[{question,answer:first},{question:{question:"您如何确认？"},answer:last,followUpType:"deepen"}];
 const result=await evaluate({items,model:async(_,input)=>{
  const {turns}=JSON.parse(input);
  assert.equal(turns[0].resumeContext,"库存和扣款");
  assert.equal(turns[0].question,"请选一个功能。");
  assert.equal(turns[0].answer.map(a=>a.text).join(""),first);
  assert.deepEqual(turns[1].answer,[{id:3,text:last}]);
  return {scores:{correctness:3},evidenceIds:[2,3],comment:"说明核对过程",confidence:"high",concern:"none"};
 }});
 assert.deepEqual(result.evidence,["😀并没有重复扣款。",last]);
 assert.equal(result.level,3);
});
test("无效证据、缺字段、转写疑问与低置信度分别标注，不能用另一轮高分覆盖",async()=>{
 const items=[{question:{question:"做了什么？"},answer:"我核对了账单。"}];
 const raw={scores:{correctness:4},evidenceIds:[1],comment:"核对",confidence:"high",concern:"none"};
 for(const [override,reason] of [
  ...[[],[0],["1"],[1,1],[1,2],[1.5],null].map(evidenceIds=>[{evidenceIds},"evidence"]),
  [{evidence:["虚构内容"]},"evidence"],[{concern:undefined},"format"],[{scores:{correctness:5}},"scores"],
  [{concern:"asr"},"asr"],[{confidence:"low"},"low"],[{concern:"contradiction"},"contradiction"]
 ]){
  let count=0;
  const result=await evaluate({items,model:async()=>count++?raw:{...raw,...override}});
  assert.equal(result.level,null);
  assert.equal(result.checks[0].issue,reason);
  assert.equal(count,reason==="evidence"?3:2);
 }
});
