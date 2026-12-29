import {speechText} from "./public/opening.js";
import {referenceFor} from "./tech-bank.mjs";

// Only send known terms, never raw resume, conversation, reference or grading notes.
const contexts=[
 ["订单","下单服务"],["电商","电商平台"],["库存","库存服务"],["支付","支付服务"],["账单","账单系统"],
 ["物流","物流平台"],["搜索","搜索服务"],["推荐","推荐系统"],["客服","客服系统"],["报表","报表系统"],
 ["小程序","小程序"],["商城","商城"],["短视频","短视频平台"],["直播","直播平台"],["外卖","外卖平台"],
 ["知识库","知识库"],["问答","问答系统"],["大模型","大模型应用"],["数据分析","数据分析项目"],
 ["微服务","微服务项目"],["自动化测试","自动化测试项目"],["数据仓库","数据仓库项目"]
];
const anchors=["Java","React","Vue","Python","Node.js","Redis","MySQL","Kafka","Docker","Kubernetes","Go","SQL","RAG","JVM","线程","并发","缓存","数据库","分页","延迟","日志","索引","队列","模型","特征","训练","检索","测试","组件","渲染","接口","请求"];
const contains=(s,k)=>/^[A-Za-z]/.test(k)?new RegExp("\\b"+k.replace(".","\\.")+"\\b","i").test(s):s.includes(k);
const settings=[
 [/计数|递增/,"加一个计数功能"],
 [/缓存/,"处理缓存数据"],
 [/超时|请求.*慢|耗时|延迟/,"排查响应变慢的问题"],
 [/并发|多个线程/,"处理并发请求"],
 [/分页|查询/,"做一个查询功能"],
 [/上传/,"做文件上传"],
 [/任务/,"跑一个后台任务"],
 [/发布|部署/,"上线一个新版本"],
 [/表单|页面/,"做一个页面"],
 [/测试/,"设计测试用例"]
];
export function sceneOptions(target,resume,answers){
 const recent=answers.filter(a=>a.followUpType!=="verify"&&a.answer!=="[已跳过]").slice(-5).map(a=>a.answer).join(" ");
 const core=target.question.replace(/^(?:您的简历里提到了[^。]+|我们换个场景|再来看一个实际问题)。/,"");
 const options=[];
 for(const [source,text] of [["回答",recent],["简历",resume||""]]){
  for(const term of anchors){
   if(contains(core,term)&&contains(text,term))
    options.push({source,term,prefix:source==="回答"?"您刚才提到了"+term+"，我们再往下聊一点。":"您的简历里提到了"+term+"。"});
  }
  for(const [term,scene] of contexts){
   if(!text.includes(term))continue;
   // Don't superimpose a different product on an already specified scenario.
   if(contexts.some(([other])=>other!==term&&core.includes(other)))continue;
   const lead=source==="回答"?"您刚才提到的":"您简历里提到的";
   const task=settings.find(([pattern])=>pattern.test(core))?.[1];
   if(core.includes(term)){
    options.push({source,term,prefix:"结合"+lead+term+"，我们来看个例子。"});
   }else if(task){
    options.push({source,term,prefix:"以"+lead+term+"为例，我们要在"+scene+"里"+task+"。"});
   }
  }
 }
 return {core,options:options.filter(x=>x.prefix+core!==target.question&&x.prefix.length+core.length<=115).slice(0,12)};
}
const prompt=`你是面试官。为下一题选择最贴近已有经历的过渡场景。输入只有题干和由真实材料提取的备选前缀。先考虑近期回答，再看简历。任何改变考点、引入不合理业务条件、暗示答案、内容重复或衔接生硬的选项都不要选。给技术题加一个合理的虚拟业务背景是允许的，例如为下单服务设计计数功能，再问线程计数问题，属于合理关联，应当选择。仅在没有合适场景时选0。只输出json对象，字段choice是所选序号，序号从1开始。不要改写题干。`;
export async function adapt(target,resume,answers,model){
 if(!target.originalQuestion||!referenceFor(target))return target;
 const {core,options}=sceneOptions(target,resume,answers);
 if(!options.length)return target;
 const result=await model(prompt,JSON.stringify({task:"hybrid",question:core,options:options.map((o,i)=>({id:i+1,prefix:o.prefix}))}),{timeoutMs:3500});
 const selected=Number.isInteger(result?.choice)&&options[result.choice-1];
 if(!selected)return target;
 return {...target,question:selected.prefix+core,hybridSource:selected.source};
}

// One speculative slot per interview. Never serialize raw audio or future text into a turn response.
export function prepare(session,{model,stream,active}){
 const index=session.mainIndex+1;
 const target=session.questionPlan[index];
 if(!session.useLlm||!target?.originalQuestion)return;
 const old=session.pendingScene;
 // A new concrete clue in the first answer can replace a generic bridge while the follow-up plays.
 const refresh=old?.target===target && !old.refreshed && session.isFollowUp && session.followUpDepth===1 &&
  old.question===target && sceneOptions(target,"",session.answers.slice(-1)).options.length>0;
 if(old?.target===target&&!refresh)return;
 const slot={target,index,refreshed:refresh};
 session.pendingScene=slot;
 const valid=()=>active()&&session.pendingScene===slot&&session.mainIndex+1===index&&session.questionPlan[index]===target;
 slot.ready=(async()=>{
  let chosen=target;
  // 有 JD 的题单最多引用一次简历作为过渡，不得改变考点。
  const linked=target.jobAnchored&&session.questionPlan.some(p=>p.hybridSource==="简历");
  try{chosen=await adapt(target,linked?"":session.resume,session.answers,model);}catch{/* fixed oral fallback */}
  if(!valid())return;
  slot.question=chosen;
  if(refresh && chosen===target && old.audio){slot.audio=old.audio;return;}
  if(!stream)return;
  try{
   const text=speechText(chosen.question);
   const result=await stream({text,signal:AbortSignal.timeout(12000)});
   const chunks=[];
   let bytes=0;
   for await(const chunk of result.stream){
    bytes+=chunk.byteLength;
    if(!valid()||bytes>1500000)return;
    chunks.push(chunk);
   }
   if(valid()&&bytes&&bytes%2===0)slot.audio={text,bytes:Buffer.concat(chunks),sampleRate:result.sampleRate};
  }catch{/* use on-demand speech */}
 })();
}
export function selectPrepared(session,next){
 const slot=session.pendingScene;
 if(next.mainIndex===session.mainIndex)return;
 next.pendingScene=null;
 next.preparedAudio=null;
 if(slot?.question&&slot.index===next.mainIndex&&slot.target===next.questionPlan[next.mainIndex]){
  next.questionPlan[next.mainIndex]=slot.question;
  if(slot.audio)next.preparedAudio={...slot.audio,version:next.version};
 }
}
export function cachedAudio(session,candidateId,input){
 const audio=session?.preparedAudio;
 if(!audio||session.candidateId!==candidateId||input.voice||input.turnId!==session.version||
    audio.version!==session.version||audio.text!==input.text||session.isFollowUp)return null;
 return audio;
}
