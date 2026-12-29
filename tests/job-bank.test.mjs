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
