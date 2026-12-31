import {caseFamily} from "../tech-bank.mjs";
import {sheet,readSheet} from "../question-sheet.mjs";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

test("隔离面试服务", { timeout: 100000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), "interview-regression-"));
  const password = randomUUID();
  let server, base, cookie, token, db;
  async function stop() {
    if (server && server.exitCode === null && !server.signalCode) {
      const closed = once(server, "exit");
      server.kill();
      await closed;
    }
  }
  t.after(async () => {
    await stop();
    db?.close();
    await rm(cwd, { recursive: true, force: true, maxRetries: 3 });
  });
  async function start(model = {}) {
    await stop();
    server = spawn(process.execPath, [join(import.meta.dirname,"..","server.mjs")], {
      cwd, windowsHide: true, stdio: ["ignore","pipe","inherit"],
      env: { SystemRoot: process.env.SystemRoot || "", PORT: "0", SPEECH_ASR_PROVIDER:"mock", SPEECH_MOCK_TEXT:"负责 Java 服务订单链路，监控数据库，压测和优化缓存，负责指标和降级方案。", ADMIN_USERNAME: "tester", ADMIN_PASSWORD: password, ...model }
    });
    for await (const chunk of server.stdout) {
      const url = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);
      if (url) { base = url[0]; return; }
    }
    assert.fail("服务未启动");
  }
  async function api(path, body, status, method = body ? "POST" : "GET", bearer = token) {
    const headers = { "Content-Type": "application/json" };
    if (path.startsWith("/candidate/")) {
      if (bearer) headers.Authorization = "Bearer " + bearer;
    } else if (cookie) headers.Cookie = cookie;
    const response = await fetch(base + "/api" + path, { method, headers, body: JSON.stringify(body) });
    if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
    const text = await response.text();
    assert.equal(response.status, status || 200, path + " " + text.slice(0,150));
    return response.status === 500 ? null : JSON.parse(text);
  }
  await start();
  db = new DatabaseSync(join(cwd,"data","interviews.db"));
  db.exec("PRAGMA busy_timeout=1500");
  await api("/kb/templates",undefined,401);
  await api("/kb/sheet/xx",undefined,401);
  await api("/kb/library",undefined,401);
  await api("/admin/settings/balance",undefined,401);
  await api("/auth/login", { username: "tester", password });
  assert.deepEqual(await api("/admin/settings/balance"),{state:"unconfigured"});
  assert.equal((await api("/kb/library")).flatMap(g=>g.questions).length,2490);
  const resume = "负责 Java 服务订单链路，监控数据库，压测和优化缓存，负责指标和降级方案。";
  const job = await api("/jobs", { title:"Java", jdText: resume }, 201);
  const kb = "/jobs/" + job.id + "/kb";
  const savedBank=await api(kb);
  assert.equal(savedBank.method,"automatic");
  assert.ok(savedBank.rounds.every(r=>r.topics.some(t=>t.probes[0].bankId?.startsWith("java-"))));
  await t.test("旧库升级保留历史答案并允许历史记录没有版本号", async () => {
    await stop();
    db.exec(`
      DROP INDEX idx_answer_turn;
      DROP INDEX idx_pending;
      ALTER TABLE interviews DROP COLUMN progress_json;
      ALTER TABLE interviews DROP COLUMN turn_version;
      ALTER TABLE answers DROP COLUMN turn_version;
      ALTER TABLE answers DROP COLUMN refine_state;
      ALTER TABLE answers DROP COLUMN refine_attempts;
      ALTER TABLE answers DROP COLUMN refine_error;
      ALTER TABLE answers DROP COLUMN question_json;
      INSERT INTO answers (interview_id,question_id,question_text,category,answer,is_follow_up,created_at)
      VALUES ('legacy','q','sample','sample','main',0,'2026-01-01'),('legacy','q','sample','sample','follow',1,'2026-01-01');
    `);
    await start();
    assert.equal(db.prepare("SELECT COUNT(*) n FROM answers WHERE interview_id='legacy' AND turn_version IS NULL").get().n,2);
    db.exec("DELETE FROM answers WHERE interview_id='legacy'");
  });
  await t.test("重建题库插入失败时保留旧题库", async () => {
    const ids = () => db.prepare("SELECT id FROM kb_items ORDER BY id").all();
    const before = ids();
    assert.ok(before.length > 2);
    db.exec("CREATE TRIGGER fail_third BEFORE INSERT ON kb_items WHEN (SELECT count(*) FROM kb_items)=2 BEGIN SELECT RAISE(ABORT,'test'); END");
    await api(kb, {}, 500);
    await api(kb, {llmConsent:false}, 500);
    db.exec("DROP TRIGGER fail_third");
    assert.deepEqual(ids(), before);
  });
  async function activate(c,person){
    const {invite}=await api("/candidates/"+c.id+"/invite",{});
    return api("/candidate/register",{...person,invite,password});
  }
  const person = {password, name: "测试", phone: "10000000000" };
  const candidate = await api("/candidates", { ...person, resume, jobId: job.id }, 201);
  token = (await activate(candidate,person)).token;
  const arrange = async round => (await api("/interviews", { candidateId:candidate.id, round, llmConsent:false },201)).interviewId;
  await t.test("岗位冲突和写入失败不能修改档案或留下未安排的候选人",async()=>{
    const before=db.prepare("SELECT * FROM candidates WHERE id=?").get(candidate.id);
    const count=()=>db.prepare("SELECT count(*) n FROM candidates").get().n;
    const size=count();
    await api("/interviews",{candidateId:candidate.id,jobId:"other-job",llmConsent:false},409);
    db.exec("CREATE TRIGGER fail_assignment BEFORE INSERT ON interviews BEGIN SELECT RAISE(ABORT,'assignment failed'); END");
    try{
      await api("/interviews",{candidateId:candidate.id,resume:"补充资料测试 Python 项目",candidateName:"新名字",llmConsent:false},500);
      await api("/interviews",{jobId:job.id,resume,candidateName:"测试临时人",llmConsent:false},500);
      assert.deepEqual(db.prepare("SELECT * FROM candidates WHERE id=?").get(candidate.id),before);
      assert.equal(count(),size);
    }finally{db.exec("DROP TRIGGER fail_assignment");}
  });
  async function spoken(id,turnId){
    const wav=Buffer.alloc(32044);
    wav.write("RIFF");wav.writeUInt32LE(wav.length-8,4);wav.write("WAVE",8);
    wav.writeUInt32LE(16000,24);wav.writeUInt32LE(wav.length-44,40);
    const audio=wav.toString("base64");
    const result=await api("/candidate/speech/asr",{audio,interviewId:id,turnId,mime:"audio/wav"});
    assert.ok(["answer","confirm"].includes(result.intent));
    return {audio,turnId,parts:[result.part]};
  }
  let audioPath;
  for (const round of ["r1","r2","r3"]) await t.test(round + " 并发、重试、重启和结算", async () => {
    const id = await arrange(round);
    if (round === "r1") {
      const wav=Buffer.alloc(32044);
      wav.write("RIFF");wav.writeUInt32LE(wav.length-8,4);wav.write("WAVEfmt ",8);
      wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(16000,24);
      wav.writeUInt32LE(32000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write("data",36);wav.writeUInt32LE(32000,40);
      const trial={audio:wav.toString("base64"),interviewId:id,consent:true};
      const check="/candidate/speech/check";
      await api(check,{...trial,consent:false},400);
      await api(check,{...trial,interviewId:randomUUID()},409);
      await api(check,{...trial,audio:"abc"},400);
      const before=db.prepare("SELECT * FROM interviews WHERE id=?").get(id);
      const transcript=await api(check,trial);
      assert.deepEqual(Object.keys(transcript),["text"]);
      assert.ok(transcript.text);
      assert.deepEqual(db.prepare("SELECT * FROM interviews WHERE id=?").get(id),before);
      assert.equal(db.prepare("SELECT count(*) n FROM answers WHERE interview_id=?").get(id).n,0);
      db.prepare("UPDATE interviews SET plan_json=json_set(plan_json,'$.plan[0].question','旧版开场') WHERE id=?").run(id);
    }
    const path = "/candidate/interviews/" + id;
    const enter = () => api(path + "/start", { consent:true });
    const turn = (input,status) => api(path + "/turn",input,status);
    let q = await enter();
    assert.equal(q.turnId,0);
    assert.equal(q.resumed,false);
    assert.ok(q.minutes > 0);
    const again = await enter();
    assert.equal(again.resumed,true);
    assert.deepEqual(again.question,q.question);
    if (round === "r1") {
      assert.equal(q.question.kind,"intro");
      assert.match(q.question.question,/一到两分钟/);
      assert.doesNotMatch(q.question.question,/追问|旧版/);
      await turn({ answer:resume, turnId:q.turnId },422);
      q = await turn(await spoken(id,q.turnId));
    } else assert.notEqual(q.question.kind,"intro");
    const main = q;
    assert.equal((await api("/candidate/interviews/"+id+"/progress")).reporting,false);
    await turn({answer:"未带题目版本"},409);
    await turn({turnId:q.turnId,answer:resume,audio:"invalid"},422);
    const input=await spoken(id,q.turnId);
    await turn({...input,parts:[{...input.parts[0],text:"手动修改"}]},422);
    const [a,b] = await Promise.all([turn(input), turn(input)]);
    assert.deepEqual(a,b);
    assert.equal(a.isFollowUp,true);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM answers WHERE interview_id=? AND turn_version=?").get(id,input.turnId).n,1);
    audioPath = db.prepare("SELECT audio_path FROM answers WHERE interview_id=? AND turn_version=?").get(id,input.turnId).audio_path;
    assert.ok(existsSync(audioPath));
    await turn({...input,answer:"旧窗口"},409);
    await turn({turnId:a.turnId,action:"clarify"});
    await turn({turnId:a.turnId,action:"clarify"});
    await start();
    q = await enter();
    assert.deepEqual(q.question,a.question);
    assert.equal(q.isFollowUp,true);
    assert.equal(q.turnId,a.turnId);
    assert.deepEqual(await turn(input),a);
    const clarified = await turn({action:"clarify",turnId:q.turnId});
    assert.equal(clarified.turnId,q.turnId);
    assert.equal(clarified.clarifyExhausted,true);
    let last;
    for (let i=0; i<12 && !q.completed; i++) {
      last = { action:"skip", turnId:q.turnId };
      q = await turn(last);
      if (!q.completed) assert.equal(q.isFollowUp,false);
    }
    assert.ok(q.completed);
    assert.equal((await api("/candidate/interviews/"+id+"/progress")).reporting,true);
    assert.ok(q.report.dimensions.some(d=>d.name===main.question.dimension && d.questionCount>0));
    assert.equal(q.report.dimensions.reduce((sum,d)=>sum+d.questionCount,0),main.totalQuestions-Number(round==="r1"));
    assert.deepEqual(await turn(last),q);
    assert.equal(q.report.total,null);
    const memoryReport=await api("/interviews/"+id);
    assert.ok(memoryReport.memory.length);
    for(const row of memoryReport.memory){
      const original=memoryReport.answers.find(a=>a.id===row.answerId);
      assert.ok(original.answer.includes(row.quote)&&original.audio);
      assert.ok(!("memory_json" in original));
    }
    assert.ok(db.prepare("SELECT memory_json FROM answers WHERE interview_id=? AND turn_version=?").get(id,input.turnId).memory_json);
    if(round==="r2"){
      const report=JSON.parse(db.prepare("SELECT report_json FROM interviews WHERE id=?").get(id).report_json);
      const answerId=report.questions.find(t=>t.score===null).answerId;
      const review="/interviews/"+id+"/review";
      const payload={answerId,level:0,reason:"未能说明服务的实现机制"};
      await api(review,{...payload,reason:"短"},400);
      const queue=()=>api("/interviews?review=1");
      assert.ok((await queue()).some(row=>row.id===id&&row.pendingCount===1));
      const result=await api(review,payload);
      assert.ok(!(await queue()).some(row=>row.id===id));
      assert.equal(result.remaining,0);assert.equal(result.total,0);
      const answer=db.prepare("SELECT * FROM answers WHERE id=?").get(answerId);
      const judge=JSON.parse(answer.judge_json);
      assert.equal(judge.judge,"human");assert.equal(judge.level,0);assert.equal(judge.previous.judge,"review");
      assert.equal(answer.refine_error,null);
      await api(review,payload,409);
    }
  });
  await t.test("统计与批量列表", async () => {
    assert.equal((await api("/jobs")).length,1);
    assert.equal((await api("/interviews?all=1")).length,3);
    assert.equal((await api("/candidates"))[0].rounds.filter(r=>r.done).length,3);
    db.exec("UPDATE interviews SET report_json=json_set(report_json,'$.total',72)");
    assert.deepEqual((await api("/overview")).byRound.map(row=>row.passRate),[0,0,100]);
  });
  await t.test("HR 初筛按经历衔接，薪资、到岗与反问单独记录",async()=>{
    const roundPlan=["hr","job","job"].map(track=>({track,count:5,level:1,minutes:20,followUps:0}));
    const j=await api("/jobs",{title:"教师",jdText:"独立完成一节课的完整授课，表达清晰有耐心，薪资：8K-12K/月。",profile:{mustHave:["能独立完成一节课的完整授课","表达清晰有耐心"]},roundPlan,llmConsent:false},201);
    const [view]=(await api("/jobs/"+j.id+"/kb")).rounds;
    assert.deepEqual(view.topics.map(t=>t.topic),["个人职责","独立授课","解决困难","团队协作","沟通分歧","求职动机"]);
    assert.match(view.opening,/自我介绍/);
    assert.match(view.closing[0].question,/8K-12K/);
    const who={name:"初筛测试",phone:"10000000987"};
    const c=await api("/candidates",{...who,resume,jobId:j.id,llmConsent:false},201);
    const plan=await api("/interviews",{candidateId:c.id,round:"r1",llmConsent:false},201);
    assert.deepEqual(plan.preview.map(p=>p.topic),["自我介绍","个人职责","独立授课","解决困难","团队协作","求职动机","薪资沟通","到岗时间","候选人提问"]);
    assert.match(plan.preview[6].question,/8K-12K/);
    token=(await activate(c,who)).token;
    const path="/candidate/interviews/"+plan.interviewId;
    let q=await api(path+"/start",{consent:true});
    for(let i=0;i<9;i++){
      if(i===1)assert.match(q.question.question,/刚才提到/);
      q=await api(path+"/turn",i===0||i===6?await spoken(plan.interviewId,q.turnId):{action:"skip",turnId:q.turnId});
    }
    assert.ok(q.completed);
    assert.equal(q.report.questions.length,5);
    assert.equal(q.report.logistics.length,3);
    assert.ok(q.report.screening.hold);
    assert.equal(q.report.verdict.code,"review");
    assert.deepEqual(q.report.dimensions.map(d=>d.weight),[.25,.4,.15,.1,.1]);
    await api("/interviews",{candidateId:c.id,round:"r2",llmConsent:false},409);
    await api("/interviews",{candidateId:c.id,round:"r2",llmConsent:false,overrideReason:"补充材料已由招聘负责人复核"},201);
    assert.match(q.report.logistics[0].answer,/订单/);
    await api("/candidates/"+c.id+"?force=1",undefined,200,"DELETE");
    token=(await api("/candidate/login",person)).token;
  });
  await t.test("相同销售岗位按不同简历出题，门店二面重启后仍按业务维度结算",async()=>{
    const assign = resume => api("/interviews",{role:"软件销售",resume,round:"r1",llmConsent:false},201);
    const a = await assign("负责大客户续约，续签率提升到百分之九十。");
    const b = await assign("主导新客户开发，完成年度销售指标。");
    assert.match(a.preview[1].question,/续约/);
    assert.match(b.preview[1].question,/新客户/);
    assert.deepEqual(a.preview.map(q=>q.dimension),b.preview.map(q=>q.dimension));
    const store = await api("/jobs",{title:"餐饮店长",jdText:"负责门店日常经营、员工排班、顾客投诉处理以及人员培训。",llmConsent:false},201);
    const bank = await api("/jobs/"+store.id+"/kb",{llmConsent:false});
    assert.equal(bank.family,"门店服务");
    const user={name:"测试店长",phone:"10000000001"};
    const c=await api("/candidates",{...user,resume:"负责门店排班和员工培训，处理高峰期顾客投诉。",jobId:store.id,llmConsent:false},201);
    const plan=await api("/interviews",{candidateId:c.id,round:"r2",llmConsent:false},201);
    assert.equal(plan.kbSource,"knowledge-base");
    assert.ok(plan.preview.every(q=>bank.rounds[1].topics.some(t=>t.probes.some(p=>p.question===q.question))));
    const path="/candidate/interviews/"+plan.interviewId;
    token=(await activate(c,user)).token;
    let q=await api(path+"/start",{consent:true});
    q=await api(path+"/turn",await spoken(plan.interviewId,q.turnId));
    const update=await api("/jobs/"+store.id,{title:"财务会计",jdText:"负责月末账务核对、核实费用凭证、编制报表并复核付款。",llmConsent:false},200,"PATCH");
    assert.equal(update.kbStale,false);
    const revised=await api("/interviews",{candidateId:c.id,round:"r2",llmConsent:false},201);
    assert.equal(revised.kbSource,"knowledge-base");
    assert.ok(revised.preview.some(p=>/台账|费用|账务|凭证|报表|付款/.test(p.question)));
    const rebuilt=await api("/jobs/"+store.id+"/kb",{llmConsent:false});
    assert.equal(rebuilt.stale,false);
    await start();
    q=await api(path+"/start",{consent:true});
    for(let i=0;i<10 && !q.completed;i++){
      assert.doesNotMatch(q.question.question,/并发|性能|链路|接口/);
      q=await api(path+"/turn",{action:"skip",turnId:q.turnId});
    }
    assert.equal(q.report.roundSubtitle,"业务场景与决策");
    assert.deepEqual(q.report.dimensions.map(d=>d.name),bank.rounds[1].dimensions.map(d=>d.name));
    assert.ok(q.report.dimensions.every(d=>d.questionCount>0));
    await api("/candidates/"+c.id+"?force=1",undefined,200,"DELETE");
    token=(await api("/candidate/login",person)).token;
  });
  await t.test("自定义两轮，技术进阶转管理专家，禁用轮次拦截，改为一轮后保留在途方案", async()=>{
    const roundPlan=[
      {track:"tech",level:2,minutes:22,count:4,followUps:0},
      {track:"executive",level:3,minutes:37,count:6,followUps:1}
    ];
    const payload={title:"技术总监",jdText:"负责软件技术架构、管理多个研发团队，规划年度经营目标及技术投入。",roundPlan,llmConsent:false};
    await api("/jobs",{...payload,roundPlan:[]},400);
    const j=await api("/jobs",payload,201);
    const path="/jobs/"+j.id;
    const bank=await api(path+"/kb",{llmConsent:false});
    assert.equal(bank.rounds.length,2);
    assert.match(bank.rounds[1].subtitle,/高阶管理.*专家/);
    const user={name:"总监测试",phone:"10000000002"};
    const c=await api("/candidates",{...user,resume,jobId:j.id,llmConsent:false},201);
    const args={candidateId:c.id,llmConsent:false};
    await api("/interviews",{...args,round:"r3"},400);
    const first=await api("/interviews",{...args,round:"r1"},201);
    const second=await api("/interviews",{...args,round:"r2"},201);
    assert.equal(first.preview.length,5);
    assert.equal(second.preview.length,6);
    assert.match(JSON.stringify(bank.rounds[0].topics),/重复点击/);
    assert.match(JSON.stringify(bank.rounds[1].topics),/董事会/);
    for(const [i,result] of [first,second].entries()){
      const saved=bank.rounds[i].topics.flatMap(t=>t.probes.map(p=>p.question));
      for(const q of result.preview.slice(i===0?1:0))assert.ok(saved.includes(q.question));
    }
    assert.doesNotMatch(JSON.stringify(second.preview),/线程池|并发|数据库/);
    await api(path,{roundPlan:[{...roundPlan[0],minutes:10,level:1}]},200,"PATCH");
    await api("/interviews",{...args,round:"r2"},400);
    assert.equal((await api("/candidates")).find(x=>x.id===c.id).rounds.length,1);
    token=(await activate(c,user)).token;
    const mine=await api("/candidate/me");
    assert.equal(mine.interviews.find(r=>r.id===second.interviewId).minutes,37);
    const live="/candidate/interviews/"+first.interviewId;
    let q=await api(live+"/start",{consent:true});
    assert.equal(q.minutes,22);
    for(let i=0;i<2;i++)q=await api(live+"/turn",await spoken(first.interviewId,q.turnId));
    assert.equal(q.isFollowUp,false);
    while(!q.completed)q=await api(live+"/turn",{turnId:q.turnId,action:"skip"});
    assert.equal(q.report.scoringRule.followUpCap,0);
    assert.equal((await api("/candidates")).find(x=>x.id===c.id).stage,"全部完成");
    await api("/candidates/"+c.id+"?force=1",undefined,200,"DELETE");
    token=(await api("/candidate/login",person)).token;
  });
  await t.test("面试模板保存、应用、版本冲突与删除隔离",async()=>{
    const plan=[{track:"tech",count:4,level:2,minutes:25,followUps:1}];
    const url="/kb/templates",payload={name:"技术单轮",plan};
    await api(url,{...payload,plan:[]},400);
    const x=await api(url,payload,201);
    await api(url,payload,409);
    await start();
    const saved=(await api(url)).find(t=>t.id===x.id);
    assert.deepEqual(saved.plan,plan);
    const j=await api("/jobs",{title:"Java工程师",jdText:resume,roundPlan:saved.plan,llmConsent:false},201);
    const one=url+"/"+x.id;
    await api(one,{...saved,name:"新名称",plan:[{...plan[0],minutes:35}]},200,"PATCH");
    await api(one,saved,409,"DELETE");
    await api(one,{version:2},200,"DELETE");
    assert.equal((await api("/jobs/"+j.id+"/kb")).rounds[0].minutes,25);
  });
  await t.test("Excel 预览、追加、冲突、批量回滚、单题编辑、导出回读",async()=>{
    const j=await api("/jobs",{title:"Java开发",jdText:resume,llmConsent:false},201);
    const url="/kb/sheet/"+j.id, path="/jobs/"+j.id+"/kb";
    const download=async suffix=>{
      const r=await fetch(base+"/api"+url+suffix,{headers:{Cookie:cookie}});
      assert.equal(r.status,200);
      return readSheet(Buffer.from(await r.arrayBuffer()).toString("base64"));
    };
    assert.equal((await download("/sample")).length,12);
    const row=["一面","核心原理","试验 A","5","怎样验证订单导出时间范围正确？","考察边界","日期、时间、范围","如何处理跨日？","","对照起止时刻及边界订单核验结果","可行","一般","不足","60|使用起止边界样本|接受等价样本\n40|核对实际结果|接受查询结果",""];
    const originalCount=(await api(path)).totalTopics;
    assert.ok(originalCount>0);
    await api(url+"/import",{data:(await sheet([row.slice(0,13)])).toString("base64")},400);
    const data=(await sheet([row,row,[...row.slice(0,2),"试验 B","3","如果选择跨月范围该怎么处理？",...row.slice(5)]])).toString("base64");
    const invalid=(await sheet([row,["一面","不存在","错误",...row.slice(3)]])).toString("base64");
    await api(url+"/import",{data:invalid},400);
    const batch=await api(url+"/import",{data});
    assert.equal(batch.count,2);assert.deepEqual(batch.skipped,[3]);
    assert.equal((await api(path)).totalTopics,originalCount);
    await api(url+"/import",{data,confirm:"expired"},409);
    const payload={data,confirm:batch.digest};
    db.exec("CREATE TRIGGER import_fail BEFORE INSERT ON kb_items WHEN NEW.topic='试验 B' BEGIN SELECT RAISE(ABORT,'test'); END");
    await api(url+"/import",payload,500);
    db.exec("DROP TRIGGER import_fail");
    assert.equal((await api(path)).totalTopics,originalCount);
    await api(url+"/import",payload);
    await api(url+"/import",payload,409);
    assert.equal((await api(url+"/import",{data})).count,0);
    const topic=(await api(path)).rounds[0].topics.find(t=>t.topic==="试验 A");
    const edit="/kb/items/"+topic.id;
    await api(edit,{...topic,probes:[]},400,"PATCH");
    await api(edit,{...topic,dimension:"方案实现",topic:"边界验证"},200,"PATCH");
    await api(edit,topic,409,"PATCH");
    const x=await download("");
    assert.equal(x.length,originalCount+2);
    assert.deepEqual(x.find(r=>r.values[2]==="边界验证").values,["一面","方案实现","边界验证",...row.slice(3)]);
    const c=await api("/candidates",{name:"导入测试",phone:"10000000009",jobId:j.id,resume,llmConsent:false},201);
    const assigned=await api("/interviews",{round:"r1",candidateId:c.id,llmConsent:false},201);
    assert.ok(assigned.preview.some(q=>q.question===row[4]));
  });
  await t.test("项目核对中断恢复，保留候选人说明，核对内容不评分",async()=>{
    const user={name:"核对测试",phone:"10000000008"};
    const c=await api("/candidates",{...user,resume:"负责订单系统开发，项目日订单量10万笔，使用数据库事务和缓存。",jobId:job.id,llmConsent:false},201);
    const {interviewId:id}=await api("/interviews",{candidateId:c.id,round:"r1",llmConsent:false},201);
    const path="/candidate/interviews/"+id;
    await start({SPEECH_MOCK_TEXT:"我负责订单研发，日订单量5万笔。"});
    token=(await activate(c,user)).token;
    let q=await api(path+"/start",{consent:true});
    q=await api(path+"/turn",{action:"skip",turnId:q.turnId});
    q=await api(path+"/turn",await spoken(id,q.turnId));
    assert.equal(q.followUpType,"verify");
    assert.match(q.question.question,/10万.*5万/);
    const reply="十万是活动当天的订单量，五万是日常订单量。";
    await start({SPEECH_MOCK_TEXT:reply});
    q=await api(path+"/start",{consent:true});
    assert.match(q.question.question,/统计口径/);
    q=await api(path+"/turn",await spoken(id,q.turnId));
    assert.equal(q.isFollowUp,false);
    for(let i=0;i<10&&!q.completed;i++)q=await api(path+"/turn",{action:"skip",turnId:q.turnId});
    assert.ok(q.completed);
    assert.equal(q.report.questions[0].followUps.length,0);
    assert.equal(q.report.questions[0].supplement,0);
    assert.equal(q.report.resumeChecks,undefined);
    const detail=await api("/interviews/"+id);
    assert.equal(detail.resumeChecks.length,1);
    assert.equal(detail.resumeChecks[0].reply,reply);
    assert.equal(detail.answers.find(a=>a.followUpType==="verify").judge.notScored,true);
    await api("/candidates/"+c.id+"?force=1",undefined,200,"DELETE");
    await start();
    token=(await api("/candidate/login",person)).token;
  });
  for(const [title,jdText,phone] of [
    ["软件开发工程师","负责文件导入、接口开发、故障排查和服务监控。","10000000971"],
    ["AI开发工程师","负责文档切分、向量检索和重排，评估回答质量。","10000000972"],
    ["Java开发工程师","负责交易服务开发，维护订单接口并排查并发更新问题。","10000000973"]
  ])await t.test(title+"四轮预排保留评分规则、区分终面且案例不重复",async()=>{
    const roundPlan=[1,2,3,2].map(level=>({track:"tech",level,count:4,minutes:20,followUps:1}));
    const payload={title,jdText,roundPlan,llmConsent:false};
    await api("/jobs",{...payload,roundPlan:[...roundPlan,roundPlan[0]]},400);
    const job=await api("/jobs",payload,201);
    const rounds=(await api("/jobs/"+job.id+"/kb")).rounds;
    assert.deepEqual(rounds.map(r=>r.name),["一面","二面","三面","终面"]);
    assert.equal(rounds.at(-1).id,"r3");
    const c=await api("/candidates",{name:"四轮验证",phone,resume,jobId:job.id,llmConsent:false},201);
    const questions=[],families=new Set();
    for(const round of rounds){
      const request={candidateId:c.id,round:round.name,llmConsent:false};
      if(round.id!=="r1")await api("/interviews",request,409);
      const x=await api("/interviews",{...request,overrideReason:"预排四轮测试"},201);
      if(round.id!=="r1")assert.match(db.prepare("SELECT detail FROM audit_logs WHERE action='assignment:override' AND target=?").get(x.interviewId).detail,/预排四轮测试/);
      const row=db.prepare("SELECT candidate_id,round,plan_json FROM interviews WHERE id=?").get(x.interviewId);
      assert.equal(row.candidate_id,c.id);
      assert.equal(row.round,round.id);
      const {plan,roundProfile}=JSON.parse(row.plan_json);
      assert.equal(roundProfile.finalRound,round.name==="终面");
      assert.equal(plan.filter(q=>q.kind==="intro").length,round.id==="r1"?1:0);
      const scored=plan.filter(q=>q.pointRule);
      assert.equal(scored.length,plan.filter(q=>q.kind!=="intro").length,title+round.name);
      for(const q of scored){
        const probe=round.topics.find(t=>t.id===q.kbId)?.probes.find(p=>p.question===q.question);
        assert.ok(probe?.referenceAnswer);
        assert.equal(q.referenceAnswer,probe.referenceAnswer);
        assert.deepEqual(q.pointRule,probe.pointRule);
      }
      for(const q of plan){
        const family=caseFamily(q.bankId);
        if(!family)continue;
        assert.ok(!families.has(family),family);
        families.add(family);
      }
      questions.push(...plan.filter(q=>q.kind!=="intro").map(q=>q.question));
    }
    assert.equal(new Set(questions).size,16);
  });
  await t.test("开发岗逐点评分随排期快照保存，修改不追溯旧题",async()=>{
    const role="Java开发工程师";
    const plan=[{track:"tech",level:1,count:4,minutes:20,followUps:1}];
    const j=await api("/jobs",{title:role,jdText:resume,roundPlan:plan,llmConsent:false},201);
    const path="/jobs/"+j.id+"/kb";
    await api(path,{llmConsent:false});
    const snapshot=async()=>{
      const x=await api("/interviews",{jobId:j.id,round:"r1",resume,llmConsent:false},201);
      return ()=>JSON.parse(db.prepare("SELECT plan_json FROM interviews WHERE id=?").get(x.interviewId).plan_json).plan;
    };
    const original=await snapshot();
    const scored=original().filter(q=>q.pointRule);
    assert.ok(scored.length>0);
    const stored=(await api(path)).rounds[0].topics.find(t=>scored.some(q=>q.source==="library"&&q.kbId===t.id));
    assert.ok(stored);
    const url="/kb/items/"+stored.id;
    const values=stored.probes.map(p=>({...p,pointRule:{points:[{weight:80,criterion:"回答完整"}]}}));
    await api(url,{probes:values},400,"PATCH");
    values[0].pointRule.points[0].weight=100;
    await api(url,{probes:values},200,"PATCH");
    assert.equal((await api(path)).rounds[0].topics.find(t=>t.id===stored.id).probes[0].pointRule.points[0].weight,100);
    assert.deepEqual(original().filter(q=>q.pointRule),scored);
    await api(url,{probes:values.map(p=>({...p,pointRule:null}))},400,"PATCH");
    await api("/jobs/"+j.id,{jdText:"负责订单导入、状态同步、交易数据清洗与异常处理，要求熟悉 Spring 和事务管理。",llmConsent:false},200,"PATCH");
    const after=await api(path);
    assert.equal(after.automatic,true);
    assert.equal(after.stale,false);
    const retained=after.rounds[0].topics.find(t=>t.id===stored.id);
    assert.equal(retained.source,"edited");
    assert.equal(retained.probes[0].pointRule.points[0].weight,100);
    assert.deepEqual(original().filter(q=>q.pointRule),scored);
    const next=await snapshot();
    assert.ok(next().some(q=>q.kbId===stored.id&&q.pointRule.points[0].weight===100));
  });
  await t.test("提前排三轮同难度技术面试，含保存的岗位题库，不复用主问题",async()=>{
    const roundPlan=[1,2,3].map(()=>({track:"tech",level:1,count:6,minutes:20,followUps:1}));
    const j=await api("/jobs",{title:"Web前端工程师",jdText:"负责页面交互、首屏性能、跨浏览器兼容和异常处理。",roundPlan,llmConsent:false},201);
    await api("/jobs/"+j.id+"/kb",{llmConsent:false});
    const c=await api("/candidates",{name:"排期测试",phone:"10000000007",resume,jobId:j.id,llmConsent:false},201);
    const all=[];
    for(const round of ["r1","r2","r3"]){
      const x=await api("/interviews",{candidateId:c.id,round,llmConsent:false},201);
      const {plan}=JSON.parse(db.prepare("SELECT plan_json FROM interviews WHERE id=?").get(x.interviewId).plan_json);
      all.push(...plan.filter(q=>q.kind!=="intro"));
    }
    assert.equal(all.length,18);
    assert.equal(new Set(all.map(q=>q.topic)).size,18);
    assert.equal(new Set(all.map(q=>q.bankId)).size,18);
  });
  await t.test("未建库的 AI 应用岗位自动抽题，技术轮保留追问和评分标准",async()=>{
    const plan=await api("/interviews",{role:"AI应用工程师",resume,round:"r2",llmConsent:false},201);
    assert.equal(plan.kbSource,"library");
    const {plan:questions}=JSON.parse(db.prepare("SELECT plan_json FROM interviews WHERE id=?").get(plan.interviewId).plan_json);
    assert.ok(questions.some(q=>q.bankId.startsWith("rag-")&&q.originalQuestion&&q.question!==q.originalQuestion));
    assert.deepEqual(plan.preview.map(x=>x.question),questions.map(x=>x.question));
    assert.ok(questions.every(q=>q.followUps.length && q.rubric[4]));
  });
  await t.test("后台备题在切题后生效，重放和重启保留同一题面",async()=>{
    const {library,spokenPlan}=await import("../tech-bank.mjs");
    const id=await arrange("r2"),path="/candidate/interviews/"+id;
    const plan=JSON.parse(db.prepare("SELECT plan_json FROM interviews WHERE id=?").get(id).plan_json);
    const main=library[0].questions[1];
    plan.plan[1]={...plan.plan[1],...spokenPlan([main])[0],rubric:{3:main.guide}};
    plan.allowLlm=true;
    let count=0;
    const model=createServer(async(req,res)=>{
      let text="";
      for await(const chunk of req)text+=chunk;
      const data=JSON.parse(JSON.parse(text).messages[1].content);
      if(data.task==="hybrid")count++;
      const content=JSON.stringify(data.task==="hybrid"?{choice:1}:{question:"您当时是怎样验证的？"});
      res.end(JSON.stringify({choices:[{message:{content}}]}));
    });
    model.listen(0,"127.0.0.1");await once(model,"listening");
    try{
      await stop();
      db.prepare("UPDATE interviews SET plan_json=? WHERE id=?").run(JSON.stringify(plan),id);
      await start({LLM_PROVIDER:"compatible", OPENAI_API_KEY:"offline-fixture", OPENAI_MODEL:"test",
        LLM_BASE_URL:"http://127.0.0.1:"+model.address().port});
      const enter=()=>api(path+"/start",{consent:true});
      const q=await enter();
      assert.doesNotMatch(JSON.stringify(q),/volatile|originalQuestion|rubric/);
      for(let i=0;!count&&i<100;i++)await delay(10);
      assert.equal(count,1);
      await delay(80);
      const turn=()=>api(path+"/turn",{turnId:q.turnId,action:"skip"});
      const result=await turn();
      assert.match(result.question.question,/订单.*volatile/);
      assert.doesNotMatch(JSON.stringify(result),/originalQuestion|rubric|hybridSource/);
      assert.deepEqual(await turn(),result);
      await start();
      assert.deepEqual((await enter()).question,result.question);
    }finally{model.closeAllConnections();model.close();}
  });
  await t.test("语音疑点核实只追问一次，重放重启后补答合并判分，跳过保留原分，遵守零追问设置",async()=>{
    const scored=[],savedToken=token;
    let full=false,slowGrade=false,billing=false;
    const model=createServer(async(req,res)=>{
      let raw="";
      for await(const chunk of req)raw+=chunk;
      const data=JSON.parse(JSON.parse(raw).messages[1].content);
      if(data.turns)scored.push(data.turns);
      if(billing&&data.turns){res.writeHead(402);res.end('{"error":{"message":"Insufficient Balance"}}');return;}
      if(slowGrade&&data.turns)await new Promise(resolve=>setTimeout(resolve,3000));
      const result=data.interviewerReplies?{decision:data.interviewerReplies.includes("模型全猜猫。")?"exposed":"safe"}:data.task==="dialogue"?{intent:"answer",confidence:"high"}:data.candidateAnswer?
        slowGrade?{action:"ask",question:"您会如何核对验证结果？"}:{action:"clarify",kind:"evidence",quote:"订单链路",question:"您刚才提到订单链路，具体是怎样验证优化效果的？"}:
        {band:full||data.turns?.length===2?"完全胜任":"需要指导",
        gaps:full||data.turns?.length===2?[]:[{task:data.turns?.[0]?.question.slice(0,5),gap:"未说明验证",impact:"无法判断优化效果"}],
        competencies:{core:full||data.turns?.length===2?96:55,practice:null,knowledge:null,reasoning:null,risk:null},confidence:"high",concern:"none",evidenceIds:[1],comment:"核实作答",summary:"测试报告"};
      res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(result)}}]}));
    });
    model.listen(0,"127.0.0.1");await once(model,"listening");
    const cfg={LLM_PROVIDER:"compatible",OPENAI_API_KEY:"offline-fixture",OPENAI_MODEL:"test",
      HYBRID_INTERVIEW:"0",LLM_BASE_URL:"http://127.0.0.1:"+model.address().port};
    try{
      const modes=["reply","skip","disabled","exposed","full","redundantProbe","billing","race"];
      for(const mode of modes){
        billing=mode==="billing"||mode==="race";
        slowGrade=mode==="full";
        full=slowGrade||mode==="redundantProbe";
        await start();await api("/auth/login",{username:"tester",password});
        const fixture={name:"核实"+mode,phone:"1890011800"+modes.indexOf(mode),password};
        const testCandidate=await api("/candidates",{...fixture,resume,jobId:job.id},201);
        token=(await activate(testCandidate,fixture)).token;
        const {interviewId:id}=await api("/interviews",{candidateId:testCandidate.id,round:"r2",llmConsent:false},201);
        const path="/candidate/interviews/"+id;
        await stop();
        const plan=JSON.parse(db.prepare("SELECT plan_json FROM interviews WHERE id=?").get(id).plan_json);
        plan.plan=[{...plan.plan[0],pointRule:null,isProject:false,dimension:plan.roundProfile.dimensions[0].name,question:"如何验证接口优化效果？"}];
        if(mode==="exposed")plan.plan[0].question="一个模型准确率达到百分之九十九，为什么可能毫无用途？";
        plan.roundProfile.followUps=billing||["disabled","exposed"].includes(mode)?0:2;
        plan.allowLlm=true;
        db.prepare("UPDATE interviews SET plan_json=? WHERE id=?").run(JSON.stringify(plan),id);
        await start(cfg);
        const enter=()=>api(path+"/start",{consent:true});
        const turn=body=>api(path+"/turn",body);
        const q=await enter(),input=await spoken(id,q.turnId);
        if(mode==="exposed"){
          db.prepare("UPDATE interviews SET clarify_json=? WHERE id=?").run(JSON.stringify([{turnId:q.turnId,intent:"clarify",reply:"模型全猜猫。"}]),id);
        }
        let result=await turn(input);
        if(mode==="exposed"){
          assert.equal(result.questionNumber,q.questionNumber);
          assert.match(result.question.question,/设备故障/);
          assert.deepEqual(await turn(input),result);
          await start(cfg);
          assert.deepEqual((await enter()).question,result.question);
          result=await turn(await spoken(id,result.turnId));
          assert.equal(result.report.questions.length,1);
          const original=db.prepare("SELECT score,judge_json FROM answers WHERE interview_id=? ORDER BY id").get(id);
          assert.equal(original.score,null);
          assert.equal(JSON.parse(original.judge_json).resetGroup,true);
        }else if(mode!=="disabled"&&!full&&!billing){
          assert.equal(result.followUpType,"clarify");
          assert.doesNotMatch(JSON.stringify(result),/clarification|quote|rubric/);
          assert.deepEqual(await turn(input),result);
          await start({...cfg,SPEECH_MOCK_TEXT:"我使用相同的请求做了两次压测，比较优化前后的响应时间。"});
          assert.deepEqual((await enter()).question,result.question);
          result=await turn(mode==="skip"?{turnId:result.turnId,action:"skip"}:await spoken(id,result.turnId));
        }
        assert.equal(result.completed,true);
        const question=result.report.questions[0];
        if(billing){
          assert.equal(question.score,null);
          assert.doesNotMatch(JSON.stringify(result.report),/余额|402|Insufficient Balance/);
          const detail=await api("/interviews/"+id);
          assert.match(detail.report.questions[0].reviewReason,/402.*余额/);
          assert.equal(detail.report.questions[0].canRescore,true);
          const rescore="/interviews/"+id+"/rescore",payload={answerId:question.answerId};
          const originalReport=db.prepare("SELECT report_json FROM interviews WHERE id=?").get(id).report_json;
          const mismatch=JSON.parse(originalReport);
          mismatch.questions[0].dimension="不存在的维度";
          const saveReport=db.prepare("UPDATE interviews SET report_json=? WHERE id=?");
          saveReport.run(JSON.stringify(mismatch),id);
          assert.match((await api(rescore,payload,409)).error,/评分维度/);
          saveReport.run(originalReport,id);
          await api(rescore,payload,503);
          assert.deepEqual((await api("/interviews/"+id)).report,detail.report);
          billing=false;
          full=true;
          if(mode==="race"){
            slowGrade=true;
            const count=scored.length;
            const pending=api(rescore,payload,409);
            for(let i=0;i<100&&scored.length===count;i++)await delay(10);
            assert.ok(scored.length>count);
            await api(rescore,payload,409);
            await api("/interviews/"+id+"/review",{...payload,points:72,reason:"人工依据保留原始证据"});
            await pending;
          }else{
            const completed=await api(rescore,payload);
            assert.deepEqual(completed,{remaining:0,total:100,needsReview:false});
          }
          await api(rescore,payload,409);
          const updated=(await api("/interviews/"+id)).report;
          assert.equal(updated.questions[0].points,mode==="race"?72:100);
          assert.equal(updated.questions[0].judgedBy,mode==="race"?"human":"llm");
          assert.equal(updated.questions[0].canRescore,undefined);
          assert.equal(updated.participation.pending,0);
          assert.ok(!(await api("/interviews?review=1")).some(r=>r.id===id));
          await api("/candidates/"+testCandidate.id+"?force=1",undefined,200,"DELETE");
          continue;
        }
        assert.equal(question.score,mode==="reply"||full?4:2);
        assert.equal(question.points,mode==="reply"||full?100:55);
        const expectedProbe=mode==="reply"||mode==="skip";
        assert.equal(question.followUps.length,expectedProbe?1:0);
        if(expectedProbe)assert.equal(question.followUps[0].clarification.kind,"evidence");
        await api("/candidates/"+testCandidate.id+"?force=1",undefined,200,"DELETE");
      }
      assert.ok(scored.some(turns=>turns.length===2&&turns[1].type==="clarify"));
    }finally{token=savedToken;model.closeAllConnections();model.close();await start();await api("/auth/login",{username:"tester",password});}
  });
  await t.test("进程中断后恢复精判和未完成报告", async () => {
    const id = await arrange("r2");
    const path = "/candidate/interviews/" + id;
    const calls = [];
    let stall = true;
    const model = createServer(async (req,res) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      const data = JSON.parse(JSON.parse(text).messages[1].content);
      if ("isFollowUp" in data) {
        calls.push(data.isFollowUp);
        if (stall) return;
      }
      const content = JSON.stringify({ decision:"valid",intent:"answer",band:"独立胜任",gaps:[{task:data.turns?.[0]?.question.slice(0,5),gap:"验证依据不足",impact:"难以核实处理结果"}],competencies:{core:82,practice:81,knowledge:null,reasoning:null,risk:null},confidence:"high",concern:"none",evidence:["订单链路"],comment:"说明了职责", question:"实际效果如何？", summary:"测试报告" });
      res.end(JSON.stringify({ choices:[{ message:{ content } }] }));
    });
    model.listen(0, "127.0.0.1");
    await once(model, "listening");
    const config = { LLM_PROVIDER:"compatible", OPENAI_API_KEY:"offline-fixture", OPENAI_MODEL:"test",
      LLM_BASE_URL:"http://127.0.0.1:" + model.address().port };
    try {
      await stop();
      // 恢复旧版四档题的评分任务，模拟升级前保存的快照。
      db.prepare("UPDATE interviews SET plan_json=json_set(plan_json,'$.allowLlm',json('true'),'$.plan[0].pointRule',NULL) WHERE id=?").run(id);
      await start(config);
      const enter = () => api(path + "/start",{consent:true});
      const q = await enter();
      const first = await api(path + "/turn",await spoken(id,q.turnId));
      const state = () => db.prepare("SELECT refine_state,refine_attempts FROM answers WHERE interview_id=? ORDER BY id LIMIT 1").get(id);
      for (let i=0; !calls.length && i<100; i++) await delay(10);
      assert.equal(calls.length,1);
      assert.equal(state().refine_state,"pending");
      await stop();
      stall = false;
      await start(config);
      for (let i=0; state().refine_state==="pending" && i<100; i++) await delay(10);
      assert.equal(state().refine_state,"done");
      assert.equal(state().refine_attempts,2);
      assert.ok([2,3].includes(calls.length)&&calls.every(x=>x===false));const recovered=calls.length;
      assert.deepEqual((await enter()).question,first.question);
      // 模拟末题事务已提交、报告尚未保存的持久化状态。
      await stop();
      db.prepare("UPDATE interviews SET progress_json=json_set(progress_json,'$.ending',json('true'),'$.response',NULL) WHERE id=?").run(id);
      await start(config);
      const status = () => db.prepare("SELECT status FROM interviews WHERE id=?").get(id).status;
      for (let i=0; status()!=="completed" && i<100; i++) await delay(10);
      assert.equal(status(),"completed");
      assert.equal(calls.length,recovered);
    } finally {
      model.closeAllConnections();
      model.close();
    }
  });
  await t.test("转岗未计分的开场、跨岗题和 HR 覆盖率按本场快照结算",async()=>{
    await start({SPEECH_MOCK_TEXT:"我是从财务转岗的，自学过客户开发，个人项目里做过回访。"});
    const job=await api("/jobs",{title:"软件销售",jdText:"必须掌握客户开发、续约和回款。需要3年销售工作经验。",llmConsent:false},201);
    const who={name:"跨岗测试",phone:"10000000018"};
    const c=await api("/candidates",{...who,resume:"之前负责财务凭证整理、报表编制和日常账务核对。",jobId:job.id,llmConsent:false},201);
    const {interviewId:id}=await api("/interviews",{candidateId:c.id,round:"r1",llmConsent:false},201);
    token=(await activate(c,who)).token;
    const path="/candidate/interviews/"+id;
    let q=await api(path+"/start",{consent:true});
    assert.match(q.question.question,/自学/);
    const turn=input=>api(path+"/turn",input);
    q=await turn(await spoken(id,q.turnId));
    assert.match(q.question.question,/个人实践/);
    for(let i=0;i<16&&!q.completed;i++){
      q=await turn(!q.isFollowUp&&q.question.question.includes("客户开发")?await spoken(id,q.turnId):{action:"skip",turnId:q.turnId});
    }
    assert.ok(q.completed);
    assert.equal(q.report.coverage,undefined);
    const detail=()=>api("/interviews/"+id);
    const fit=(await detail()).coverage;
    assert.equal(fit.total,3);
    assert.equal(fit.covered,1);
    assert.equal(fit.percent,33);
    const row=fit.rows.find(x=>x.label==="客户开发");
    assert.equal(row.status,"待复核");
    // 同一核心要求可由实操与判断两道题分别核实，未复核的题仍需保留待核实状态。
    for(const item of row.items.filter(x=>x.status==="待复核"))
      await api("/interviews/"+id+"/review",{answerId:item.answerId,level:2,reason:"没有说明如何确定目标客户"});
    assert.equal((await detail()).coverage.rows.find(x=>x.label==="客户开发").status,"需加强");
    await api("/candidates/"+c.id+"?force=1",undefined,200,"DELETE");
    token=(await api("/candidate/login",person)).token;
  });
  await t.test("过期边界、放弃后恢复原时间、并发跳过和 HR 中途取消",async()=>{
    const c=await api("/candidates",{name:"中断测试",phone:"13800000355",jobId:job.id,resume,llmConsent:false},201);
    const prev=token;
    token=(await activate(c,{phone:c.phone})).token;
    const arrangeOne=async()=> (await api("/interviews",{candidateId:c.id,round:"r1",llmConsent:false},201)).interviewId;
    try{
      const expired=await arrangeOne();
      db.prepare("UPDATE interviews SET assigned_at=? WHERE id=?").run(new Date(Date.now()-80*3600000).toISOString(),expired);
      await api("/candidate/interviews/"+expired+"/start",{consent:true},410);
      const id=await arrangeOne(),path="/candidate/interviews/"+id;
      const enter=()=>api(path+"/start",{consent:true});
      const original=await enter();
      const events=[1,2].map(i=>({at:new Date(i*1000).toISOString(),ms:1200,type:"hidden"}));
      await api(path+"/proctoring",{awayCount:2,awayMs:2400,events});
      await api(path+"/proctoring",{awayCount:1,awayMs:1200,events:events.slice(0,1)});
      const stamp="2026-01-01T00:00:00.000Z";
      db.prepare("UPDATE interviews SET started_at=?,status='abandoned' WHERE id=?").run(stamp,id);
      const continued=await enter();
      assert.deepEqual(continued.proctoring.events,events);
      assert.equal(continued.proctoring.awayCount,2);
      assert.equal(continued.resumed,true);assert.equal(continued.turnId,original.turnId);
      assert.equal(db.prepare("SELECT started_at FROM interviews WHERE id=?").get(id).started_at,stamp);
      const batch=await Promise.all(Array.from({length:12},()=>api(path+"/turn",{turnId:continued.turnId,action:"skip"})));
      for(const r of batch)assert.deepEqual(r,batch[0]);
      assert.equal(db.prepare("SELECT count(*) n FROM answers WHERE interview_id=?").get(id).n,1);
      const input=await spoken(id,batch[0].turnId);
      await api("/interviews/"+id,{status:"cancelled"},200,"PATCH");
      await api(path+"/proctoring",{awayCount:3},409);
      await api(path+"/turn",input,409);
      await api(path+"/start",{consent:true},410);
      assert.equal(db.prepare("SELECT count(*) n FROM answers WHERE interview_id=?").get(id).n,1);
    }finally{
      token=prev;await api("/candidates/"+c.id+"?force=1",undefined,200,"DELETE");
    }
  });
  await t.test("自主注册、文件预览、版本确认、两岗独立投递、直接一面与人工安排",async()=>{
    const previous=token;
    const account={phone:"13900000045",name:"测试投递",password:randomUUID()};
    token=(await api("/candidate/register",account)).token;
    await api("/candidate/register",account,409);
    await api("/candidate/login",{...account,password:randomUUID()},401);
    token=(await api("/candidate/login",account)).token;
    const fresh=await api("/candidate/me");
    assert.equal(fresh.jobs.length,0);
    const j=await api("/jobs",{title:"Java开发",jdText:"负责订单后台接口开发，要求数据库事务、多线程并发和集合选择。",llmConsent:false},201);
    const other=await api("/jobs",{title:"软件销售",jdText:"负责开发企业软件客户，维护客户关系、续约和回款，跟踪应收情况。",llmConsent:false},201);
    const text="我负责订单服务的 Java 研发，负责库存扣减和下单接口设计，维护数据库和回滚逻辑。";
    const preview=await api("/candidate/preview",{file:{name:"简历.txt",data:Buffer.from(text).toString("base64")}});
    assert.equal(preview.text,text);
    const save={ticket:preview.ticket,version:0};
    await api("/candidate/resume",save);
    await api("/candidate/resume",save,409);
    const send={jobId:j.id,consent:true,version:1};
    await api("/candidate/apply",send,409);
    await api("/jobs/"+j.id+"/publication",{mode:"direct"});
    await api("/jobs/"+other.id+"/publication",{mode:"review"});
    assert.equal((await api("/candidate/me")).jobs.length,2);
    const first=await api("/candidate/apply",send,201);
    assert.ok(first.interviewId&&!first.preview&&!first.question);
    await api("/candidate/apply",send,409);
    const second=await api("/candidate/preview",{text:"我负责软件销售和续约管理，与客户确认采购范围并且跟进回款。"});
    await api("/candidate/resume",{ticket:second.ticket,version:1});
    await api("/candidate/apply",{...send,jobId:other.id},409);
    assert.equal((await api("/candidate/apply",{...send,jobId:other.id,version:2},201)).pending,true);
    const me=await api("/candidate/me");
    assert.equal(me.interviews.length,1);
    assert.equal(me.applications.length,2);
    const review=me.applications.find(x=>x.jobId===other.id);
    assert.equal((await api("/candidates/"+review.id)).resumeText,second.text);
    const next=await api("/interviews",{candidateId:review.id,round:"r1",llmConsent:false},201);
    assert.equal((await api("/candidate/me")).interviews.length,2);
    await api("/candidate/resume",{version:2,remove:true});
    assert.equal((await api("/candidate/me")).resume.text,"");
    assert.equal(db.prepare("SELECT resume_text FROM interviews WHERE id=?").get(first.interviewId).resume_text,text);
    for(const id of [first.interviewId,next.interviewId])await api("/candidate/interviews/"+id+"/start",{consent:true});
    token=previous;
    await api("/candidate/interviews/"+first.interviewId+"/start",{consent:true},404);
    for(const a of me.applications)await api("/candidates/"+a.id+"?force=1",undefined,200,"DELETE");
  });
  await t.test("先注册再收到邀请，必须用原密码绑定，受邀者能向未公开岗位投递",async()=>{
    const saved=token;
    const profile={name:"先注册",phone:"13900000047",password:randomUUID()};
    token=(await api("/candidate/register",profile)).token;
    const c=await api("/candidates",{name:profile.name,phone:profile.phone,jobId:job.id},201);
    const {invite,existing}=await api("/candidates/"+c.id+"/invite",{});
    assert.equal(existing,true);
    await api("/candidate/register",{...profile,invite,password:randomUUID()},403);
    token=(await api("/candidate/register",{...profile,invite})).token;
    const {ticket}=await api("/candidate/preview",{text:resume});
    await api("/candidate/resume",{ticket,version:0});
    await api("/candidate/apply",{version:1,jobId:job.id,consent:true},201);
    assert.equal((await api("/candidates/"+c.id)).resumeText,resume);
    token=saved;
    await api("/candidates/"+c.id,undefined,200,"DELETE");
  });
  await t.test("HR 邀请一次生效，重设后原有会话失效",async()=>{
    const phone="13900000046",name="受邀者";
    const c=await api("/candidates",{name,phone,jobId:job.id},201);
    const prev=token;
    await api("/candidate/register",{phone,name,password},409);
    const link=await api("/candidates/"+c.id+"/invite",{});
    const credentials={phone,password,invite:link.invite};
    token=(await api("/candidate/register",credentials)).token;
    await api("/candidate/register",credentials,409);
    assert.equal((await api("/candidate/me")).applications[0].id,c.id);
    const again=await api("/candidates/"+c.id+"/invite",{});
    await api("/candidate/register",{phone,password:randomUUID(),invite:again.invite});
    await api("/candidate/me",undefined,401);
    token=prev;
    await api("/candidates/"+c.id,undefined,200,"DELETE");
  });
  await t.test("五岗并行，重复跳题、旧窗口、恢复、全部未作答结算", async () => {
    const jobs = [
      ["前端开发工程师","负责前端组件库、浏览器兼容、页面性能与 React 开发。"],
      ["AI工程师","负责大模型应用、向量检索、模型评估和推理优化。"],
      ["测试工程师","负责自动化测试、回归测试、接口验证和缺陷跟踪，维护持续集成流水线。"],
      ["销售经理","负责客户开发、商务谈判和回款管理，独立负责重点客户续签工作。"],
      ["财务会计","负责财务报表、月度结账、对账和费用审核，核对银行流水与应收账款。"]
    ];
    const results=await Promise.allSettled(jobs.map(async ([title,jdText],i)=>{
      const j=await api("/jobs",{title,jdText,llmConsent:false},201);
      const phone="1390000070"+i;
      const c=await api("/candidates",{name:"跨岗测试"+i,phone,jobId:j.id,resume,llmConsent:false},201);
      try {
        const auth=await activate(c,{phone});
        const {interviewId:id}=await api("/interviews",{candidateId:c.id,round:"r1",llmConsent:false},201);
        const post=(key,data,status=200)=>api("/candidate/interviews/"+id+"/"+key,data,status,"POST",auth.token);
        const enter=()=>post("start",{consent:true});
        let q=await enter();
        assert.equal(q.hasIntro,true);
        const total=q.totalQuestions;
        for(let k=0;k<total;k++){
          assert.equal(q.turnId,k);
          if(k===2){
            await post("turn",{turnId:0,action:"clarify"},409);
            q=await enter();
            assert.equal(q.turnId,k);
          }
          const batch=await Promise.all(Array.from({length:3},()=>post("turn",{turnId:k,action:"skip"})));
          for(const item of batch)assert.deepEqual(item,batch[0]);
          q=batch[0];
        }
        assert.ok(q.completed);
        assert.equal(q.report.total,0); // 主动跳过按零分处理，与等待复核不同
        assert.equal(q.report.participation.answered,0);
        assert.equal(q.report.participation.skipped,total-1);
        assert.equal(q.report.verdict.label,"作答不足");
        assert.deepEqual(q.report.risks,[]);
        assert.ok(q.report.questions.every(x=>x.skipped));
        const detail=await api("/interviews/"+id);
        assert.equal(detail.answers.length,total);
        assert.equal(detail.audio.count,0);
      } finally {
        await api("/candidates/"+c.id+"?force=1",undefined,200,"DELETE");
        await api("/jobs/"+j.id,undefined,200,"DELETE");
      }
    }));
    for(const result of results)if(result.status==="rejected")throw result.reason;
  });
  await t.test("技术题库只补缺失轮次，模型异常保留旧题，重复补生成不重写",async()=>{
    const rounds=[];
    let broken=true;
    const m=createServer(async(req,res)=>{
      let raw="";for await(const c of req)raw+=c;
      const data=JSON.parse(JSON.parse(raw).messages[1].content);
      rounds.push(data.round);
      const items=data.quotas.flatMap(({name,count})=>Array.from({length:count},(_,i)=>({
        dimension:name,topic:name+"案例"+i,question:data.round+name+"案例"+i+"出现异常，您如何处理？",
        rubric:{1:"答非所问",2:"部分说明",3:"核心正确",4:"完整验证"}
      })));
      res.end(JSON.stringify({choices:[{message:{content:broken?"{":JSON.stringify({items})}}]}));
    });
    m.listen(0,"127.0.0.1");await once(m,"listening");
    try{
      const j=await api("/jobs",{title:"Java开发",jdText:resume,llmConsent:false},201);
      const p="/jobs/"+j.id+"/kb";
      // 构造升级前未启用自动匹配的旧岗位，继续验证旧补题入口。
      db.prepare("DELETE FROM job_bank_state WHERE job_id=?").run(j.id);
      const original=await api(p,{llmConsent:false});
      assert.ok(original.rounds.every(r=>r.canFill));
      db.prepare("UPDATE kb_items SET source='edited' WHERE job_id=? AND round='r1'").run(j.id);
      await start({LLM_PROVIDER:"compatible",OPENAI_API_KEY:"offline-fixture",OPENAI_MODEL:"test",LLM_BASE_URL:"http://127.0.0.1:"+m.address().port});
      await api("/auth/login",{username:"tester",password});
      const previous=await api(p);
      await api(p,{},502);
      assert.deepEqual(await api(p),previous);
      broken=false;rounds.length=0;
      const after=await api(p,{fillMissing:true});
      assert.deepEqual(rounds,["二面","终面"]);
      assert.deepEqual(after.rounds[0],previous.rounds[0]);
      for(const r of after.rounds.slice(1)){
        assert.ok(r.sources["AI 生成"]>0&&r.sources["内置题库"]>0);
        assert.ok(previous.rounds.find(t=>t.id===r.id).topics.every(t=>r.topics.some(x=>x.id===t.id)));
      }
      await api(p,{fillMissing:true},409);
      await api("/jobs/"+j.id,undefined,200,"DELETE");
    }finally{m.closeAllConnections();m.close();await start();await api("/auth/login",{username:"tester",password});}
  });
  await t.test("删除候选人一并清理录音和作答", async () => {
    const deleted = await api("/candidates/" + candidate.id + "?force=1",undefined,200,"DELETE");
    assert.equal(deleted.cleanup.pending,0);
    assert.equal(existsSync(audioPath),false);
    assert.equal(db.prepare("SELECT count(*) n FROM answers").get().n,0);
  });
});
