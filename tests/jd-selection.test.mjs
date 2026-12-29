import test from "node:test";
import assert from "node:assert/strict";
import {selectQuestions,ROUNDS,fallbackKnowledgeBase,generateRoleItems} from "../kb.mjs";
import {jobRounds} from "../roles.mjs";
import {focusPlan,jobPlan,adaptBackground} from "../job-fit.mjs";
import {spokenPlan} from "../tech-bank.mjs";
import {fallbackJdProfile} from "../intake.mjs";

test("同岗不同简历、背诵自我介绍不改变主问题，跨岗位分别依据各自JD",()=>{
 for(const [title,text] of [["AI应用工程师","RAG、向量检索"],["Java工程师","Redis、事务管理、消息队列"],
   ["财务会计","对账、费用核算、编制报表"],["软件销售","客户开发、回款、续约"]]){
   const jd=fallbackJdProfile("负责"+text+"。",title);
   const roundInfo=jobRounds(jd,title,ROUNDS)[0];
   const items=fallbackKnowledgeBase(jd,title).items;
   function plan(resume,previous=[]){
     const questions=selectQuestions({items,resume,jd,roundInfo,round:"r1",count:8}).slice(0,6)
       .map((q,i)=>({...q,isProject:!i,followUp:q.followUps?.[0]}));
     return jobPlan(focusPlan(spokenPlan(questions),jd,roundInfo),jd,roundInfo,previous);
   }
   const first=plan({});
   const resume={skills:["Java","销售","项目管理"],gaps:items.slice(-10).map(x=>x.topic),highlights:["精通所有工作流程"]};
   assert.deepEqual(plan(resume),first);
   const all=[{kind:"intro"},...structuredClone(first)];
   adaptBackground(all,items,"我转行，自学过Java，曾经主导多个项目。",jd);
   assert.deepEqual(all.slice(1),first);
   const second=plan(resume,first);
   assert.deepEqual(second.map(q=>q.dimension),first.map(q=>q.dimension));
   for(const q of second)assert.ok(!first.some(p=>p.question===q.question),title+q.question);
 }
});
test("岗位专属题优先于通用库，复测保留考点，已编辑的题不改写",()=>{
 const jd={keywords:["访问控制","等保","容器"]};
 const roundInfo={id:"r1",dimensions:[{name:"核心原理"}],specialty:"ops"};
 const items=["访问控制","容器"].map((topic,i)=>({id:String(i),round:"r1",topic,
   source:i?"library":"jd",dimension:"核心原理",probes:[{question:topic+"怎么做？",keywords:[topic]}]}));
 const a=selectQuestions({jd,roundInfo,round:"r1",count:1,items,resume:{gaps:["容器"]}});
 assert.equal(a[0].topic,"访问控制");
 const b=jobPlan(a,jd,roundInfo,a);
 assert.equal(b[0].topic,a[0].topic);
 assert.match(b[0].question,/调岗/);
 const manual={...a[0],source:"edited"};
 assert.equal(jobPlan([manual],jd,roundInfo,a)[0].question,manual.question);
});
test("有岗位要求时临时出题不传候选人简历",async()=>{
 const title="软件销售",jd={mustHave:["客户开发"]};
 const roundInfo=jobRounds(jd,title,ROUNDS)[0];
 let payload;
 await generateRoleItems({jd,title,roundInfo,resume:{highlights:["不应传递的项目"]},llm:async(_,input)=>{payload=input;return {}}});
 assert.ok(payload);assert.doesNotMatch(payload,/不应传递的项目/);
});
