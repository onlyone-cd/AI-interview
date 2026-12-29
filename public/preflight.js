// 环境噪音只在本机检测。试音转写与正式题目、计分、录音保存相互独立。
(() => {
  const $=id=>document.getElementById(id);
  const dialog=$("consentSheet"), next=$("consentStart"), back=$("prepBack");
  const titles=["面试须知","设备与环境检测","麦克风与语音识别","即将开始"];
  const panels=["prepRules","prepDevices","prepPractice","prepCount"];
  let step, begin, connected=false, heard, passed, counter, network, light;
  let generation=0, stream, ctx, testTimer, finishTrial, request, checkSpeech, objectURL;
  const resumeKey="voice-verified-v1";
  let interview,device,shortcut,busy=false;
  function forget(){try{sessionStorage.removeItem(resumeKey);}catch{}}
  function recent(id){
    try{
      const entry=JSON.parse(sessionStorage.getItem(resumeKey));
      const age=Date.now()-entry.at;
      if(entry.id===id&&entry.device&&age>=0&&age<30*60*1000)return entry.device;
    }catch{}
  }
  function remember(){
    if(device&&passed&&confirm.checked&&interview){
      try{sessionStorage.setItem(resumeKey,JSON.stringify({id:interview,at:Date.now(),device}));}catch{}
    }
  }
  async function resumeCheck(){
    const epoch=generation;
    busy=true;next.disabled=true;next.textContent="正在检查麦克风…";
    const run=network=new AbortController();
    const timer=setTimeout(()=>{
      if(generation!==epoch)return;
      run.abort();shortcut=null;forget();$("resumeCheck").hidden=true;
      page($("consentCheck").checked&&!document.hidden?1:0);
    },5500);
    let input;
    try{
      if(recent(interview)!==shortcut)throw Error();
      const permission=await navigator.permissions?.query({name:"microphone"});
      if(permission?.state!=="granted"||epoch!==generation||run.signal.aborted)throw Error();
      input=await navigator.mediaDevices.getUserMedia({audio:true});
      const track=input.getAudioTracks()[0];
      if(epoch!==generation||track?.readyState!=="live"||track.muted||track.getSettings().deviceId!==shortcut)throw Error();
      await Voice.refresh(run.signal);
      if(epoch!==generation||!shortcut||document.hidden||run.signal.aborted||!Voice.status().asr?.ready||track.readyState!=="live"||track.muted)throw Error();
      if(!$("consentCheck").checked)throw Error();
      const start=begin;
      input.getTracks().forEach(t=>t.stop());input=null;
      close();start();
    }catch{
      if(epoch===generation&&dialog.open){
        shortcut=null;forget();$("resumeCheck").hidden=true;
        if($("consentCheck").checked&&!document.hidden)page(1);else page(0);
      }
    }finally{
      clearTimeout(timer);input?.getTracks().forEach(t=>t.stop());
      if(epoch===generation){busy=false;ready();}
    }
  }
  function result(id,msg,ok) {
    $(id).textContent=msg;
    $(id).dataset.ok=ok==null?"":ok?"yes":"no";
  }
  const mediaAvailable=()=>!!(window.isSecureContext && navigator.mediaDevices?.getUserMedia);
  const voiceReady=()=>connected && mediaAvailable() && heard && Voice.status().asr?.ready;
  function ready(){
    if(busy){next.disabled=true;return;}
    next.disabled=step===0?!$("consentCheck").checked:step===2?!(passed&&confirm.checked):false;
    if(step!==1)return;
    const voice=voiceReady();
    next.disabled=!voice;
    next.textContent=voice?"下一步 · 麦克风试音":"请先完成检测";
    $("testMic").hidden=$("testCamera").hidden=!mediaAvailable();
    $("retryDevices").hidden=voice;
    const advice=!mediaAvailable()?"请使用系统浏览器打开 HTTPS 面试链接，或换设备登录。":
      !connected?"请检查网络并重新检测。":!Voice.status().asr?.ready?"语音服务暂不可用，请重试或联系招聘方。":
      !heard?"请播放提示音，听清后点击「我听到了」。":"网络和扬声器已就绪，摄像头可选。";
    result("voiceAdvice",advice,voice);
    $("voiceHelp").hidden=voice;
  }
  function stopAudio(){
    generation++;
    clearTimeout(testTimer);
    finishTrial=null;
    request?.abort();request=null;
    stream?.getTracks().forEach(t=>t.stop());stream=null;
    ctx?.close().catch(()=>{});ctx=null;
    $("testSound").disabled=false;
    resetMic();
  }
  function discard(){
    const audio=$("trialAudio");
    audio.pause();audio.hidden=true;audio.removeAttribute("src");audio.load();
    if(objectURL) URL.revokeObjectURL(objectURL);
    objectURL=null;
  }
  function release(){
    network?.abort();network=null;clearInterval(light);clearInterval(counter);
    Voice.stopSpeaking();Studio.release();stopAudio();clearTrial();
  }
  function page(n){
    busy=false;
    if(n===0&&!shortcut){
      $("resumeCheck").hidden=true;
      back.onclick=()=>page(step-1);
    }
    const returning=step===3&&n===2&&passed;
    if(n===3||returning){
      clearInterval(counter);Voice.stopSpeaking();$("trialAudio").pause();
    }else release();
    step=n;
    panels.forEach((id,i)=>$(id).hidden=i!==n);
    $("prepStep").textContent=n===3?"准备完毕":"面试准备　0"+(n+1)+" / 03";
    [...$("prepTrack").children].forEach((bar,i)=>bar.classList.toggle("on",i<=n));
    $("prepTitle").textContent=titles[n];
    dialog.querySelector("main").scrollTop=0;
    back.hidden=!n;back.textContent=n===3?"取消倒计时":"上一步";
    next.hidden=n===3;
    next.textContent=["同意并检测","进入麦克风试音","开始正式面试",""][n];
    if(n===1){
      passed=heard=false;
      $("heard").hidden=true;
      result("soundResult","请调高媒体音量，试听三声音符。");

      result("lightResult",mediaAvailable()?"请面向光源，将脸对准画面中央。":"当前不可用，已跳过。");
      checkNetwork();

    }
    if(n===2&&!returning)startTrial();
    if(n===3){
      let remaining=3;
      $("countValue").textContent=remaining;
      counter=setInterval(()=>{
        if(document.hidden) return page(2);
        if(--remaining>0) return $("countValue").textContent=remaining;
        const start=begin;
        remember();
        close();
        start();
      },1000);
    }
    ready();
    $("prepTitle").focus({preventScroll:true});
  }
  function close(){
    release();begin=null;checkSpeech=null;step=-1;dialog.close();
  }
  dialog.oncancel=e=>{e.preventDefault();close();};
  $("consentCancel").onclick=close;
  $("consentCheck").onchange=ready;
  back.onclick=()=>page(step-1);
  next.onclick=()=>{
    ready();
    if(next.disabled)return;
    if(step===0&&shortcut)return resumeCheck();
    if(step===2 && !voiceReady())return page(1);
    page(step+1);
  };
  $("retryDevices").onclick=checkNetwork;
  async function checkNetwork(){
    network?.abort();
    const run=network=new AbortController();
    connected=false;
    const deadline=setTimeout(()=>run.abort(),11000);
    const refresh=Voice.refresh(run.signal).finally(()=>clearTimeout(deadline));
    ready();
    result("netResult","正在连接面试服务…");
    const samples=[];
    for(let i=0;i<3;i++){
      const timeout=setTimeout(()=>run.abort(),3500);
      try{
        const start=performance.now();
        const response=await fetch("/candidate.webmanifest",{signal:run.signal,cache:"no-store"});
        if(!response.ok || (await response.json()).start_url!=="/candidate")break;
        samples.push(Math.round(performance.now()-start));
      }catch{break;}finally{clearTimeout(timeout);}
    }
    if(network!==run || step!==1 || document.hidden)return;
    await refresh;
    if(network!==run || step!==1 || document.hidden)return;
    connected=!run.signal.aborted && samples.length===3;
    const worst=Math.max(...samples), stable=worst<850 && worst-Math.min(...samples)<500;
    result("netResult",!connected?"无法稳定连接，请重试或换网络。":
      (stable?"连接正常":"响应较慢，建议更换网络")+" · 3 次请求最慢 "+worst+" ms",connected && stable);
    ready();
  }
  $("testNet").onclick=checkNetwork;
  $("testSound").onclick=async()=>{
    stopAudio();heard=false;ready();$("heard").hidden=true;
    const id=generation;
    try{
      ctx=new (window.AudioContext||window.webkitAudioContext)();
      await ctx.resume();if(id!==generation)return;
      $("testMic").disabled=true;
      [440,554,659].forEach((hz,i)=>{
        const t=ctx.currentTime+i*.22, tone=ctx.createOscillator(), gain=ctx.createGain();
        tone.frequency.value=hz;gain.gain.setValueAtTime(.09,t);
        gain.gain.exponentialRampToValueAtTime(.001,t+.29);
        tone.connect(gain);gain.connect(ctx.destination);tone.start(t);tone.stop(t+.3);
      });
      result("soundResult","听到三声音符后，请确认。没听到可调高音量重试。");
      testTimer=setTimeout(()=>{stopAudio();$("heard").hidden=false;},800);
    }catch{if(id===generation){stopAudio();result("soundResult","无法播放，请检查音量或换设备。",false);}}
  };
  $("heard").onclick=()=>{heard=true;$("heard").hidden=true;result("soundResult","已确认可以听清。",true);ready();};
  async function microphone(id){
    const input=await navigator.mediaDevices.getUserMedia({audio:true});
    if(id!==generation){input.getTracks().forEach(t=>t.stop());return false;}
    device=input.getAudioTracks?.()[0]?.getSettings?.().deviceId;
    stream=input;return true;
  }
  const mic=$("testMic"), confirm=$("trialConfirm");
  const guide="您好，在正式面试前，我们先进行一下声音测试。请点击开始试音，保持安静两秒，再按提示朗读屏幕上的句子。";
  const explain=()=>Voice.speak(guide,true).catch(()=>{});
  $("repeatGuide").onclick=explain;
  confirm.onchange=()=>{
    ready();
    if(confirm.checked)$("trialAudio").pause();
  };
  function clearTrial(){
    passed=false;confirm.checked=false;
    $("recognized").hidden=true;
    $("readCard").hidden=false;
    $("repeatGuide").hidden=false;
    $("retryTrial").hidden=true;
    $("retryTrial").onclick=null;
    $("trialText").textContent="";
    discard();
  }
  function wave(samples){
    const canvas=$("trialWave"),g=canvas.getContext("2d");
    g.clearRect(0,0,canvas.width,canvas.height);
    g.fillStyle="#365fd9";
    for(let i=0;i<68;i++){
      const height=Math.max(4,Math.min(90,850*(samples[i]||0)));
      g.fillRect(i*10+2,50-height/2,6,height);
    }
  }
  function startTrial(){
    clearTrial();wave([]);
    result("deviceResult","点击开始试音，先保持安静 2 秒。");
    result("trialHint","读完后点击结束试音，最长 15 秒。");
    if(!document.hidden)explain();
  }
  function resetMic(){
    mic.disabled=false;mic.textContent=objectURL?"重新试音":"开始试音";
    $("repeatGuide").disabled=false;
    $("readCard").dataset.live="false";
  }
  async function identify(blob,warnings){
    const id=generation;
    const controller=request=new AbortController();
    const limit=setTimeout(()=>controller.abort(),22000);
    mic.disabled=true;$("repeatGuide").disabled=true;
    result("trialHint","正在识别，请稍候…");
    try{
      const audio=await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result);
        reader.onerror=reject;reader.readAsDataURL(blob);
      });
      if(id!==generation)return;
      let data;
      try{
        data=await checkSpeech(audio,controller.signal);
      }catch(error){
        if(id!==generation)return;
        if(controller.signal.aborted)throw error;
        if(![502,503,504].includes(error.status))throw error;
        result("trialHint","识别服务暂时繁忙，正在用同一段录音重试…");
        await new Promise(resolve=>setTimeout(resolve,600));
        if(id!==generation)return;
        controller.signal.throwIfAborted();
        data=await checkSpeech(audio,controller.signal);
      }
      if(id!==generation)return;
      const text=data.text?.trim();
      if(!text)throw Error("没有听清，请重新试音。");
      const clean=s=>s.replace(/[\s\p{P}]/gu,"").replace(/您/g,"你");
      const got=clean(text),line=clean($("trialLine").textContent);
      if(!got)throw Error("没有听清，请重新试音。");
      $("trialText").textContent=text;
      $("recognized").hidden=false;
      $("readCard").hidden=true;
      $("repeatGuide").hidden=true;
      objectURL=URL.createObjectURL(blob);
      $("trialAudio").src=objectURL;$("trialAudio").hidden=false;
      passed=true;
      if(got!==line)warnings.push("与示例有出入，请核对是否符合您的实际朗读。");
      result("trialHint",warnings.join(" ")||"识别完成，请核对下方文字。",!warnings.length);
      $("recognized").scrollIntoView({block:"nearest"});
    }catch(e){
      if(id!==generation)return;
      $("retryTrial").hidden=false;
      $("retryTrial").onclick=()=>{
        $("retryTrial").hidden=true;
        Voice.stopSpeaking();
        identify(blob,warnings);
      };
      result("trialHint",controller.signal.aborted?"识别超时，请检查网络并重新试音。":e.message||"识别失败，请重新试音。",false);
    }finally{
      clearTimeout(limit);
      if(id===generation){request=null;resetMic();ready();}
    }
  }
  mic.onclick=async()=>{
    if(finishTrial)return finishTrial();
    Voice.stopSpeaking();stopAudio();clearTrial();ready();
    const id=generation;
    mic.disabled=true;$("repeatGuide").disabled=true;
    result("deviceResult","请允许使用麦克风。");
    result("trialHint","");
    try{
      ctx=new (window.AudioContext||window.webkitAudioContext)();
      testTimer=setTimeout(()=>{
        if(id!==generation)return;
        stopAudio();result("deviceResult","未获得麦克风响应，请检查浏览器权限后重试。",false);
      },15000);
      await ctx.resume();
      if(id!==generation||!await microphone(id))return;
      clearTimeout(testTimer);
      const rate=ctx.sampleRate,src=ctx.createMediaStreamSource(stream);
      const proc=ctx.createScriptProcessor(2048,1,1);
      const noise=[],levels=Array(68).fill(0),frames=[];
      let count=0,peak=0,voiced=0,floor=0,started=false;
      function fail(message){
        stopAudio();ready();result("deviceResult",message,false);
        result("trialHint","请重新试音，或返回上一步检查设备。");
      }
      const track=stream.getAudioTracks?.()[0];
      if(track)track.onended=()=>{if(id===generation)fail("麦克风已断开，请重新连接后试音。");};
      function finish(){
        if(id!==generation)return;
        if(voiced<rate*.25||count<rate*.5)return fail("未听清说话声，请靠近麦克风并完整朗读。");
        const samples=new Float32Array(count);
        let offset=0;
        for(const part of frames){samples.set(part,offset);offset+=part.length;}
        const blob=Voice.trialWav(samples,rate),warnings=[];
        if(floor>.035)warnings.push("背景音较强，建议换到安静处。");
        if(peak<.035)warnings.push("声音偏小，建议靠近麦克风。");
        stopAudio();result("deviceResult","录制完成，可以重新试音。",true);
        identify(blob,warnings);
      }
      result("deviceResult","请保持安静 2 秒，正在测量环境噪音…");
      $("readCard").dataset.live="true";
      testTimer=setTimeout(()=>id===generation&&fail("麦克风没有响应。"),5500);
      proc.onaudioprocess=e=>{
        if(id!==generation)return;
        const chunk=e.inputBuffer.getChannelData(0);
        const level=Math.sqrt(chunk.reduce((n,x)=>n+x*x,0)/chunk.length);
        levels.shift();levels.push(level);wave(levels);
        if(!started){
          noise.push(level);
          if(noise.length*chunk.length<rate*2)return;
          floor=noise.sort((a,b)=>a-b)[Math.floor(noise.length/2)];
          started=true;finishTrial=finish;clearTimeout(testTimer);
          testTimer=setTimeout(finish,15000);
          mic.disabled=false;mic.textContent="结束试音";
          result("deviceResult","现在请朗读上面的句子，读完点击结束试音。",true);
          if(floor>.035)result("trialHint","背景音较强，建议换到安静处。",false);
          return;
        }
        frames.push(chunk.slice());count+=chunk.length;
        peak=Math.max(peak,level);
        if(level>Math.max(.006,floor*1.5))voiced+=chunk.length;
        if(count>=rate*15)finish();
      };
      src.connect(proc);proc.connect(ctx.destination);
    }catch{
      if(id!==generation)return;
      stopAudio();result("deviceResult","无法访问麦克风，请允许录音并关闭其他通话后重试。",false);
      ready();
    }
  };

  const view=$("testView"), canvas=document.createElement("canvas");
  canvas.width=32;canvas.height=24;
  view.onplaying=()=>{
    clearInterval(light);
    const context=canvas.getContext("2d",{willReadFrequently:true});
    light=setInterval(()=>{
      if(!view.srcObject || step!==1){clearInterval(light);return;}
      if(view.readyState<2 || !context)return;
      context.drawImage(view,0,0,32,24);
      const pixels=context.getImageData(8,4,16,16).data;
      context.clearRect(0,0,32,24);
      let sum=0;
      for(let i=0;i<pixels.length;i+=4)sum+=.299*pixels[i]+.587*pixels[i+1]+.114*pixels[i+2];
      const mean=sum/256;
      result("lightResult",mean<55?"画面偏暗，请增加正面照明。":mean>225?"画面过亮，请避开强光。":
        "画面亮度适中，请自行确认脸部居中。",mean>=55 && mean<=225);
    },500);
  };
  view.onemptied=()=>{if(!view.srcObject)result("lightResult","预览已关闭，正式面试可重新开启。");};
  document.addEventListener("visibilitychange",()=>{
    if(!dialog.open)return;
    if(!document.hidden){
      if(step===1)checkNetwork();
      return;
    }
    if(step===3){
      page(2);
      result("trialHint","倒计时已暂停，准备好后请再次点击开始正式面试。");
    }else if(step===1 || step===2){
      network?.abort();clearInterval(light);stopAudio();Studio.release();
      Voice.stopSpeaking();$("trialAudio").pause();
      if(step===2&&!passed){result("deviceResult","检测已暂停，请重新试音。");result("trialHint","");}
      ready();
    }
  });
  window.addEventListener("pagehide",()=>{if(dialog.open)close();});
  navigator.mediaDevices?.addEventListener?.("devicechange",()=>{
    forget();device=null;
    if(shortcut&&dialog.open&&step===0){
      shortcut=null;
      page(0);
    }
  });
  window.Preflight={forget,open(callback,check,id,resuming){
    interview=id;device=null;
    shortcut=resuming&&mediaAvailable()?recent(id):null;
    checkSpeech=check;
    begin=callback;$("consentCheck").checked=false;$("draftConsent").checked=false;
    dialog.showModal();page(0);
    $("resumeCheck").hidden=!shortcut;
    if(shortcut){
      $("resumeCheck").textContent="本标签页已通过试音。确认后将快速检查麦克风并返回当前题。";
      next.textContent="确认并继续面试";
      back.hidden=false;back.textContent="重新试音";
      back.onclick=()=>{shortcut=null;forget();page(0);$("resumeCheck").hidden=true;back.onclick=()=>page(step-1);};
    }else back.onclick=()=>page(step-1);
  }};
})();
