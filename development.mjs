export function developmentRole(role){
  return /软件开发|Java\s*开发|AI\s*开发|Java\s*工程师|AI\s*工程师/i.test(role||"");
}
// 仅提示有歧义的原话，不推测否定词和结论。
export function speechRisk(question,text){
  if(/能否|能.*吗|可以.*吗|可否/.test(question) &&
    /^(?:不可以|不能)用(?:新|另|其他|不同)/.test(text.trim()) &&
    /切换|代替|迁移|重建/.test(text))return "否定词后的断句可能有歧义";
  if(/检索|拒答|问答/.test(question)&&/分别检查有依据和无依据回答/.test(text))
    return "验证指标可能未听清";
  return "";
}

export function developerTerms(question){
  const terms=[];
  if(/线程|自增|并发|互斥|加锁/.test(question))terms.push("线程","线程池","并发","原子性","可见性");
  if(/导入|错在哪一行|行号/.test(question))terms.push("行号","整批回滚");
  if(/检索|向量|知识库|召回/.test(question))terms.push("召回率","误拒率","拒答率","向量索引","重排");
  if(/事务|扣款|入账|订单/.test(question))terms.push("事务","幂等","回滚");
  return terms;
}

// Only the four-stage developer plan opts in. HR can override with a recorded reason.
export function progressionWarning(previous,threshold=75){
  if(!previous?.done)return "上一轮尚未完成";
  if(!Number.isFinite(previous.total)||previous.pending)return "上一轮仍待复核";
  if(previous.total<threshold)return "上一轮 "+previous.total+" 分，未达 "+threshold+" 分";
  return "";
}

// Only a standalone admission counts. Never match quoted fallback wording or a substantive supplement.
export function noAttempt(answer){
  const text=answer.trim().replace(/[\s，,。.!！]+/gu,"");
  return /^(?:抱歉|对不起|不好意思)?(?:这(?:一)?(?:道)?题)?(?:我)?(?:真的|完全|暂时|实在)?(?:不知道|不会|不清楚|答不上来|回答不了|不懂)(?:这(?:一)?(?:道)?题(?:的答案)?|怎么回答|怎么做|答案)?$/.test(text);
}

// A second explicit request for a remedy can be repeated without revealing the answer.
export function remedyProbe(question,answer){
  if(!/(为什么|为何|原因|风险|问题|影响)/.test(question)||
     !/(给出?|提出|说出|提供).{0,9}(修复|解决|改进|应对|处理|优化).{0,4}(方法|措施|办法|方案)|怎样重新|怎么解决|如何修复/.test(question))return "";
  if(answer.length>65||/采用|改用|换成|改成|使用|可以用|加锁|同步块|我会|建议|应该|需要|解决|修复|改为|限制|按.{1,10}分组/.test(answer))return "";
  return "针对刚才提到的问题，您会具体怎么处理？";
}
