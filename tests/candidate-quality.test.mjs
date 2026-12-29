import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {resumeEvidence} from "../roles.mjs";
import {introOpener} from "../kb.mjs";
import {backgroundIntro,requirements} from "../job-fit.mjs";
import {correctTerms,employerTerms} from "../speech.mjs";
import {evaluate} from "../semantic-score.mjs";

test("简历换行与序号不进入题面，无相关证据时保留原题",()=>{
 const target={topic:"等保差距分析",question:"请结合参与过的等保测评说明如何做差距分析？",keywords:["等保","网络","实施"]};
 const text="2. 负责设备维护和实施，确保网\n络正常运行。";
 const find=(t,q)=>resumeEvidence({highlights:["2. 负责设备维护和实施，确保网"]},null,"运维",t,q);
 assert.equal(find(text,target),"");
 assert.equal(find(text),"负责设备维护和实施，确保网络正常运行");
 assert.equal(find(text+"\n3. 参与等保测评。",target),"参与等保测评");
});
test("专业要求不会变成经历缺口，资深候选人不套用新人开场",()=>{
 const jd={mustHave:["信息安全、计算机、网络工程等相关专业","熟悉日志审计"]};
 const intro={question:introOpener("r1","运维助理-高级","5年经验")};
 assert.match(intro.question,/您最近负责的工作/);
 assert.ok(requirements(jd).filter(x=>x.label==="网络工程").every(x=>x.credential));
 assert.equal(backgroundIntro(intro,jd,"做过运维","运维",5),intro);
 assert.equal(backgroundIntro(intro,jd,"负责日志审计","运维"),intro);
});
test("同音公司名只在任职语境且本场简历唯一匹配时更正",()=>{
 const names=employerTerms("长沙恒杰信息技术有限公司\n长沙老斑鸠寄卖有限公司");
 const sample="在横节期间，我在恒捷主要负责网络安全，后来在长沙老班鸠做桌面运维。";
 const r=correctTerms(sample,[],names);
 assert.equal(r.text,"在恒杰期间，我在恒杰主要负责网络安全，后来在长沙老斑鸠做桌面运维。");
 assert.equal(r.corrections.length,3);
 assert.equal(correctTerms(sample).text,sample);
 assert.equal(correctTerms("在横节期间",[],[...names,"恒捷"]).text,"在横节期间");
 assert.equal(correctTerms("横节是一个词",[],names).text,"横节是一个词");
});
test("开场只校正与登记姓名同姓且声调一致的自报姓名",()=>{
 const intro="您好，我叫许之行，有三年经验。";
 const name="许知行（虚构测试）";
 const result=correctTerms(intro,[],[],name);
 assert.equal(result.text,"您好，我叫许知行，有三年经验。");
 assert.deepEqual(result.corrections,[{from:"许之行",to:"许知行"}]);
 assert.equal(correctTerms(intro).text,intro);
 for(const sample of ["我叫许志行。","我叫徐知行。","我叫许之行的同事来处理。","他介绍说我叫许之行。","我的同事叫许之行。"])
   assert.equal(correctTerms(sample,[],[],name).text,sample);
});
test("泛讲经历的点评不修改原话和分数",async()=>{
 const answer="我结合自己经历回答，先看目标，再按流程处理。";
 const result=await evaluate({items:[{question:{question:"如何核对权限？"},answer}],model:async()=>({
   scores:{correctness:0},evidenceIds:[1],comment:"回答是自我介绍，未说明核对方法。",confidence:"high",concern:"none"})});
 assert.equal(result.level,0);
 assert.doesNotMatch(result.comment,/自我介绍/);
 assert.equal(result.evidence[0],answer);
});
test("正常离开上报监考，报告结束后 pagehide 不再发送",()=>{
 const src=readFileSync(new URL("../public/candidate.js",import.meta.url),"utf8");
 const events={},calls=[];
 const ctx={window:{addEventListener:(k,fn)=>events[k]=fn},document:{body:{dataset:{}},addEventListener(){}},
  el:{watermark:{classList:{add(){}}}},state:{current:{id:"demo"},token:"fixture"},clearInterval,
  fetch:async url=>calls.push(url)};
 runInNewContext(src.slice(src.indexOf("  const proctor ="),src.indexOf("  function renderQuestion"))+"\nproctor.active=true",ctx);
 events.pagehide();assert.equal(calls.length,1);
 ctx.stopProctoring(true);events.pagehide();
 assert.equal(calls.length,1);
});
