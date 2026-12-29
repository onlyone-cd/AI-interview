import {test} from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once,EventEmitter} from "node:events";
import WebSocket from "ws";
import {attachRealtime} from "../realtime.mjs";

async function fixture(t,{intent="answer",expired=false}={}){
  const server=createServer(),frames=[],received=[];
  let active=true,explained=0;
  const upstream=new EventEmitter();
  const event=(type,data={})=>upstream.emit("message",JSON.stringify({type,...data}));
  upstream.readyState=1;
  upstream.close=()=>{upstream.readyState=3;};
  upstream.send=s=>{
    const msg=JSON.parse(s);frames.push(msg);
    if(msg.type==="session.update")event("session.updated");
    if(msg.type==="input_audio_buffer.append")event("conversation.item.input_audio_transcription.delta",{text:"已经",stash:"收到"});
    if(msg.type==="input_audio_buffer.commit")event("conversation.item.input_audio_transcription.completed",{transcript:"已经收到"});
    if(msg.type==="response.create"){
      event("response.audio.delta",{delta:"AAE="});
      event("response.audio_transcript.done",{transcript:"换个问法"});
      event("response.done",{response:{status:"completed"}});
    }
  };
  attachRealtime(server,{
    available:()=>true,dial:()=>{queueMicrotask(()=>upstream.emit("open"));return upstream;},
    authorize:()=>({id:"test",current:()=>active,question:"原题",
      classify:async(text,pcm)=>{
        if(expired)active=false;
        return {text,intent,part:intent==="answer"?{bytes:pcm.length}:null};
      },
      canExplain:()=>true,explain:()=>{explained++;return true;}
    })
  });
  server.listen(0,"127.0.0.1");await once(server,"listening");
  const host="127.0.0.1:"+server.address().port;
  const socket=new WebSocket("ws://"+host+"/api/candidate/speech/live",{origin:"http://"+host});
  t.after(()=>{socket.terminate();server.close();});
  socket.on("message",(raw,binary)=>{
    const data=binary?raw:JSON.parse(raw);received.push(data);
    if(data.type==="ready"){
      socket.send(Buffer.alloc(21000));
      socket.send(JSON.stringify({type:"finish"}));
    }
  });
  await once(socket,"open");socket.send(JSON.stringify({consent:true}));
  await once(socket,"close");
  return {frames,received,explained};
}
test("实时转写只提交最终文本，普通回答不触发语音模型自由出题", {timeout:5000},async t=>{
  const {received,frames}=await fixture(t);
  assert.equal(received[1].text,"已经收到");
  assert.equal(received.at(-1).data.part.bytes,21000);
  assert.equal(frames.at(-1).type,"input_audio_buffer.commit");
});
test("实时澄清交还统一审核，不能播放未经审核的回答", {timeout:5000},async t=>{
  const {received,explained}=await fixture(t,{intent:"clarify"});
  assert.equal(explained,0);
  assert.ok(!received.some(Buffer.isBuffer));
  assert.equal(received.at(-1).data.intent,"clarify");
});
test("实时转写期间题目变化，终止旧会话", {timeout:5000},async t=>{
  const {received,explained}=await fixture(t,{expired:true,intent:"clarify"});
  assert.equal(received.at(-1).reason,"stale");
  assert.equal(explained,0);
});
