// Run with node tools/preview.mjs [Wi-Fi IPv4]. Only explicitly listed demo assets are served.
import {createServer} from "node:http";
import {networkInterfaces} from "node:os";
import {readFile} from "node:fs/promises";
import {extname} from "node:path";

import {execFile,execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
const voice=process.argv[2]==="--voice";
const ip=voice?undefined:process.argv[2];
const port=Number(process.env.PREVIEW_PORT||(voice?5287:5286));
const args=["-X","utf8",fileURLToPath(new URL("./preview-asr.py",import.meta.url))];
if(voice)execFileSync("python",[...args,"--check"],{windowsHide:true});
let busy=false;
async function transcribe(req,res){
  const send=(code,data)=>{
    res.writeHead(code,{"Content-Type":"application/json","Cache-Control":"no-store"});
    res.end(JSON.stringify(data));
  };
  if(req.headers.origin!=="http://127.0.0.1:"+port || req.headers["content-type"]!=="audio/wav")
    return send(403,{error:"请使用本机语音入口"});
  if(busy)return send(429,{error:"请等待上一段录音识别完成"});
  busy=true;
  try{
    const chunks=[];
    let size=0;
    for await(const part of req){
      size+=part.length;
      if(size>8*1024*1024) return send(413,{error:"请缩短录音后重试"});
      chunks.push(part);
    }
    const data=await new Promise((resolve,reject)=>{
      const worker=execFile("python",args,{windowsHide:true,timeout:90000},(err,out)=>err?reject(err):resolve(out));
      worker.stdin.on("error",reject);
      worker.stdin.end(Buffer.concat(chunks));
    });
    const {text}=JSON.parse(data);
    if(!text)return send(422,{error:"未识别到语音，请重新录制"});
    send(200,{text});
  }catch{send(500,{error:"本机识别失败，请重试"});}
  finally{busy=false;}
}
if(ip && (!/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) ||
 !Object.values(networkInterfaces()).flat().some(n=>n.family==="IPv4" && n.address===ip)))
  throw Error("请指定本机的局域网 IPv4 地址");
const files=new Set(("candidate.html app.css studio.css preflight.css preflight.js candidate.js voice-draft.js realtime.js voice.js studio.js "+
 "opening.js opening-welcome.mp3 opening-rules.mp3 opening-voice.mp3 speech-intent.js opening-closing.mp3 candidate.webmanifest interview-180.png interview-192.png interview-512.png interviewer.js host.webp room.webp vendor/three.js").split(" "));
const mime={".mp3":"audio/mpeg",".webmanifest":"application/manifest+json",".png":"image/png",".webp":"image/webp",".css":"text/css",".js":"text/javascript",".html":"text/html"};
const demo=await readFile(new URL("./preview-client.js",import.meta.url));
const assets=new Map([["preview-client.js",demo]]);
for(const file of files){
  let bytes=await readFile(new URL("../public/"+file,import.meta.url));
  if(file==="candidate.html") bytes=Buffer.from(bytes.toString()
    .replace('<script defer src="/install.js"></script>','<script src="/preview-client.js"></script>')
    .replace('<title>AI 面试</title>','<title>模拟面试 · 仅供体验</title>')
    .replace('id="installApp">安装','id="installApp">重置')
    .replace('面试由 AI 提问和评分，结果仅供参考，最终由招聘人员复核。','这是模拟体验，使用固定问题与示例报告，不会上传答案或录音。请勿输入真实个人信息。以下为正式面试须知。'));
  if(voice && file==="candidate.html")bytes=Buffer.from(bytes.toString()
    .replace("<html ", '<html data-local-voice="true" ')
    .replace("这是模拟体验，使用固定问题与示例报告，不会上传答案或录音。","本机语音体验使用固定问题与示例报告。回答录音只在这台电脑上转写，不落盘。")
    .replace("以下检测均可跳过。","要用语音，请确认听到提示音并完成麦克风检测。摄像头可跳过。"));
  assets.set(file,bytes);
}
for(const host of ["127.0.0.1",ip].filter(Boolean)){
  createServer((req,res)=>{
    const path=req.url.split("?")[0];
    if(voice && req.method==="POST" && path==="/local-asr")return transcribe(req,res);
    const name=path==="/" || path==="/candidate"?"candidate.html":path.slice(1);
    if(req.method!=="GET" || !assets.has(name)){res.writeHead(404);res.end();return;}
    res.writeHead(200,{"Content-Type":mime[extname(name)],"Cache-Control":"no-store",
      "Content-Security-Policy":"default-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; img-src 'self' data: blob:; frame-ancestors 'none'; form-action 'none'"});
    res.end(assets.get(name));
  }).listen(port,host,function(){console.log("http://"+host+":"+this.address().port+"/candidate");});
}
