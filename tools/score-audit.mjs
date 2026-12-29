// Compare offline model results against a frozen benchmark or independent reviewer labels.
import {readFileSync,writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {pathToFileURL} from "node:url";
import {cases,calibration} from "./score-benchmark.mjs";

export function sampleKey(c){
  return createHash("sha256").update(JSON.stringify([c.role,c.question.question,c.answer,c.type,c.follow])).digest("hex").slice(0,20);
}
export function blindRows(items){
  return items.map(c=>({
    key:sampleKey(c),role:c.role,question:c.question.question,answer:c.answer,
    followUp:c.follow?(c.type==="hint"?"两个人都读到五，写回六，您是这个意思吗？":"可以举个例子吗？"):undefined,
    followAnswer:c.follow||undefined,min:null,max:null,reason:""
  })).sort((a,b)=>a.key.localeCompare(b.key));
}
export function audit(rows,items,labels=null){
  const expected=new Map([...cases,...calibration].map((c,i)=>[c,i]));
  const actual=new Map(rows.map(r=>[r.id,r]));
  if(rows.length!==items.length||actual.size!==items.length)throw Error("结果数量异常或编号重复");
  const manual=new Map();
  if(labels)for(const item of labels){
    if(manual.has(item.key)||![item.min,item.max].every(x=>Number.isInteger(x)&&x>=0&&x<=4)||
      item.min>item.max||!item.reason?.trim())throw Error("标注缺少依据、区间无效或重复");
    manual.set(item.key,item);
  }
  const counts={within:0,outside:0,pending:0,errors:0,unlabeled:0};
  const details=[];
  for(const c of items){
    const id=expected.get(c),r=actual.get(id),key=sampleKey(c);
    if(!r||(!r.error&&(r.role!==c.role||r.label!==c.label)))throw Error("缺少结果或题库版本不匹配 "+id);
    const label=manual.get(key);
    if(labels&&!label){counts.unlabeled++;continue;}
    if(label)manual.delete(key);
    const [low,high]=label?[label.min,label.max]:c.range;
    const state=r.error?"errors":r.level===null?"pending":
      !Number.isInteger(r.level)||r.level<0||r.level>4?"errors":
      r.level<low||r.level>high?"outside":"within";
    counts[state]++;
    if(state!=="within")details.push({id,key,state,role:c.role,question:c.question.question,
      answer:c.answer,follow:c.follow,expected:[low,high],actual:r.level,reason:r.reason||r.error});
  }
  if(manual.size)throw Error("标注不属于当前样本集");
  return {counts,details};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const args=process.argv.slice(2);
  const items=args.includes("--calibration")?calibration:cases;
  const files=args.filter(a=>!a.startsWith("--"));
  if(args.includes("--blind")){
    writeFileSync(files[0],JSON.stringify(blindRows(items),null,2),{flag:"wx"});
  }else{
    const rows=readFileSync(files[0],"utf8").replace(/^\uFEFF/,"").trim().split(/\r?\n/).map(x=>JSON.parse(x));
    const labels=files[1]?JSON.parse(readFileSync(files[1],"utf8").replace(/^\uFEFF/,"")):null;
    const result=audit(rows,items,labels);
    console.log(JSON.stringify(result,null,2));
    if(result.counts.outside||result.counts.errors||result.counts.unlabeled||!result.counts.within)process.exitCode=1;
  }
}
