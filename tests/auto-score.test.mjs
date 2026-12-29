import test from "node:test";
import assert from "node:assert/strict";
import {evaluate} from "../semantic-score.mjs";
import {provisionalScore} from "../kb.mjs";
import {correctTerms} from "../speech.mjs";
import {cases,calibration} from "../tools/score-benchmark.mjs";

const vote=(correctness,concern="none",confidence="high")=>({scores:{correctness},concern,confidence,comment:"依据实际原话",evidenceIds:[1]});
async function judge(...rows){
  return evaluate({items:[{question:{question:"说明原因",keywords:["原子"]},answer:"两个线程同时读到五"}],
    model:async()=>{const row=rows.shift();if(row===null)throw Error("timeout");return row;}});
}
test("同分标签分歧、跨档独立仲裁与关键疑点",async()=>{
  assert.equal((await judge(vote(0,"incorrect"),vote(0))).level,0);
  const result=await judge(vote(2),vote(3),vote(3));
  assert.equal(result.checks.length,3);
  assert.equal(result.level,3);
  assert.equal((await judge(vote(2),vote(3),vote(1))).level,null);
  assert.equal((await judge(vote(1),vote(4),vote(4))).level,null);
  for(const concern of ["asr","contradiction","ambiguous"]){
    assert.equal((await judge(vote(4),vote(4,concern),vote(4))).level,null);
  }
  assert.equal((await judge(vote(3),null,vote(3))).level,3);
});
test("暂估按维度加权，跳过计零，缺少有效作答不估分",()=>{
  const profile={dimensions:[{name:"甲",weight:60},{name:"乙",weight:40}]};
  const estimate=items=>provisionalScore(items,"r1",profile);
  const a={dimension:"甲",score:4},b={dimension:"乙",score:2},unknown={dimension:"甲",score:null},skip={dimension:"乙",score:0,skipped:true};
  assert.equal(estimate([a,b,unknown]),80);
  assert.equal(estimate([a,b,unknown,skip]),70);
  assert.equal(estimate([skip,unknown]),null);
  assert.equal(estimate([unknown]),null);
  assert.equal(estimate([a,b]),null);
});
test("术语纠错保留短词、数字、否定与正常上下文",()=>{
  assert.equal(correctTerms("我没有用 J V M 17，只用 Java",["JVM","JavaScript"]).text,"我没有用 JVM 17，只用 Java");
  assert.equal(correctTerms("圆心和半径 radius，tenant 没有填",["Redis","tenant_id"]).text,"圆心和半径 radius，tenant 没有填");
  assert.equal(correctTerms("卡夫卡的小说").text,"卡夫卡的小说");
  assert.equal(correctTerms("radius 缓存",["Redis"]).text,"Redis 缓存");
});
test("评分回归样本完整，正反例配对，区间不混入模型输入",()=>{
  assert.equal(cases.length,40);
  assert.ok(calibration.length>=500);
  assert.equal(new Set(calibration.map(x=>x.question.bankId+"|"+x.answer)).size,calibration.length);
  for(const c of calibration){
    assert.ok(c.answer.trim()&&c.question.question&&c.role);
    assert.ok(c.range[1]<=1||c.range[0]>=3);
  }
});
