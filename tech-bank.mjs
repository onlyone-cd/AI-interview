import {requirements} from "./job-fit.mjs";
import {readFileSync} from "node:fs";
import {createHash,randomUUID} from "node:crypto";

const read = name => readFileSync(new URL(name, import.meta.url),"utf8");
const refs = JSON.parse(read("./tech-sources.json"));
const levels = ["基础","进阶","专家"];
const seen = new Set();
export const library = read("./tech-questions.txt").trim().split(/^# /m).filter(Boolean).map(block=>{
  const [header,...lines] = block.trim().split(/\r?\n/);
  const [key,...labels] = header.split(" ");
  const title=labels.join(" ");
  if(!refs[key]?.length || !lines.length || lines.length%12!==0) throw Error("题库分组错误 "+key);
  const questions=lines.map((line,i)=>{
    const cols=line.split("|").map(x=>x.trim());
    const [topic,question,followUp,guide,words]=cols;
    if(cols.length!==5 || cols.some(x=>!x)) throw Error("题库字段错误 "+line);
    const normalized=question.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu,"");
    if(seen.has(normalized)) throw Error("重复问题 "+question);
    seen.add(normalized);
    const bankId=key+"-"+createHash("sha256").update(normalized).digest("hex").slice(0,16);
    return {bankId,topic,question,followUp,guide,keywords:words.split(/\s+/),level:1+Math.floor((i%12)/4),slot:i%4};
  });
  return {key,title,questions,refs:refs[key]};
});
import {addedCases} from "./development-bank.mjs";
const groups=new Map(library.map(g=>[g.key,g]));
// 一行一个场景。各难度独立命题，候选人在各轮只遇到其中一个。
const caseFamilies=new Map();
const familyNames=new Set();
for(const block of read("./tech-cases.txt").trim().split(/^# /m).filter(Boolean)){
  const [key,...lines]=block.trim().split(/\r?\n/);
  const group=groups.get(key);
  if(!group)throw Error("未知场景方向 "+key);
  for(const [i,line] of lines.entries()){
    const [name,scene,...parts]=line.split("|");
    const finalProbe=parts.pop();
    if(!name||!scene||!finalProbe||parts.length!==3||familyNames.has(name))throw Error("场景重复或字段缺失 "+line);
    familyNames.add(name);
    const prompts=parts.map(part=>part.split("/")[0]+"？");
    parts.forEach((part,index)=>{
      const [prompt,words]=part.split("/");
      const keywords=words.trim().split(/\s+/);
      const question=scene+"。"+prompts[index];
      const normalized=question.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu,"");
      if(seen.has(normalized)||!prompt||keywords.length<3)throw Error("场景题错误 "+question);
      seen.add(normalized);
      const bankId=key+"-"+createHash("sha256").update(normalized).digest("hex").slice(0,16);
      caseFamilies.set(bankId,key+":"+name);
      const aspect=["解释原因，说明","给出具体步骤，说明","比较可选方案，说明"][index];
      const guide=aspect+keywords.join("、")+"在本场景中的关系，接受等价解法";
      const followUp=index<2?prompts[index+1]:finalProbe;
      group.questions.push({bankId,topic:name+"·"+levels[index],question,guide,keywords,followUp,
        level:index+1,slot:(i+index)%4});
    });
  }
}
export function caseFamily(bankId){return caseFamilies.get(bankId);}
// 以原始题号定位，修订题干不破坏历史去重。HR 修改题目或评分要求后以自定义内容为准。
const standards=JSON.parse(read("./tech-standards.json"));
const oral=JSON.parse(read("./tech-oral.json"));
const indexed=new Map();
for(const q of library.flatMap(g=>g.questions)){
  const ref=standards[q.bankId];
  if(!ref||["answer","plain","alternate","wrong","bonus"].some(k=>!ref[k]?.trim()))throw Error("题目缺少参考 "+q.bankId);
  indexed.set(q.bankId,{q,original:q.question,oldGuide:q.guide});
  const {revision,...examples}=ref;
  if(revision)q.question=revision;
  q.reference=examples;
  q.guide=examples.answer;
  const version=oral[q.bankId];
  // 编辑原题或追问后，旧的口语版失效，避免错题和评分依据错位。
  if(version && version.source===sourceHash(q))q.oral={question:version.question,followUp:version.followUp};
}
for(const {key,q,family} of addedCases){
  if(indexed.has(q.bankId))throw Error("重复题号 "+q.bankId);
  groups.get(key).questions.push(q);
  indexed.set(q.bankId,{q,original:q.question,oldGuide:q.guide});
  caseFamilies.set(q.bankId,family);
}
function sourceHash(q){
  return createHash("sha256").update(q.question+"\n"+q.followUp).digest("hex").slice(0,16);
}
const skillPattern=/\b(?:JavaScript|TypeScript|React|Vue|Node\.js|Java|Python|Go|Redis|MySQL|Kafka|Kubernetes|Docker|Spring(?: Boot)?|Android|iOS|RAG|SQL|HTTP|C\+\+(?!\w)|LLM|PyTorch|Spark|Flink)(?!\w)/gi;
// 入库时固定话术。只使用题目中已有、简历里也逐字出现的技术名，不推断实际使用经历。
export function spokenPlan(questions,resume="",transitions=true){
  resume=String(resume||"");
  const skills=new Set((resume.match(skillPattern)||[]).map(s=>s.toLowerCase()));
  const areas=["推荐系统","订单","库存","支付","退款","优惠券","搜索","语音识别","图像检索","模型训练","数据分析","小程序","日志采集","智能客服","分布式","缓存","数据库","消息队列","自动化测试","微服务","大模型","智能体","文件上传"];
  let linked=false;
  return questions.map((probe,index)=>{
    const q=indexed.get(probe.bankId)?.q;
    if(!q?.oral||probe.question!==q.question||!referenceFor(probe))return probe;
    const {question,followUp}=q.oral;
    const skill=!linked && (question.match(skillPattern)?.find(s=>skills.has(s.toLowerCase())) ||
      areas.find(s=>question.includes(s)&&resume.includes(s)));
    let prefix="";
    if(skill && !/简历|您提到/.test(question)){
      prefix="您的简历里提到了"+skill+"。";
      linked=true;
    }else if(transitions && index===1 && !/^(接下来|再|我们|换)/.test(question)){
      prefix="我们换个场景。";
    }else if(transitions && index===3 && !/^(接下来|再|我们|换)/.test(question)){
      prefix="再来看一个实际问题。";
    }
    const replace=probe.followUp===q.followUp && probe.followUps?.[0]===q.followUp;
    return {...probe,originalQuestion:q.question,question:prefix+question,
      ...(replace?{followUp,followUps:[followUp,...probe.followUps.slice(1)]}:{})};
  });
}
export function referenceFor(probe){
  const entry=indexed.get(probe.bankId);
  if(!entry)return;
  const spoken=probe.originalQuestion===entry.q.question && entry.q.oral && probe.question.endsWith(entry.q.oral.question);
  if(!spoken&&![entry.original,entry.q.question].includes(probe.question))return;
  const guide=probe.rubric?.[3];
  if(guide&&![entry.oldGuide,entry.q.guide].includes(guide))return;
  return {...entry.q.reference,rubric:probe.rubric};
}
const rules=[
  [/测试开发|测开|软件测试|自动化测试|测试工程师|^测试$|\bQA\b|SDET/i,"qa"],
  [/数据分析|商业分析|data analyst|\bBI\b/i,"analytics"],
  [/数据库|\bDBA\b|database engineer/i,"db"],
  [/数据开发|数据工程|数仓|数据仓库|大数据|data engineer/i,"data"],
  [/计算机视觉|图像算法|视觉算法|computer vision|\bCV\b/i,"cv"],
  [/推荐算法|搜索算法|搜广推|推荐系统|排序算法/i,"rec"],
  [/推理|模型部署|AI\s*infra|大模型部署/i,"inference"],
  [/智能体|agent/i,"agent"],[/RAG\b|检索增强/i,"rag"],
  [/(?:大模型|LLM|AIGC).*(?:应用|落地)/i,"rag"],
  [/大模型|LLM|模型训练|微调|NLP/i,"llm"],
  [/机器学习|深度学习|算法工程师|算法开发|数据科学|machine learning/i,"ml"],
  [/\bAI\b|人工智能|AI应用|AI开发|AI工程/i,"rag"],
  [/运维|SRE\b|devops/i,"sre"],[/云原生|kubernetes|k8s|容器平台/i,"cloud"],
  [/android|安卓/i,"android"],[/\biOS\b|苹果客户端/i,"ios"],
  [/react[\s-]*native|\bRN\b/i,"rn"],[/react/i,"react"],[/vue/i,"vue"],[/\bnode(?:\.?js)?\b/i,"node"],
  [/前端|front[ -]?end|javascript|typescript/i,"web"],
  [/java(?!script)|spring\s*boot/i,"java"],[/\bgo(?:lang)?\b/i,"go"],
  [/python|django|fastapi/i,"python"],[/c\+\+|\bcpp\b/i,"cpp"],
  [/后端|后台开发|服务端|服务器开发|全栈|back[ -]?end/i,"backend"]
];
const detect=text=>rules.find(([pattern])=>pattern.test(text))?.[1];
export function matchTech(jd,title){
  const name=(title||jd?.title||"").normalize("NFKC");
  if(/产品经理|客户经理|教师|讲师|培训师|设计师|项目经理|销售工程师|HR\b/i.test(name))return;
  if(/销售|运营|招聘|培训|人事|客服|市场营销/i.test(name) &&
    !/(开发|研发|程序员|架构师|工程师|前端|后端|算法|运维)(?:岗|专家|主管|经理|负责人)?$/i.test(name.trim()))return;
  const key=detect(name) || (/full[ -]?stack/i.test(name)?"backend":undefined);
  const skills=requirements(jd).filter(r=>!r.credential).map(r=>r.label).join(" ");
  if(key==="web")return detectFramework(skills)||key;
  if(key==="backend"){
    const stacks=rules.filter(([re,k])=>["java","python","go","node","cpp"].includes(k)&&re.test(skills));
    return stacks.length===1?stacks[0][1]:key;
  }
  if(key==="rag" && !/RAG|检索增强/i.test(name)){
    if(/Agent|智能体/i.test(skills))return "agent";
    if(!/应用/.test(name) && !/RAG|检索增强|知识库问答/i.test(skills)){
      const specific=rules.find(([re,k])=>["cv","ml","rec"].includes(k)&&re.test(skills));
      if(specific)return specific[1];
      if(/推理优化|模型部署/i.test(skills))return "inference";
      if(/模型训练|微调/i.test(skills))return "llm";
    }
  }
  if(key)return key;
  if(/^(?:高级|资深|初级)?(?:软件工程师|开发工程师|软件开发(?:工程师)?|研发工程师|工程师|程序员|software engineer)$/i.test(name.trim()))return detect(skills)||"backend";
}
function detectFramework(text){
  const matches=rules.filter(([re,k])=>["react","vue"].includes(k)&&re.test(text));
  return matches.length===1?matches[0][1]:undefined;
}
export function specialize(rounds,key,jd,title){
  const name=title||jd?.title||"";
  const skills=[name,...requirements(jd).filter(r=>!r.credential).map(r=>r.label)].join(" ");
  const full=/全栈|full[ -]?stack/i.test(name);
  const stacks=full?["java","python","go","node","cpp","react","vue"]:
    ["backend","java","python","go","node","cpp"].includes(key)?["java","python","go","node","cpp"]:
    ["web","react","vue"].includes(key)?["react","vue"]:[];
  const secondary=rules.filter(([re,k])=>stacks.includes(k)&&k!==key&&re.test(skills)).map(([,k])=>k);
  if(full){
    const front=["web","vue","react"];
    const keys=[key,...secondary];
    if(!keys.some(k=>front.includes(k)))secondary.push("web");
    if(!keys.some(k=>!front.includes(k)))secondary.push("backend");
  }
  if(!key)return rounds;
  return rounds.map((r,i)=>{
    if(r.track && r.track!=="tech")return r;
    const level=r.level||i+1;
    const repeats=rounds.filter(x=>x.track==="tech" && x.level===level).length;
    const focus=["经历核实","核心原理","方案实现","验证与取舍"];
    const subtitle=[key,...secondary].map(k=>groups.get(k).title).join(" + ")+" · "+levels[level-1];
    return {...r,level,track:"tech",family:"软件研发",specialty:key,secondary,repeats,subtitle,focus,
      goal:subtitle+"，考察"+focus.join("、"),
      dimensions:focus.map((name,j)=>({name,weight:[.2,.25,.25,.3][j]}))};
  });
}
const shared={rn:"react",java:"backend",go:"backend",python:"backend",node:"backend",react:"web",vue:"web",
  rag:"agent",agent:"rag",llm:"ml",inference:"llm",rec:"ml",cv:"ml",cloud:"sre",sre:"cloud"};
export function techItems(round){
  const keys=[...new Set([round.specialty,...(round.secondary||[]),shared[round.specialty],"common"].filter(Boolean))];
  // 四轮方案常把终面设为进阶。应急沟通可用于进阶和专家终面，其他题仍按配置难度筛选。
  function eligible(key,q){
    if(!q.stage)return q.level===round.level;
    if(key!==round.specialty)return false;
    if(q.stage==="r3")return round.id==="r3" && round.level>=2;
    return q.level===round.level;
  }
  return keys.flatMap(key=>groups.get(key).questions.filter(q=>eligible(key,q)).map(q=>{
    const common=key==="common";
    const d=common?q.slot:Math.min(q.slot+1,3);
    const {bankId,topic,question,followUp,guide,keywords}=q;
    const weight=common?(d===0?4:1):key===round.specialty||round.secondary?.includes(key)?4:3;
    const probe={bankId,stage:q.stage,question,keywords,intent:"考察"+topic+"的判断依据和实际应用",
      rubric:{4:guide+"。准确完整地说明依据或提供等价解法",3:guide,2:"方向相关，但缺少关键步骤或依据",1:"未说明核心机制或做法明显不可行"},
      followUps:[followUp,"您会怎样验证这个判断？"]};
    return {id:randomUUID(),round:round.id,dimension:round.dimensions[d].name,topic,weight,source:"library",probes:[probe]};
  }));
}

// 同难度多轮共享同一题池，按考点分摊专业题，防止第一轮用尽全部专业题。
const slots=new Map(library.flatMap(g=>g.questions.map(q=>[q.bankId,q.slot])));
export function otherRoundSlot(probe,round){
  if(!(round.repeats>1) || !slots.has(probe.bankId) || probe.bankId.startsWith("common-"))return false;
  return slots.get(probe.bankId)%round.repeats!==round.variant;
}
