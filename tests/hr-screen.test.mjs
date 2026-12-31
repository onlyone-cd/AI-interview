import test from "node:test";
import assert from "node:assert/strict";
import {hrDimensions,assessScreening,screenDecision,hrClose,screeningBank,criteriaFor} from "../hr-screen.mjs";
import {stageCases} from "../stage-cases.mjs";
import {computeRoundTotal} from "../kb.mjs";

test("只认本人作答原文，未问、复述、资历和硬性要求分别核实",async()=>{
 const jdProfile={mustHave:["能独立授课","有3年以上主讲经验","本科及以上学历","能接受周末排课","善于课堂组织","年龄30岁","有教师证优先"]};
 assert.equal(criteriaFor(jdProfile).length,5);
 assert.deepEqual(hrClose(jdProfile).map(x=>x.topic),["年限核实","资质核实","工作条件核实"]);
 const session={jdProfile,resume:"负责低年级授课，三年主讲经验。",answers:[
  {id:8,question:{question:"具体做过什么？"},answer:"我只做过助教，没有独立授课。"},
  {id:11,question:{kind:"logistics",verification:true},answer:"做了三年助教，本科毕业。"},
  {id:12,question:{kind:"logistics"},answer:"薪资可以接受。"}]};
 const checks=await assessScreening(session,async(_,input)=>{
  assert.ok(!input.includes("薪资可以接受"));
  return {items:[
   {id:1,turn:8,quote:"没有独立授课",status:"说法不一致",reason:"需要核对职责"},
   {id:2,turn:11,quote:"做了三年助教",status:"明确差距",reason:"助教并非主讲"},
   {id:3,turn:11,quote:"本科毕业",status:"支持",reason:"自述"},
   {id:4,turn:11,quote:"周末能来",status:"支持",reason:"虚构原话"},
   {id:5,turn:12,quote:"可以接受",status:"支持",reason:"非本题回答"}]};
 });
 assert.deepEqual(checks.map(x=>x.status),["说法不一致","明确差距","本人自述，待验材料","待核实","待核实"]);
 const report={total:95,verdict:{code:"pass"}};
 screenDecision(report,checks);
 assert.equal(report.verdict.code,"review");assert.equal(report.total,95);
 const negation=await assessScreening(session,async()=>({items:[{id:1,status:"支持",turn:8,quote:"独立授课",reason:"缺失了否定词"}]}));
 assert.equal(negation[0].status,"待核实");
 const offline=await assessScreening(session,async()=>{throw Error("timeout")});
 assert.ok(offline.every(r=>r.status==="待核实"));
});
test("核心要求占四成，其他项高分不能抵消",()=>{
 const dimensions=hrDimensions(6);
 assert.equal(computeRoundTotal(dimensions.map(d=>({...d,score:d.name==="核心岗位要求"?0:100})),"r1",{dimensions}),60);
});
test("岗位和轮次适配，不把事务性工作当成数据库经验",()=>{
 const hr=screeningBank({mustHave:["能同时推进多项事务性工作","招聘及员工关系"]},"人力资源",6);
 assert.doesNotMatch(JSON.stringify(hr),/后端业务|数据库/);
 for(const key of ["rag","java","backend","sre","教育","人力资源"]){
  const seen=new Set();
  for(const id of ["r2","r3",...(["教育","人力资源"].includes(key)?[]:["third"])]){
   const round={id,track:"job",specialty:["教育","人力资源"].includes(key)?undefined:key};
   const rows=stageCases(round,{mustHave:["订单","办公网络","考勤","数学启蒙"]},key);
   assert.equal(new Set(rows.map(r=>r[0])).size,4);
   for(const [,topic,q,a,b] of rows){
    assert.ok(!seen.has(topic));seen.add(topic);assert.ok(q.length>12&&a.length>6&&b.length>6);
   }
  }
 }
});
