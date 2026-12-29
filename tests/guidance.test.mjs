import test from "node:test";
import assert from "node:assert/strict";
import {alternateFor,exchangesFor,explainSafely,reviewGuidance} from "../interview-guidance.mjs";
import {classifyDialogue} from "../conversation.mjs";
import {evaluate} from "../semantic-score.mjs";
import {aggregate} from "../kb.mjs";
import {cases} from "../tools/score-benchmark.mjs";

test("审核拒绝、服务中断、错误格式时只回读原题，不回传提示或元数据",async()=>{
 const q={question:"您如何评估结果？",topic:"内部考点",rubric:"秘密"};
 for(const decision of ["exposed","uncertain",null,"SAFE"]){
  const text=await explainSafely(q,async(_,input)=>{
    assert.doesNotMatch(input,/内部考点|秘密/);
    if(JSON.parse(input).original)return {question:"应该全判负对吧？"};
    if(!decision)throw Error("timeout");
    return {decision};
  });
  assert.equal(text,"我再读一下原题。"+q.question);
 }
 const r=await classifyDialogue("请告诉我答案",q.question,async()=>({intent:"chat",confidence:"high",reply:"答案是全判负"}));
 assert.doesNotMatch(r.reply,/全判负/);
 assert.equal(await reviewGuidance(q.question,["答案"],null),"uncertain");
});
test("四类高风险问题只返回题意，换题不重复，不复用旧评分参考，不无限换题",async()=>{
 for(const k of [0,4,8,12]){
  const q={...cases[k].question,id:"test",dimension:"技术能力"};
  const text=await explainSafely(q,null);
  assert.notEqual(text,q.question);
  assert.doesNotMatch(text,/全判负|不平衡|猫|狗|读写|原子性|微任务|语义边界/);
  const session={questionPlan:[q],answers:[],version:1,spareQuestions:[]};
  const alt=await alternateFor(session,q,null);
  assert.equal(alt.dimension,q.dimension);assert.equal(alt.level,q.level);
  assert.notEqual(alt.question,q.question);assert.equal(alt.bankId,undefined);
  assert.equal(await alternateFor(session,alt,null),null);
 }
});
test("仅复述不能得分，独立补充正常送评且澄清按题隔离",async()=>{
 const answer="有一千个样本，其中只有十个正例，模型全部判负。";
 const exchanges=exchangesFor([{turnId:2,intent:"clarify",reply:answer},{turnId:1,intent:"chat",reply:"其他题"}],2);
 const question={question:"为什么准确率不能说明一切？",exchanges};
 let sent;
 const model=async(_,input)=>{sent=JSON.parse(input);return {scores:{correctness:4},concern:"none",confidence:"high",comment:"有独立推理",evidenceIds:[1]}};
 const first=await evaluate({items:[{question,answer:answer.slice(0,-1)}],model});
 assert.equal(first.level,null);assert.equal(sent,undefined);
 const next=await evaluate({items:[{question,answer:answer+"漏掉所有正例，实际无法发现任何故障。"}],model});
 assert.equal(next.level,4);assert.equal(sent.turns[0].exchanges.length,1);
 assert.equal(sent.turns[0].exchanges[0].reply,answer);
});
test("追问泄题后只汇总新题，不影响上一道正常题",()=>{
 const item=id=>({question:{id,question:id,dimension:"技术能力"},answer:id,assessment:{version:2,level:3}});
 const answers=[item("正常"),item("作废"),{...item("追问"),isFollowUp:true,assessment:{notScored:true,resetGroup:true}},item("替补")];
 const report=aggregate({answers,semantic:true,round:"r2"});
 assert.deepEqual(report.summarized.map(x=>x.question.id),["正常","替补"]);
});
