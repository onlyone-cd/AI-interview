import test from "node:test";
import assert from "node:assert/strict";
import {library,matchTech,spokenPlan,referenceFor} from "../tech-bank.mjs";
import {jobRounds} from "../roles.mjs";
import {ROUNDS,fallbackKnowledgeBase,selectQuestions} from "../kb.mjs";

test("技术题库的来源、内容、去重与全部方向分级抽题",()=>{
  const questions=library.flatMap(g=>g.questions);
  assert.equal(new Set(questions.map(q=>q.bankId)).size,2490);
  for(const g of library){
    assert.ok(g.refs.every(([name,url])=>name && new URL(url).protocol==="https:"));
    assert.ok(g.questions.every(q=>q.followUp && q.guide && q.keywords.length>=3));
    if(g.key==="common")continue;
    const {items}=fallbackKnowledgeBase(null,g.title);
    const used=new Set();
    for(const roundInfo of jobRounds(null,g.title,ROUNDS)){
      assert.equal(roundInfo.specialty,g.key);
      const picks=selectQuestions({items,roundInfo,round:roundInfo.id,count:roundInfo.count+2});
      assert.equal(picks.length,roundInfo.count+2);
      assert.equal(new Set(picks.slice(0,4).map(p=>p.dimension)).size,4);
      assert.ok(picks.slice(0,4).filter(p=>p.bankId.startsWith(g.key+"-")).length>=3);
      for(const p of picks){
        assert.ok(!used.has(p.bankId));used.add(p.bankId);
        assert.equal(questions.find(q=>q.bankId===p.bankId).level,roundInfo.level);
      }
    }
  }
});
test("职能与框架匹配，管理轮不混入技术题",()=>{
  for(const [title,key] of Object.entries({"JavaScript工程师":"web","Java开发":"java","AI工程师":"rag","AI Agent工程师":"agent","大模型推理工程师":"inference","AI产品经理":undefined,"Java讲师":undefined,"Go开发":"go"}))
    assert.equal(matchTech({},title),key);
  assert.equal(matchTech({mustHave:["Vue"]},"前端开发"),"vue");
  const jd={roundPlan:["tech","executive"].map(track=>({track,count:5,level:3,minutes:30,followUps:1}))};
  const {items}=fallbackKnowledgeBase(jd,"Java开发");
  assert.ok(items.some(x=>x.probes[0].bankId?.startsWith("java-")));
  assert.ok(items.every(x=>(x.round==="r1")===(x.source==="library")));
});

test("全库口语题无重复，主问题和追问独立，改写不改变评分或覆盖自定义题",()=>{
 const bank=library.flatMap(g=>g.questions);
 assert.equal(new Set(bank.map(q=>q.oral.question)).size,bank.length);
 for(const q of bank){
  const p={...q,followUps:[q.followUp,"还有哪些情况？"],rubric:{3:q.guide}};
  const [v]=spokenPlan([p]);
  assert.notEqual(v.question,p.question,q.bankId);
  assert.notEqual(v.followUp,p.followUp,q.bankId);
  assert.equal(v.followUps[0],v.followUp);
  assert.ok(v.followUp!==v.question && v.question.length<=100 && v.followUp.length<=60,q.bankId);
  for(const line of [v.question,v.followUp])assert.match(line,/^[^？?]+？$/,q.bankId);
  assert.deepEqual(referenceFor(v),referenceFor(p));
  assert.equal(v.originalQuestion,p.question);
  for(const edits of [{question:"自行改写？"},{rubric:{3:"新标准"}}]){
    const custom={...p,...edits};assert.equal(spokenPlan([custom])[0],custom);
  }
 }
 const sample=bank.find(q=>/\bJava\b/.test(q.oral.question));
 const [a,b]=spokenPlan([sample,sample],"负责 Java 运维");
 assert.match(a.question,/简历里提到了Java/);
 assert.doesNotMatch(b.question,/简历/);
 assert.doesNotMatch(spokenPlan([sample],"使用 JavaScript")[0].question,/简历/);
});
