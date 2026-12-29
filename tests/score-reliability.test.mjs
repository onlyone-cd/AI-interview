import test from "node:test";
import assert from "node:assert/strict";
import {aggregate,provisionalScore} from "../kb.mjs";
import {competencyProfile,verifyUnchangedAnswer,evaluate,finalAssessment,fullWithoutConcern,pending} from "../semantic-score.mjs";
const items=[{question:{question:"怎么确认结果？"},answer:"我对照了实际的操作记录。"}];
const vote={scores:{correctness:4},confidence:"medium",concern:"none",comment:"说明核对操作记录",evidenceIds:[1]};
test("三次同档可采纳，中等置信度不提升。分歧、矛盾、低置信度仍核实",async()=>{
 for(const [change,level] of [[{},4],[{scores:{correctness:3}},null],[{concern:"contradiction"},null],[{confidence:"low"},null]]){
  let n=0;
  const result=await evaluate({items,model:async()=>++n===3?{...vote,...change}:vote});
  assert.equal(result.level,level);
  assert.equal(fullWithoutConcern(result),level===4);
  if(level)assert.equal(result.confidence,"medium");
 }
});
test("证据修复只能使用原文，禁止改分",async()=>{
 const broken={...vote,confidence:"high",evidenceIds:[15]};
 const fixed=await evaluate({items,model:async(_,input)=>JSON.parse(input).comment?
   {supported:true,evidenceIds:[1],scores:{correctness:0}}:broken});
 assert.equal(fixed.level,4);
 assert.deepEqual(fixed.evidence,[items[0].answer]);
 assert.equal(fixed.evidenceRepaired,true);
 for(const fix of [{supported:false,evidenceIds:[1]},{supported:true,evidenceIds:[2]}]){
  const r=await evaluate({items,model:async(_,input)=>JSON.parse(input).comment?fix:broken});
  assert.equal(r.level,null);
 }
});
test("仅服务故障沿用上次有效结论，保留疑点和有效改口",()=>{
 const main={assessment:{level:4,comment:"已说明"}};
 const follow=assessment=>({assessment,answer:"我补充一下"});
 const failed=follow(pending("服务超时",{technicalFailure:true}));
 const changed=follow({level:1,comment:"更正后答案错误"});
 assert.equal(finalAssessment(main,[changed,failed]).level,1);
 assert.equal(finalAssessment(main,[failed]).retained,true);
 for(const hold of [pending("疑似矛盾"),pending("引用错误"),pending("提示",{guidanceHold:true})])
   assert.equal(finalAssessment(main,[follow(hold),failed]).level,null);
});
test("满分但存在未解决问题不能提前结束",()=>{
 const r={...vote,level:4,confidence:"high"};
 assert.ok(fullWithoutConcern(r));
 for(const extra of [{missing:["缺少依据"]},{concern:"asr"},{checks:[{level:3,concern:"none"}]}])
   assert.equal(fullWithoutConcern({...r,...extra}),false);
});

test("末轮引用错误必须核验原有证据、评分与补答影响",async()=>{
 const prior={judge:"llm",level:3,concern:"none",evidence:[items[0].answer],comment:"核查了记录"};
 const turns=[{...items[0],assessment:prior},{question:{question:"请补充"},answer:"我也查过操作记录。"}];
 const failed=pending("引用错误",{checks:[{issue:"evidence"},{issue:"evidence"}]});
 const audit={priorSupported:true,impact:"unchanged",confidence:"high"};
 const kept=await verifyUnchangedAnswer(turns,failed,async()=>audit);
 assert.equal(kept.retained,true);
 assert.equal(kept.level,3);
 for(const override of [{impact:"changed"},{impact:"uncertain"},{priorSupported:false},{confidence:"medium"}]){
   assert.equal(await verifyUnchangedAnswer(turns,failed,async()=>({...audit,...override})),failed);
 }
 for(const other of [{issue:"contradiction"},{issue:"asr"},{level:2,concern:"none"}]){
   const mixed={...failed,checks:[{issue:"evidence"},other]};
   assert.equal(await verifyUnchangedAnswer(turns,mixed,async()=>audit),mixed);
 }
 prior.evidence=["虚构原话"];
 assert.equal(await verifyUnchangedAnswer(turns,failed,async()=>audit),failed);
});

test("语音点评要求清单形式时重新核对内容",async()=>{
 let calls=0;
 const result=await evaluate({items,model:async()=>({...vote,confidence:"high",
   missed:++calls===1?["证据清单未以清单形式明确列出"]:[]})});
 assert.equal(calls,2);
 assert.deepEqual(result.missing,[]);
});

test("新场次按岗位和轮次加权，维度及暂估保留百分制精度",async()=>{
 const profile=competencyProfile({role:"Java开发",roundProfile:{level:1}});
 assert.deepEqual(profile.weights,{core:35,practice:25,knowledge:20,reasoning:10,risk:10});
 assert.equal(competencyProfile({role:"高级运维",roundProfile:{level:2}}).weights.risk,15);
 const competencies={core:90,practice:80,knowledge:90,reasoning:95,risk:null};
 const result=await evaluate({items,profile,model:async()=>({...vote,confidence:"high",competencies})});
 assert.equal(result.points,88);
 const roundProfile={dimensions:[{name:"基础",weight:100}]};
 const fact=aggregate({round:"r1",roundProfile,semantic:true,competency:profile,
    answers:[{...items[0],question:{dimension:"基础"},assessment:result}]});
 assert.equal(fact.total,88);
 assert.equal(provisionalScore([...fact.summarized,{score:null}],"r1",roundProfile),88);
 const assess=overrides=>evaluate({items,profile,model:async()=>({...vote,competencies,...overrides})});
 assert.equal((await assess({concern:"incorrect"})).points,39);
 assert.equal((await assess({competencies:{...competencies,core:45}})).points,45);
 assert.equal((await assess({competencies:{...competencies,risk:101}})).level,null);
 assert.equal((await assess({confidence:undefined})).consensus,true);
});

test("胜任等级须与分值、原题任务和工作影响一致",async()=>{
 const profile=competencyProfile({role:"项目经理",roundProfile:{assessment:"bands"}});
 const raw={...vote,confidence:"high",band:"基本胜任",
   competencies:{core:68,practice:null,knowledge:null,reasoning:null,risk:null},
   gaps:[{task:"确认结果",gap:"缺少对账",impact:"无法确认差异是否消除"}]};
 const assess=overrides=>evaluate({items,profile,model:async(_,input)=>JSON.parse(input).deductions?{decision:"valid"}:({...raw,...overrides})});
 const validScore=await assess({});
 assert.equal(validScore.points,68);
 assert.equal(validScore.checks.length,2);
 assert.match(validScore.missing[0],/无法确认差异/);
 for(const patch of [{band:"完全胜任"},{gaps:[]},{gaps:[{...raw.gaps[0],task:"本题没有问"}]},
   {gaps:[{...raw.gaps[0],impact:""}]},{concern:"contradiction"}])
   assert.equal((await assess(patch)).level,null);
 const complete={band:"完全胜任",gaps:[],competencies:{...raw.competencies,core:98}};
 const full=await assess(complete);
 assert.equal(full.points,100);
 assert.equal(full.scores.core,100);
 assert.equal(full.modelScores.core,98);
 for(const status of ["missing","wrong"]){
   assert.equal((await assess({...complete,taskChecks:[{status}]})).level,null);
 }
 assert.equal((await assess({...complete,competencies:{...complete.competencies,practice:90}})).level,null);
 assert.equal((await assess({...complete,concern:"asr"})).level,null);
 assert.equal((await assess({...complete,concern:"incorrect"})).level,null);
 const sequence=[raw,{...raw,band:"需要指导",competencies:{...raw.competencies,core:55}},raw];
 const verified=await evaluate({items,profile,model:async(_,input)=>JSON.parse(input).deductions?{decision:"valid"}:sequence.shift()});
 assert.equal(verified.points,68);
 assert.equal(verified.checks.length,3);
});

test("情境题中低分扣分依据被否决时需两次有效评价，证据分歧保留复核",async()=>{
 const profile=competencyProfile({role:"运营主管",roundProfile:{assessment:"bands"}});
 const partial={...vote,confidence:"high",band:"基本胜任",competencies:{core:70,practice:null,knowledge:null,reasoning:null,risk:null},
   gaps:[{task:"确认结果",gap:"没有操作记录",impact:"无法确认结果是否一致"}]};
 const complete={...partial,band:"完全胜任",gaps:[],competencies:{...partial.competencies,core:100}};
 for(const last of [complete,{...complete,concern:"asr"},partial]){
   const votes=[partial,partial,complete,last];
   let audits=0;
   const result=await evaluate({items,profile,model:async(_,input)=>{
     if(JSON.parse(input).deductions){audits++;return {decision:"invalid"};}
     return votes.shift();
   }});
   assert.equal(votes.length,0);
   assert.ok(audits>=2);
   assert.equal(result.level,last===complete?4:null);
   assert.equal(result.checks[0].issue,"unsupported");
 }
});

test("审查发现已回答的缺口时重新评价，不自动加分",async()=>{
 const profile=competencyProfile({role:"客服",roundProfile:{assessment:"bands"}});
 const rating={...vote,confidence:"high",band:"独立胜任",competencies:{core:80,practice:null,knowledge:null,reasoning:null,risk:null},
   gaps:[{task:"确认结果",gap:"未核对操作记录",impact:"无法追溯操作"}]};
 let ratings=0;
 const result=await evaluate({items,profile,model:async(_,input)=>{
   if(JSON.parse(input).deductions)return {decision:"invalid"};
   if(++ratings===1)return rating;
   return {...rating,band:"完全胜任",gaps:[],competencies:{...rating.competencies,core:96}};
 }});
 assert.equal(ratings,2);
 assert.equal(result.points,100);
 assert.deepEqual(result.missing,[]);
 const rejected=await evaluate({items,profile,model:async(_,input)=>
   JSON.parse(input).deductions?{decision:"invalid"}:rating});
 assert.equal(rejected.level,null);
 assert.match(rejected.reviewReason,/扣分依据不足/);
});

test("复评缺字段可重新取票，明确的转写疑点不能被重试覆盖",async()=>{
 const wrong={...vote,confidence:"high",scores:{correctness:0}};
 for(const concern of [undefined,"asr"]){
   const responses=[wrong,{...wrong,concern},wrong];
   const result=await evaluate({items,model:async()=>responses.shift()});
   assert.equal(result.level,concern?null:0);
   assert.equal(responses.length,concern?1:0);
 }
});

test("档位评分未给置信度时必须另取独立评分",async()=>{
 const incomplete={...vote,confidence:undefined,scores:{correctness:2}};
 const responses=[incomplete,{...incomplete,confidence:"high"}];
 const result=await evaluate({items,model:async()=>responses.shift()});
 assert.equal(result.level,2);
 assert.equal(result.checks[0].confidence,"medium");
 assert.equal(result.checks.length,2);
 const conflict=[incomplete,{...incomplete,concern:"asr"}];
 const disputed=await evaluate({items,model:async()=>conflict.shift()});
 assert.equal(disputed.level,null);
});

test("金额换算不代替作答步骤，正确结论缺少必答过程可获得部分分数",async()=>{
 const profile=competencyProfile({role:"软件测试工程师",roundProfile:{assessment:"bands"}});
 const result=await evaluate({profile,items:[{question:{question:"给出乘式和总价。"},answer:"最终是三十元零三分。"}],
   model:async(_,input)=>{
     const data=JSON.parse(input);
     assert.equal(data.amounts[0].yuan,"30.03");
     assert.equal(data.arithmetic,undefined);
     return {...vote,confidence:"high",band:"需要指导",competencies:{core:50,practice:null,knowledge:null,reasoning:null,risk:null},
       gaps:[{task:"乘式",gap:"只提供了最终金额",impact:"无法核实是否使用整数分计算"}],comment:"结果正确，缺少乘式"};
   }});
 assert.equal(result.points,50);
 assert.deepEqual(result.evidence,["最终是三十元零三分。"]);
});
test("已验算正确的换算遭误判时重新判分，其他明确错误仍可判错",async()=>{
 const money=[{question:{question:"请把单价换算为分并计算总价。"},answer:"十元零一分等于一千零一分。"}];
 const invalid={...vote,confidence:"high",concern:"incorrect",scores:{correctness:0},comment:"单位换算错误"};
 for(const decision of ["invalid","valid"]){
   const result=await evaluate({items:money,model:async(_,input)=>{
     const data=JSON.parse(input);
     assert.equal(data.arithmetic[0].expectedFen,1001);
     return data.reason?{decision}:invalid;
   }});
   assert.equal(result.level,decision==="valid"?0:null);
 }
});
