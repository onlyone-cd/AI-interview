// 本机隔离验收。默认只生成题单，--live 才使用项目配置的模型，转写固定用于控制输入差异。
import {spawn} from "node:child_process";
import {randomUUID} from "node:crypto";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {once} from "node:events";
import {createServer} from "node:http";
import assert from "node:assert/strict";
import {loadProjectEnv} from "../env.mjs";
const live=process.argv.includes("--live");
const roles=[
 ["Java开发","要求多线程并发、事务回滚、集合选择。负责后端核心业务功能的研发。","负责订单服务开发，使用 Java 处理扣款、库存和失败回滚，维护并发任务。"],
 ["AI开发工程师","掌握RAG、向量检索和知识入库。负责企业知识库应用开发。","负责 Java 后端订单开发，维护库存和订单接口，熟悉数据库事务。"],
 ["软件销售","负责客户开发、续约和回款。需要3年销售工作经验。","负责财务应收账款管理、客户账期跟踪和对账，曾主动联系客户。"],
 ["电商运营","负责广告投放、用户留存和复购率。跟踪运营指标。","负责电商平台用户运营，分析渠道数据，负责活动投放和老客维护。"],
 ["财务会计","负责对账、费用核算、编制报表。负责月末结账和账务复核。","负责企业日常财务管理和月末结账，核实应收款项及报表数据。"]
];
const env={SystemRoot:process.env.SystemRoot,PORT:"0",ADMIN_USERNAME:"tester",ADMIN_PASSWORD:randomUUID()};
if(live){
 loadProjectEnv();
 for(const k of ["OPENAI_API_KEY","DEEPSEEK_API_KEY","LLM_PROVIDER","LLM_BASE_URL","DEEPSEEK_BASE_URL","OPENAI_MODEL","DEEPSEEK_MODEL"])
  if(process.env[k])env[k]=process.env[k];
 assert.ok(env.DEEPSEEK_API_KEY||env.OPENAI_API_KEY);
}
let transcript="";
const asr=createServer(async(req,res)=>{for await(const chunk of req){}res.end(JSON.stringify({text:transcript}))});
asr.listen(0,"127.0.0.1");await once(asr,"listening");
Object.assign(env,{SPEECH_ASR_PROVIDER:"http",SPEECH_ASR_URL:"http://127.0.0.1:"+asr.address().port,SPEECH_ASR_KEY:"test"});
const cwd=await mkdtemp(join(tmpdir(),"interview-fixture-"));
const server=spawn(process.execPath,[join(import.meta.dirname,"..","server.mjs")],{cwd,windowsHide:true,stdio:["ignore","pipe","inherit"],env});
const scripts=[
 ["我负责订单接口的幂等和事务一致性。","我写了下单入口，给每次请求分配唯一编号，用数据库唯一约束防止两次扣款，并发压测后比对扣款流水和订单数。","睡眠被打断时，这个方法会抛中断异常，同时把线程的中断标记清掉，所以抓住异常后看到的是假。如果还要让上层知道，可以重新设置中断标记。","两个人都看到纸上是五，各算了一次加一，结果都写回了六，所以后写的盖掉了前面那次，少算了一次。","同类直接调用可能绕开代理。我会在外层没有事务时调用，写第一条记录后主动抛运行时异常，再用另一个连接看记录是否回滚，对照通过代理调用的结果。"],
 ["我从 Java 转岗，自学了知识库问答，自己搭过检索服务，没有商业项目经验。","我以前排查订单故障会分阶段记录输入输出。做个人知识库时，我也把检索到的段落和最终回答分开检查，不过还要人工标注哪些证据是正确的，不能只看接口成功。","可能把标题和正文切开，也可能把一句话切断。搜到半句话就缺了前提。我会按章节和完整句子切，长段落保留一点重叠。","给每份说明书标记版本和生效日期，新版全文和索引校验好再一起切换，按用户产品版本过滤，回答里附上版本号和原文链接，再抽查过期文档是否还会被引用。","型号只差一个字符，含义可能完全不同，但向量看起来很像。我会先精确匹配型号，再用语义搜索找相关段落，合并后重新排序。"],
 ["我从财务转岗到软件销售，之前做过客户回访。","以前做对账我会先找确认人和付款人，这个方法能帮我找到采购决策人，但财务联系人不一定有购买权，我还会核实实际使用者的需求。","先确认客户行业、规模和遇到的问题，问清当前处理成本和预算、谁能决策、什么时候需要上线，再看我们的产品是否合适。","把本月到期合同列出来，签回的数量除以到期数量，剔除重复和延期未确认的订单。比如十份到期，八份签回就是八成，再对照上月和目标看金额有没有下降。","销售按客户承诺算，财务按到账算。我会把合同、银行流水和发票逐笔核实，约定按实际到账确认，未到账的列清单，明确责任人和复查日期并书面确认。"],
 ["我负责投放和老客复购分析，主要维护渠道效果看板。","我搭建渠道效果看板，统一支付口径，按用户去重后对照原始订单抽样核查，发现一个渠道重复回传，修复后重新核算投放成本。","先明确这次要拉新还是促复购，再看目标群体、转化事件、预算、周期和可接受的获客成本，同时检查归因埋点能否回传。","按同一天首次注册的用户分组，七天后还回来的人数除以当天注册人数。只比较已满七天的同渠道用户，比如一百人回来三十人就是三成，再和活动前对照。","我会拿一位连续两天下单但第二单退款的用户做例子，和业务、数据同事对齐观察窗口、付款和退款口径，写出分子分母并各算一次，确认一致再上线。"],
 ["我负责应收款项核对和费用月结。","我按发票号和流水核对明细，把银行已收但账上未记的款单独列出，找业务核实后提交凭证复核，再检查应收余额是否一致。","先核对主体、账户、币种、期间和期初余额，再确认双方流水是否完整，按编号逐笔匹配，差异要区分时间差和漏记。","我会抽查凭证和合同期间、金额、归属部门，再核对明细和总账。比如年度服务费不能全算在首月，我会重算每月分摊并核实累计数。","我会请双方拿同一笔跨月收入举例，明确报表主体、截止日期和确认规则，形成字段口径表，再用同一批明细试算，核对一致后请双方确认。"]
];
const lists=["多线程、并发、原子性、事务回滚、Java、锁。","向量检索、RAG、文本切分、重排、知识入库、大模型。","客户开发、需求、回款、续约、客户关系。","转化、复购、投放、用户留存、数据指标。","凭证、审计、核算、账务、报表、复核。"];
function answer(i,n,weak){assert.ok(scripts[i][n]);return n===0?scripts[i][0]:weak?lists[i]:scripts[i][n];}
const role=process.argv.find(x=>x.startsWith("--role="))?.slice(7);
// 单独验证经历追问。其他主问题跳过，不用于比较总分。
const probeOnly=process.argv.includes("--probe-only");
const withProbe=probeOnly||process.argv.includes("--with-probe");
const detailed=process.argv.includes("--detailed");
const teamwork=["我们团队实现了订单接口的幂等。","我们小组做过知识库问答练习。","我们团队曾经做过客户账期管理。","我们小组搭建了渠道效果看板。","我们团队做了月度对账。"];
const proof=["我模拟了一百个同编号请求同时扣款，核对流水发现只有一笔成功。不同编号则要另查是否同一业务单。","我自己标了二十个问题的出处，逐条比对，发现三条漏检，改成按章节切分后重测漏了一条，还要换新问题验证。","我按应收明细逐笔打电话确认，做了联系人表。十家里三家的采购审批人和付款人不同，所以转销售后还要联系业务使用者确认购买需求。","我用支付成功的订单数除以同渠道访问人数，每天从订单表按渠道取数。原先一百单算成一百二十，修复后回查明细正好一百。","我每月末和出纳核对流水，发现一笔五千元已到账未登记，补记凭证后重新计算，应收差额归零。"];
const records=[];
const savePath=process.argv.includes("--save")?"recruitment-"+randomUUID()+".json":null;
if(savePath)console.log(savePath);
try{
 let url,cookie,token;
 for await(const chunk of server.stdout){url=String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];if(url)break;}
 async function api(route,data){
  const headers={"Content-Type":"application/json"};
  if(route.startsWith("candidate/")){if(token)headers.Authorization="Bearer "+token}else if(cookie)headers.Cookie=cookie;
  const r=await fetch(url+"/api/"+route,{method:data?"POST":"GET",body:JSON.stringify(data),headers});
  if(r.headers.has("set-cookie"))cookie=r.headers.get("set-cookie").split(";")[0];
  if(!r.ok)throw Error(route+" "+r.status);return r.json();
 }
 assert.ok(!role||roles.some(([title])=>title===role),"未找到指定岗位");
 await api("auth/login",{username:"tester",password:env.ADMIN_PASSWORD});
 for(const [i,[title,jdText,resume]] of roles.entries()){
  if(role&&role!==title)continue;
  const roundPlan=[{track:i<2?"tech":"job",count:4,level:1,minutes:15,followUps:withProbe?1:0}];
  const job=await api("jobs",{title,jdText,roundPlan,llmConsent:false});
  await api("jobs/"+job.id+"/kb",{llmConsent:false});
  for(const weak of live&&!process.argv.includes("--strong-only")?[false,true]:[false]){
   const person={name:"模拟候选人"+i+(weak?"乙":"甲"),phone:"100000000"+i+Number(weak)};
   const c=await api("candidates",{...person,resume,jobId:job.id,llmConsent:false});
   const plan=await api("interviews",{candidateId:c.id,llmConsent:live,round:"r1"});
   if(!live){console.log(title,plan.preview.map(t=>t.topic+" "+t.question));continue}
   const {invite}=await api("candidates/"+c.id+"/invite",{});
   token=(await api("candidate/register",{...person,password:randomUUID(),invite})).token;
   const interviewId=plan.interviewId,path="candidate/interviews/"+interviewId;
   let q=await api(path+"/start",{consent:true});
   const turns=[];
   for(let step=0;!q.completed&&step<10;step++){
    const n=q.questionNumber-1;
    const turnId=q.turnId;
    if(withProbe&&n>1&&(probeOnly||q.isFollowUp)){
     q=await api(path+"/turn",{action:"skip",turnId});continue;
    }
    if(withProbe&&step===2)assert.ok(q.isFollowUp);
    transcript=withProbe&&n===1?(weak?lists[i]:q.isFollowUp?scripts[i][1]+proof[i]:teamwork[i]):i===0&&n===3&&q.question.question.includes("集合选择")&&!weak
      ?"做订单列表时，我按位置读取订单，偶尔在末尾追加，所以用 ArrayList。按下标访问快，追加平均开销小。如果要按订单编号查，就用 Map 建索引。"
      :answer(i,n,weak);
    if(detailed&&!withProbe&&!weak&&n===1)transcript+=proof[i];
    const wav=Buffer.alloc(32044);
    wav.write("RIFF");wav.writeUInt32LE(32036,4);wav.write("WAVE",8);wav.writeUInt32LE(16000,24);wav.writeUInt32LE(32000,40);wav[44]=step+1;
    const audio=wav.toString("base64");
    const s=await api("candidate/speech/asr",{audio,interviewId,turnId,mime:"audio/wav"});
    assert.ok(s.part,JSON.stringify({title,n,text:s.text,intent:s.intent}));
    turns.push({question:q.question.question,answer:s.text});
    const input={turnId,audio,parts:[s.part]};
    q=await api(path+"/turn",input);
    assert.deepEqual(await api(path+"/turn",input),q);
    if(!q.completed)assert.deepEqual((await api(path+"/start",{consent:true})).question,q.question);
   }
   assert.ok(q.completed);
   if(withProbe)assert.equal(turns.length,probeOnly?3:6);
   const detail=await api("interviews/"+interviewId);
   assert.equal(detail.audio.count,turns.length);
   assert.equal(detail.report.questions.length,4);
   assert.equal(detail.report.total,q.report.total);
   assert.equal(detail.report.questions.some(t=>t.score===null),detail.report.total===null);
   const checks=detail.answers.map(a=>a.judge?.checks??null);
   const record={title,weak,detailed,probeOnly,withProbe,turns,checks,coverage:detail.coverage,report:detail.report};
   records.push(record);
   if(savePath)await writeFile(savePath,JSON.stringify(records,null,2));
   console.log(title,weak?"术语":"实答",detail.report.total,detail.report.questions.map(t=>t.score),detail.coverage.percent);
  }
 }
}finally{
 asr.closeAllConnections();asr.close();
 if(server.exitCode===null){const ended=once(server,"exit");server.kill();await ended}
 await rm(cwd,{recursive:true,force:true,maxRetries:3});
}

