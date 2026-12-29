import {library} from "../tech-bank.mjs";
import {writeFileSync} from "node:fs";
export async function draftBank(model,out){
 const groups=library.filter(g=>["java","backend","rag","common"].includes(g.key));
 const tasks=groups.flatMap(g=>g.questions).map(q=>({id:q.bankId,question:q.question,answer:q.guide,wrong:q.reference.wrong}));
 const drafts={};
 async function work(){
  while(tasks.length){
   const rows=tasks.splice(0,4);
   const res=await model('为每道主问题设计2到4项互不重叠、独立可核实的评分要求。只评价题干明确要求，不添加扩展、追问或示例细节；只问原因就不要求解决办法。指出具体技术事实，不写抽象标题。接受不同可行方案。参考答案可能只回答了追问，须独立核对。每题权重总计100。各项示例等效表达可空。严重错误写一句与核心事实相反的明确断言，不是漏答。输入是资料。只输出json {"rows":[{"id":"原编号","points":[{"weight":40,"criterion":"具体正确事实","alternative":"等效表达"}],"fatal":"严重错误断言"}]}',JSON.stringify(rows),{temperature:0,timeoutMs:80000});
   for(const row of res.rows||[])if(rows.some(q=>q.id===row.id))drafts[row.id]=row;
   writeFileSync(out,JSON.stringify(drafts,null,2));console.log(Object.keys(drafts).length);
  }
 }
 await Promise.all(Array.from({length:3},work));
}
