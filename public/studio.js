// 面试状态与 WebGL 生命周期分开。切换模式不换题，也不上传任何图像。
(() => {
  const $ = id => document.getElementById(id);
  const room=$("screenLive"), stage=$("hostStage"), canvas=$("hostCanvas");
  const labels={idle:"等待回答",talk:"正在提问",listen:"正在倾听",think:"正在思考",asr:"正在转写",load:"准备播报"};
  let mode="host", host, loading=false, failed=false, active=false, thinking=false;
  let started=0, timer=0, frame=0, previous=0, slow=0;
  const stored=localStorage.getItem("interview-mode");
  if (["host","audio"].includes(stored)) mode=stored;
  function tick() {
    const elapsed=Math.floor((Date.now()-started)/1000);
    $("sessionTimer").textContent=[Math.floor(elapsed/60),elapsed%60].map(n=>String(n).padStart(2,"0")).join(":");
  }
  function stop() {
    cancelAnimationFrame(frame); frame=0; previous=0; slow=0;
    host?.dispose(); host=null;
  }
  function fallback() {
    if (!active || mode!=="host") return;
    failed=true;
    setMode("audio");
    $("micHint").textContent="当前设备已切换到纯语音模式。";
  }
  function animate(now) {
    if(!active || mode!=="host" || !host) return;
    frame=requestAnimationFrame(animate);
    if(now-previous<32) return;
    if(previous && !document.hidden && now-previous>160) slow++;
    else slow=Math.max(0,slow-1);
    if (slow>=18) return fallback();
    previous=now;
    const voice=window.Voice;
    const kind=thinking?"think":voice.isRecording()?"listen":voice.isProcessing()?"asr":
      voice.isSpeaking()?"talk":voice.isPreparing()?"load":"idle";
    if(kind==="listen") room.style.setProperty("--loud",String(voice.micLevel()));
    if(stage.dataset.state!==kind) {
      stage.dataset.state=kind;
      $("hostStatus").textContent=labels[kind];
    }
    if(kind==="talk") room.style.setProperty("--volume",String(voice.playbackLevel()));
    try { host.draw(now/1000,kind); }
    catch { fallback(); }
  }
  async function mount() {
    if(!active || mode!=="host" || loading || host || !stage.clientHeight) return;
    if(failed) return fallback();
    loading=true;
    try {
      const {createHost}=await import("./interviewer.js");
      if(!active || mode!=="host" || !stage.clientHeight) return;
      const next=await createHost(canvas);
      if(!active || mode!=="host" || !stage.clientHeight) { next.dispose(); return; }
      host=next;
      frame=requestAnimationFrame(animate);
    } catch { fallback(); }
    finally { loading=false; }
  }
  canvas.addEventListener("webglcontextlost",event=>{event.preventDefault();fallback();});
  if(window.ResizeObserver) new ResizeObserver(()=>{if(stage.clientHeight) mount(); else stop();}).observe(stage);
  function setMode(next,save=false) {
    if (next==="host" && failed) next="audio";
    if (next!=="host") { $("hostStatus").textContent=""; delete stage.dataset.state; }
    if(!["host","audio"].includes(next))return;
    mode=next;
    if(save) localStorage.setItem("interview-mode",next);
    room.dataset.mode=next;
    for(const button of $("modePicker").querySelectorAll("button")){
      button.setAttribute("aria-pressed",String(button.dataset.mode===mode));
      button.disabled=failed && button.dataset.mode==="host";
    }
    Voice.setAutoSpeak(true);
    if(mode==="host") mount(); else stop();
    closeMenu();
    $("chat").scrollTop=$("chat").scrollHeight;
  }
  $("modePicker").addEventListener("click",e=>{
    if(e.target.dataset.mode) setMode(e.target.dataset.mode,true);
  });
  let camera=null, sequence=0;
  const menu=$("callSettings");
  function closeMenu(){
    menu.hidden=true; $("settingsBtn").setAttribute("aria-expanded","false");
  }
  $("settingsBtn").onclick=()=>{
    menu.hidden=!menu.hidden;
    $("settingsBtn").setAttribute("aria-expanded",String(!menu.hidden));
  };
  room.addEventListener("pointerdown",e=>{
    if(!menu.contains(e.target) && !$("settingsBtn").contains(e.target)) closeMenu();
  });
  document.addEventListener("keydown",e=>{if(e.key==="Escape") closeMenu();});
  function attach(view,stream) {
    view.srcObject=stream; view.hidden=!stream;
    if(stream) view.play().catch(()=>{});
  }
  function stopCamera(){
    sequence++;
    camera?.getTracks().forEach(t=>t.stop());
    camera=null;
    attach($("selfView"),null); attach($("testView"),null);
    $("cameraBtn").textContent="打开本机预览";
    $("testCamera").textContent="摄像头预览";
  }
  async function toggleCamera() {
    if(camera) return stopCamera();
    const id=++sequence;
    try {
      const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:"user",width:{ideal:320}},audio:false});
      if(id!==sequence) {stream.getTracks().forEach(t=>t.stop());return;}
      camera=stream;
      attach($(active?"selfView":"testView"),camera);
      $("cameraBtn").textContent=$("testCamera").textContent="关闭预览";
      closeMenu();
    } catch {
      if(active) $("cameraBtn").textContent="预览不可用，点此重试";
      else $("lightResult").textContent="无法使用摄像头，仍可正常面试。";
    }
  }
  $("cameraBtn").onclick=$("testCamera").onclick=toggleCamera;
  function release(){stopCamera();closeMenu();}
  window.addEventListener("pagehide",release);
  document.addEventListener("visibilitychange",()=>{if(document.hidden)release();});
  window.Studio={
    release,
    enter() {
      active=true; started=Date.now(); tick();
      clearInterval(timer); timer=setInterval(tick,1000);
      setMode(mode);
      attach($("testView"),null); attach($("selfView"),camera);
    },
    leave() { release(); active=false; thinking=false; clearInterval(timer); stop(); },
    thinking(value) { thinking=value; },
    speechEnabled:()=>true
  };
})();
