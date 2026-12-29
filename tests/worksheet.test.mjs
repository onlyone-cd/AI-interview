import test from "node:test";
import assert from "node:assert/strict";
import {sheet,readSheet,prepareImport} from "../question-sheet.mjs";
import {library,caseFamily} from "../tech-bank.mjs";
import {jobRounds,roleBank} from "../roles.mjs";
import {ROUNDS,selectQuestions} from "../kb.mjs";

test("同一场景的其他难度不进入该候选人后续题单",()=>{
 const all=library.flatMap(g=>g.questions);
 const grouped=Map.groupBy(all.filter(q=>caseFamily(q.bankId)),q=>caseFamily(q.bankId));
 assert.equal(grouped.size,458);
 for(const cases of grouped.values()){
   if(cases[0].stage){
     assert.deepEqual(cases.map(q=>q.level),[1,1,2,2,3,3]);
     assert.equal(new Set(cases.map(q=>q.followUp)).size,6);
     continue;
   }
   assert.deepEqual(cases.map(q=>q.level),[1,2,3]);
   assert.equal(new Set(cases.map(x=>x.followUp)).size,3);
 }
 for(const g of library.filter(g=>g.key!=="common")){
   const rounds=jobRounds({},g.title,ROUNDS);
   const items=roleBank({},g.title,rounds).items;
   const sample=g.questions.find(q=>caseFamily(q.bankId));
   const picks=selectQuestions({items,roundInfo:rounds[1],round:"r2",count:8,history:[sample],
     resume:{skills:[sample.topic.split("·")[0]]}});
   assert.ok(picks.every(p=>caseFamily(p.bankId)!==caseFamily(sample.bankId)));
 }
});
test("工作表中文、特殊字符与文本编号回读，重复题跳过，格式错误给出行号",async()=>{
 const r=["一面","核心原理","A&B","3","怎样表示 a < b 且 a > 0？","跨行\n说明","比较、数值","00123","","四","三","二","一"];
 const kb={rounds:[{id:"r1",name:"一面",dimensions:[{name:"核心原理"}],topics:[]}]};
 const rows=await readSheet((await sheet([r,r])).toString("base64"));
 assert.deepEqual(rows[0].values,r);
 const batch=prepareImport(kb,rows);
 assert.equal(batch.count,1);
 assert.deepEqual(batch.skipped,[3]);
 rows[1].values[3]="0";
 assert.throws(()=>prepareImport(kb,rows),/第 3 行/);
 assert.throws(()=>prepareImport({...kb,stale:true},rows),/重建/);
});
