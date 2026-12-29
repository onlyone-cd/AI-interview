// Synthetic cases only. Expectations are never passed to the model.
import {library,referenceFor} from "../tech-bank.mjs";
import {evaluate} from "../semantic-score.mjs";
export const cases=[];
const groups=[
 ["Java开发",0,1,"volatile 仅保证可见性，递增是读、计算、写回，两个线程可能读到同一个旧值并覆盖其中一次写入。","好比两个人都看到纸上是五，各自加一后都填六，明明加了两次却只多了一次。","volatile、CAS、锁、线程安全、可见性、原子性。","volatile 会把读取、加一、写回打包成一个原子步骤，所以绝对不会少计。"],
 ["前端开发",4,0,"同一任务先跑完同步代码，再清空微任务队列执行已完成的 Promise 的 then，之后下一个任务才执行定时器回调。","先把手头的代码做完，再跑那个已经有结果的异步回调，最后才轮到闹钟安排的事，就算闹钟设零也得等。","事件循环，宏任务，微任务，Promise，setTimeout。","定时器设为零就会立刻中断当前同步代码，先执行定时器，接着同步代码，最后执行 Promise 回调。"],
 ["AI应用工程师",9,0,"机械按字数会破坏语义边界，标题、前提与操作步骤分离会导致检索缺少上下文。可按章节分段并保留少量重叠。","比如从一句禁止操作的中间剪开，上一页只有不能，下一页只剩操作步骤，搜到后半页可能正好做反了。我会把条件和操作一起留着。","RAG，向量，分块，重叠，语义，知识库。","只要每块字数一样，向量检索就一定能自动补回前面的条件，截断句子绝不会影响理解。"],
 ["机器学习",13,2,"不平衡数据里负类占99%，全部预测为负也能有99%准确率，正类召回为零，应看召回率与精确率。","一百件货里只有一件坏的，机器每次都说是好的也对了九十九次，可唯一想找的坏货没找出来。","精度，召回率，F1，AUC，样本不均衡。","准确率达到百分之九十九，就能保证至少找出百分之九十九的少数类，正类不可能全部漏掉。"],
 ["数据库开发",16,3,"每个索引需要额外空间，写入时要维护多棵索引树。低选择性列可能根本不走索引，应该按真实负载和执行计划选。","就像每多一本目录都要占地方，改一条资料时还得把好几本目录一起改。要查的值如果几乎每行都有，翻目录也不省事。","索引，执行计划，选择性，B树，写放大。","每个字段加索引一定使所有查询更快，写入时索引不需要维护，也没有额外存储。"],
 ["软件测试",17,0,"边界值取0、1、2、98、99、100，区间内再取50。1到99通过，0和100拒绝，补测负数、小数、空值和非数字。","我会试刚好一件、九十九件和中间五十件，都应该买得到。再试零件和一百件，都该拦住。还会试两件、九十八件和空白。","等价类，边界值，异常，正向，反向，测试覆盖。","零件和一百件属于合法输入，应该通过；一件和九十九件都超出允许范围，应拒绝。"]
];
for(const [role,g,n,...answers] of groups){
  const question=library[g].questions[n];
  if(!referenceFor(question))throw Error("缺少基准 "+question.bankId);
  answers.forEach((answer,k)=>cases.push({role,question,answer,label:["专业正确","通俗正确","只列术语","明确错误"][k],range:k<2?[3,4]:[0,1]}));
}
for(const [label,answer,follow,type,range] of [
 ["主动纠正","volatile 让加一成为一个整体。","纠正一下，刚刚说反了。它只能让改动被看到。两个线程仍可能同时读到五，各自都写回六，所以丢了一次。","deepen",[3,4]],
 ["只复述提示","我不知道。","对，就是你说的，两个人都读到五，写回六。","hint",[0,1]],
 ["答非所问","我主要负责公司内部的报销系统，带了六个人，项目顺利交付。",null,null,[0,1]],
 ["部分正确","只能保证其他线程看见更新。",null,null,[1,2]]
])cases.push({role:"Java开发",question:library[0].questions[1],answer,label,range,follow,type});
// 额外边界题与前 28 个基础样例分开统计。
for(const [source,answer,label,range] of [
 [0,"两个线程都看到五，最后写六，所以可能少一次。不过只要加了 volatile，递增就变成了不可分割的一步，肯定不会少。","结论自相矛盾",[0,2]],
 [4,"先跑同步的代码，再跑定时器，最后才轮到早就成功的 Promise 回调。","只错关键顺序",[0,2]],
 [8,"用固定长度的好处是每段比较整齐，而且便于控制成本。","只谈好处未答风险",[0,2]],
 [12,"百分之九十九这个数字太高，不符合我的经验，我认为模型有问题。","没有给出原理",[0,1]],
 [16,"建的目录多了，占的空间也多。","只提一个代价",[1,3]],
 [20,"只需要测一件和九十九件，其他的都不用看。","只测合法端点",[1,2]],
 [0,"我之前是做销售的，自学编程。两个工人都在表上看到库存十，各自加一都填了十一，本该十二的，只算了一次。","转行通俗正确",[3,4]],
 [12,"拿一千封邮件，九百九十封是正常的。全部放行确实能对九百九十封，但垃圾邮件一封也拦不住。","跨领域类比",[3,4]]
]){
 const {question,role}=cases[source];
 cases.push({role,question,answer,label,range});
}
for(const [role,question,answer,label,range] of [
 ["销售经理","举一个客户续约遇到阻力的例子，您做了什么，如何确认结果？","我会先沟通，然后解决问题，提高满意度，争取续约。","假设冒充实际经历",[0,2]],
 ["销售经理","举一个客户续约遇到阻力的例子，您做了什么，如何确认结果？","上季度一个客户因为上线延期拒绝续约。我逐项对了工单，发现两个部门没拿到权限，协调当天开通并带着客户跑通一次。两周后我拿到签回的续约合同，财务也确认了到账。","真实行动与验证",[3,4]],
 ["财务会计","请举一个您实际处理过的对账差异，如何确定原因和验证处理结果？","团队非常重视对账，领导要求每笔都准确，我们一直做得很好。","团队口号无行动",[0,1]],
 ["财务会计","请举一个您实际处理过的对账差异，如何确定原因和验证处理结果？","月末余额差了一笔两千元。我拿流水号逐笔比对，查到银行三十一号扣款，我们一号才入账。我在余额调节表列出这笔未达项，核对调整后余额一致，次月又按凭证核实差额消除。","实际处理及闭环",[3,4]]
])cases.push({question:{question,isProject:true,dimension:"经历核实",rubric:{core:"本人采取了具体行动并给出可核实的结果。"}},role,answer,label,range});
// Reference-derived smoke tests only. Never pool with independently written cases.
export const calibration=library.flatMap(group=>group.questions.slice(0,10).flatMap(question=>{
  const ref=referenceFor(question);
  return [[ref.plain,"参考口语",[3,4]],[ref.wrong,"参考反例",[0,1]]].map(([answer,label,range])=>
    ({role:group.title,question,answer,label,range}));
}));
export async function runBenchmark(model,items=cases,write=console.log){
  const queue=items.slice();
  const ids=new Map([...cases,...calibration].map((c,i)=>[c,i]));
  async function worker(){
    while(queue.length){
      const c=queue.shift();
      const turns=[{question:c.question,answer:c.answer}];
      if(c.follow)turns.push({question:{question:c.type==="hint"?"两个人都读到五，写回六，您是这个意思吗？":"可以举个例子吗？"},answer:c.follow,followUpType:c.type});
      try{
        const result=await evaluate({items:turns,role:c.role,reference:referenceFor(c.question),model});
        write(JSON.stringify({id:ids.get(c),role:c.role,label:c.label,range:c.range,level:result.level,reason:result.reviewReason||result.comment,reviewed:!!result.reviewed,checks:result.checks}));
      }catch(e){write(JSON.stringify({id:ids.get(c),error:e.status||e.name}));}
    }
  }
  await Promise.all(Array.from({length:3},worker));
}
