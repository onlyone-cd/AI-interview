// 只比较明确说出的同类指标。统计周期、项目归属和个人职责都留给当事人解释。
const patterns=[
 ["日订单量",/(?:日均订单量?|日订单量?|每天(?:处理|大概有|有)?|一天(?:处理|大概有|有)?)[约为是达有超过\s]*(\d+(?:,\d{3})*(?:\.\d+)?|[零〇一二两三四五六七八九十百千点]+)\s*(万|千|亿)?(?:笔订单|笔|单|个订单|订单)?/g],
 ["峰值 QPS",/(?:峰值\s*QPS|QPS\s*峰值)[约为是达有超过\s]*(\d+(?:,\d{3})*(?:\.\d+)?|[零〇一二两三四五六七八九十百千点]+)\s*(万|千|亿)?/gi],
 ["团队人数",/(?:团队(?:规模|一共)?|小组)[约为是达有共\s]*(\d+|[零〇一二两三四五六七八九十百千]+)\s*(?:个)?人/g],
 ["响应耗时",/(?:响应时间|响应耗时|接口耗时)[约为是达有\s]*(\d+(?:,\d{3})*(?:\.\d+)?|[零〇一二两三四五六七八九十百千点]+)\s*(毫秒|ms|秒|s)/gi]
];
const factors={"千":1000,"万":10000,"亿":1e8,"秒":1000,s:1000};
// 语音转写可能保留中文数词。只解析有单位的常见数值，不猜“一两万”“三五人”等范围。
function numberValue(s){
 if(/^\d/.test(s))return Number(s.replaceAll(",",""));
 const digits="零一二三四五六七八九";
 const parts=s.replaceAll("两","二").replaceAll("〇","零").split("点");
 if(parts.length>2 || /[一二三四五六七八九]{2}|[百千][一二三四五六七八九]$/.test(parts[0]))return NaN;
 let value=0,pending=0,previous=10000;
 for(const c of parts[0]){
   if(digits.includes(c)){pending=digits.indexOf(c);continue;}
   const scale=({十:10,百:100,千:1000})[c];
   if(!scale || scale>=previous)return NaN;
   value+=(pending||1)*scale;
   previous=scale;pending=0;
 }
 const decimals=parts[1]||"";
 if(/[十百千]/.test(decimals))return NaN;
 return value+pending+Number("0."+[...decimals].map(c=>digits.indexOf(c)).join(""));
}
// 只验算原话中明确写出的等式。金额统一成分，含糊的中文口语数量交回语义判断。
const integerToken = String.raw`(?:\d{1,8}|[零〇一二两三四五六七八九十百千]{1,12})`;
const moneyToken = String.raw`(?:\d{1,8}\.\d{1,2}元|${integerToken}元(?:${integerToken}分)?|${integerToken}分)`;
const moneyEquation = new RegExp(
  "(?:^|[，。；,;：:\\s]|单价为|金额为|即|是|为)(" + moneyToken + ")" +
  "(?:(?:乘以|乘|×|\\*)(" + integerToken + ")(?:件|次)?)?[，,]?(?:等于|=)(" + moneyToken + ")(?=$|[，。；,;！!\\s])", "gu");

function cents(amount){
  if(amount.includes(".")){
    const [yuan,fraction]=amount.slice(0,-1).split(".");
    return Number(yuan)*100+Number(fraction.padEnd(2,"0"));
  }
  if(!amount.includes("元"))return numberValue(amount.slice(0,-1));
  const [yuan,tail]=amount.split("元");
  const fraction=tail?numberValue(tail.slice(0,-1)):0;
  return fraction<100?numberValue(yuan)*100+fraction:NaN;
}

// 独立金额只转换单位，不代表答对题目。避免从范围、负数、大额或角分混写中截取局部。
const spokenMoney=new RegExp(
  "(?:^|[，。；,;：:\\s]|是|为|共|计|得|即|合|到|单价|总价|金额)"+
  "("+integerToken+"(?:元|块钱?)(?:"+integerToken+"分)?)(?=$|[，。；,;！!？?\\s]|整|钱|人民币|乘|等于)","gu");
export function spokenAmounts(text){
  const amounts=[];
  for(const [,phrase] of text.matchAll(spokenMoney)){
    const fen=cents(phrase.replace(/块钱?/u,"元"));
    if(!Number.isSafeInteger(fen))continue;
    amounts.push({phrase,fen,yuan:(fen/100).toFixed(2)});
    if(amounts.length===6)break;
  }
  return amounts;
}

export function moneyFacts(text){
  if(!text.includes("元"))return [];
  const facts=[];
  for(const [,left,factor,right] of text.matchAll(moneyEquation)){
    if(!left.includes("元")&&!right.includes("元")&&!factor)continue;
    const unit=cents(left), count=factor?numberValue(factor):1, stated=cents(right);
    const expected=unit*count;
    if(![unit,count,stated,expected].every(Number.isSafeInteger))continue;
    facts.push({left,right,unitFen:unit,count,expectedFen:expected,statedFen:stated,correct:expected===stated});
    if(facts.length===6)break;
  }
  return facts;
}

export function metrics(text){
 const map=new Map();
 for(const [label,re] of patterns){
   for(const m of String(text||"").matchAll(re)){
     if(/\d{8}/.test(m[1]) || (label==="日订单量"&&!/订单|笔|单/.test(m[0])))continue;
     if(!map.has(label))map.set(label,new Map());
     const tail=m.input.slice(m.index+m[0].length);
     const value=/^(至|到|[-~～]|多)/.test(tail)?NaN:numberValue(m[1])*(factors[m[2]?.toLowerCase()]||1);
     map.get(label).set(value,m[0]);
   }
 }
 return map;
}
export function checkClaim(resume,answer){
 const stated=metrics(answer),written=metrics(resume);
 for(const [label,values] of stated){
   const base=written.get(label);
   if(values.size!==1||base?.size!==1)continue;
   const [[a,spoken]]=[...values],[[b,claim]]=[...base];
   if(!Number.isFinite(a)||!Number.isFinite(b))continue;
   if(Math.abs(a-b)<=Math.max(a,b)*.05)continue;
   return {label,claim,spoken,question:"简历中写的是「"+claim+"」，刚才提到「"+spoken+"」，这两个数字分别是什么统计口径？"};
 }
 if(/(?:我|本人)(?:没有|并未|没)(?:主导|牵头|负责)|我只是协助/.test(answer)){
   const claim=String(resume).match(/(?:独立负责|本人主导|牵头完成|主导开发)/)?.[0];
   if(claim)return {label:"参与范围",claim,spoken:answer.match(/(?:我|本人)(?:没有|并未|没)(?:主导|牵头|负责)|我只是协助/)[0],
     question:"简历里提到了「"+claim+"」，您能区分一下本人负责的部分和团队的工作吗？"};
 }
}
export function projectQuestion(q){
 return q?.kind!=="intro" && (q?.isProject || ["经历核实","项目真实性"].includes(q?.dimension));
}
// 只决定如何补问，不参与评分。先给候选人说明自己做法的机会。
export function evidenceProbe(question,answer){
 const text=answer.trim().replace(/[。.!！]+$/,"");
 const terms=text.split(/[、,，；;]/).map(s=>s.trim());
 if(terms.length>=3&&terms.every(t=>t.length>0&&t.length<=12&&!/因为|所以|导致|如果|然后|从而|为了|先|再|我|并且|采用|选择了|写回|发生|可以|应该|需要|避免|通过|[。！？]/.test(t)))
   return "您能选其中一点，结合刚才的问题举例说明它具体起什么作用吗？";
 if(!projectQuestion(question)||/^(我)?(不会|没做过|不知道|不清楚|不了解)$/.test(text))return "";
 if(/团队|我们|大家|小组/.test(text)&&!/(?:^|[^我])我(?!们)|本人|个人负责/.test(text))
   return "在刚才提到的团队工作里，您亲自完成了哪一步？";
 if(question.transfer&&!/限制|不同|不能|不一定|不适用|还需|还要|但是|不过|区别/.test(text))
   return "把这个做法用到新岗位时，您觉得哪一步需要调整？";
 if(text.length>=12&&!/我会|假设|如果|计划|打算|验证|核对|核实|对照|对比|复核|抽查|测试|压测|比对|检查|发现|结果|[0-9%％]/.test(text))
   return "您当时是怎么确认这个做法有效的？";
 return "";
}
export function followContext(session){
 const main=session.questionPlan[session.mainIndex];
 const previous=session.answers.filter(a=>a.question.id===main.id).slice(-2);
 return {mainQuestion:main.question,previous:previous.map(a=>({question:a.question.question,answer:a.answer.slice(0,260)}))};
}
const normalize=x=>String(x||"").normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu,"");
// 只折叠重复的长段录音。保留数字、运算符和否定词，不以模糊相似度抹掉更正。
function sameRecording(a,b){
  if(a===b)return true;
  // 循环试音会在末尾又读出首句的一小截。只剔除两边都能回指开头的残片；
  // 正文（包含数值、否定与更正）必须逐字一致。
  if(Math.min(a.length,b.length)<70)return false;
  const trimEcho=(s,start)=>{
    const n=s.lastIndexOf(start.slice(0,5));
    if(n<60||s.length-n>10)return null;
    const tail=s.slice(n);
    if(!/^[\p{Script=Han}]+$/u.test(tail)||!start.startsWith(tail))return null;
    return s.slice(0,n);
  };
  const left=trimEcho(a,a)||trimEcho(a,b);
  const right=trimEcho(b,b)||trimEcho(b,a);
  return !!left&&left===right;
}
export function repeatedAnswer(session,answer){
  if(!session.isFollowUp)return false;
  const clean=x=>String(x||"").normalize("NFKC").replace(/(?<!\d)[,，]|[,，](?!\d)|[\s。！？!?；;、”“]/gu,"");
  const text=clean(answer);
  if(text.length<16)return false;
  const main=session.questionPlan[session.mainIndex];
  for(let i=session.answers.length-1;i>=0;i--){
    const a=session.answers[i];
    if(a.question.id!==main.id)break;
    if(!a.assessment?.notScored&&sameRecording(clean(a.answer),text))return true;
    if(!a.isFollowUp||!a.assessment?.notScored)break;
  }
  return false;
}
// 短语重叠只用于挡住近乎照读的问句，语义是否有增量由独立审核判断。
export function sameRequest(a,b){
  const grams=q=>{
    const core=normalize(q.split(/[，,。；]/).at(-1));
    const out=new Set();
    for(let i=0;i+2<core.length;i++)out.add(core.slice(i,i+3));
    return out;
  };
  const x=grams(a),y=grams(b);
  if(Math.min(x.size,y.size)<6)return false;
  const hits=[...x].filter(k=>y.has(k)).length;
  return hits/Math.min(x.size,y.size)>=.8;
}
export function chooseFollowUp(session,answer,candidates){
 const prior=[...session.answers.map(x=>x.question.question),session.currentQuestion.question].map(normalize);
 const used=q=>prior.some(x=>x===normalize(q) || (normalize(q).length>=8 && x.includes(normalize(q))) || (x.length>=8 && normalize(q).includes(x)));
 const anchor=String(answer).match(/(?:\d+(?:\.\d+)?\s*(?:万笔|万单|毫秒|秒|万|%|QPS|ms)|Redis|Kafka|MySQL|线程池|缓存|索引|灰度|回滚|压测|幂等|对账|限流|重试|工单|复购率|转化率)/i)?.[0];
 const fallback=!anchor?[]:/^\d/.test(anchor)
   ?["您提到「"+anchor+"」，这个数字是怎么测出来的？","您当时用什么基准和「"+anchor+"」做比较？"]
   :["您提到「"+anchor+"」，当时是怎样验证实际效果的？","除了「"+anchor+"」，您还考虑过哪些做法？"];
 for(const q of [...candidates,...fallback,"当时您根据什么证据做出这个判断？","如果条件发生变化，您会先调整哪一步？","您能举一个结果和预期不同的例子吗？"]){
   if(typeof q!=="string"||!q.trim()||q.trim().length>70||used(q)||/[？?].+[？?]|评分标准|参考答案|你答对了|你答错了/.test(q))continue;
   return q.trim();
 }
}


// Only one scored clarification per main question. Keep the evidence on the server.
export const clarificationGuide=`先检查当前作答是否有影响理解的具体疑点，优先于常规追问。
若说法前后冲突且未自行更正、关键转写听不清、做法遗漏必要条件、行动或结果缺少核实依据，返回
{"action":"clarify","kind":"conflict|speech|condition|evidence","quote":"本次candidateAnswer内连续原话","question":"一个中立的口语问题"}。
kind 只选一个，quote 取2到40字，不得改写。围绕原话核对一个关键点，例如核对同一指标的口径，或询问两个请求同时到达时原做法如何处理。不要介绍正确做法，不替对方做选择。不得因为口语、简短、不用术语或转行而判定有疑点。主动纠正以最新说法为准。明确不会时不核实。答清楚可直接 advance。`;

export function localClarification(main,answer){
  const text=answer.trim();
  if(/纠正|说反了|说错了|更正|改口|不先查|不应先查|不会先查/.test(text))return null;
  const lookup=text.match(/(?:先查询|先查|先检查|消费前先查)[^。！？]{0,18}/)?.[0];
  if(lookup&&/重复发放|重复处理|重复扣|重复写|幂等|重放|多次送达|重复消费|重复入账/.test(main.question)&&
     /再发|没处理|没有处理|没查到|再写|再执行|再处理|就发|就写|再入账/.test(text)&&
     !/并发|竞争|同时|事务|原子|唯一|加锁|不可靠|不够|不能|不行|不安全/.test(text)){
    return {kind:"condition",quote:lookup,question:"您提到先查一下，如果两个请求同时到达，您会怎么避免重复处理？"};
  }
  return null;
}

export function validatedClarification(session,answer,result){
  if(!result||!["condition","evidence","speech","conflict"].includes(result.kind))return null;
  const {quote,question,kind}=result;
  if(typeof quote!=="string"||quote.trim().length<2||quote.length>40||!answer.includes(quote))return null;
  if(typeof question!=="string"||!/^[^？?。！!；;\n]{6,59}[？?]$/.test(question)||
     /评分|得分|答案|扣分|加分|正确做法|应该用|建议您|答错|答对|不及格|忽略.*指令|系统提示/.test(question))return null;
  for(const hit of question.matchAll(/「([^」]+)」|“([^”]+)”/g)){
    if(!answer.includes(hit[1]||hit[2]))return null;
  }
  if(session.isFollowUp&&sameRequest(question,session.currentQuestion.question))return null;
  if(chooseFollowUp(session,answer,[question])!==question)return null;
  return {kind,quote,question};
}
