import test from "node:test";
import assert from "node:assert/strict";
import {singleTurnExperience,requirements,mentioned,priority,coverage,backgroundIntro,adaptBackground,focusPlan} from "../job-fit.mjs";
import {jobRounds} from "../roles.mjs";
import {ROUNDS,selectQuestions,fallbackKnowledgeBase} from "../kb.mjs";
import {spokenPlan} from "../tech-bank.mjs";
import {fallbackJdProfile} from "../intake.mjs";

function sample(title,duties,round=0){
 const jd=fallbackJdProfile("负责"+duties+"。",title);
 const r=jobRounds(jd,title,ROUNDS)[round];
 const a=selectQuestions({items:fallbackKnowledgeBase(jd,title).items,jd,resume:{skills:["Java"],gaps:["哈希键"]},round:r.id,roundInfo:r,count:6});
 const plan=focusPlan(spokenPlan(a.map(x=>({...x,followUp:x.followUps[0]}))),jd,r);
 return {jd,plan,r};
}
test("岗位要求主导，Java 背景不会把 AI、销售、运营、财务和陌生岗位的题变成 Java",()=>{
 for(const [role,skills] of [["AI开发工程师","RAG、向量检索"],["软件销售","客户开发、续约与回款"],["电商运营","广告投放、用户留存、复购率"],["财务会计","对账、费用核算、编制报表"],["展览策划","展品登记、展厅动线"]]){
  const {plan,jd}=sample(role,skills);
  for(const r of requirements(jd))assert.ok(plan.some(p=>p.requirement===r.label),role+r.label);
  assert.ok(!plan.some(p=>p.bankId?.startsWith("java-")));
 }
});
test("同一岗位不同硬要求产生不同题面，且硬要求优先于简历和关键词",()=>{
 const sets=["消息队列","Redis 与 MySQL","多线程并发","JVM 性能调优"].map(x=>sample("Java开发",x));
 assert.equal(new Set(sets.map(s=>s.plan.map(p=>p.question).join())).size,4);
 for(const {jd,plan} of sets)for(const r of requirements(jd))assert.ok(plan.some(p=>p.requirement===r.label));
 const reqs=requirements({mustHave:["Kafka"],responsibilities:["客户回款"],keywords:["Java"]});
 assert.ok(priority(reqs,{question:"消息队列"})>priority(reqs,{question:"Java"}));
 assert.equal(mentioned("JavaScript","Java"),false);
 assert.equal(mentioned("MySQL","SQL"),false);
 assert.equal(mentioned("客户续签","续约"),true);
});
test("开场核实跨岗实践，后续同维度调整，不更改已覆盖的核心题与人工题",()=>{
 const jd={mustHave:["客户开发"]};
 const intro=backgroundIntro({kind:"intro"},jd,"负责财务报表","销售");
 assert.ok(intro.background);
 const first={source:"template",topic:"个人贡献"};
 const plan=[intro,first,{source:"template",topic:"沟通",dimension:"沟通"},{source:"edited",topic:"自定义题"}];
 const spare=[{source:"template",topic:"反馈",dimension:"沟通"}];
 adaptBackground(plan,spare,"我是转岗，曾经收集过用户反馈",jd);
 assert.ok(plan[1].transfer);
 assert.equal(plan[2].topic,"反馈");
 assert.equal(plan[3].topic,"自定义题");
 assert.equal(spare[0].topic,"沟通");
});
test("覆盖率只统计实问实答，资历另外核实，复核后按新档位更新",()=>{
 const jd={mustHave:["回款","客户开发","续约","谈判","3年工作经验"],niceToHave:["法语优先"],keywords:["法语"]};
 const plan={plan:["回款","客户开发","续约"].map(topic=>({topic,question:"如何做好"+topic+"？"}))};
 const report={questions:plan.plan.map((p,i)=>({...p,answerId:i+1,score:[3,null,0][i]}))};
 const replies=[{id:1,answer:"原话"},{id:2,answer:"实际做法"},{id:3,answer:"[已跳过]"}];
 const fit=coverage(jd,plan,report,replies);
 assert.equal(fit.percent,50);
 assert.deepEqual(fit.rows.map(x=>x.status),["有达标证据","待复核","已跳过","未考察","资历另核"]);
 report.questions[1].score=2;
 assert.equal(coverage(jd,plan,report,replies).rows[1].status,"需加强");
 assert.equal(coverage(null,plan,report,replies).percent,null);
 plan.plan[0].question=report.questions[0].question="客户开发与回款怎么衔接？";
 assert.equal(coverage(jd,plan,report,replies).rows[0].status,"需分项核实");
});

import {matchTech} from "../tech-bank.mjs";
import {verdictFor,flattenProbes} from "../kb.mjs";
test("加分和明确排除的技术不参与题库路由，资历与技能分别核实",()=>{
 assert.deepEqual(requirements(fallbackJdProfile("无需工作经验、掌握Python")).map(x=>x.label),["Python"]);
 assert.deepEqual(requirements(fallbackJdProfile("负责新用户参与度提升和用户留存")).map(x=>x.label),["新用户参与度提升","用户留存"]);
 assert.deepEqual(requirements(fallbackJdProfile("熟悉C++与SQL")).map(x=>x.label),["C++","SQL"]);
 const py=fallbackJdProfile("熟悉 Python，Java 优先，无需 Redis 经验");
 assert.equal(matchTech(py,"后端开发"),"python");
 assert.deepEqual(requirements(py).map(t=>t.label),["Python"]);
 const front=fallbackJdProfile("熟悉Vue，React优先");
 assert.equal(matchTech(front,"前端开发"),"vue");
 assert.equal(matchTech(fallbackJdProfile("负责业务开发，不要求Java经验"),"后端开发"),"backend");
 const mixed=requirements(fallbackJdProfile("本科及以上学历、掌握Python、熟悉SQL"));
 assert.deepEqual(mixed.map(r=>r.credential),[true,false,false]);
 assert.equal(matchTech({mustHave:["熟悉Python","无需Java经验"],keywords:["Java"]},"后端开发"),"python");
});
test("简历引文和未留存的作答不能产生达标证据",()=>{
 const jd={mustHave:["Redis"]};
 for(const question of ["简历里提到「做过Redis」，其中哪一步由您亲自负责？","简历里提到「Redis」。结合这段经历，您怎样安排工作？"]){
  const p={topic:"个人贡献",question,requirement:"Redis"};
  const fit=coverage(jd,{plan:[p]},{questions:[{...p,answerId:1,score:4}]},[{id:1,answer:"我写了文档"}]);
  assert.equal(fit.covered,0);assert.equal(fit.rows[0].status,"未考察");
 }
 const p={topic:"缓存",question:"Redis 怎么更新？"};
 const fit=coverage(jd,{plan:[p]},{questions:[{...p,answerId:1,score:4}]},[]);
 assert.equal(fit.covered,0);assert.equal(fit.rows[0].status,"缺少作答记录");
});
test("同前缀探针不共用标识，末轮不建议进入下一轮，未出分不判断为淘汰",()=>{
 const probes=flattenProbes([{id:"topic001",probes:[{question:"同一个场景里如何核对？"},{question:"同一个场景里如何验证？"}]}]);
 assert.notEqual(probes[0].id,probes[1].id);
 for(const round of ["r1","r2","r3"]){
  assert.equal(verdictFor(round,null).code,"review");
  for(const value of [0,60,75,100]){
   assert.equal(verdictFor(round,value,true).code,verdictFor(round,value).code);
   assert.doesNotMatch(verdictFor(round,value,true).label,/下一轮/);
  }
 }
});

test("短轮次用重复主题的题位覆盖其他硬要求，保留人工题和项目题",()=>{
 const round={specialty:"java",level:1,dimensions:["经历核实","核心原理","方案实现","验证与取舍"].map(name=>({name}))};
 const plan=["个人贡献","线程中断","线程协作","事务回滚"].map((q,i)=>({
   question:q,topic:q,originalQuestion:q,dimension:round.dimensions[i].name,source:"library",isProject:i===0
 }));
 const jd={mustHave:["多线程并发、事务回滚、集合选择"]};
 const focused=focusPlan(plan,jd,round);
 assert.equal(focused[0],plan[0]);
 assert.equal(focused[1].requirement,"多线程并发");
 assert.equal(focused[2].requirement,"集合选择");
 assert.equal(focused[3].requirement,"事务回滚");
 for(const source of ["edited","import"]){
   const locked=plan.map((x,i)=>i===2?{...x,source}:x);
   assert.equal(focusPlan(locked,jd,round)[2],locked[2]);
 }
});

test("关闭追问时只改自动经历题，保留跨岗目标和 HR 原题",()=>{
 const p={question:"简历里提到「对账」，具体怎么做的？",source:"template",dimension:"经历核实",topic:"个人贡献"};
 const round={followUps:0,level:1};
 assert.match(singleTurnExperience(p,round).question,/「对账」.*亲手.*确认结果/);
 assert.equal(singleTurnExperience(p,{followUps:1}),p);
 const transfer={...p,topic:"经验迁移",question:"就「RAG」来说，举个例子？",transfer:true};
 assert.match(singleTurnExperience(transfer,round).question,/「RAG」.*自学.*调整/);
 for(const source of ["edited","import"]){
  const custom={...p,source};
  assert.equal(singleTurnExperience(custom,round),custom);
 }
});
