import test from "node:test";
import assert from "node:assert/strict";
import {localClarification,validatedClarification,checkClaim,chooseFollowUp,followContext,evidenceProbe,moneyFacts,spokenAmounts} from "../interview-context.mjs";
import {library} from "../tech-bank.mjs";
import {jobRounds,roleBank} from "../roles.mjs";
import {ROUNDS,selectQuestions} from "../kb.mjs";

test("独立口述金额保留原话和分位，不截取含糊数值",()=>{
 for(const phrase of ["三十元零三分","三十块零三分","30元03分"]){
   assert.deepEqual(spokenAmounts("最终是"+phrase+"。"),[{phrase,fen:3003,yuan:"30.03"}]);
 }
 assert.deepEqual(spokenAmounts("一两元，负十元，三万元，十元五角三分，得八十分。"),[]);
 assert.equal(spokenAmounts("共三十元三十分。")[0].yuan,"30.30");
});
test("按整数分核对口述金额换算和乘法，保留算错的数值",()=>{
 const facts=moneyFacts("十元零一分等于一千零一分，一千零一分乘以三等于三千零三分。");
 assert.deepEqual(facts.map(f=>[f.expectedFen,f.statedFen,f.correct]),[[1001,1001,true],[3003,3003,true]]);
 assert.equal(moneyFacts("10.01元乘以3等于30.01元。")[0].correct,false);
 assert.equal(moneyFacts("十元等于一百分。")[0].correct,false);
 assert.deepEqual(moneyFacts("一两元等于一百分。"),[]);
 assert.deepEqual(moneyFacts("二十分乘以三等于六十分。"),[]);
});
test("相同单位换算、近似值与多项目数据不触发核对",()=>{
 assert.equal(checkClaim("日均订单量10万笔","每天处理100000笔订单"),undefined);
 assert.equal(checkClaim("日订单量10万笔","日订单量十万笔"),undefined);
 assert.equal(checkClaim("团队有十人","团队五人").label,"团队人数");
 assert.equal(checkClaim("日订单量10万笔","日订单量一两万笔"),undefined);
 assert.equal(checkClaim("峰值QPS约5,000","峰值QPS五千"),undefined);
 assert.equal(checkClaim("响应耗时0.3秒","响应时间300毫秒"),undefined);
 assert.equal(checkClaim("峰值QPS为1000","峰值 QPS 980"),undefined);
 assert.equal(checkClaim("团队8人，另一个团队10人","团队12人"),undefined);
 assert.equal(checkClaim("日订单量10万","峰值QPS为5000"),undefined);
 assert.equal(checkClaim("日订单量10万","日订单量5万").label,"日订单量");
 assert.equal(checkClaim("主导开发订单模块","我只是协助").label,"参与范围");
 assert.equal(checkClaim("响应耗时200ms","响应时间1秒").label,"响应耗时");
});
test("第二次追问只承接本题的对话，拒绝复述和多问题",()=>{
 const main={id:"a",question:"如何减少重复订单？"};
 const session={questionPlan:[main],mainIndex:0,currentQuestion:{...main,question:"您为什么选择这个方案？"},
   answers:[{question:{id:"b",question:"无关的问题"},answer:"无关回答"},{question:main,answer:"加唯一约束"}]};
 assert.deepEqual(followContext(session).previous,[{question:main.question,answer:"加唯一约束"}]);
 const text=chooseFollowUp(session,"我们还做了压测",["如何减少重复订单?","您为什么选择这个方案？","为什么？效果呢？"]);
 assert.match(text,/压测/);
});
test("新增题分布在三个难度，可按简历抽中，保留原有题号",()=>{
 for(const g of library.filter(g=>g.questions.length>12)){
  const rounds=jobRounds({},g.title,ROUNDS);
  for(const roundInfo of rounds){
   const rows=g.questions.filter(q=>q.level===roundInfo.level);
   assert.ok(rows.length>=12);
   const target=rows.find(q=>q.topic.includes('·')&&q.slot===1);
   const picks=selectQuestions({roundInfo,round:roundInfo.id,items:roleBank({},g.title,rounds).items,count:4,resume:{skills:[target.topic]}});
   assert.ok(picks.some(p=>p.bankId===target.bankId),target.topic);
  }
 }
});

test("补问行动与证据，避免把设想当经历或把通俗说明当作术语",()=>{
 const project={dimension:"经历核实"};
 assert.match(evidenceProbe(project,"我们团队负责回款。"),/亲自/);
 assert.match(evidenceProbe({...project,transfer:true},"我以前做过对账。"),/新岗位/);
 assert.match(evidenceProbe(project,"我设计了下单接口的幂等控制逻辑。"),/有效/);
 assert.match(evidenceProbe({},"向量检索、重排、召回。"),/其中一点/);
 assert.equal(evidenceProbe({},"两人读到五，各自加一，最后都写回六。"),"");
 assert.equal(evidenceProbe(project,"我们团队做交易，我负责核对流水。"),"");
 assert.equal(evidenceProbe(project,"如果需要上线，我会先记录初始值。"),"");
 assert.equal(evidenceProbe({kind:"intro",isProject:true},"我们团队负责回款。"),"");
});

test("核实问题必须锚定当前答复，不虚构引语、不重复、不提示答案",()=>{
 const main={question:"如何避免积分重复发放？"};
 const session={answers:[],currentQuestion:main};
 const answer="我会先查有没有处理过，没处理就发积分。";
 const probe=localClarification(main,answer);
 assert.match(validatedClarification(session,answer,probe).question,/同时到达/);
 for(const question of ["问题一？问题二？","您说的「唯一约束」怎么实现？","建议您用唯一索引对吗？",main.question]){
   assert.equal(validatedClarification(session,answer,{...probe,question}),null);
 }
 assert.equal(validatedClarification(session,answer,{...probe,quote:"事务"}),null);
 assert.equal(localClarification(main,"先查再发不够，需要原子操作。"),null);
 assert.equal(localClarification({question:"销售如何处理投诉？"},answer),null);
});
