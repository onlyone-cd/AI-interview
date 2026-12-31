import test from "node:test";
import assert from "node:assert/strict";
import {buildJobBank,selectSaved,freezeProbe,quotas} from "../job-bank.mjs";
import {caseFamily} from "../tech-bank.mjs";
import {jobRounds} from "../roles.mjs";
import {ROUNDS} from "../kb.mjs";

function fixture(title="Java开发工程师",count=4){
 const jd={title,mustHave:["Redis","跨仓冷链对账"],roundPlan:[1,2,3,2].map(level=>({track:"tech",level,count,minutes:20,followUps:1}))};
 return {title,jd,rounds:jobRounds(jd,title,ROUNDS)};
}
test("只为库外要求请求 AI，拒绝错误总分，服务故障时仍预设答案",async()=>{
 const config=fixture();
 const draft={id:0,question:"跨仓冷链对账发现物流记录与温度事件不一致时怎么处理？",answer:"按运单与设备核对两端记录，回放缺失事件再按运单逐项对账。",points:[{weight:60,criterion:"核对原始记录"},{weight:40,criterion:"回放后对账"}]};
 let calls=0;
 const llm=async(_,payload)=>{
   calls++;
   assert.deepEqual(JSON.parse(payload).missing.map(g=>g.label),["跨仓冷链对账"]);
   return {items:[draft]};
 };
 const kb=await buildJobBank({...config,llm});
 assert.deepEqual(kb.coverage,{matched:["Redis"],generated:["跨仓冷链对账"],fallback:[]});
 assert.equal(kb.items.find(t=>t.source==="jd").probes[0].referenceAnswer,draft.answer);
 await buildJobBank({...config,jd:{mustHave:["Redis"]},llm});
 assert.equal(calls,1);
 draft.points[0].weight=30;
 for(const model of [llm,async()=>{throw Error("timeout")},null]){
   const fallback=await buildJobBank({...config,llm:model});
   assert.deepEqual(fallback.coverage.fallback,["跨仓冷链对账"]);
   assert.equal(fallback.items.filter(t=>t.source==="jd").length,0);
   for(const t of fallback.items)for(const p of t.probes){
     assert.ok(p.referenceAnswer);
     assert.equal(p.pointRule.points.reduce((sum,x)=>sum+x.weight,0),100);
   }
 }
});
test("三类开发岗按整套目标配额选题，题库外的题不能临时补入",async()=>{
 for(const role of ["Java开发工程师","AI开发工程师","软件开发工程师"]){
  for(const count of [4,5,6]){
   const config=fixture(role,count);
   const {items}=await buildJobBank(config);
   const history=[],cases=new Set();
   for(const round of config.rounds){
    const opts={...config,round,items,history,seed:"seed"};
    assert.throws(()=>selectSaved({...opts,items:[]}),/不足/);
    const picks=selectSaved(opts);
    assert.equal(picks.length,count);
    assert.equal(new Set(picks.map(p=>p.dimension)).size,4);
    const quota=quotas(config.rounds,round);
    assert.equal(picks.filter(p=>p.source==="project").length,quota.project);
    assert.equal(picks.filter(p=>p.source==="library").length,quota.standard,role+round.name);
    for(const p of picks){
      const key=caseFamily(p.bankId)||p.bankId;
      assert.ok(!cases.has(key),key);cases.add(key);
      assert.ok(items.find(t=>t.id===p.kbId).probes.some(q=>q.referenceAnswer===p.referenceAnswer&&q.question===p.question));
    }
    history.push(...picks);
   }
  }
 }
});
test("人工编辑没有满分答案或没有评分点时拒绝写入",()=>{
 const q={question:"给出完整的验证方案",rubric:{4:"使用测试用例核验"},pointRule:{points:[{weight:100,criterion:"给出验证步骤"}]}};
 assert.throws(()=>freezeProbe({...q,rubric:{}}),/参考答案/);
 assert.throws(()=>freezeProbe({...q,pointRule:null}),/评分点/);
 assert.equal(freezeProbe(q).referenceAnswer,q.rubric[4]);
});

test("HR 初筛与专业面分开，4 到 6 题均覆盖本轮维度并保持正常面试顺序",async()=>{
 for(const title of ["教师","销售","客服","财务会计","招聘专员","餐饮店长","供应链","质检","内容运营","产品经理","Java开发工程师","行政文员"]){
  for(const count of [4,5,6]){
   const jd={title,roundPlan:["hr","job","job","job"].map((track,i)=>({track,level:Math.min(3,i+1),count,minutes:20,followUps:1})),
     mustHave:title==="教师"?["表达清晰有耐心","能独立完成一节课的完整授课"]:[]};
   const rounds=jobRounds(jd,title,ROUNDS);
   const {items,coverage}=await buildJobBank({jd,title,rounds});
   assert.doesNotMatch(JSON.stringify(items),/上线取舍|第一次独立处理时|关键样本和失败样本|接手时记录不全/);
   const history=[];
   for(const round of rounds){
    const picked=selectSaved({items,round,rounds,jd,history,seed:"hr"});
    assert.equal(new Set(picked.map(q=>q.dimension)).size,round.dimensions.length);
    assert.equal(picked.length,count);
    if(round.id==="r1"){
     assert.equal(picked[0].topic,"个人职责");
     assert.equal(picked.at(-1).topic,"求职动机");
     assert.equal(picked.filter(q=>q.dimension==="核心岗位要求").length,count===6?2:1);
     assert.equal(round.dimensions.reduce((s,d)=>s+Math.round(100*d.weight),0),100);
     assert.ok(picked.every(q=>q.source==="template"));
     if(title==="教师")assert.match(picked[1].question,/备课/);
    }
    if(title==="教师"&&round.id==="r2"){
     assert.equal(coverage.matched.length,2);
     assert.ok(items.some(t=>t.round==="r2"&&t.topic==="换种讲法"&&t.probes[0].referenceAnswer.includes("四分之一")));
     if(count>=5)assert.ok(picked.some(q=>["独立授课","换种讲法"].includes(q.topic)));
    }
    history.push(...picked);
   }
   assert.equal(new Set(history.map(q=>q.question)).size,history.length);
  }
 }
});
