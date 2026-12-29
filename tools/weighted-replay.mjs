import {dutyRule} from "../development-duty.mjs";
import {library} from "../tech-bank.mjs";
import {preset} from "../point-score.mjs";
import {evaluate} from "../semantic-score.mjs";

// 手写答案，不读取参考答案生成作答。仅用于显式启动的模型回归。
const samples=[
 ["backend","CSV嵌套引号",
  "按逗号直接拆字符串会把双引号里的逗号也当分隔符。换用遵循CSV引号和转义规则的库来读。",
  "代码直接按逗号拆开了，没有区分引号内外。",
  "是字符颜色不对，改成黑色字体就能解决。"],
 ["java","原子计数器",
  "检查余额度与递增之间别的线程也能通过检查。把检查和递增放进同一把锁的临界区，所有入口都用这把锁。",
  "检查和递增是两个独立操作，多个线程可以同时通过检查。",
  "只要用了原子变量多个方法自然就是原子的，把计数器改成普通整数就行。"],
 ["rag","召回评估",
  "同一篇相关文档重复出现时被累加了。用检索文档ID集合与标注相关ID集合的交集大小除以标注相关ID集合大小。",
  "同一个相关文档被重复算进了命中数量。",
  "重复次数越多说明召回的文档越全面，应把每次重复都算成新的相关文档。"]
];
const rounds=[
 ["backend","BOM首列识别·根因","我会先怀疑文件开头有不可见的BOM，它混进了第一个列名，肉眼看还是编号，按字符串匹配却对不上，其他列不受影响。"],
 ["java","线程中断·根因","优先看捕获InterruptedException的分支。异常清掉中断标记后如果只记日志就继续跑，下次循环看不到中断信号，所以任务一直不停。"],
 ["rag","版本有效期·根因","最新文件虽然入库了但尚未生效，检索如果只按发布时间排序，没有用提问时点筛有效期，就会把未来政策当成当前规则。"],
 ["backend","缓存负值·方案权衡","创建成功并提交后删掉之前的空缓存。代价是失效后读请求会直接回源，数据库压力会增加。若只能接受短暂延迟，也可把空记录的缓存时长缩短。"],
 ["java","Future取消·方案权衡","我会用cancel(true)请求中断并在计算循环里检查中断状态然后退出。检查太稀疏会拖慢取消，太频繁增加开销。也可改用线程共享的取消令牌主动退出。"],
 ["rag","时间切分·方案权衡","按时间划分，训练只用截止日前的数据，之后留作验证。代价是能训练的时间范围缩短，也可用多次滚动时间窗验证。"],
 ["backend","消息确认·应急沟通","先暂停问题消费者，核对已确认但未落库的消息，按业务键去重后补处理。告诉业务部分请求可能显示成功却没生效，给出核实的时间和订单范围。持续同步未对账条数和重复处理数，直到两项都归零。"],
 ["java","线程池拒绝·应急沟通","先限流，切到有明确拒绝反馈的策略，让调用方稍后重试。向业务说明高峰有任务提交后没有执行，核查影响范围。每五分钟同步提交数与成功执行、在途和明确拒绝数量的差额，确认不再静默丢失。"],
 ["rag","表格切分·应急沟通","先停用受影响的跨页片段，让用户查原表，补齐列标题和单位后小范围复测。通知业务跨页表格的数值可能归错列，先不要据此决策。持续通报抽检中数值与原始列名单位一致的比例。"]
];
const duties=[
 ["backend","请从接到任务开始，说说您准备怎么做，如何检查结果。","我会先确认文件编码和列约束，逐行校验后暂存，再按业务键去重入库。用含重复行、缺列和合法行的文件回放，核对成功数、错误行号和数据库记录。"],
 ["java","订单处理成功后，同一条消息又送到了。您会如何判断原因，怎样验证不会重复处理？","用消息号比对订单提交时间、消费者确认日志和重投次数，查是否在提交后没来得及确认。测试环境在提交后确认前停进程，再重投同一事件，断言订单只有一条且只扣一次款。"],
 ["rag","两款产品的型号只差一位数字，检索结果却经常混在一起。您会怎么判断原因，如何检查改进效果？","先看分词是否保留整个编号，比较向量和精确检索的候选顺序，找出相似型号何时混入。准备成对的近似型号查询，比较改前改后的首位正确率和错型号比例。"]
];
export async function replayWeighted(model,extended=false,controls=false){
 if(extended){
   let failed=0;
   const checks=controls?rounds.slice(-3).flatMap(([role,name])=>[
     [role,name,"我会妥善处理，做好沟通，持续关注，保证顺利解决。",0],
     [role,name,({backend:"先暂停有问题的消费者，防止继续错误确认。",java:"立即限制提交速率，在队列满时显式返回拒绝。",rag:"暂时从检索范围中隔离所有受影响的跨页表格块。"})[role],40]
   ]):[...rounds,...duties];
   for(const [role,name,answer,expected=100] of checks){
     const q=library.find(g=>g.key===role).questions.find(x=>x.topic===name);
     const question=q?.oral.question??("以「"+({backend:"文件导入",java:"消息队列",rag:"向量检索"})[role]+"」为例，"+name);
     const pointRule=q?preset(q.bankId):dutyRule({question,source:"duty",bankId:"jd-replay"});
     if(!pointRule)throw Error(name);
     const result=await evaluate({items:[{question:{question,pointRule},answer}],role:({backend:"软件开发",java:"Java开发",rag:"AI开发"})[role],profile:{assessment:"bands"},model});
     console.log(JSON.stringify({role,name,expected,points:result.points,judge:result.judge,missing:result.missing}));
     if(result.points!==expected||result.judge!=="points")failed++;
     if(result.level==null)break;
   }
   return failed;
 }
 let failed=0;
 for(const [role,name,...answers] of samples){
   const q=library.find(g=>g.key===role).questions.find(x=>x.topic===name+"·修复");
   for(const [i,answer] of answers.entries()){
     const expected=[100,40,0][i];
     const grade=await evaluate({items:[{question:{question:q.oral.question,pointRule:preset(q.bankId)},answer}],model});
     console.log(JSON.stringify({role,name,expected,actual:grade.points??null,judge:grade.judge,rows:grade.pointBreakdown?.rows.map(r=>[r.status,r.earned,r.reason])}));
     if(grade.points!==expected||grade.judge!=="points")failed++;
     if(grade.level==null&&grade.judge!=="points"&&!grade.pointBreakdown)throw Error("评分未完成，停止后续模型请求。"+grade.comment);
   }
 }
 return failed;
}
