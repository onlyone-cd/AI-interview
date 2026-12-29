import test from "node:test";
import assert from "node:assert/strict";
import { aggregate, combineScore, computeRoundTotal, verdictFor } from "../kb.mjs";

test("缺失维度不计权重，实际零分仍计权重", () => {
  const scores = [{ name:"设计深度", score:80 }, { name:"技术深度", score:null }];
  assert.equal(computeRoundTotal(scores,"r2"),80);
  scores[1].score = 0;
  assert.equal(computeRoundTotal(scores,"r2"),43);
  assert.equal(computeRoundTotal([],"r2"),0);
});
test("补分使用未取整均值，分轮判断是否达标", () => {
  assert.equal(combineScore(2,2.5).score,2);
  assert.equal(combineScore(2,3).score,3);
  assert.equal(combineScore(1,4).score,1);
  assert.equal(combineScore(4,4).score,4);
  assert.equal(verdictFor("r1",74).code,"hold");
  assert.equal(verdictFor("r2",75).code,"pass");
  assert.equal(verdictFor("r3",70).code,"yes");
});

test("开场和提示追问不计入补分，2.5 档不向上取整", () => {
  const question = { dimension:"技术深度" };
  const answers = [
    { assessment:{notScored:true} },
    { question, assessment:{level:2} },
    { isFollowUp:true, followUpType:"hint", assessment:{level:4} },
    { isFollowUp:true, followUpType:"deepen", assessment:{level:2} },
    { isFollowUp:true, followUpType:"confirm", assessment:{level:3} }
  ];
  const result = aggregate({ round:"r2", answers });
  assert.equal(result.summarized.length,1);
  assert.equal(result.summarized[0].followUpScore,2.5);
  assert.equal(result.total,50);
});

test("整题语义评分记录降维次数，跳过末次追问不覆盖上次结果",()=>{
  for(const level of [0,1,2,3,4,null]){
    const question={dimension:"技术深度"};
    const answers=[
      {question,assessment:{version:2,level:1}},
      {question,isFollowUp:true,followUpType:"hint",answer:"补充解释",assessment:{version:2,level}},
      {question,isFollowUp:true,followUpType:"deepen",answer:"[已跳过]",assessment:{version:2,level:0}}
    ];
    const out=aggregate({round:"r2",semantic:true,answers});
    assert.equal(out.summarized[0].hintFollowUps,1);
    assert.equal(out.total,level===null?null:level*25);
  }
});
