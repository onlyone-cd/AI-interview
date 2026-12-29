import JSZip from "jszip";
import {DOMParser} from "@xmldom/xmldom";
import {createHash} from "node:crypto";

import {pointText,fromText} from "./point-score.mjs";
const headings=["轮次","评分维度","知识点","权重","主问题","考察意图","关键词","追问一","追问二","4档","3档","2档","1档","评分点（分值|要求|等效表达）","关键错误"];
const xml=value=>String(value??"").replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g,"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
const ns="http://schemas.openxmlformats.org/";
const main=ns+"spreadsheetml/2006/main";
const rel=ns+"officeDocument/2006/relationships";
const column=i=>String.fromCharCode(65+i);
export async function sheet(rows,headers=headings){
 const zip=new JSZip();
 const file=(n,s)=>zip.file(n,'<?xml version="1.0" encoding="UTF-8"?>'+s);
 file("[Content_Types].xml",'<Types xmlns="'+ns+'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
 for(const [path,type,target] of [["_rels/.rels","officeDocument","xl/workbook.xml"],["xl/_rels/workbook.xml.rels","worksheet","worksheets/sheet1.xml"]]){
   file(path,'<Relationships xmlns="'+ns+'package/2006/relationships"><Relationship Id="rId1" Type="'+rel+'/'+type+'" Target="'+target+'"/></Relationships>');
 }
 file("xl/workbook.xml",'<workbook xmlns="'+main+'" xmlns:r="'+rel+'"><sheets><sheet name="题库" sheetId="1" r:id="rId1"/></sheets></workbook>');
 const table=[headers,...rows].map((row,i)=>'<row r="'+(i+1)+'">'+row.map((v,j)=>'<c r="'+column(j)+(i+1)+'" t="inlineStr"><is><t xml:space="preserve">'+xml(v)+'</t></is></c>').join("")+'</row>').join("");
 file("xl/worksheets/sheet1.xml",'<worksheet xmlns="'+main+'"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>'+headers.map((h,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+(i===4?62:i<4?18:38)+'" customWidth="1"/>').join("")+'</cols><sheetData>'+table+'</sheetData><autoFilter ref="A1:'+column(headers.length-1)+(rows.length+1)+'"/></worksheet>');
 return zip.generateAsync({type:"nodebuffer",compression:"DEFLATE"});
}
export function jobRows(kb,blank){
 return kb.rounds.flatMap(r=>blank?r.dimensions.map(d=>[r.name,d.name,"","3"]):
   r.topics.flatMap(t=>t.probes.map(p=>[r.name,t.dimension,t.topic,t.weight,p.question,p.intent,
      (p.keywords||[]).join("、"),p.followUps?.[0],p.followUps?.[1],...[4,3,2,1].map(i=>p.rubric?.[i]),pointText(p.pointRule),p.pointRule?.fatal])));
}
function fail(msg){throw Object.assign(new Error(msg),{code:"SHEET"});}
const tags=(node,name)=>Array.from(node.getElementsByTagNameNS("*",name));
export async function readSheet(data){
 const buf=Buffer.from(String(data).split(",").at(-1),"base64");
 if(!buf.length||buf.length>4*1024*1024)fail("请选择不超过 4 MB 的 xlsx 文件");
 const zip=await JSZip.loadAsync(buf);
 if(Object.keys(zip.files).filter(k=>/^xl\/worksheets\/sheet\d+\.xml$/.test(k)).length!==1)fail("请只保留一个题库工作表");
 let remaining=12*1024*1024;
 async function part(name){
   const entry=zip.file("xl/"+name+".xml");
   if(!entry)fail("缺少工作表数据，请使用下载的模板");
   const raw=await new Promise((resolve,reject)=>{
     const chunks=[],stream=entry.nodeStream();
     stream.on("data",chunk=>{
       remaining-=chunk.length;
       if(remaining<0){stream.pause();reject(new Error("工作表过大"));return;}
       chunks.push(chunk);
     }).on("error",reject).on("end",()=>resolve(Buffer.concat(chunks).toString("utf8")));
   });
   if(/<!DOCTYPE|<!ENTITY/i.test(raw))fail("工作表包含不支持的 XML 声明");
   return new DOMParser({errorHandler:()=>fail("工作表格式异常")}).parseFromString(raw,"application/xml");
 }
 const shared=zip.file("xl/sharedStrings.xml")?tags(await part("sharedStrings"),"si").map(n=>n.textContent):[];
 const rows=tags(await part("worksheets/sheet1"),"row");
 if(rows.length>2001)fail("每次最多导入 2000 行");
 const parsed=rows.map((row,i)=>{
   const values=Array(headings.length).fill("");
   const index=Number(row.getAttribute("r"))||i+1;
   for(const cell of tags(row,"c")){
     if(tags(cell,"f").length)fail("第 "+index+" 行含公式，请先粘贴为值");
     const address=cell.getAttribute("r");
     const col=address.charCodeAt(0)-65;
     const type=cell.getAttribute("t");
     const text=type==="inlineStr"?cell.textContent:tags(cell,"v")[0]?.textContent;
     const v=String(type==="s"?(shared[Number(text)]??""):(text??"")).trim();
     if(!v)continue;
     if(!/^[A-O]\d+$/.test(address))fail("第 "+index+" 行存在模板外数据");
     values[col]=v;
   }
   return {index,values};
 });
 if(!parsed.length||headings.some((x,i)=>(i<13||parsed[0].values[i])&&parsed[0].values[i]!==x))fail("表头不符，请使用岗位详情下载的模板");
 return parsed.slice(1).map(row=>row.values.slice(13).some(Boolean)?row:{...row,values:row.values.slice(0,13)});
}
export const normalize=value=>String(value).normalize("NFKC").toLowerCase().replace(/[\s，。！？、,.!?；;：:]/gu,"");
export function prepareImport(kb,rows){
 if(kb.stale)fail("岗位已变更，请先重建题库再导入");
 const existing=jobRows(kb,false);
 const seen=new Set(existing.map(r=>normalize(r[4])));
 const used=new Set(existing.map(r=>r[0]+"/"+normalize(r[2])));
 const items=new Map(),skipped=[];
 for(const {index,values:v} of rows){
   if(!v[2]&&!v.slice(4).some(Boolean))continue;
   const error=m=>fail("第 "+index+" 行 · "+m);
   const [name,dimension,topic,w,question,intent,words,f1,f2,r4,r3,r2,r1]=v;
   const round=kb.rounds.find(r=>r.id===name||r.name===name);
   if(!round?.dimensions.some(d=>d.name===dimension))error("轮次或维度与岗位不一致");
   if(!normalize(topic)||topic.length>40||!normalize(question)||question.length<8||question.length>200)error("知识点须为 1–40 字，主问题须为 8–200 字");
   if(!/^[1-5]$/.test(w))error("权重请填 1–5 的整数");
   const keywords=words.split(/[,，、\n]/).map(k=>k.trim()).filter(Boolean);
   if(!keywords.length||keywords.length>6||keywords.some(k=>k.length>20))error("请填 1–6 个关键词，以顿号分隔，每个最多 20 字");
   if(![r4,r3,r2,r1].every(x=>x&&x.length<=300)||intent.length>120||f1.length>80||f2.length>80)error("请填写四档评分标准，每档最多 300 字，追问最多 80 字，意图最多 120 字");
   const key=round.name+"/"+normalize(topic);
   if(seen.has(normalize(question))||used.has(key)){skipped.push(index);continue;}
   const item=items.get(key)||{round:round.id,topic,dimension,weight:Number(w),probes:[]};
   if(item.dimension!==dimension||item.weight!==Number(w))error("同一知识点的维度和权重必须一致");
   if(item.probes.length>=6)error("一个知识点最多 6 道题");
   let pointRule;
   try{pointRule=fromText(v[13],v[14]);}catch(e){error(e.message);}
   item.probes.push({question,pointRule,intent:intent||"考察"+topic,keywords,followUps:[f1,f2].filter(Boolean),rubric:{4:r4,3:r3,2:r2,1:r1}});
   items.set(key,item);seen.add(normalize(question));
 }
 if(!items.size&&!skipped.length)fail("没有找到题目，请在模板中填写数据");
 const list=[...items.values()];
 const digest=createHash("sha256").update(JSON.stringify([kb.rounds,list,skipped])).digest("hex");
 return {list,skipped,digest,count:list.reduce((s,t)=>s+t.probes.length,0)};
}
