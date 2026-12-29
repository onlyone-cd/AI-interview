import test from "node:test";
import assert from "node:assert/strict";
import {memoryRows,restoreIndex,indexAnswer,retrieve,recall,recallRequest,historicalCheck} from "../interview-memory.mjs";
import {conversationMemory} from "../conversation.mjs";

const answer=(id,answer)=>({id,answer,question:{question:"请介绍之前的经历"}});
test("按需召回超出近期摘要的原话，中文数字与高并发关联，不推断峰值",async()=>{
  const history=[answer(1,"我们每天大概有五十万笔交易。"),...Array.from({length:45},(_,i)=>answer(i+2,"我做过财务核算。"))];
  const source=retrieve(history,"系统高并发如何处理？")[0];
  assert.equal(source.answerId,1);
  assert.equal(source.facts[0].value,500000);
  assert.equal(source.quote,history[0].answer);
  assert.match(conversationMemory({answers:history,currentQuestion:{question:"高并发"}}),/五十万笔交易/);
  assert.ok(recallRequest("我刚才说的交易量是多少？"));
  assert.equal((await recall(history,"交易量是多少？")).answerId,1);
  assert.equal(await recall(history,"会用哪种编程语言？"),null);
  assert.equal(historicalCheck(history,"峰值QPS是3000"),undefined);
});
test("更正后保留原话，撤回的数值不用于再次提问",async()=>{
  const a=[answer(1,"团队8人。每天处理50万笔订单。"),answer(2,"刚才说错了，应该是三十万笔。")];
  const rows=memoryRows(a);
  assert.equal(rows[1].facts[0].replacedBy,2);
  assert.equal(rows[2].facts[0].value,300000);
  assert.equal(rows[2].facts[0].corrects,1);
  assert.equal(rows[0].facts[0].replacedBy,undefined);
  assert.doesNotMatch(conversationMemory({answers:a,currentQuestion:{question:"高并发"}}),/50万/);
  assert.deepEqual(retrieve(a,"高并发").map(x=>x.answerId),[2]);
  assert.equal(historicalCheck(a,"日订单量30万笔"),undefined);
  assert.equal(historicalCheck(a,"日订单量60万笔").sourceId,2);
  assert.equal(historicalCheck(a,"如果日订单量60万笔"),undefined);
  assert.equal(historicalCheck(a,"另一个项目日订单量60万笔"),undefined);
  assert.equal((await recall(a,"订单量是多少？")).answerId,2);
});
test("本场限定与模型选择边界，未使用模型生成的引文",async()=>{
  const a=[answer(3,"我做过医药物流。"),answer(4,"[已跳过]")];
  const b=[answer(5,"北方仓库的库存由我管理。")];
  assert.equal((await recall(a,"之前在哪个行业？",async(_,json)=>{
    assert.doesNotMatch(json,/北方仓库|已跳过/);
    return {index:0,quote:"错误的内容"};
  })).quote,a[0].answer);
  assert.equal(await recall(b,"之前在哪个行业？",async()=>({index:100})),null);
  assert.equal(await recall(a,"之前在哪个行业？",async()=>({index:-1})),null);
  assert.equal((await recall(b,"谁负责库存管理？",async()=>{throw Error()})).answerId,5);
});
test("兼容历史记录与异常索引，定位原文，不将假设当成项目数据",()=>{
  const raw="我负责库存，使用 Redis。\n假设团队有五人。";
  assert.deepEqual(restoreIndex(null,raw),indexAnswer(raw));
  assert.deepEqual(restoreIndex("{",raw),indexAnswer(raw));
  const rows=memoryRows([answer(1,raw)]);
  for(const r of rows)assert.equal(raw.slice(r.offset,r.offset+r.quote.length),r.quote);
  assert.equal(rows[1].facts.length,0);
  assert.equal(retrieve([answer(1,raw)],"Redis")[0].quote,"我负责库存，使用 Redis。");
});

test("职责范围只触发核对，不把假设或不同项目视作冲突",()=>{
  const history=[answer(1,"我独立完成了整个订单系统。")];
  assert.equal(historicalCheck(history,"我只负责了其中一个接口。").sourceId,1);
  assert.equal(historicalCheck(history,"另外一个项目我只负责一个接口。"),undefined);
  assert.equal(historicalCheck(history,"如果我只负责一个接口。"),undefined);
  assert.equal(historicalCheck(history,"我刚才说错了，我只负责一个接口。"),undefined);
});
test("同一段出现多项数字时按单位更正，团队人数仍可核对",()=>{
  const history=[answer(1,"团队8人，每天处理50万笔订单。"),answer(2,"更正一下，应该是30万笔。")];
  const rows=memoryRows(history);
  assert.equal(retrieve(history,"团队人数")[0].quote,"团队8人");
  assert.equal(rows[0].facts.find(f=>f.label==="团队人数").replacedBy,undefined);
  assert.equal(rows[1].facts[0].value,300000);
});
