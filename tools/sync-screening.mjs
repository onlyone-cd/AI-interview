import {DatabaseSync} from "node:sqlite";
import {jobRounds} from "../roles.mjs";
import {requiredProfile} from "../job-fit.mjs";
import {ROUNDS} from "../kb.mjs";
import {buildJobBank,selectSaved} from "../job-bank.mjs";
import {hrClose} from "../hr-screen.mjs";

// Explicit job scope, preview by default. Run after a database backup with writes paused.
const [file,...args]=process.argv.slice(2);
const apply=args.includes("--apply"),titles=args.filter(x=>x!=="--apply");
if(!file||!titles.length)throw Error("用法：node tools/sync-screening.mjs 数据库 岗位名称 ... [--apply]");
const db=new DatabaseSync(file,{readOnly:!apply});
db.exec("PRAGMA busy_timeout=5000");
const get=(sql,...params)=>db.prepare(sql).all(...params);
const write=(sql,...params)=>db.prepare(sql).run(...params);
try{
 db.exec(apply?"BEGIN IMMEDIATE":"BEGIN");
 const jobs=get("select id,title,jd_text,profile_json from jobs").filter(j=>titles.includes(j.title));
 if(jobs.length!==titles.length||new Set(jobs.map(j=>j.title)).size!==titles.length)throw Error("岗位名称不唯一或未找到，请核实范围");
 for(const job of jobs){
  const {id,title}=job;
  const profile=JSON.parse(job.profile_json);
  const prev=profile.roundPlan;
  const n=prev?.length||3;
  if(n<2)throw Error("单轮方案需单独配置");
  profile.roundPlan=Array.from({length:n},(_,i)=>i===0?
    {track:"hr",count:6,level:1,minutes:25,followUps:1}:
    {track:prev?.[i]?.track||"job",count:prev?.[i]?.count||(i===1?5:4),level:i===n-1?3:i,
     minutes:prev?.[i]?.minutes||(i===1?40:30),followUps:prev?.[i]?.followUps??1});
  const jd=requiredProfile(profile,job.jd_text);
  const rounds=jobRounds(jd,title,ROUNDS);
  const keep=get("SELECT * FROM kb_items WHERE job_id=? AND source IN ('edited','import')",id).map(t=>({...t,probes:JSON.parse(t.probe_json)}));
  // Existing manual arithmetic exercise stays editable, outside the HR selection pool.
  for(const t of keep)if(t.round==="r1"&&t.topic==="数字计算"&&t.probes.some(p=>p.pointRule?.points?.some(x=>x.criterion==="1+1=2"))){
   t.probes=t.probes.map(p=>({...p,pausedInHr:true}));
   if(apply)write("UPDATE kb_items SET probe_json=? WHERE id=?",JSON.stringify(t.probes),t.id);
  }
  const bank=await buildJobBank({title,jd,rounds,keep});
  console.log(title,bank.items.length,"人工保留",keep.length,"额外核实",hrClose(jd).map(q=>q.topic));
  for(let k=0;k<20;k++){
   const history=[];
   for(const round of rounds){
    const pick=selectSaved({items:bank.items,round,rounds,jd,history,seed:"check"+k});
    if(pick.length!==round.count||new Set(pick.map(x=>x.dimension)).size!==round.dimensions.length||pick.some(p=>p.pausedInHr||/上线取舍|关键样本和失败样本|第一次独立处理时/.test(p.question)))throw Error(title+" 组卷失败");
    if(!k)console.log(round.name,round.track,round.level,pick.map(x=>x.topic).join(" / "));
    history.push(...pick);
   }
  }
  if(!apply)continue;
  write("UPDATE jobs SET profile_json=? WHERE id=?",JSON.stringify(profile),id);
  write("DELETE FROM kb_items WHERE job_id=? AND source NOT IN ('edited','import')",id);
  for(const t of bank.items)if(!["edited","import"].includes(t.source))
   write("INSERT INTO kb_items(id,job_id,round,dimension,topic,weight,source,probe_json,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",t.id,id,t.round,t.dimension,t.topic,t.weight,t.source,JSON.stringify(t.probes),bank.generatedAt);
  write("INSERT OR REPLACE INTO kb_meta(job_id,method,generated_at,note,stale) VALUES(?,?,?,?,0)",id,bank.method,bank.generatedAt,bank.note);
  write("INSERT OR REPLACE INTO job_bank_state(job_id,coverage) VALUES(?,?)",id,JSON.stringify(bank.coverage));
 }
 db.exec(apply?"COMMIT":"ROLLBACK");
}finally{db.close()}
