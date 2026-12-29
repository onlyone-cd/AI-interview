import test from "node:test";
import assert from "node:assert/strict";
import {jobRounds,roleSpec,resumeEvidence} from "../roles.mjs";
import {ROUNDS,fallbackKnowledgeBase,selectQuestions,aggregate,generateRoleItems,sanitizeKnowledgeBase} from "../kb.mjs";
import {fallbackResumeProfile} from "../intake.mjs";

test("职能优先于行业，并保留软件岗原有维度",()=>{
  assert.equal(roleSpec(null,"电商后端工程师").family,"软件研发");
  assert.equal(roleSpec(null,"物流客服").family,"客户服务");
  assert.equal(roleSpec(null,"软件销售").family,"销售");
  assert.equal(roleSpec(null,"制造业财务经理").family,"财会");
  assert.equal(roleSpec(null,"客户经理").seniority,"常规");
  assert.equal(roleSpec(null,"机械工程师").family,"生产质量");
  assert.equal(roleSpec({responsibilities:["负责门店排班"]},"主管").family,"门店服务");
  assert.deepEqual(jobRounds(null,"Java 后端",ROUNDS).map(r=>[r.id,r.count,r.specialty]),ROUNDS.map(r=>[r.id,r.count,"java"]));
});

test("三轮的主问题覆盖全部评分维度，备用题不串岗，按实际维度加权",()=>{
  for(const title of ["大客户销售","餐饮店长","财务会计","行政文员","招聘专员","生产主管","采购","客服","教师","营销投放","产品经理"]){
    const bank=fallbackKnowledgeBase(null,title);
    assert.doesNotMatch(JSON.stringify(bank),/并发|系统设计|链路|压测|接口|Redis/);
    for (const roundInfo of jobRounds(null,title,ROUNDS)){
      const picked=selectQuestions({items:bank.items,round:roundInfo.id,count:roundInfo.count+2,roundInfo});
      assert.equal(new Set(picked.map(q=>q.question)).size,roundInfo.count+2);
      const answers=picked.slice(0,roundInfo.count).map(question=>({question,assessment:{level:question.dimension===roundInfo.focus[0]?4:0}}));
      const report=aggregate({answers,round:roundInfo.id,roundProfile:roundInfo});
      assert.ok(report.dimensions.every(d=>d.questionCount>0));
      assert.equal(report.total,Math.round(roundInfo.dimensions[0].weight*100));
    }
  }
});

test("按岗位选取简历证据，无具体信息时不虚构",()=>{
  const resume=fallbackResumeProfile("负责客户回款，完成年度目标。参与门店排班，减少等待时间。");
  assert.match(resumeEvidence(resume,null,"销售"),/回款/);
  assert.match(resumeEvidence(resume,null,"店长"),/排班/);
  assert.equal(resumeEvidence({},null,"店长"),"");
  assert.equal(resumeEvidence({highlights:["提升成交率三倍"]},null,"销售","做过销售"),"");
});

test("模型只返回部分维度时保留有效题，错误维度和超时安全回退",async()=>{
  const title="餐饮店长", roundInfo=jobRounds(null,title,ROUNDS)[1];
  const topic={topic:"临时缺勤",probes:[{question:"临时缺勤导致排队过长，您怎么调整人手？"}]};
  const dimensions=[{name:"现场调度",topics:[topic]},{name:"系统设计",topics:[{...topic,topic:"并发"}]}];
  const result=sanitizeKnowledgeBase({rounds:[{round:"二面",dimensions}]},null,title);
  assert.doesNotMatch(JSON.stringify(result),/并发|链路/);
  assert.ok(roundInfo.focus.every(d=>result.items.some(i=>i.dimension===d)));
  const args={title,roundInfo,resume:{highlights:["负责排班"]}};
  const questions=await generateRoleItems({...args,llm:async(prompt,input)=>{
    assert.match(input,/负责排班/);
    return {dimensions};
  }});
  assert.deepEqual(questions.map(q=>q.topic),["临时缺勤"]);
  assert.deepEqual(await generateRoleItems({...args,llm:async()=>{throw new Error("timeout")}}),[]);
});

test("技术与管理六组原创案例各有六道独立主问题，逐题附追问，评分维度完整",()=>{
  const questions=new Set(),follow=new Set();
  for(const track of ["tech","executive"]){
    const jd={roundPlan:[1,2,3].map(level=>({track,level,minutes:20,count:6,followUps:1}))};
    const bank=fallbackKnowledgeBase(jd,"技术总监");
    const rounds=jobRounds(jd,"技术总监",ROUNDS);
    for(const round of rounds){
      const rows=bank.items.filter(x=>x.round===round.id);
      assert.equal(rows.length,6);
      assert.ok(round.dimensions.every(d=>rows.some(x=>x.dimension===d.name)));
      for(const item of rows){
        const probe=item.probes[0];
        questions.add(probe.question);follow.add(probe.followUps[0]);
        assert.ok(probe.rubric[4].includes(item.topic));
      }
    }
  }
  assert.equal(questions.size,36);assert.equal(follow.size,36);
});
