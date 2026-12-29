import test from "node:test";
import assert from "node:assert/strict";
import {preset,pointRule,settle,fromText} from "../point-score.mjs";
import {library} from "../tech-bank.mjs";
import {evaluate} from "../semantic-score.mjs";
import {sheet,jobRows,readSheet,prepareImport} from "../question-sheet.mjs";
const rule=preset("java-d7c6b4cc545b27b0");
const first="只保证可见性，不能保证原子性。",extra="两个线程读取五，各加一写回六，少了一次更新。";
const turns=[{question:"为何少计？",answer:first},{question:"能举例吗？",answer:extra}];
function vote(){
 return {fatal:false,confidence:"high",concern:"none",items:rule.points.map((p,i)=>({id:i+1,status:"full",reason:"有依据",turn:i<2?1:2,quote:i<2?first:extra,copied:false}))};
}
test("1662 道内置规则权重均为100，重复、越界及不足拒绝",()=>{
 const all=library.filter(g=>["java","backend","rag","common"].includes(g.key)).flatMap(g=>g.questions);
 assert.equal(all.length,1662);
 for(const q of all)assert.ok(preset(q.bankId));
 for(const t of ["50|唯一要求","60|同一项\n40|同一项","-1|错误\n101|溢出"])assert.throws(()=>fromText(t));
});
test("模型提交分数无效，独立补答满分，照搬提示只保留首答",async()=>{
 const raw=vote();raw.points=1;
 const grade=await evaluate({items:turns.map((t,i)=>({question:{question:t.question,pointRule:rule},answer:t.answer,followUpType:i?"deepen":null})),model:async()=>raw});
 assert.equal(grade.points,100);assert.equal(grade.pointBreakdown.first,45);assert.equal(grade.pointBreakdown.supplement,55);
 const copy=settle(rule,[turns[0],{question:extra,answer:extra}],raw);
 assert.equal(copy.points,45);assert.equal(copy.pointBreakdown.copiedWeight,55);
 raw.items[3].status="partial";assert.equal(settle(rule,turns,raw).points,85);
 raw.items[3].status="wrong";raw.fatal=true;assert.equal(settle(rule,turns,raw).points,39);
 raw.items[0].quote="虚构证据";assert.equal(settle(rule,turns,raw),null);
});
test("缺项、重复编号和转写风险不会自动结算",()=>{
 for(const change of [v=>v.items.pop(),v=>v.items[0].id=2,v=>v.concern="asr",v=>v.items[0].turn=3]){
  const v=vote();change(v);assert.equal(settle(rule,turns,v),null);
 }
});
test("Excel评分点往返保留权重、等效表达及关键错误",async()=>{
 const r={name:"一面",id:"r1",dimensions:[{name:"核心原理"}]};
 const probe={question:"并发递增为什么少计？",pointRule:rule,keywords:["自增"],rubric:{1:"一",2:"二",3:"三",4:"四"}};
 const rows=jobRows({rounds:[{...r,topics:[{topic:"并发",dimension:"核心原理",weight:4,probes:[probe]}]}]});
 const data=await readSheet((await sheet(rows)).toString("base64"));
 assert.deepEqual(prepareImport({rounds:[{...r,topics:[]}]},data).list[0].probes[0].pointRule,rule);
});
