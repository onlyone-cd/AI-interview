import {createHash} from "node:crypto";
// Only use requirement matching for planning and evidence attribution, never to score an answer.
const norm=x=>String(x||"").normalize("NFKC").toLowerCase().trim();
const aliases=[["消息队列","消息中间件","mq"],["多线程","并发编程","多线程并发"],["向量检索","向量搜索"],["智能体","agent"],["rag","检索增强生成","检索增强"],["kubernetes","k8s"],["golang","go"],["客户续约","续签","续约"],["客户开发","开发客户","拓客","客户开拓"],["账务核对","对账","账目核对"],["客诉","顾客投诉","客户投诉"],["复购率","复购"],["留存率","留存"],["转化率","转化"]];
const related=[
 [/kafka|rabbitmq|rocketmq|消息队列|消息中间件/i,/消息|消费端|重复投递|投递顺序/],
 [/redis|缓存/i,/缓存|热点键|热键|过期策略/],
 [/mysql|数据库|postgresql|sql/i,/数据库|索引|慢查询|事务隔离|锁等待|批量写入/],
 [/jvm|垃圾回收/i,/堆内存|垃圾回收|Full GC|类加载|内存泄漏|堆外内存/i],
 [/并发|多线程|线程池/,/线程|并发|锁粒度|原子性|同步锁/],
 [/rag|知识库问答|检索增强/i,/检索|文档切分|文本切分|知识入库|引用定位/],
 [/向量检索|向量搜索/,/向量|相似度/],
 [/智能体|agent/i,/工具调用|工具选择|工具参数|规划|工具返回/],
 [/模型训练|微调/,/训练|损失|微调|学习率|样本打包/],
 [/获客|客户开发|拓客/,/商机|新客|线索/],[/回款/,/应收|付款|账期/],
 [/招聘/,/面试|候选人|用人标准/],[/报表/,/账务|凭证|台账/],[/排班/,/人手|缺人|调度/]
];
function exact(text,label){
 const s=norm(text),k=norm(label);
 if(!k)return false;
 if(!/[a-z]/.test(k))return s.includes(k);
 let i=s.indexOf(k);
 while(i>=0){
  if(!/[a-z0-9]/.test(s[i-1]||"")&&!/[a-z0-9]/.test(s[i+k.length]||""))return true;
  i=s.indexOf(k,i+1);
 }
 return false;
}
export function mentioned(text,label){
 return (aliases.find(a=>a.includes(norm(label)))||[label]).some(k=>exact(text,k));
}
const optional=/优先|加分项?|更佳|非必需|非必选|可选|无需|不要求|不需要|不限经验|不作要求|非硬性/;
const chunks=text=>String(text).split(/[。；;，,\n]|、(?=掌握|精通|了解|熟悉|要求|必须|负责|具备|无需|不要求|不需要)/).map(x=>x.trim()).filter(Boolean);
const blocked=/性别|年龄|婚育|民族|籍贯|薪资|福利|五险|双休/;
const credentialPattern=/年.*经验|工作年限|学历|本科|硕士|博士|证书|资格证|商业项目经验|行业经验|工作经验/;
// 防止从整篇 JD 提取的关键词把非必备项重新加回，兼容旧的结构化档案。
export function requiredProfile(jd,text=""){
 if(!jd)return jd;
 const explicit=chunks(text);
 const negative=[...explicit,...(jd.mustHave||[]).flatMap(chunks),...(jd.responsibilities||[]).flatMap(chunks),...(jd.keywords||[]).flatMap(chunks)]
  .filter(x=>optional.test(x)||blocked.test(x));
 for(const raw of jd.niceToHave||[]){
  const clauses=chunks(raw);
  negative.push(...(clauses.some(s=>optional.test(s))?clauses.filter(s=>optional.test(s)):clauses));
 }
 const positive=explicit.filter(x=>!optional.test(x)&&!blocked.test(x));
 const allowed=x=>!negative.some(n=>mentioned(n,x))||positive.some(n=>mentioned(n,x));
 const clean=arr=>(arr||[]).flatMap(chunks).filter(s=>!optional.test(s)&&!blocked.test(s)&&allowed(s));
 return {...jd,mustHave:clean(jd.mustHave),responsibilities:clean(jd.responsibilities),keywords:clean(jd.keywords)};
}
export function requirements(jd){
 jd=requiredProfile(jd);
 const result=[];
 for(const [field,kind,priority] of [["mustHave","必备",3],["responsibilities","职责",2],["keywords","技能",1]]){
  for(const raw of jd?.[field]||[]){
   for(const part of String(raw).split(/[。；;，,\n]/)){
    if(!part.trim())continue;
    for(let label of part.split(/、|以及|(?<=[a-zA-Z0-9+#\u4e00-\u9fff]{2})\s*(?:和|(?<!参)与)\s*(?=[a-zA-Z0-9+#\u4e00-\u9fff]{2})/)){
     const credential=credentialPattern.test(label)||/^\s*\d+\s*年(?:及以上|以上|以下|以内|起)/.test(label)||/(?:等|相关|类)专业(?:毕业|优先|要求)?$/.test(part.trim());
     label=label.trim().replace(/^(?:(?:岗位职责|任职要求|工作内容|核心技能|技能要求|要求|负责|参与|推动|熟悉|熟练掌握|熟练使用|掌握|精通|了解|具备|能够|熟练|使用|独立完成|必须|有较强的|具有|日常|主要负责|并负责)[：:\s]*)+/,"").replace(/的?相关经验$|的?能力$|等技术$/,"").trim();
     if(label.length<2||label.length>80||/^(开发|经验|能力|相关|业务|工作|项目|负责|管理|要求)$/.test(label))continue;
     if(field==="keywords" && (result.some(r=>mentioned(r.label,label))))continue;
     if(result.some(r=>mentioned(r.label,label)&&mentioned(label,r.label)))continue;
     const duty=field==="mustHave"&&/^(?:主要)?(?:负责|参与|推动)/.test(raw)&&!/要求|必须/.test(part);
     result.push({label,kind:credential?"资历":duty?"职责":kind,priority:duty?2:priority,credential});
    }
   }
  }
 }
 return result.sort((a,b)=>b.priority-a.priority);
}
// 简历引文和转场不能证明该知识点真的被问到。
function coreQuestion(p){
 if(p.fromIntro||p.transfer||p.kind==="intro")return "";
 const question=p.originalQuestion||p.question||"";
 return question.replace(/^简历里提到「[^」]*」[，。]?\s*(?:结合这段经历，)?/,"")
  .replace(/^您的简历里提到了[^。]*。/,"");
}
// 开发岗的职责通常比具体故障更宽。只对内置专业题匹配，不能由此推定候选人已掌握技能。
const developmentTopics=[
 [/文件导入|数据导入|文件解析/,/导入编码|BOM首列|CSV|空白字段|空值与零|字符集转换/],
 [/接口开发|接口设计|接口维护|订单接口/,/接口版本|枚举扩展|PATCH|幂等|条件更新|请求合并|参数转换|校验分组|Jackson/],
 [/故障排查|排查故障|线上故障/,/队列积压|重试风暴|连接池|长尾延时|资源泄漏|堆快照|GC停顿|线程栈/],
 [/服务监控|可观测性/,/健康探针|指标基数|日志采样|链路追踪|健康检查|日志上下文/],
 [/文档切分|文档分段/,/文档分段|多语言切分|表格切分|标题层级|PDF多栏/],
 [/评估回答|回答质量|问答评估/,/生成忠实度|引文一致性|评审偏差|误拒率|多轮一致性/],
 [/重排/,/重排截断|排名指标|混合融合|多样性召回/]
];
export function relevance(req,p){
 if(req.credential)return 0;
 const text=[p.topic,coreQuestion(p)].join(" ");
 if(mentioned(text,req.label))return 3;
 if((p.keywords||[]).some(k=>k.length>=2&&mentioned(k,req.label)))return 2;
 if(/^(backend|java|rag)-/.test(p.bankId)&&developmentTopics.some(([d,t])=>d.test(req.label)&&t.test(p.topic)))return 1;
 return related.some(([test,match])=>test.test(req.label)&&match.test(text))?1:0;
}
export function priority(reqs,p){
 return Math.max(0,...reqs.map(r=>{const hit=relevance(r,p);return hit?r.priority*3+hit:0;}));
}
export function backgroundIntro(intro,jd,resume,role,years=0){
 const reqs=requirements(jd).filter(r=>!r.credential);
 // 岗位的一条要求没有命中，不能据此认定候选人是新人或转行。
 if(Number(years)>0){
   if(reqs.length&&!reqs.some(r=>mentioned(resume,r.label))&&/转岗|转行|跨行转型/.test(resume))
     return {...intro,background:true,question:"请用一到两分钟介绍一下您的工作经历，以及您为应聘这个岗位做过的准备。"};
   return intro;
 }
 if(reqs.some(r=>mentioned(resume,r.label)))return intro;
 const missing=reqs.filter(r=>!mentioned(resume,r.label));
 if(!missing.length)return intro;
 return {...intro,background:true,question:"请用一到两分钟介绍一下您的主要经历。工作、自学或实践中与岗位相关的内容都可以讲。"};
}

const automatic=p=>["library","template"].includes(p.source);
export function focusPlan(plan,jd,round,history=[]){
 const reqs=requirements(jd).filter(r=>!r.credential&&r.label.length<=35);
 if(!reqs.length||round.track==="executive"||(!round.specialty&&round.track==="tech")||(!round.specialty&&round.id==="r3"))return plan;
 const prior=history.map(h=>[coreQuestion(h),h.requirement].join(" ")).join(" ");
 const available=reqs.filter(r=>!mentioned(prior,r.label));
 const used=new Set();
 const result=plan.map(p=>{
  const r=reqs.find(t=>!used.has(t)&&mentioned(coreQuestion(p),t.label));
  if(!r)return p;
  used.add(r);
  return {...p,requirement:r.label};
 });
 // Only fill uncovered gaps in automatic plans. Never replace HR questions or the project opener.
 for(const r of available){
  if(used.has(r))continue;
  const candidates=result.filter((p,i)=>i>0&&automatic(p)&&!p.requirement&&!p.isProject&&!p.kind&&!p.bankId?.startsWith("reserve-")&&(!round.specialty||p.originalQuestion));
  const match=candidates.find(p=>relevance(r,p)>0 && (round.specialty||!p.question.includes("「")));
  const p=match||candidates.find(x=>!round.specialty&&x.dimension!==round.dimensions[0].name)||
    candidates.find(x=>x.dimension==="方案实现"&&!priority(reqs,x))||
    candidates.find(x=>x.dimension==="验证与取舍"&&!priority(reqs,x))||
    candidates.find(x=>{
     // 只挪用已被其他题覆盖的考点，不牺牲还未安排的要求。
     if(!round.specialty||r.priority<2||!["方案实现","验证与取舍"].includes(x.dimension))return false;
     const hits=reqs.filter(t=>relevance(t,x)>0);
     return hits.length>0&&hits.every(t=>used.has(t));
    });
  if(!p)continue;
  const label=r.label;
  if(match&&round.specialty&&p.originalQuestion){
   const core=p.question.replace(/^(?:您的简历里提到了[^。]+|我们换个场景|再来看一个实际问题)。/,"");
   result[result.indexOf(p)]={...p,question:"请结合「"+label+"」来分析。"+core,requirement:label};
  }else{
   const n=round.dimensions.findIndex(d=>d.name===p.dimension);
   const techTasks=["","能举一个实际使用的例子，说明它解决了什么问题吗？","如果要在项目里落地，您会怎么实现，又怎样验证效果？","在高负载或资源有限的条件下，您会如何取舍，怎么验证方案可靠？"];
   const task=round.specialty?(n===3?"如果实际效果不如预期，您会怎么验证和排查？":techTasks[round.level]||techTasks[2]):
    n===2?"您会怎么判断这项工作有没有达到预期，能举个例子吗？":
    n===3?"如果协作方对交付结果有不同理解，您会怎么确认和沟通？":
    round.id==="r2"?"如果执行中出现偏差，您会如何定位问题并控制风险？":"接到这项任务后，您会先做什么，为什么？";
   const question="围绕岗位要求「"+label+"」，"+task;
   const followUp="能用一个具体例子解释您的判断依据吗？";
   const bankId="jd-"+createHash("sha256").update(question).digest("hex").slice(0,16);
   if(history.some(h=>h.bankId===bankId||h.topic===label)||result.some(x=>x!==p&&x.topic===label))continue;
   result[result.indexOf(p)]={id:bankId,bankId,source:"duty",business:true,dimension:p.dimension,category:p.category,topic:label,
    question,requirement:label,followUp,followUps:[followUp,"如果条件发生变化，您会怎么调整？"],keywords:[label],
    rubric:{4:"围绕"+label+"准确说明具体行动、依据及适用条件",3:"方案具体可行，能解释理由",2:"有思路但缺少关键依据",1:"没有说明可行做法"}};
  }
  used.add(r);
  if(round.specialty&&result.filter(x=>x.source==="duty").length>=2)break;
 }
 return result;
}
// 同岗同轮只换题面，不剔除整个考点。不同轮次的去重仍由 selectQuestions 处理。
const situations=[
 "接手时，上一位同事只留下了部分记录。您先核实什么，怎样确认没有遗漏？",
 "同一件事，两份记录给出的结果不一致。您会拿什么证据判断，接下来怎么处理？",
 "原计划的时间缩短了一半。哪些步骤不能省，您如何判断结果仍然合格？",
 "已经通过验收，但使用方反馈问题还在。您会怎样复查并确认原因？",
 "有一项关键条件临时无法满足。您会如何调整做法，怎么向相关方说明风险？",
 "同事认为沿用上次的做法就够了。您要先检查哪些条件，什么情况会让您改变决定？"
];
const normalizeQuestion=x=>String(x||"").replace(/[\s\p{P}]/gu,"").replaceAll("你","您");
const tasksByTopic=[
 [/消息队列|消息中间件|Kafka|RabbitMQ/i,"订单处理成功后，同一条消息又送到了。您会如何判断原因，怎样验证不会重复处理？"],
 [/事务管理|事务回滚/,"订单状态变了，库存却没扣成功。您会从哪里排查，怎么验证修复能覆盖中途失败的情况？"],
 [/Redis|缓存一致性/i,"商品改价后，部分用户仍看到旧价格。您会如何确认是否与缓存有关，并验证修复结果？"],
 [/RAG|知识库问答|检索增强/i,"两份手册对同一问题的说法不同，系统总是引用旧版。您会从哪里排查，如何证明改动有效？"],
 [/向量检索/,"两款产品的型号只差一位数字，检索结果却经常混在一起。您会怎么判断原因，如何检查改进效果？"],
 [/对账|账务核对/,"月末对账时，银行流水和账面余额相差一笔款项。您会如何找出差异，并确认它已经处理完毕？"],
 [/费用核算/,"一笔费用跨了两个核算期间，业务部门希望全部计入本月。您会查哪些材料，如何作出判断？"],
 [/编制报表/,"报表总额与明细汇总不一致，今天就要上报。您会怎么定位问题并复核修改后的报表？"],
 [/客户开发|开发客户/,"口头表示感兴趣的客户里，您会优先跟进哪一类？请结合个人实践或假设场景说明如何判断跟进是否有效。"],
 [/回款/,"客户说已经付款，财务却没有查到入账记录。您准备怎样核实，下一步怎么跟进？"],
 [/续约|续签/,"老客户表示只有降价才会续约。您会先核实什么，如何决定下一步方案？"],
 [/等保|等级保护/,"等保整改已经提交了截图，但现场抽查发现配置与截图不一致。您会如何确定差距范围，并判断整改是否完成？"],
 [/访问控制|权限管理/,"一名员工调岗后仍能操作原部门的系统，负责人说是为了方便交接。您会核查哪些记录，怎么判断权限是否合理？"],
 [/日志审计|堡垒机/,"堡垒机显示一条高风险操作，业务方却说当时没人登录。您会如何核实操作人和实际影响？"],
 [/工作底稿|评估方案/,"同事把一个风险项标为已关闭，复核人却无法从底稿复现结论。您会检查哪些材料，如何让结论可复核？"],
 [/风险评估/,"同一项风险出现在两个业务系统中，两个负责人给出的等级却不同。您会怎样核实，并说明最终定级的依据？"],
 [/整改推动|风险整改/,"业务部门申请延期处理一项高风险问题。您会怎样判断能否延期，如何跟踪到问题真正解决？"],
 [/现场核查/,"现场检查记录与系统导出的数据不一致，您会怎样查明原因并保留核查依据？"],
 [/第三方|外包/,"外包服务商临时更换了驻场人员，您会重新核查哪些准入条件，如何决定能否继续提供服务？"]
];
export function jobPlan(plan,jd,round,previous=[],alternatives=[],otherRounds=[]){
 const reqs=requirements(jd).filter(r=>!r.credential);
 if(!reqs.length)return plan;
 const used=new Set(previous.flatMap(x=>[x.question,x.originalQuestion].filter(Boolean).map(normalizeQuestion)));
 for(const h of otherRounds)used.add(normalizeQuestion(h.question));
 const topics=new Set(previous.map(x=>x.topic));
 const covered=new Set(plan.flatMap(p=>reqs.filter(r=>relevance(r,p)).map(r=>r.label)));
 const missing=reqs.filter(r=>!covered.has(r.label));
 const pool=[...missing,...reqs.filter(r=>covered.has(r.label))];
 const seen=new Set();
 return plan.map((p,i)=>{
   const human=["edited","import"].includes(p.source);
   const fixed={...p,jobAnchored:true};
   if(human)return fixed;
   const matches=reqs.filter(r=>relevance(r,p)>0);
   const fallback=!matches.length&&!p.requirement&&
     (p.source==="resume"||(!["jd","duty"].includes(p.source)&&
       (p.isProject||["个人贡献","职责核实","交付验收","信息交接","问题解决","效果核实"].includes(p.topic)||
        (round.specialty&&round.track!=="executive"&&!round.secondary?.length))));
   const label=fallback?pool.shift()?.label||reqs[i%reqs.length].label:
     (p.source==="template"&&p.topic==="场景决策"?p.requirement||reqs[0].label:p.topic||p.requirement);
   const repeated=topics.has(p.topic)||[p.question,p.originalQuestion].some(x=>x&&used.has(normalizeQuestion(x)));
   const polite=text=>text.replace(/你(?!们)/g,"您").replaceAll("你们","您所在的团队");
   if(!fallback&&!repeated)return {...fixed,question:polite(p.question)};
   if(repeated&&!fallback){
     const other=alternatives.find(x=>x.kbId&&x.topic===p.topic&&x.dimension===p.dimension&&x.question!==p.question&&
       x.kbId===p.kbId&&!used.has(normalizeQuestion(x.question))&&x.question!==p.originalQuestion);
     if(other)return {...other,jobAnchored:true,question:polite(other.question)};
   }

   const n=round.dimensions.findIndex(d=>d.name===p.dimension);
   const tasks=[
     "请用一次工作或个人实践说明您做了什么，如何确认结果。也可以讲讲遇到这项任务时您会怎样处理。",
     "您会依据什么做判断？请举一个原本的做法不适用的例子。",
     "请从接到任务开始，说说您准备怎么做，如何检查结果。",
     "如果执行结果没有达到预期，您怎么找原因，又如何验证调整有效？"
   ];
   let task=tasks[n]||tasks[2];
   const prefix="以「"+label+"」为例，";
   if(!fallback||used.has(normalizeQuestion(prefix+task))||seen.has(label)){
     const options=situations.map((_,j)=>situations[(i+j)%situations.length]);
     task=options.find(t=>!used.has(normalizeQuestion(prefix+t)))||task;
   }
   seen.add(label);
   const aspect=["交接核实","证据比对","时间取舍","验收复查","约束变化","方案适用性"][situations.indexOf(task)]||
     ["实操验证","判断依据","执行步骤","偏差排查"][n]||"执行步骤";
   const baseline=["实操验证","判断依据","执行步骤","偏差排查"][n]||"执行步骤";
   const topic=fallback?label+" · "+(otherRounds.length?aspect:baseline):p.topic;
   const special=tasksByTopic.find(([pattern])=>pattern.test(label))?.[1];
   const specific=special&&(fallback&&!mentioned(special,label)?prefix:"")+special;
   const question=specific&&!used.has(normalizeQuestion(specific))?specific:prefix+task;
   used.add(normalizeQuestion(question));
   const id="jd-"+createHash("sha256").update([round.id,p.dimension,topic,question].join("|")).digest("hex").slice(0,16);
   const followUps=["您刚才这个判断有什么依据？","如果条件改变，您会怎么验证原来的做法仍然有效？"];
   return {id,bankId:id,kbId:fallback?undefined:p.kbId,source:"duty",business:true,jobAnchored:true,
     dimension:p.dimension,category:p.category,topic,requirement:fallback?label:p.requirement,
     question,scenario:question!==prefix+tasks[0],isProject:question===prefix+tasks[0],keywords:[label],level:round.level,followUps,followUp:followUps[0],
     rubric:{4:"围绕"+label+"给出准确的判断、依据和针对本情境的可行做法，能说明如何核实",
       3:"能给出符合条件的做法并解释理由",2:"方向相关但缺少关键步骤或依据",1:"仅罗列术语或介绍经历，未解释如何处理"}};
 });
}

// 零追问的一面把必要信息放在同一道题中。保留人工题和其他专用题的原意。
export function singleTurnExperience(p,round){
 if(!p||round?.followUps!==0||!automatic(p)||round.level>1||
    !["个人贡献","职责核实","经验迁移"].includes(p.topic))return p;
 if(p.transfer){
  const anchor=p.question.match(/^就「[^」]+」来说，/)?.[0];
  if(!anchor)return p;
  return {...p,singleTurn:true,question:anchor+"请举一个工作、自学或练习中的例子，讲讲您自己做了什么，换到这个岗位需要怎样调整？"};
 }
 if(!p.isProject&&p.dimension!=="经历核实")return p;
 const lead=p.question.match(/^简历里提到「[^」]+」[，。]/)?.[0]||"";
 return {...p,singleTurn:true,question:lead+"请选一件您亲手做过的事，说说具体做法和您怎么确认结果。学习或个人项目也可以。"};
}
export function adaptBackground(plan,spare,answer,jd){
 if(plan[1]?.jobAnchored)return;
 if(plan[0]?.kind!=="intro"||!answer||answer==="[已跳过]")return;
 const reqs=requirements(jd);
 const match=p=>[p.topic?.split("·")[0],p.requirement,...(p.keywords||[])].some(t=>t?.length>=2&&mentioned(answer,t));
 for(let i=2;i<plan.length;i++){
  const p=plan[i];
  if(!automatic(p)||match(p)||p.requirement)continue;
  const j=spare.findIndex(x=>x.dimension===p.dimension&&x.source===p.source&&priority(reqs,x)>=priority(reqs,p)&&match(x));
  if(j>=0)[plan[i],spare[j]]=[spare[j],p];
 }
 const first=plan[1];
 if(!first||!["个人贡献","职责核实"].includes(first.topic)||!automatic(first))return;
 if(/转行|转岗|跨行|自学|个人项目|课程|练习|没.{0,6}(经验|做过|接触|工作)|刚接触/.test(answer)){
  const task=reqs.find(r=>!r.credential&&r.label.length<=25&&plan[0].question.includes(r.label))||reqs.find(r=>!r.credential&&r.label.length<=25);
  if(!task)return;
  plan[1]={...first,pointRule:null,bankId:undefined,originalQuestion:undefined,requirement:undefined,topic:"经验迁移",transfer:true,
    question:"就「"+task.label+"」来说，您能举一个工作、学习或个人实践中的例子，说明哪些做法可以用到这里吗？",
    keywords:[],intent:"结合既有经验解释可迁移的行动和适用条件",
    rubric:{4:"能结合具体经历解释可迁移的做法及适用边界",3:"能说明具体做法和迁移理由",2:"有相关思路但缺少依据",1:"未能解释做法"},
    followUp:"换到这个岗位后，您觉得哪里需要调整？",followUps:["换到这个岗位后，您觉得哪里需要调整？","怎么判断调整有效？"]};
 }
}

// Derive from the frozen JD and completed main questions, never from resume mentions or follow-up hints.
export function coverage(jd,plan,report,answers){
 const rows=requirements(jd).map(r=>({...r,items:[]}));
 for(const [index,t] of (report?.questions||[]).entries()){
  const a=answers.find(x=>x.id===t.answerId&&!x.is_follow_up&&x.answer?.trim());
  const p=plan?.plan?.find(p=>p.question===t.question&&(p.topic||p.category)===t.topic);
  if(!p||p.transfer||p.fromIntro||p.kind==="intro")continue;
  const core=coreQuestion(p);
  const matches=rows.filter(r=>!r.credential&&(mentioned(core,r.label)||(r.label===p.requirement&&p.question.includes("请结合「"+r.label+"」来分析。"))));
  for(const r of matches){
   const skipped=t.judgedBy==="skip"||a?.answer==="[已跳过]";
   const status=skipped?"已跳过":!a||t.score==null?"待复核":matches.length>1?"需分项核实":t.score<3?"需加强":"有达标证据";
   r.items.push({number:index+1,answerId:a?.id,status});
  }
 }
 for(const r of rows){
  const statuses=new Set(r.items.map(t=>t.status));
  r.status=r.credential?"资历另核":r.items.length&&!r.items.some(x=>x.answerId)?"缺少作答记录":statuses.has("有达标证据")&&statuses.has("需加强")?"证据不一致":
    ["待复核","需分项核实","需加强","有达标证据","已跳过"].find(x=>statuses.has(x))||"未考察";
 }
 const total=rows.filter(r=>!r.credential).length;
 const covered=rows.filter(r=>r.items.some(x=>x.answerId&&x.status!=="已跳过")).length;
 return {rows,total,covered,percent:total?Math.round(covered*100/total):null};
}

