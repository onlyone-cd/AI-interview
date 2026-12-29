import test from "node:test";
import assert from "node:assert/strict";
import {developmentRole,developerTerms,remedyProbe,speechRisk,progressionWarning} from "../development.mjs";
import {retryRecognition,correctTerms} from "../speech.mjs";
import {evaluate,competencyProfile} from "../semantic-score.mjs";
import {libraryCases} from "../tools/dev-replay.mjs";

const profile=competencyProfile({role:"Java开发工程师",roundProfile:{name:"三面",assessment:"bands",goal:"观察窗口、跨团队升级"}});
const items=[{question:{question:"出现严重故障立即怎么做？",isProject:true},answer:"先停止放量，回滚到上一版。"}];
const valid={band:"完全胜任",taskChecks:[{expected:"止损",actual:"先停止放量",status:"correct"}],
  concern:"none",confidence:"high",gaps:[],evidenceIds:[1],comment:"可以立即止损",
  competencies:{core:100,knowledge:null,reasoning:null,risk:null,practice:100}};
const run=model=>evaluate({items,profile,model});

test("开发题只看题干，不替专家轮追加条件",async()=>{
  const result=await run(async(prompt,input)=>{
    assert.deepEqual(JSON.parse(input).profile,{weights:profile.weights});
    assert.doesNotMatch(prompt,/仅说团队成果或设想不能证明个人做过/);
    return valid;
  });
  assert.equal(result.points,100);
  assert.deepEqual(result.taskChecks,valid.taskChecks);
  for(const taskChecks of [[],[{...valid.taskChecks[0],status:"missing"}],[{...valid.taskChecks[0],actual:""}]]){
    assert.equal((await run(async()=>({...valid,taskChecks}))).level,null);
  }
});

test("复评分歧不改写原话，结构异常需另两票支持",async()=>{
  const broken={...valid,competencies:{}};
  for(const last of [valid,{...valid,concern:"asr"},{...valid,concern:"contradiction"}]){
    const votes=[broken,broken,valid,last];
    const r=await run(async()=>votes.shift());
    assert.equal(votes.length,0);
    assert.equal(r.level,last===valid?4:null);
  }
  const r=await run(async()=>({...valid,concern:"asr"}));
  assert.equal(r.level,null);
});
test("高风险断句不猜结论，术语纠错需要相关题面和上下文",async()=>{
  const question="旧向量还能直接用吗？怎么切换？";
  const answer="不能用新模型重建独立索引，查询和文档一起切换。";
  assert.ok(speechRisk(question,answer));
  assert.equal(speechRisk(question,"不能。用新模型重建索引。"),"");
  const result=await evaluate({items:[{question:{question},answer}],profile,model:async()=>valid});
  assert.equal(result.level,null);
  const terms=developerTerms("两个线程的并发自增");
  assert.equal(correctTerms("两个县城同时读到五，都写回六。",terms).text,"两个线程同时读到五，都写回六。");
  assert.equal(correctTerms("两个县城同时读到五。").text,"两个县城同时读到五。");
  assert.equal(correctTerms("县城里有学校",terms).text,"县城里有学校");
  assert.equal(correctTerms("逐行检查型号和错误原因",developerTerms("导入时错在哪一行")).text,"逐行检查行号和错误原因");
  assert.equal(correctTerms("型号和错误原因",["行号"]).text,"型号和错误原因");
});
test("四轮排期仅已结算且达标时免填理由",()=>{
  assert.ok(progressionWarning(null));
  assert.ok(progressionWarning({done:true,total:null}));
  assert.ok(progressionWarning({done:true,total:90,pending:1}));
  assert.ok(progressionWarning({done:true,total:74}));
  assert.equal(progressionWarning({done:true,total:75}),"");
  assert.ok(progressionWarning({done:true,total:79},80));
});
test("三个岗位各有38道独立题目，每题含四种答法",()=>{
  const rows=libraryCases();
  assert.ok(rows.every(row=>developmentRole(row.role)));
  assert.equal(rows.length,456);
  for(const role of new Set(rows.map(r=>r.role)))assert.equal(rows.filter(r=>r.role===role).length,152);
});

test("区分候选人放弃作答和系统拒答策略，有后续解释仍判整题",async()=>{
  const question={question:"知识库没覆盖问题，怎样避免模型强行下结论？"};
  const empty={question,answer:"抱歉，我完全不知道这道题的答案。"};
  const strategy={question,answer:"我会设置证据门槛，没依据就说明不知道并转人工。"};
  for(const [items,expected] of [[[empty],0],[[strategy],100],[[empty,strategy],100]]){
    const r=await evaluate({profile,items,model:async()=>({...valid,evidenceIds:[items.length],
      taskChecks:[{expected:"避免无依据回答",actual:strategy.answer,status:"correct"}]})});
    assert.equal(r.points,expected);
  }
});

test("主问题明确要求解决办法时，区分只有诊断和已给方案",()=>{
  const q="为何可能少计？给一种修复方法。";
  assert.ok(remedyProbe(q,"自增不是原子操作。"));
  assert.equal(remedyProbe(q,"自增不是原子操作，可以用同一把锁。"),"");
  assert.equal(remedyProbe("为什么可能少计？","自增不是原子操作。"),"");
});

test("语音超时只重试一次，断开、过期和非瞬时错误不重试",async()=>{
  for(const [active,ms,name,expected] of [[true,20000,"TimeoutError",2],[false,20000,"TimeoutError",1],[true,50000,"TimeoutError",1],[true,20000,"Error",1]]){
    let calls=0;
    await assert.rejects(retryRecognition(async()=>{
      calls++;
      throw Object.assign(Error("服务异常"),{name});
    },()=>active,ms));
    assert.equal(calls,expected);
  }
  let calls=0;
  const text=await retryRecognition(async()=>{
    if(++calls===1)throw Object.assign(Error("超时"),{name:"TimeoutError"});
    return "恢复识别";
  },()=>true,20000);
  assert.equal(text,"恢复识别");
  assert.equal(calls,2);
});
