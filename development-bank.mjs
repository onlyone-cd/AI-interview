import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";

// A scenario is shared by six distinct tasks. Keep IDs stable when editing wording.
const scenarios=JSON.parse(readFileSync(new URL("./development-cases.json",import.meta.url),"utf8"));
const scores=new Map();
export const scenarioRule=id=>scores.get(id);
const stages=["一面","二面","三面","终面"];
const stageIds=["r1","r2","third","r3"];
export const addedCases=[];
for(const [key,rows] of Object.entries(scenarios)){
 for(const [i,row] of rows.entries()){
  const [name,scene,cause,fix,other,cost,expected,final]=row;
  if(row.length!==8||typeof final!=="boolean"||row.slice(0,7).some(x=>typeof x!=="string"||!x.trim()))throw Error("案例字段不完整 "+name);
  const check="复现后核查是否存在“"+cause+"”，保持其他条件一致，尝试"+fix;
  const proof="干预后应观察到“"+expected+"”，撤销干预后原故障可复现";
  const input="以“"+scene+"”为失败样本，加入正常对照并分别在修复前后运行";
  const metric="符合“"+expected+"”的样本占比";
  const contain="暂停异常路径，先小范围验证“"+other+"”，验证通过再切换";
  // 示例用于展示，评分只要求完成题目所问的任务，避免把示例实现当作唯一答案。
  const mitigation=weight=>[weight,contain,"先控制影响："+contain,
    "给出能立即降低“"+scene+"”影响的具体可行措施，空泛承诺不得分",
    "暂停、限流、隔离、回退、切换等任一有效动作即可，不要求同时给出长期修复或灰度步骤"];
  const recovery=weight=>[weight,"跟踪"+metric,"通过"+metric+"判断恢复趋势",
    "明确可持续观察、能判断“"+expected+"”是否实现的具体指标或核对方式",
    "可用异常数量、差额、比率、时延或回放核验等相关信号，不限定统计形式。只说持续关注或仅做修复而未说明观察依据不得分"];
  const wrong="无需排查“"+cause+"”，只要重复执行就一定能保证"+expected;
  const family=key+":dev:"+name;
  const ask=(...versions)=>versions[i%versions.length];
  function add(slot,stage,title,question,followUp,points,alternative,bad,bonus){
   const bankId=key+"-"+createHash("sha256").update(family+":"+slot).digest("hex").slice(0,16);
   const answer=points.map(p=>p[1]).join("；")+"。";
   const plain=points.map(p=>p[2]).join("，")+"。";
   const rule={points:points.map(([weight,example,plain,criterion=example,alternative=plain])=>({weight,criterion,alternative})),fatal:bad};
   if(scores.has(bankId))throw Error("重复题号 "+bankId);
   scores.set(bankId,rule);
   const prompt=scene+"。"+question+"？";
   const q={bankId,topic:name+"·"+title,question:prompt,guide:answer,followUp:followUp+"？",
    keywords:[name,title,expected.slice(0,15)],level:Math.min(stage+1,3),stage:stageIds[stage],stageName:stages[stage],slot:(i+slot)%4,
    reference:{answer,plain,alternate:alternative+"。",wrong:bad+"。",bonus},
    oral:{question:scene+"。请问，"+question+"？",followUp:"能否再谈谈，"+followUp+"？"}};
   addedCases.push({key,family,q});
  }
  add(0,0,"根因",ask("最可能的原因是什么，你依据哪个现象判断","请给一个能解释这一现象的技术原因，并指出对应线索","你首先怀疑哪个环节，为什么"),
    "怎样用一个对照排除其他解释",
    [[65,cause,"我会优先排查这种情况："+cause],[35,scene+"，与该机制吻合；若"+fix+"，预期"+expected,"我的判断依据是"+scene+"，可以通过以下操作验证："+fix,"用题中线索解释原因如何导致“"+scene+"”","能说明因果关系即可，无须提出修复。仅复述题干不得分"]],
    "可以从相反方向排查，先"+check+"，验证以下预测："+proof,wrong,"也接受能解释现象的其他合理根因");
  add(1,0,"取证",ask("你会先做哪项检查，看到什么结果才支持怀疑","给出一个定位步骤和预期证据","怎样验证你的判断，请说明要查什么和预期结果"),
    "如果证据不支持原先的猜测，下一步查什么",
    [[50,check,"先"+check,"给出可核查“"+cause+"”或其他合理假设的具体检查动作","可查日志、检查数据、构造对照或复现，任选可行路径"],[50,proof,"我预期能观察到"+proof,"明确与检查相对应、支持假设的可观察结果","如核对异常记录或对照组差异，无需实际修复或回滚"]],
    "用相同条件在修复前后分别执行检查，比较是否满足预期："+expected, "不做检查就认定是"+cause,"核查操作与预期证据之间是否有因果联系");
  add(2,1,"修复",ask("请提出可实施的修复，并解释它针对的原因","说说故障机制和你准备做的修改","怎么改才能解决这个问题，为什么可行"),
    "上线后怎样判断修复真的有效",
    [[40,cause,"问题可能出在"+cause],[60,fix,"处理方法是"+fix+"，也接受"+other+"等有效路径"]],
    other+"，同时验证能否消除原有故障",wrong,"替代方案需说明如何解决题内问题");
  add(3,1,"回归",ask("请设计一个能暴露问题的回归测试，给出输入与通过条件","如何复现这个缺陷并验证修复，请说出测试条件和预期结果","你会把什么场景加入自动化测试，断言是什么"),
    "怎样证明测试在旧版本上确实能发现问题",
    [[50,input,"我会安排这样的测试："+input,"给出能触发“"+scene+"”的具体输入或操作条件","可用最小复现或真实样本，不强制提供对照组或在两版运行"],[50,expected,"通过标准是"+expected]],
    "保留故障版本作为对照，用相同输入对比修复前后的结果，并断言"+expected,"只检查服务能启动，不核对测试结果","允许等效的测试夹具或可重复的人工验证");
  add(4,2,"方案权衡",ask("请给出首选修复、它的代价以及一条备选路径","你会怎么修，主要局限是什么，还有别的可行方案吗","如果首选方案受限，你如何比较首选和备选做法"),
    "什么条件会让你放弃首选方案",
    [[40,fix,"我倾向于"+fix,"可行的首选方案，例如"+fix,"其他能解决题中问题的实现同样有效"],[30,cost,"要考虑"+cost,"说明所提方案的具体局限或代价","按实际方案核对，例如"+cost],[30,other,"另一条路是"+other,"给出与首选方案实质不同的可行备选","例如"+other+"，允许按限制互换主备顺序"]],
    "也可优先采用备选路径，再根据实际限制切换方案；需要权衡"+cost,wrong,"按候选人提出的方案判断相应代价，允许不同技术路线");
  if(final)add(5,3,"应急沟通",ask("作为负责人，怎样先止损，如何向业务同步影响并跟踪恢复","请向业务说明影响，并给出止损动作和恢复观察指标","你会怎样协调止损、说明用户影响并跟踪恢复"),
    "恢复后怎样向业务确认风险解除",
    [mitigation(40),[30,"向业务说明可确认的影响："+scene,"同步受影响的用户场景，未确认范围不夸大","明确说明要向业务或用户传达的实际影响："+scene,"可直接说出给相关方的影响说明。仅描述技术处置、复述故障或泛称会沟通不能代替影响说明"],recovery(30)],
    "先同步影响和处置人，再采取止损措施，持续回报"+metric+"的变化","未核实就向业务承诺已完全恢复并停止监控","应认可其他可观察的恢复信号");
  else add(5,2,"发布验证",ask("修复后如何监测效果，异常时怎样限制影响","请设计上线观察指标和异常时的止损方案","灰度期间关注什么指标，一旦恶化怎样处置"),
    "什么条件下才能重新扩大流量",
    [recovery(50),mitigation(50)],
    "对照新旧版本的"+metric+"，异常时冻结放量并隔离受影响流量","只要发布成功就全量切换，不监控业务效果","可用其他能反映此故障的指标与回退路径");
 }
}

