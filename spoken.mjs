import {createHmac, randomBytes} from "node:crypto";
// 每段录音对应一次识别结果；绑定题号、场次和 PCM，合并补充回答时不接受自行编辑的文本。
const key=randomBytes(32);
function sign(id,turnId,text,pcm){
  return createHmac("sha256",key).update(JSON.stringify([id,turnId,text])).update(pcm).digest("hex");
}
export function speechReceipt(id,turnId,text,wav){
  return pcmReceipt(id,turnId,text,wav.subarray(44));
}
export function pcmReceipt(id,turnId,text,pcm){
  return {text,bytes:pcm.length,signature:sign(id,turnId,text,pcm)};
}
export function verifiedAnswer(id,input){
  const parts=input.parts;
  if(!Array.isArray(parts)||!parts.length||parts.length>400||typeof input.audio!=="string")return null;
  const wav=Buffer.from(input.audio.replace(/^data:audio\/wav;base64,/,""),"base64");
  if(wav.length<=44 || wav.toString("ascii",0,4)!=="RIFF" || wav.toString("ascii",8,12)!=="WAVE" ||
     wav.readUInt32LE(24)!==16000 || wav.readUInt32LE(40)!==wav.length-44)return null;
  let pos=44;
  for(const part of parts){
    if(!Number.isSafeInteger(part?.bytes)||part.bytes<=0||pos+part.bytes>wav.length||typeof part.text!=="string")return null;
    if(part.signature!==sign(id,input.turnId,part.text,wav.subarray(pos,pos+part.bytes)))return null;
    pos+=part.bytes;
  }
  if(pos!==wav.length)return null;
  return {answer:parts.map(p=>p.text).join("\n"),durationMs:Math.round((wav.length-44)/32),mime:"audio/wav",inputMode:"voice"};
}
