import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

test("语音分段合并、重试保留、过期转写丢弃", async () => {
  const window = {};
  let processor;
  window.AudioContext = class {
    sampleRate = 16000;
    createMediaStreamSource() { return { connect() {} }; }
    createScriptProcessor() { return processor = { connect() {}, disconnect() {} }; }
    close() {}
  };
  const requests = [];
  const transcripts = [];
  const source = await readFile(new URL("../public/voice.js", import.meta.url), "utf8");
  runInNewContext(source, {
    window, navigator: { mediaDevices:{ getUserMedia:async () => ({ getTracks:()=>[] }) } },
    Blob, setInterval, clearInterval,
    FileReader: class { readAsDataURL() { this.result = "test"; this.onload(); } },
    fetch: async path => path === "/api/capabilities" ? { json:()=>({}) }
      : new Promise(resolve => requests.push(text => resolve({ok:true,json:async()=>({text})})))
  });
  const voice = window.Voice;
  await voice.init({ onTranscript:text => transcripts.push(text) });
  const tick = () => new Promise(resolve=>setImmediate(resolve));
  async function record() {
    await voice.toggle();
    try {
      for (const amplitude of [0.2,0,0.2,0.2]) processor.onaudioprocess({
        inputBuffer:{ getChannelData:()=>new Float32Array(4000).fill(amplitude) },
        outputBuffer:{ getChannelData:()=>new Float32Array(4000) }
      });
    } finally { voice.toggle(); }
    await tick();
  }
  await record();
  requests.shift()("第一段");
  await tick();
  await record();
  requests.shift()("第二段");
  await tick();
  const clip = voice.answerClip();
  assert.equal(clip.durationMs,2000);
  assert.equal(clip.blob.size,64044);
  assert.equal(clip.speechFeatures.activeMs,1500);
  assert.equal(clip.speechFeatures.silenceMs,500);
  assert.deepEqual(await voice.answerClip().blob.arrayBuffer(),await clip.blob.arrayBuffer());
  await record();
  voice.clearClips();
  requests.shift()("上一题迟到的转写");
  await tick();
  assert.deepEqual(transcripts,["第一段","第二段"]);
  assert.equal(voice.answerClip(),null);
});

test("正常与慢速播报均处理技术名词，保持标识符完整",async()=>{
 const played=[];
 const source=await readFile(new URL("../public/voice.js",import.meta.url),"utf8");
 const window={speechSynthesis:{cancel(){},speak(utterance){played.push([utterance.text,utterance.rate]);utterance.onend()}}};
 runInNewContext(source,{window,SpeechSynthesisUtterance:class{constructor(t){this.text=t}}});
 const {speechText}=await import("../public/opening.js");
 assert.equal(speechText("RAG 和 rag，Ragnar"),"R A G 和 R A G，Ragnar");
 await window.Voice.init({speechText});
 const text="用Java访问MySQL、Redis，K8s 上的C++和JavaScript服务怎么调API？user_id";
 await window.Voice.speak(text);
 await window.Voice.slow(text);
 assert.equal(played.length,2);
 assert.equal(played[0][0],played[1][0]);
 assert.match(played[0][0],/Java .*My S Q L、 Redis， Kubernetes .*C plus plus .*JavaScript .*A P I？user_id/);
 assert.ok(played[1][1]<played[0][1]);
});

test("试音 WAV 限定 16 kHz 单声道 16 位，超过 15 秒截断",async()=>{
 const window={};
 runInNewContext(await readFile(new URL("../public/voice.js",import.meta.url),"utf8"),{window,Blob});
 const out=window.Voice.trialWav(new Float32Array(48000*16).fill(.25),48000);
 const buf=Buffer.from(await out.arrayBuffer());
 assert.equal(buf.length,480044);
 assert.equal(buf.readUInt32LE(24),16000);
 assert.equal(buf.readUInt16LE(22),1);
 assert.equal(buf.readInt16LE(44),8192);
});
