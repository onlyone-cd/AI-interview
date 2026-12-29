import {preset} from "../point-score.mjs";
import {library,referenceFor} from "../tech-bank.mjs";
import {readFileSync,appendFileSync,writeFileSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {developmentRole} from "../development.mjs";
import {evaluate,competencyProfile} from "../semantic-score.mjs";

// Replay only the synthetic mobile suite. No resume, account identifiers or historical grades go to the judge.
export function replayCases(root){
  const tasks=[];
  for(const dir of readdirSync(root).sort()){
    if(!/^[1-9]-/.test(dir))continue;
    for(const [index,name] of ["一面","二面","三面","终面"].entries()){
      const r=JSON.parse(readFileSync(join(root,dir,(index+1)+name,"验收记录.json"),"utf8"));
      if(!developmentRole(r.title)||!r.name.includes("虚构测试")||r.round!==name)throw Error("非开发岗合成测试记录");
      const profile=competencyProfile({role:r.title,roundProfile:{name,assessment:"bands",level:[1,2,3,2][index]}});
      let current;
      for(const t of r.questions.slice(index===0?1:0)){
        const i=r.result.questions.findIndex(q=>q.question===t.prompt);
        if(i>=0){
          current={id:[r.run,index+1,i+1].join("-"),old:r.result.questions[i].points??null,role:r.title,profile,items:[]};
          tasks.push(current);
        }
        current.items.push({question:{question:t.prompt,source:"import"},answer:t.actualTranscript,...(i<0?{followUpType:"probe"}:{})});
      }
    }
  }
  if(tasks.length!==144||new Set(tasks.map(t=>t.id)).size!==144)throw Error("四轮样本缺失或重复");
  return tasks;
}
export function libraryCases(){
  const tasks=[];
  for(const [key,role] of [["backend","软件开发工程师"],["java","Java开发工程师"],["rag","AI开发工程师"]]){
    const bank=library.find(g=>g.key===key).questions;
    const selected=[1,2,3].flatMap((level,i)=>bank.filter(q=>q.level===level).slice(0,[13,13,12][i]).map(question=>({question,level})));
    for(const {question,level} of selected){
      const ref=referenceFor(question);
      const profile=competencyProfile({role,roundProfile:{assessment:"bands",level}});
      for(const [type,answer] of Object.entries({standard:ref.answer,wrong:ref.wrong,corrected:ref.wrong+" 更正一下，刚才说错了。"+ref.answer,empty:"抱歉，我完全不知道这道题的答案。"})){
        tasks.push({role,profile,id:[question.bankId,type].join("/"),items:[{question,answer}],reference:ref});
      }
    }
  }
  if(tasks.length!==456||new Set(tasks.map(t=>t.id)).size!==456)throw Error("专项样本不足");
  return tasks;
}

export async function replay(model,root,out,previous){
  let tasks=root==="library"||root==="points"?libraryCases():replayCases(root);
  if(root==="points"){
    tasks=tasks.filter(t=>["java","backend","rag"].some(k=>t.id.startsWith(k+"-"))&&
      library.find(g=>g.key===t.id.split("-")[0]).questions.slice(0,3).some(q=>t.id.startsWith(q.bankId)));
    for(const task of tasks){
      const item=task.items[0];
      item.question={...item.question,pointRule:preset(item.question.bankId)};
    }
    const sample=tasks.find(t=>t.id==="java-d7c6b4cc545b27b0/standard");
    const question=sample.items[0].question;
    const answer="volatile 只保证可见性，不能保证自增是原子操作。";
    const extra="两个线程都读到五，各自加一写回六，少了一次更新。";
    for(const [id,follow] of [["first",[]],["probe",[{question:{question:"能举例吗？"},answer:extra,followUpType:"deepen"}]],
      ["copy",[{question:{question:extra},answer:extra,followUpType:"hint"}]]]){
      tasks.push({...sample,id:"counter/"+id,items:[{question,answer},...follow]});
    }
  }
  if(previous){
    const rows=readFileSync(previous,"utf8").trim().split("\n").map(line=>JSON.parse(line));
    const unresolved=new Set(rows.filter(r=>r.result.checks?.some(c=>["scores","format"].includes(c.issue))&&r.result.level==null).map(r=>r.id));
    tasks=tasks.filter(t=>unresolved.has(t.id));
  }
  writeFileSync(out,"",{flag:"wx"});
  let errors=0;
  async function worker(){
    while(tasks.length){
      const {id,old,...args}=tasks.shift();
      let result;
      try{result=await evaluate({...args,model});}
      catch(e){errors++;result={error:e.status||"service"};}
      appendFileSync(out,JSON.stringify({id,old,result})+"\n");
      if(errors>=4)throw Error("模型调用异常");
    }
  }
  await Promise.all(Array.from({length:4},worker));
  if(errors)throw Error("评分服务异常");
}
