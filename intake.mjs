import {mentioned,requiredProfile} from "./job-fit.mjs";
// 简历 / JD 结构化解析与题单生成。
// 有可用大模型时全部走模型；模型不可用或调用失败时退化为规则抽取，
// 保证「没有 Key 也能跑通一场面试」。
import { randomUUID } from "node:crypto";

// 规则抽取用的岗位技能词表。
const SKILL_TERMS = [
  "客户开发","回款","成交","销售","续约","预算","对账","结算","审计","报表","核算","排班","门店","客诉","库存","采购","供应链","质检","教学","教研","招聘","绩效","运营","转化","复购","投放","客服","回访",
  "Java", "Spring Boot", "Spring Cloud", "Spring", "MyBatis", "JVM", "JUC", "Netty",
  "MySQL", "PostgreSQL", "Oracle", "Redis", "MongoDB", "Elasticsearch", "ClickHouse",
  "Kafka", "RabbitMQ", "RocketMQ", "Pulsar", "Dubbo", "gRPC", "Nacos", "ZooKeeper",
  "Docker", "Kubernetes", "K8s", "Jenkins", "Prometheus", "Grafana", "SkyWalking",
  "Linux", "Nginx", "Tomcat", "Git", "Maven", "Gradle", "CI/CD", "DevOps",
  "Python", "Go", "Golang", "C++", "Node.js", "TypeScript", "JavaScript", "React", "Vue",
  "MySQL 分库分表", "分库分表", "读写分离", "缓存", "消息队列", "分布式事务", "限流", "熔断",
  "高并发", "高可用", "微服务", "领域驱动", "DDD", "性能优化", "幂等", "一致性",
  "大数据", "Flink", "Spark", "Hive", "数据仓库", "机器学习", "算法", "推荐系统",
  "AWS", "阿里云", "腾讯云", "S3", "Lambda", "Kinesis", "ClickHouse", "Airflow"
];

const DEGREE_WORDS = ["博士", "硕士", "研究生", "本科", "学士", "大专", "专科"];
const SENIORITY_WORDS = ["实习生", "应届", "初级", "中级", "高级", "资深", "专家", "架构师", "技术负责人", "Tech Lead", "Leader", "主管", "经理"];

const unique = (list) => [...new Set(list.filter(Boolean))];
const clampList = (value, max, maxLength = 40) => (Array.isArray(value) ? value : [])
  .map((item) => (typeof item === "string" ? item : item?.name || item?.text || ""))
  .map((item) => String(item).replace(/\s+/g, " ").trim().slice(0, maxLength))
  .filter(Boolean)
  .slice(0, max);

function yearsFromText(text) {
  const explicit = text.match(/(\d{1,2})\s*年(?:以上)?(?:的)?(?:工作|开发|研发|从业|项目)?经验/);
  if (explicit) return Number(explicit[1]);
  const ranges = [...text.matchAll(/(20\d{2})[.\-/年]\s*(\d{1,2})?\s*[-–—~至]+\s*(20\d{2})?[.\-/年]?\s*(\d{1,2})?/g)];
  if (ranges.length) {
    let months = 0;
    for (const [, startYear, startMonth, endYear, endMonth] of ranges) {
      const from = Number(startYear) * 12 + Number(startMonth || 1);
      const to = (Number(endYear) || new Date().getFullYear()) * 12 + Number(endMonth || 1);
      if (to > from) months += Math.min(to - from, 240);
    }
    if (months >= 6) return Math.round((months / 12) * 10) / 10;
  }
  return 0;
}

export function fallbackResumeProfile(text) {
  const flat = text.replace(/\s+/g, " ");
  const skills = unique(SKILL_TERMS.filter((term) => new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*"), "i").test(flat)));
  const seniority = SENIORITY_WORDS.find((word) => flat.includes(word)) || "";
  const degree = DEGREE_WORDS.find((word) => flat.includes(word)) || "";
  const projects = [...text.matchAll(/(?:项目名称|项目)[：:\s]*([^\n，。；]{4,40})/g)]
    .map((match) => match[1].trim())
    .slice(0, 4);
  return {
    name: (text.match(/(?:姓\s*名|姓名)[：:\s]*([\u4e00-\u9fa5]{2,4})/) || [])[1] || "",
    years: yearsFromText(flat),
    seniority,
    degree,
    skills: skills.slice(0, 20),
    projects: unique(projects).map((name) => ({ name, summary: "", metrics: [] })),
    highlights: text.split(/[。\n；]/).map(x => x.trim()).filter(x =>
      x.length >= 5 && x.length <= 70 && /负责|提升|降低|完成|主导|达成|参与|推动|改进|节省|优化/.test(x)
      && !/姓名|电话|邮箱|住址|@|\d{8}/.test(x)).slice(0,5),
    gaps: skills.length ? [] : ["建议核实主要职责和实际工作成果"],
    method: "rule"
  };
}

const RESUME_SCHEMA = `{"name":"姓名或空字符串","years":工作年限数字,"seniority":"职级如高级/资深或空","degree":"最高学历或空","skills":["岗位技能关键词，最多15个"],"projects":[{"name":"项目名","role":"担任角色","summary":"一句话说清做了什么、规模多大","metrics":["可量化的结果，如QPS 8000、耗时降60%"]}],"highlights":["简历里最值得深挖的3-5个点"],"gaps":["简历里缺失或含糊、面试需要核实的地方"]}`;

export function sanitizeResumeProfile(raw, text) {
  const base = fallbackResumeProfile(text);
  if (!raw || typeof raw !== "object") return base;
  const projects = (Array.isArray(raw.projects) ? raw.projects : [])
    .filter((item) => item && typeof item === "object")
    .slice(0, 6)
    .map((item) => ({
      name: String(item.name || "").slice(0, 60),
      role: String(item.role || "").slice(0, 40),
      summary: String(item.summary || "").slice(0, 200),
      metrics: clampList(item.metrics, 5, 80)
    }))
    .filter((item) => item.name || item.summary);
  return {
    name: String(raw.name || "").slice(0, 20),
    years: Number.isFinite(Number(raw.years)) ? Math.max(0, Math.min(40, Number(raw.years))) : base.years,
    seniority: String(raw.seniority || "").slice(0, 20) || base.seniority,
    degree: String(raw.degree || "").slice(0, 20) || base.degree,
    skills: clampList(raw.skills, 15, 30).length ? clampList(raw.skills, 15, 30) : base.skills,
    projects: projects.length ? projects : base.projects,
    highlights: clampList(raw.highlights, 5, 120).length ? clampList(raw.highlights, 5, 120) : base.highlights,
    gaps: clampList(raw.gaps, 5, 120),
    method: "llm"
  };
}

/**
 * 简历结构化。llm 为可选的 async (instructions, input) => object。
 */
export async function parseResumeProfile(text, { llm, timeoutMs = 45000 } = {}) {
  if (!llm) return fallbackResumeProfile(text);
  try {
    const raw = await withTimeout(llm(
      `你是招聘专员，负责把简历整理成结构化档案。只输出 JSON，格式为 ${RESUME_SCHEMA}。
要求：skills 提取专业技能、业务方法和工具，不限行业；projects 包括工作、实习和项目经历， 最多 5 个，按重要性排序；metrics 只写简历里真实出现的数字，没写就留空数组，禁止编造。
highlights 用来指导后续面试提问，要指向「简历说了但没说透」的地方。gaps 写面试必须核实的空白点。`,
      `简历原文：\n${text.slice(0, 12000)}`
    ), timeoutMs);
    return sanitizeResumeProfile(raw?.resume || raw, text);
  } catch {
    // 模型超时或返回异常时不能让整场面试挂掉，直接退规则版。
    return { ...fallbackResumeProfile(text), method: "rule-fallback" };
  }
}

const JD_SCHEMA = `{"title":"岗位名称","level":"职级或空","mustHave":["硬性要求，最多8条"],"niceToHave":["加分项，最多6条"],"responsibilities":["职责，最多6条"],"keywords":["面试应重点考察的技术或能力关键词，最多12个"],"teamContext":"团队或业务背景一句话"}`;

export function fallbackJdProfile(text, fallbackTitle = "") {
  const flat = text.replace(/\s+/g, " ");
  const keywords = unique(SKILL_TERMS.filter(term => mentioned(flat,term)));
  const lines = text.split("\n").map((line) => line.replace(/^\s*(?:(?:\d+[.、)）]|[-•·*])\s*)?/, "").trim()).filter((line) => line.length >= 3);
  const requirementLines=lines.flatMap(line=>line.split(/[。；;]/)).map(s=>s.trim()).filter(line=>
    /(熟悉|掌握|精通|了解|具备|要求|负责|参与|优先|推动|职责|必须|需有|能够|技能|擅长|经验)/.test(line)||
    (line.length<=60&&/[、]/.test(line)&&!/(福利|薪资|保险|补贴|地址|待遇)/.test(line)));
  return requiredProfile({
    title: fallbackTitle || (text.match(/(?:岗位名称|职位)[：:\s]*([^\n]{2,30})/) || [])[1] || "",
    level: SENIORITY_WORDS.find((word) => flat.includes(word)) || "",
    mustHave: requirementLines.filter(line=>!/^(负责|参与|推动)/.test(line)||/要求|必须/.test(line)).slice(0, 8),
    niceToHave: requirementLines.filter((line) => /优先|加分|更好/.test(line)).slice(0, 6),
    responsibilities: requirementLines.filter((line) => /负责|参与|推动/.test(line)).slice(0, 6),
    keywords: keywords.slice(0, 12),
    teamContext: "",
    method: "rule"
  },text);
}

function sanitizeJdProfile(raw, text, fallbackTitle) {
  const base = fallbackJdProfile(text, fallbackTitle);
  if (!raw || typeof raw !== "object") return base;
  const keywords = clampList(raw.keywords, 12, 30);
  return {
    title: String(raw.title || "").slice(0, 40) || base.title,
    level: String(raw.level || "").slice(0, 20) || base.level,
    mustHave: clampList(raw.mustHave, 8, 160).length ? clampList(raw.mustHave, 8, 160) : base.mustHave,
    niceToHave: clampList(raw.niceToHave, 6, 160),
    responsibilities: clampList(raw.responsibilities, 6, 160).length ? clampList(raw.responsibilities, 6, 160) : base.responsibilities,
    keywords: keywords.length ? keywords : base.keywords,
    teamContext: String(raw.teamContext || "").slice(0, 200),
    method: "llm"
  };
}

export async function parseJdProfile(text, { llm, title = "", timeoutMs = 45000 } = {}) {
  if (!llm) return fallbackJdProfile(text, title);
  try {
    const raw = await withTimeout(llm(
      `你是跨行业招聘面试官，负责把 JD 拆成可考察的结构。只输出 JSON，格式为 ${JD_SCHEMA}。
要求：mustHave 是可判定的硬要求（专业技能、年限、领域经验），不要把公司福利写进去；
keywords 是后续出题要覆盖的点，必须是岗位专业名词或能力项，不要写整句；
仅提取 JD 明示要求。加分项放在 niceToHave，不计入必备技能；不要将明确无需的条件加入任何要求。`,
      `岗位名称：${title || "未填写"}\nJD 原文：\n${text.slice(0, 10000)}`
    ), timeoutMs);
    return requiredProfile(sanitizeJdProfile(raw?.job || raw, text, title),text);
  } catch {
    return { ...fallbackJdProfile(text, title), method: "rule-fallback" };
  }
}

const PLAN_SCHEMA = `{"questions":[{"category":"项目深挖|专业能力|场景设计|团队协作|岗位匹配","question":"问题原文，40-90字，第二人称","keywords":["评分要点关键词，4-6个"],"followUp":"若候选人答得空泛时的追问方向，不超过40字"}]}`;

function sanitizeQuestionPlan(raw, context) {
  const items = (Array.isArray(raw?.questions) ? raw.questions : [])
    .filter((item) => item && typeof item.question === "string" && item.question.trim().length >= 8)
    .slice(0, context.count)
    .map((item, index) => ({
      id: `${context.prefix}${String(index + 1).padStart(2, "0")}`,
      category: ["项目深挖", "专业能力", "场景设计", "团队协作", "岗位匹配"].includes(item.category) ? item.category : "专业能力",
      question: item.question.trim().slice(0, 200),
      keywords: clampList(item.keywords, 6, 20).length ? clampList(item.keywords, 6, 20) : context.fallbackKeywords.slice(0, 4),
      followUp: String(item.followUp || "").slice(0, 80) || "请补充具体做法、数据以及失败时的处理方式。"
    }));
  // 题量不足时用兜底题补齐，避免面试中途没题可出。
  if (items.length < context.count) {
    const padding = fallbackQuestionPlan(context).filter((question) => !items.some((item) => item.question === question.question));
    items.push(...padding.slice(0, context.count - items.length));
  }
  return items;
}

export function fallbackQuestionPlan({ jd, resume, role, count = 5, prefix = "Q" }) {
  const skills = unique([...(jd?.keywords || []), ...(jd?.mustHave || []).flatMap((line) => SKILL_TERMS.filter((term) => line.toLowerCase().includes(term.toLowerCase()))), ...(resume?.skills || [])]);
  const project = resume?.projects?.[0];
  const title = role || jd?.title || "目标岗位";
  const plan = [
    {
      category: "项目深挖",
      question: project?.name
        ? `简历里提到「${project.name}」。请按一次完整请求的链路讲清它：你负责哪一段、上下游怎么交互、数据存在哪里、峰值指标是多少。`
        : `请选一个你参与最深、和「${title}」最相关的项目，按一次请求从进入到返回的完整链路介绍，并说明你个人负责哪一段。`,
      keywords: ["职责", "链路", "服务", "数据库", "指标"],
      followUp: "这个链路里你个人负责哪一段？瓶颈在哪，你如何用数据确认？"
    },
    {
      category: "专业能力",
      question: skills[0] ? `「${title}」要求 ${skills[0]}。请说清它在你项目里的具体用法、配置或参数你怎么定的，以及踩过的坑。` : `请介绍你在「${title}」方向上最熟的一项技术，说明它在项目中的具体用法和踩过的坑。`,
      keywords: [skills[0] || "技术选型", "用法", "参数", "问题", "解决"],
      followUp: "如果重来一次，这项技术你还会这么选吗？为什么？"
    },
    {
      category: "专业能力",
      question: skills[1] ? `再讲 ${skills[1]}：数据/请求量涨到现在的 10 倍时，最先出问题的环节是什么，你怎么提前发现？` : "你负责的模块在流量或数据量涨 10 倍时，最先出问题的环节是什么，你怎么提前发现？",
      keywords: [skills[1] || "性能", "瓶颈", "监控", "扩容"],
      followUp: "你用什么指标判断已经到瓶颈？阈值怎么定的？"
    },
    {
      category: "场景设计",
      question: `设计一个高并发场景：瞬时流量是日常的 20 倍，要求不超卖、不丢单。请说明限流、库存、异步化与失败补偿分别怎么做。`,
      keywords: ["限流", "库存", "队列", "幂等", "补偿"],
      followUp: "预扣成功但下游失败时，如何保证最终一致？"
    },
    {
      category: "团队协作",
      question: "讲一次你和产品、前端或运维意见不一致的经历：分歧点是什么，你如何推动达成结论，最后结果如何？",
      keywords: ["分歧", "沟通", "方案", "结果", "复盘"],
      followUp: "如果对方是更资深的人，你的做法会有什么不同？"
    },
    {
      category: "岗位匹配",
      question: `你为什么认为自己适合「${title}」？请用两段具体经历说明，而不是罗列技能。`,
      keywords: ["匹配", "经历", "结果", "动机"],
      followUp: "入职后前三个月，你打算先补哪块能力？"
    }
  ];
  return plan.slice(0, count).map((item, index) => ({ id: `${prefix}${String(index + 1).padStart(2, "0")}`, ...item }));
}

/**
 * 按 JD + 简历生成题单。没有大模型时用规则题单。
 */
export async function buildQuestionPlan({ jd, resume, role, experience, count = 5, llm, timeoutMs = 45000 }) {
  const context = {
    count,
    prefix: `G${randomUUID().slice(0, 4).toUpperCase()}`,
    fallbackKeywords: unique([...(jd?.keywords || []), ...(resume?.skills || [])]).slice(0, 6)
  };
  if (!llm) return fallbackQuestionPlan({ jd, resume, role, count });
  try {
    const raw = await withTimeout(llm(
      `你是「${role || jd?.title || "技术岗位"}」的一轮面试官，正在为一位候选人设计 ${count} 道主问题。只输出 JSON：${PLAN_SCHEMA}
硬性要求：
1. 题目必须同时用上 JD 和简历，不能是通用八股题；
2. 第 1 题固定是项目深挖，必须引用简历里的具体项目名或技术；
3. 至少 2 题围绕 JD 的 mustHave / keywords，考察「是否真的做过」而不是「是否背过」；
4. 每题 keywords 是评分时用来判断要点是否覆盖的词，必须是可命中的名词；
5. 不要出现「请自我介绍」这类无信息量的问题。`,
      JSON.stringify({
        role: role || jd?.title || "",
        experience,
        jd: jd ? { title: jd.title, level: jd.level, mustHave: jd.mustHave, niceToHave: jd.niceToHave, responsibilities: jd.responsibilities, keywords: jd.keywords, teamContext: jd.teamContext } : null,
        resume: resume ? { years: resume.years, seniority: resume.seniority, skills: resume.skills, projects: resume.projects, highlights: resume.highlights, gaps: resume.gaps } : null
      })
    ), timeoutMs);
    return sanitizeQuestionPlan(raw, { ...context, jd, resume, role, count });
  } catch {
    return fallbackQuestionPlan({ jd, resume, role, count });
  }
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("模型调用超时")), ms); })
  ]);
}
