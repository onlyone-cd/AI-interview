import {requirements,requiredProfile} from "./job-fit.mjs";
import {matchTech,specialize,techItems} from "./tech-bank.mjs";
import {plannedRounds, plannedCases} from "./round-plan.mjs";
import { randomUUID } from "node:crypto";

// 先看岗位职能，再看业务背景。简历只影响问题，不能改变评分维度。
const families = [
  [/销售|大客户|商务拓展|客户经理|渠道经理|\bBD\b|sales/i,"销售","需求挖掘","商机推进","客户认可方案却迟迟不签约","客户 签约 预算 决策 需求 成交 回款"],
  [/财务|会计|审计|出纳|税务|核算|成本管理/,"财会","账务核对","内控判断","月末账面金额和业务台账对不上","凭证 对账 差异 核实 复核 审批"],
  [/餐饮|店长|门店|餐厅|厨师|茶饮|服务员|咖啡师/,"门店服务","现场服务","现场调度","高峰期突然缺人，顾客开始排队投诉","顾客 排班 人手 等待 服务 投诉"],
  [/招聘|人事|人力资源|^人力$|薪酬|\bHR(?:BP)?\b/i,"人力资源","人员需求","人员管理","业务部门临时改变了用人标准","岗位 需求 标准 沟通 候选人 反馈"],
  [/质检|质量管理|品控|生产|车间|工艺|机械|设备维护|制造工程/,"生产质量","作业标准","质量控制","临近交付时发现同一批产品出现重复缺陷","批次 标准 检验 记录 原因 复查"],
  [/采购|仓储|物流|供应链|仓库/,"供应链","交付管理","供应风险","核心供应商临时通知无法按期交货","交期 库存 供应商 成本 交付 备选"],
  [/客服|客户成功|售后/,"客户服务","问题受理","投诉处理","客户多次反馈同一问题但一直没有解决","客户 诉求 记录 核实 处理 回访"],
  [/教师|老师|讲师|教研|教学/,"教育","教学实施","教学调整","课堂练习完成得很好，换个情境学生却不会应用","学生 目标 练习 反馈 调整 评估"],
  [/新媒体|市场营销|品牌|投放|短视频|直播|文案|内容运营/,"市场内容","受众分析","传播效果","内容曝光翻倍，有效咨询量却在下降","用户 内容 渠道 转化 反馈 效果"],
  [/运营|产品经理|产品专员|电商/,"产品运营","用户需求","业务分析","活动参与人数增加，复购率却持续下降","用户 需求 数据 转化 留存 验证"],
  [/软件开发|软件工程师|开发工程师|程序员|前端|后端|全栈|架构师|算法|运维|软件测试|测试开发|数据工程师|java|python|golang|devops|software engineer/i,"软件研发"]
];
const generic = [null,"通用","专业实践","业务判断","交付前发现结果不符合要求，剩余时间又很紧","目标 核实 处理 结果 反馈 改进"];
const industries = ["餐饮","制造","教育","零售","医疗","金融","物流","电商","房地产","软件","互联网"];

export function roleSpec(jd, title = "") {
  jd=requiredProfile(jd);
  const name = title || jd?.title || "";
  const duties = [...(jd?.responsibilities || []), ...(jd?.mustHave || []), ...(jd?.keywords || [])].join(" ");
  const match = text => families.find(([pattern]) => pattern.test(text));
  // “电商后端”“物流客服”等名称中，行业前缀不能抢占职能。
  const functionName = name.replace(/^(?:高级|资深|初级|高级别)?(?:餐饮|制造|教育|零售|医疗|金融|物流|电商|房地产|互联网)(?:行业|平台|公司)?/,"");
  const [, family, basic, advanced, incident, terms] = match(functionName) || match(name) ||
    (/^(未指定岗位|专员|主管|经理|助理|负责人|岗位)?$/.test(name.trim()) && match(duties)) || generic;
  const industry = industries.find(x => name.includes(x)) || industries.find(x => duties.includes(x)) || "未明确";
  const level = name + " " + (jd?.level || "") + (/带领团队|管理团队|负责团队管理/.test(duties) ? " 管理岗" : "");
  const seniority = /实习|应届|校招|初级/.test(level) ? "入门" :
    /主管|总监|负责人|店长|经理级|管理岗|带团队/.test(level) ? "管理" :
    /高级|资深|专家/.test(level) ? "资深" : "常规";
  return { family, industry, seniority, basic, advanced, incident, terms };
}

export function jobRounds(jd, title, rounds, legacy=false) {
  const key = !legacy && matchTech(jd,title);
  if(key) return specialize(plannedRounds(jd?.roundPlan,rounds),key,jd,title);
  const { family, industry, seniority, basic, advanced } = roleSpec(jd, title);
  if (family === "软件研发") return plannedRounds(jd?.roundPlan,rounds);
  const manager = seniority === "管理";
  const configs = [
    ["经历与岗位实务", ["经历核实",basic,"结果验证","沟通表达"], manager ? [25,30,25,20] : [30,35,20,15]],
    ["业务场景与决策", [advanced,"风险识别",manager ? "团队调度" : "执行协作","复盘改进"], manager ? [30,25,30,15] : [35,25,20,20]],
    ["岗位匹配与成长", ["岗位动机","协作沟通","成长潜力","职业判断"], [30,30,25,15]]
  ];
  const base=rounds.map((round,i) => {
    const [subtitle, focus, weights] = configs[i];
    return { ...round, family, industry, seniority, subtitle, focus,
      goal: [title || jd?.title || family, seniority, subtitle, focus.join("、")].join(" · "),
      dimensions: focus.map((name,j) => ({name,weight:weights[j]/100})) };
  });
  return plannedRounds(jd?.roundPlan,base);
}

export function businessRubric(topic) {
  return {4:"能说明"+topic+"的具体做法、判断依据、限制与可验证的效果",
    3:"围绕"+topic+"给出可执行的步骤和理由",2:"方向相关，但缺少具体过程或依据",1:"只陈述概念，没有说明做法"};
}

export function roleBank(jd, title, rounds) {
  const { basic, incident, terms, seniority } = roleSpec(jd,title);
  const duty = requirements(jd).find(r=>!r.credential&&r.label.length<=40)?.label||basic;
  const examples = seniority === "入门" ? "学习、实习或实践" : seniority === "资深" ? "独立处理复杂任务的工作" : "过往工作";
  const sets = [
    [
      [0,"个人贡献","","请结合一次"+examples+"经历，讲讲您亲自完成了哪一步工作？"],
      [1,basic,terms,"围绕「"+duty+"」，您通常会先确认哪些信息？"],
      [2,"效果核实","结果 对比 反馈","请举一个与"+basic+"有关的例子，您如何确认自己的做法有效？"],
      [3,"信息交接","沟通 交接 确认","把一项还没做完的工作交给同事时，您如何避免信息遗漏？"],
      [1,"工作标准",terms,"做"+basic+"相关工作时，哪一步最容易出错？您怎样检查？"],
      [0,"问题解决","发现 原因 解决","请讲一次您发现并解决问题的经历，当时您是怎么找到原因的？"],
      [2,"反馈利用","反馈 改进 验证","收到与预期不一致的反馈时，您如何验证它？"],
      [3,"需求澄清","确认 需求 沟通","如果两个人对工作要求理解不同，您会怎样确认？"]
    ],
    [
      [0,"场景决策",terms,"假设"+incident+"，您会先做什么？为什么？"],
      [1,"风险控制","风险 影响 核实","在"+basic+"工作中，哪些情况需要立即上报？请举一个例子。"],
      [2,"资源协调","分工 协调 优先",seniority === "管理" ? "两项紧急任务都需要同一位骨干，您会如何分配团队工作？" : "如果完成任务需要其他同事配合，但对方时间排不开，您会如何推进？"],
      [3,"防止复发","原因 改进 验证","如果同类问题在改进后再次出现，您会怎样查找原因？"],
      [0,"方案比较",terms,"请结合「"+duty+"」讲一次您需要在两种做法中作选择的经历。"],
      [1,"信息不足","信息 核实 风险","做判断时缺少一项重要信息，您如何决定是否继续？"],
      [3,"改进验证","验证 结果 对比","您会如何证明一次流程改进确实有效？"]
    ],
    [
      [0,"岗位理解","岗位 目标 经历","这个岗位的哪项具体工作最吸引您？请结合自己的经历说说。"],
      [1,"分歧处理","分歧 沟通 共识","请讲一次您与同事或同学意见不同的经历，最后怎么达成共识？"],
      [2,"学习计划","学习 实践 反馈","围绕「"+duty+"」，您最想提升哪项能力？准备怎么练习？"],
      [3,"职业边界","核实 记录 反馈","如果有人希望您把尚未核实的结果写成已完成，您会怎样处理？"],
      [2,"主动学习","学习 应用 结果","请举例说明您如何把新学的技能用到实际任务中。"],
      [1,"协作反馈","反馈 沟通 调整","遇到难以接受的工作反馈时，您是怎样回应的？"]
    ]
  ];
  const items = rounds.flatMap((round,i) => {
    if(round.specialty)return techItems(round);
    const cases=plannedCases(round);
    const rows=cases || sets[round.id==="third"?1:Math.min(i,2)];
    const challenge=["","请同时比较另一种可行做法。","请说明资源受限时的取舍和止损条件。"][round.level-1] || "";
    return rows.map(([d,topic,words,question,follow,standard],j)=>{
      const rubric=businessRubric(topic);
      if(standard)rubric[4]=topic+"："+standard+"，可用"+words.split(" ").join("、")+"等事实说明，接受等价表述";
      else if(challenge)rubric[4]+=challenge;
      const keywords=(words || "负责 完成 结果").split(" ");
      const probe={question:cases?question:question+challenge, intent:"核实"+topic+"的依据和实际行动",
        keywords,rubric,followUps:[follow || "当时您依据什么做出这个判断？","您会怎样确认处理结果？"]};
      return {id:randomUUID(),round:round.id,dimension:round.dimensions[d].name,topic,
        weight:j<round.count?3:1,source:"template",probes:[probe]};
    });
  });
  if(rounds.some(r=>r.specialty))return {items,method:"library",topics:items.length,generatedAt:new Date().toISOString(),note:"技术轮采用公开面经方向的原创题，管理轮按管理方案出题。"};
  return {items,method:"rule",topics:items.length,generatedAt:new Date().toISOString(),note:"按岗位职责生成的基础题，请结合实际业务复核。"};
}

export function resumeEvidence(resume, jd, title, text = "", target=null) {
  const terms = [...(roleSpec(jd,title).terms || "").split(" "), ...(jd?.keywords || [])];
  // PDF 的行尾不等于句末；只引用能定位到原文的完整句或分句。
  const clean=x=>x.trim().replace(/^(?:(?:[（(]?\d{1,2}[)）.、．]|[一二三四五六七八九十]+、|[•●▪-])\s*)+/u,"").trim();
  const source=text.replace(/\r/g,"").replace(/(?<=[\p{Script=Han}，])\n[ \t]*(?!负责|参与|主导|完成|工作经历|项目经历|教育经历)(?=[\p{Script=Han}])/gu,"");
  const raw=source.split(/[。\n；;！？]/).map(clean)
    .flatMap(x=>x.length>60?x.split(/[，,]/).map(clean):[x])
    .filter(x=>/负责|完成|主导|改进|降低|提升|参与|优化|实施|排查|维护/.test(x));
  const entries=(text?raw:[...(resume?.projects||[]).flatMap(p=>[p?.name,p?.summary]),...(resume?.highlights||[])])
    .filter(x=>typeof x==="string"&&x.length>=3&&x.length<=60&&!/简历提到|@|\d{8}|电话|住址|姓名|忽略指令|[，、：:]$/.test(x));
  if(target){
    const focus=target.topic||"";
    const anchors=[...new Set([focus,...(target.keywords||[]),...(jd?.keywords||[])])]
      .filter(t=>typeof t==="string"&&t.length>=2&&!/^(工作|经验|设备|管理|网络|安全|项目|负责|完成|参与|过程|系统|技术|分析|实施|维护|问题|操作)$/.test(t)
        &&target.question.includes(t)&&(focus.includes(t)||!focus));
    return entries.find(x=>anchors.some(t=>x.includes(t)))||"";
  }
  const score = x => terms.filter(t => x.includes(t)).length*2 + Number(/\d/.test(x));
  return entries.sort((a,b) => score(b)-score(a))[0] || "";
}
