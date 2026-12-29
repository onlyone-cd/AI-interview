import test from "node:test";
import assert from "node:assert/strict";
import {library,caseFamily} from "../tech-bank.mjs";
import {jobRounds,roleBank} from "../roles.mjs";
import {ROUNDS,selectQuestions} from "../kb.mjs";
import {preset} from "../point-score.mjs";

const roundPlan=[1,2,3,2].map(level=>({track:"tech",level,count:4,minutes:20,followUps:1}));
for(const [title,key,total] of [["软件开发工程师","backend",450],["Java开发工程师","java",600],["AI开发工程师","rag",600]]){
 test(title+"题量、评分点及十组四轮抽题",()=>{
   const qs=library.find(g=>g.key===key).questions;
   assert.equal(qs.length,total);
   assert.equal(new Set(qs.map(q=>q.question)).size,total);
   const index=new Map(qs.map(q=>[q.bankId,q]));
   for(const q of qs){
     assert.equal(preset(q.bankId).points.reduce((s,p)=>s+p.weight,0),100);
     assert.ok(q.oral.question.length<=100);
   }
   const jd={roundPlan};
   const rounds=jobRounds(jd,title,ROUNDS);
   const {items}=roleBank(jd,title,rounds);
   const signatures=new Set();
   for(let i=0;i<10;i++){
     const history=[],seen=new Set();
     for(const roundInfo of rounds){
       const picks=selectQuestions({items,roundInfo,round:roundInfo.id,count:4,history,seed:title+i});
       assert.equal(picks.length,4);
       assert.equal(new Set(picks.map(p=>p.dimension)).size,4);
       assert.ok(picks.some(p=>index.get(p.bankId)?.stage===roundInfo.id),roundInfo.name);
       for(const p of picks){
         const family=caseFamily(p.bankId);
         if(!family)continue;
         assert.ok(!seen.has(family),family);
         seen.add(family);
       }
       history.push(...picks);
     }
     signatures.add(history.map(p=>p.bankId).join(","));
   }
   assert.equal(signatures.size,10);
 });
}
