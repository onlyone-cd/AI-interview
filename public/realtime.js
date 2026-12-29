// 连接按面试复用，每段 PCM 与当前题号单独绑定。退出、切后台或换账号时释放。
(()=>{
let saved;
window.closeInterviewVoice=()=>{
  const old=saved;saved=null;
  if(old && old.socket.readyState<2)old.socket.close();
};
window.openInterviewVoice=function({token,interviewId,turnId,partial,boundary,ambient,continuous=false}){
  const url=new URL("/api/candidate/speech/live",location.href);
  url.protocol=url.protocol==="https:"?"wss:":"ws:";
  let socket,retried=false;
  // 六秒内的音频允许回放到一次新连接，超过上限由原整段识别接手。
  const replay=[];
  let ready=false,done=false,finishing=false,sent=0,bytes=0,resolve;
  const pending=[];
  let stream,finishReply,controller,interaction;
  const reply=new Promise(r=>finishReply=r);
  const outcome=new Promise(r=>resolve=r);
  let timeout=setTimeout(()=>close(),8500);
  function close(value=null){
    if(done)return;
    done=true;
    clearTimeout(timeout);
    if(!value || value.stale || !continuous){
      if(saved?.socket===socket)saved=null;
      socket.close();
    }else if(saved?.socket===socket)saved.idle=true;
    replay.length=0;
    if(stream){
      if(value?.intent==="liveClarify")controller.close();
      else controller.error(Error("播报已中断"));
      finishReply(value?.text||"");
    }
    resolve(value);
  }
  function interrupt(){
    if(!done && continuous && socket.readyState===1 && stream){
      socket.send(JSON.stringify({type:"interrupt"}));
      close({interrupted:true});
    }else close();
  }
  function flush(){
    if(!ready||done)return;
    if(socket.readyState!==1||socket.bufferedAmount>256000)return close();
    while(pending.length)socket.send(pending.shift());
    if(finishing)socket.send(JSON.stringify({type:"finish"}));
  }
  function connect(){
    const reuse=continuous && saved?.idle && saved.token===token &&
      saved.id===interviewId && saved.socket.readyState===1;
    if(!reuse){
      window.closeInterviewVoice();
      socket=new WebSocket(url);
      socket.binaryType="arraybuffer";
      if(continuous)saved={socket,token,id:interviewId,idle:false};
    }else{socket=saved.socket;saved.idle=false;}
    const channel=socket;
    channel.onopen=()=>channel.send(JSON.stringify({token,interviewId,turnId,consent:true,continuous}));
    channel.onerror=()=>{};
    channel.onclose=()=>{
      if(done || channel!==socket)return;
      if(continuous && saved?.socket===channel && !retried && !stream && sent<=192000 && !document.hidden && navigator.onLine){
        retried=true;ready=false;
        pending.splice(0,pending.length,...replay);
        clearTimeout(timeout);timeout=setTimeout(()=>close(),10000);
        try{connect();return;}catch{}
      }
      close();
    };
    channel.onmessage=({data})=>{
      if(channel!==socket||done)return;
      try{
        if(data instanceof ArrayBuffer){
          if(!ready||!finishing)return;
          bytes+=data.byteLength;
          if(bytes>1440000)return close();
          if(!stream){
            stream=new ReadableStream({
              start(c){controller=c;},
              cancel(){controller=null;stream=null;finishReply("");close();}
            });
            resolve({intent:"liveClarify",text:"正在换个说法…",interaction,pcm:{stream,reply,cancel:interrupt}});
          }
          controller.enqueue(new Uint8Array(data));return;
        }
        const event=JSON.parse(data);
        if(event.type==="ready"&&!ready){
          ready=true;
          if(!finishing)clearTimeout(timeout);
          flush();
        }else if(event.type==="interaction"&&finishing)interaction=event.kind;
        else if(event.type==="partial"&&!finishing)partial(event);
        else if(event.type==="ambient"&&!finishing)ambient?.();
        else if(event.type==="speech"&&!finishing)boundary?.(false);
        else if(event.type==="boundary"&&!finishing)boundary?.(true,event.text);
        else if(event.type==="error"){
          if(continuous && !retried && event.reason==="provider" && !stream)channel.close();
          else close(event.reason==="stale"?{stale:true}:null);
        }
        else if(event.type==="result"&&ready&&finishing){
          if(!event.data?.text || (event.data.part && event.data.part.bytes!==sent))return close();
          close(event.data);
        }
      }catch{close();}
    };
    if(reuse)channel.send(JSON.stringify({type:"begin",turnId}));
  }
  connect();
  return {
    push(samples){
      if(done||finishing)return;
      sent+=samples.byteLength;
      for(let i=0;i<samples.length;i+=3200){
        const block=samples.slice(i,i+3200);
        pending.push(block);
        if(!retried && sent<=192000)replay.push(block);
      }
      flush();
    },
    finish(){
      if(!done){
        finishing=true;
        clearTimeout(timeout);
        timeout=setTimeout(()=>close(),18000);
        flush();
      }
      return outcome;
    },
    cancel:()=>close()
  };
};

})();
