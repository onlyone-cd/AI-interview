import {randomUUID,createHash} from "node:crypto";
import {hashPassword,verifyPassword,issueSession,CANDIDATE_TTL_MS} from "./auth.mjs";
import {readDocument} from "./documents.mjs";
import {parseResumeProfile} from "./intake.mjs";

const digest=s=>createHash("sha256").update(s).digest("hex");
const fail=(message,status=400)=>{throw Object.assign(new Error(message),{portalStatus:status})};
const cleanPhone=s=>String(s||"").replace(/^\+86/,"").replace(/[-\s]/g,"");
const rate=new Map();
function limit(key,max){
 const now=Date.now();
 if(rate.size>500)for(const [k,v] of rate)if(v.until<now)rate.delete(k);
 let r=rate.get(key);
 if(!r||r.until<now)rate.set(key,r={until:now+600000,n:0});
 if(++r.n>max)fail("操作过于频繁，请稍后再试。",429);
}
export function createPortal({db,transaction,body,json,audit,extractionLlm,arrange}){
 db.exec([
 "CREATE TABLE IF NOT EXISTS applicant_accounts(id TEXT PRIMARY KEY,phone TEXT UNIQUE NOT NULL,name TEXT NOT NULL,password_hash TEXT NOT NULL,session_key TEXT UNIQUE NOT NULL,draft TEXT,profile TEXT,version INTEGER DEFAULT 0)",
 "CREATE TABLE IF NOT EXISTS applicant_links(candidate_id TEXT PRIMARY KEY,account_id TEXT NOT NULL,submitted TEXT,version INTEGER,consent INTEGER DEFAULT 0)",
 "CREATE INDEX IF NOT EXISTS applicant_owner ON applicant_links(account_id)",
 "CREATE TABLE IF NOT EXISTS applicant_invites(candidate_id TEXT PRIMARY KEY,digest TEXT UNIQUE,phone TEXT,expires INTEGER)",
 "CREATE TABLE IF NOT EXISTS applicant_jobs(job_id TEXT PRIMARY KEY,mode TEXT NOT NULL)"
 ].join(";"));
 const get=(sql,...args)=>db.prepare(sql).get(...args);
 const all=(sql,...args)=>db.prepare(sql).all(...args);
 const run=(sql,...args)=>db.prepare(sql).run(...args);
 const now=()=>new Date().toISOString();
 const byPhone=phone=>get("SELECT * FROM applicant_accounts WHERE phone=?",phone);
 function user(session){
   if(session?.scope!=="candidate")return null;
   return get("SELECT id,phone,name,version FROM applicant_accounts WHERE session_key=?",session.id);
 }
 function owns(account,id){
   return get("SELECT i.candidate_id FROM interviews i JOIN applicant_links l ON l.candidate_id=i.candidate_id WHERE i.id=? AND l.account_id=?",id||"",account.id)?.candidate_id||null;
 }
 function signIn(res,row){
   const token=issueSession({id:row.session_key,name:row.name,role:"candidate"},CANDIDATE_TTL_MS,"candidate");
   json(res,200,{token,candidate:{id:row.id,name:row.name}});
 }
 async function auth(req,res,mode){
   const input=await body(req),phone=cleanPhone(input.phone),pw=input.password;
   if(!/^1\d{10}$/.test(phone)||typeof pw!=="string"||pw.length<8||pw.length>128)fail("请填写 11 位手机号和 8 至 128 位密码。");
   limit("auth:"+phone,18);
   limit("origin:"+(req.headers["x-real-ip"]||req.socket.remoteAddress),100);
   const row=byPhone(phone);
   if(mode==="login"){
     if(!row||!verifyPassword(pw,row.password_hash))fail("手机号或密码不正确。首次使用请注册，已有 HR 档案请使用邀请链接。",401);
     return signIn(res,row);
   }
   let name=String(input.name||"").trim().slice(0,40);
   const invite=input.invite?get("SELECT i.*,c.name,c.job_id,c.phone AS current_phone,l.account_id FROM applicant_invites i JOIN candidates c ON c.id=i.candidate_id LEFT JOIN applicant_links l ON l.candidate_id=c.id WHERE i.digest=?",digest(String(input.invite))):null;
   if(input.invite){
     if(!invite||invite.expires<Date.now()||invite.phone!==phone||cleanPhone(invite.current_phone)!==phone||(invite.account_id&&invite.account_id!==row?.id))
       fail("邀请无效、已使用或手机号不一致，请联系 HR 重新邀请。",409);
     if(row&&!invite.account_id){
       if(!verifyPassword(pw,row.password_hash))fail("该手机号已注册，请用原账号密码接受邀请。",403);
       if(invite.job_id&&projects(row).some(p=>p.jobId===invite.job_id))fail("该岗位已有投递或邀请，请联系 HR 核对。",409);
     }
     name=invite.name;
   }else{
     if(row||get("SELECT 1 FROM candidates WHERE REPLACE(REPLACE(REPLACE(phone,' ',''),'-',''),'+86','')=?",phone))
       fail("该手机号已有记录，请登录或向 HR 索取激活链接。",409);
     if(!name)fail("请填写姓名。");
   }
   const hash=hashPassword(pw),key=randomUUID(),id=row?.id||randomUUID();
   transaction(()=>{
     if(row&&invite.account_id)run("UPDATE applicant_accounts SET password_hash=?,session_key=? WHERE id=?",hash,key,id);
     else if(!row)run("INSERT INTO applicant_accounts(id,phone,name,password_hash,session_key) VALUES(?,?,?,?,?)",id,phone,name,hash,key);
     if(invite){
       run("INSERT OR IGNORE INTO applicant_links(candidate_id,account_id) VALUES(?,?)",invite.candidate_id,id);
       run("DELETE FROM applicant_invites WHERE candidate_id=? OR phone=?",invite.candidate_id,phone);
     }
   });
   signIn(res,byPhone(phone));
 }
 function projects(account){
   return all("SELECT c.id,c.job_id AS jobId,j.title,l.submitted,l.version,EXISTS(SELECT 1 FROM interviews i WHERE i.candidate_id=c.id AND i.status NOT IN ('cancelled','expired')) AS arranged FROM applicant_links l JOIN candidates c ON c.id=l.candidate_id LEFT JOIN jobs j ON j.id=c.job_id WHERE l.account_id=? ORDER BY c.created_at DESC",account.id);
 }
 function home(account){
   const row=get("SELECT draft,profile,version FROM applicant_accounts WHERE id=?",account.id);
   const jobs=all("SELECT j.id,j.title,j.jd_text AS jd,p.mode FROM applicant_jobs p JOIN jobs j ON j.id=p.job_id WHERE p.mode IN ('review','direct') ORDER BY j.rowid DESC");
   return {jobs,applications:projects(account),resume:{text:row.draft||"",profile:JSON.parse(row.profile||"null"),version:row.version}};
 }
 async function admin(req,res,path){
   const input=await body(req),id=path.split("/")[3];
   if(path.endsWith("/invite")){
     const row=get("SELECT c.phone,l.account_id FROM candidates c LEFT JOIN applicant_links l ON l.candidate_id=c.id WHERE c.id=?",id);
     const phone=cleanPhone(row?.phone);
     if(!/^1\d{10}$/.test(phone))fail("请先为候选人登记有效手机号。");
     if(row.account_id&&byPhone(phone)?.id!==row.account_id)fail("手机号已有其他账号，请核对档案。",409);
     const invite=randomUUID();
     run("INSERT OR REPLACE INTO applicant_invites VALUES(?,?,?,?)",id,digest(invite),phone,Date.now()+86400000);
     audit(req,req.currentUser,"candidate:invite",id);
     return json(res,200,{invite,existing:!row.account_id&&!!byPhone(phone)});
   }
   if(!get("SELECT 1 FROM jobs WHERE id=?",id))fail("岗位不存在。",404);
   if(!["closed","review","direct"].includes(input.mode))fail("无效投递方式。");
   run("INSERT OR REPLACE INTO applicant_jobs VALUES(?,?)",id,input.mode);
   audit(req,req.currentUser,"job:publish",id,input.mode);
   json(res,200,{mode:input.mode});
 }
 async function edit(req,res,account,op){
   const input=await body(req);
   if(op==="preview"){
     limit("parse:"+account.id,15);
     let text=String(input.text||"").trim();
     if(input.file){
       const file=input.file;
       if(typeof file.name!=="string"||typeof file.data!=="string")fail("请选择简历文件。");
       text=(await readDocument(Buffer.from(file.data,"base64"),file.name)).text.trim();
     }
     if(text.length<20||text.length>30000)fail("请提供 20 至 30000 字的简历正文。");
     const profile=await parseResumeProfile(text,{llm:extractionLlm(input.ai===true)});
     if(!get("SELECT 1 FROM applicant_accounts WHERE id=? AND version=?",account.id,account.version))
       fail("简历已更新，请刷新后重试。",409);
     const ticket=randomUUID();
     run("INSERT OR REPLACE INTO applicant_preview VALUES(?,?,?,?,?)",account.id,ticket,text,JSON.stringify(profile),Date.now()+1800000);
     return json(res,200,{text,profile,ticket});
   }
   if(op==="resume"){
     if(input.version!==account.version)fail("简历已变更，请刷新后再试。",409);
     const t=get("SELECT * FROM applicant_preview WHERE account_id=? AND ticket=? AND expires>?",account.id,String(input.ticket||""),Date.now());
     if(!input.remove&&!t)fail("预览已失效，请重新解析。",409);
     transaction(()=>{
       if(!run("UPDATE applicant_accounts SET draft=?,profile=?,version=version+1 WHERE id=? AND version=?",input.remove?null:t.text,input.remove?null:t.profile,account.id,input.version).changes)
         fail("简历已变更，请刷新后再试。",409);
       run("DELETE FROM applicant_preview WHERE account_id=?",account.id);
     });
     return json(res,200,{saved:true});
   }
   const data=get("SELECT * FROM applicant_accounts WHERE id=?",account.id);
   if(input.version!==data.version)fail("简历已变更，请刷新后投递。",409);
   if(!data.draft||input.consent!==true)fail("请先确认最新简历并同意投递。");
   const jobId=String(input.jobId||""),linked=projects(account).find(x=>x.jobId===jobId);
   const job=get("SELECT j.id,p.mode FROM jobs j LEFT JOIN applicant_jobs p ON j.id=p.job_id WHERE j.id=?",jobId);
   if(!job||(!linked&&!["review","direct"].includes(job.mode)))fail("该岗位未开放投递。",409);
   if(!linked&&get("SELECT 1 FROM candidates WHERE phone=? AND job_id=?",account.phone,jobId))
     fail("招聘方已有该岗位档案，请使用 HR 提供的邀请链接。",409);
   if(linked?.arranged||linked?.submitted)fail("已有投递或面试安排，请勿重复提交。",409);
   const id=linked?.id||randomUUID();
   transaction(()=>{
     if(!linked){
       run("INSERT INTO candidates(id,name,job_id,phone,created_at) VALUES(?,?,?,?,?)",id,data.name,jobId,data.phone,now());
       run("INSERT INTO applicant_links(candidate_id,account_id) VALUES(?,?)",id,account.id);
     }
     run("UPDATE candidates SET resume_text=?,resume_json=?,resume_filename=NULL WHERE id=?",data.draft,data.profile,id);
     run("UPDATE applicant_links SET submitted=?,version=?,consent=1 WHERE candidate_id=?",now(),data.version,id);
     audit(req,account,"candidate:apply",id,jobId);
   });
   if(job.mode==="direct"){
     try{return await arrange(req,res,{candidateId:id,jobId,round:"r1",llmConsent:true},true);}
     catch{audit(req,account,"application:pending",id);}
   }
   json(res,201,{pending:true});
 }
 db.exec("CREATE TABLE IF NOT EXISTS applicant_preview(account_id TEXT PRIMARY KEY,ticket TEXT,text TEXT,profile TEXT,expires INTEGER)");
 const purge=()=>run("DELETE FROM applicant_preview WHERE expires<=?",Date.now());
 purge();setInterval(purge,600000).unref();
 return {auth,user,owns,home,admin,edit};
}
