// 候选人端语音：录音（16kHz 单声道 PCM → WAV）、按句合成播报、静音自动停止并转写。
//
// 这一层是给 H5（模拟小程序界面）用的。真正发小程序时，把 openCapture / startRecording
// 换成 wx.getRecorderManager()（格式 pcm、采样率 16000），其余调用与接口完全一致：
// 都是 POST /api/candidate/speech/asr 与 /tts。
(function () {
  const TARGET_RATE = 16000;
  const SILENCE_STOP_MS = 4000;
  const SILENCE_PROMPT_MS = 20000;
  const RECORD_LIMIT_MS = 240000;
  const MAX_SAMPLES = TARGET_RATE * RECORD_LIMIT_MS / 1000;
  const remainingSamples = () => MAX_SAMPLES - state.clips.reduce((sum,clip)=>sum+clip.samples.length,0);
  // 剩余不足一秒时不再开新段，留出预录和最短识别时长。
  const atLimit = () => remainingSamples() < TARGET_RATE;
  const VOICE_RMS = 0.02;

  const hooks = {
    onListening: () => {},
    onAutoFailure: () => {},
    onStatus: () => {},     // { asrReady, ttsReady, label }
    onHint: () => {},       // 提示文案
    onTimer: () => {},      // 录音计时 mm:ss
    onRecording: () => {},  // true / false
    onRecognizing: () => {},
    onFailure: () => {},
    onDiscard: () => {},
    onRecovered: () => {},
    onTranscript: () => {}, // 识别结果文本
    onInterrupt: () => {}   // 候选人开口打断播报 { at, playedMs, kind }
  };

  const state = {
    speech: { asr: { ready: false }, tts: { ready: false } },
    token: "",
    // 当前场次：ASR 靠它去服务端取本场术语（题单/简历里的英文专名），不带就退回通用热词。
    interviewId: "",
    autoSpeak: true,
    capture: null, arm: 0,
    player: null,
    resolvePlay: null,
    turnId:0, failed:null, clips: [], epoch: 0, transcribing: false,
    speakToken: 0, preparing: false,
    timer: 0,
    busy: false,
    speaking: null,   // 正在播报 { startedAt, kind }，用于判断「开口即打断」
    interrupts: [],   // 本场被打断的次数与时点，供后续入库与复核
    pcm: { ctx: null, sources: [], abort: null }
  };

  const authHeaders = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${state.token}` });

  async function refresh(signal) {
    try {
      // 能力探测是公开接口，不涉及候选人数据，无需带令牌。
      const data = await (await fetch("/api/capabilities",{signal,cache:"no-store"})).json();
      if(signal?.aborted)return;
      state.speech = data.speech || { asr: { ready: false }, tts: { ready: false } };
    } catch {
      if(signal?.aborted)return;
      state.speech = { asr: { ready: false }, tts: { ready: false } };
    }
    hooks.onStatus({
      asrReady: Boolean(state.speech.asr?.ready),
      ttsReady: Boolean(state.speech.tts?.ready),
      label: state.speech.asr?.ready
        ? (state.speech.tts?.ready ? "语音作答 · AI 语音提问" : "语音作答 · 仅识别")
        : "语音暂不可用"
    });
  }

  // ---------- 播报 ----------
  function stopSpeaking(reason="stop") {
    state.speakToken += 1;
    state.held=null;
    state.liveReply?.cancel();
    state.liveReply=null;
    state.preparing=false;
    state.speaking?.analyser?.disconnect();
    state.speaking = null;
    if (state.player) { try { state.player.pause(); } catch { /* 已结束 */ } state.player = null; }
    stopPcm(reason);
    if (state.resolvePlay) { state.resolvePlay(); state.resolvePlay = null; }
    if (window.speechSynthesis) window.speechSynthesis.cancel();
  }

  // 候选人开口就停播：真人面试里没人会等你念完题干。
  // 先记一笔再停，返回被打断的播报信息，供提示与后续入库。
  function bargeIn(c) {
    const speaking = state.speaking || (c&&state.preparing&&state.promptText?{kind:"preparing",startedAt:Date.now(),recoveries:state.recoveries}:null);
    if (!speaking) { stopSpeaking(); return null; }
    const event = { at: new Date().toISOString(), playedMs: Math.round(Date.now() - speaking.startedAt), kind: speaking.kind };
    if(c){
      const held={session:speaking,turn:state.turnId,epoch:state.epoch,text:state.promptText,player:state.player};
      // 只暂停播放端，麦克风用独立上下文，首字与后续语音继续收集。
      if(speaking.kind==="pcm"&&!state.liveReply&&state.pcm.ctx?.suspend){
        held.ctx=state.pcm.ctx;
        try{held.paused=held.ctx.suspend().then(()=>true,()=>false);}catch{stopSpeaking();held.ctx=null;}
      }else if(held.player)held.player.pause();
      else stopSpeaking();
      state.held=c.held=held;
    }else stopSpeaking();
    state.interrupts.push(event);
    hooks.onInterrupt(event);
    return event;
  }

  function finishInterruption(clip,noise){
    const held=clip.held;
    if(!held||held!==state.held)return false;
    if(!noise||held.turn!==state.turnId||held.epoch!==state.epoch||document.hidden){
      stopSpeaking("interruption");
      return false;
    }
    state.failed=null;
    checkpoint();
    const bounded=promise=>new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error("恢复播放超时")),1200);
      Promise.resolve(promise).then(resolve,reject).finally(()=>clearTimeout(timeout));
    });
    const recover=async()=>{
      let continued=false;
      try{
        if(held.ctx&&await bounded(held.paused)&&state.held===held&&state.speaking===held.session){
          await bounded(held.ctx.resume());
          continued=held.ctx.state==="running";
        }else if(held.player&&state.player===held.player){
          await bounded(held.player.play());
          continued=true;
        }
      }catch{/* 不支持恢复时重新朗读当前问题 */}
      if(state.held!==held||document.hidden||held.turn!==state.turnId||held.epoch!==state.epoch)return;
      state.held=null;
      const count=(held.session.recoveries||0)+1;
      if(continued)held.session.recoveries=count;
      else if(held.text)speak(held.text,false,"",count);
      hooks.onRecovered();
    };
    recover();
    return true;
  }

  function browserSpeak(text) {
    if (!window.speechSynthesis) return;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "zh-CN";
    utterance.rate = state.rate || 1.02;
    const session = { startedAt: Date.now(), recoveries:state.recoveries, kind: "browser" };
    window.speechSynthesis.cancel();
    state.speaking = session;
    return new Promise(resolve => {
      state.resolvePlay = resolve;
      const done = () => {
        if (state.speaking === session) state.speaking = null;
        if (state.resolvePlay === resolve) state.resolvePlay = null;
        resolve();
      };
      utterance.onend = utterance.onerror = done;
      window.speechSynthesis.speak(utterance);
    });
  }

  // 按句切分：首句先合成先出声，避免整段等 2 秒才开始播。
  function splitForSpeech(text, maxSegments = 4) {
    const clean = String(text || "").replace(/\s+/g, " ").trim();
    if (!clean) return [];
    const parts = clean.split(/(?<=[。！？；!?;])/).map((part) => part.trim()).filter(Boolean);
    const merged = [];
    for (const part of parts) {
      if (merged.length && merged[merged.length - 1].length < 30) merged[merged.length - 1] += part;
      else merged.push(part);
    }
    if (merged.length <= maxSegments) return merged;
    return [...merged.slice(0, maxSegments - 1), merged.slice(maxSegments - 1).join("")];
  }

  function playUrl(url) {
    return new Promise((resolve) => {
      const element = new Audio(url);
      element.playbackRate=state.rate || 1;
      // 用对象身份而不是布尔判断谁在播，避免上一段被打断后的回调把新一段的播报状态清掉。
      const session = { startedAt: Date.now(), recoveries:state.recoveries, kind: "tts" };
      state.player = element;
      state.speaking = session;
      state.resolvePlay = () => resolve();
      const done = (played = true) => {
        if (state.player === element) { state.player = null; state.resolvePlay = null; }
        if (state.speaking === session) state.speaking = null;
        resolve(played);
      };
      element.onended = () => done();
      element.onerror = () => done(false);
      element.play().catch(() => done(false));
    });
  }

  // ---------- 流式播报（PCM16LE 边收边放） ----------
  // 服务端把上游的 PCM 分块原样透传过来，这里按块构造 AudioBuffer 排队播放。
  // 不用 AudioWorklet：块边界 + AudioBuffer 排队已能无缝衔接，出错面更小。
  // 为什么值得做：非流式下服务端要等整段合成完（实测首字节 1.01s）才吐数据，
  // 流式下首块 0.29s 就到，候选人从「点重听」到听见第一声能省 0.7 秒左右。
  function stopPcm(reason="fallback") {
    const pcm = state.pcm;
    if (pcm.abort) { try { console.debug?.("[voice] TTS cancelled",reason); pcm.abort.abort(); } catch { /* 已结束 */ } pcm.abort = null; }
    for (const source of pcm.sources) {
      // 已经播完的 source 再 stop 会抛 InvalidStateError，逐个吞掉。
      try { source.stop(); } catch { /* 已停止 */ }
      try { source.disconnect(); } catch { /* 已断开 */ }
    }
    pcm.sources = [];
  }

  async function playPcmStream(text, token, audio) {
    const pcm = state.pcm;
    const controller = new AbortController();
    pcm.abort = controller;
    const response = audio ? new Response(audio.stream) : await fetch("/api/candidate/speech/tts/stream", {
      method: "POST", headers: authHeaders(), body: JSON.stringify({ text,interviewId:state.interviewId,turnId:state.turnId }), signal: controller.signal
    });
    if (!response.ok || !response.body) throw new Error("流式合成不可用");
    const sampleRate = Number(response.headers.get("x-sample-rate") || 24000) || 24000;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error("浏览器不支持 AudioContext");
    const ctx = pcm.ctx || (pcm.ctx = new Ctx({ sampleRate }));
    // 移动端首次播放需要用户手势解锁；被拦时不等太久，直接走回退路径播 mp3。
    if (ctx.state === "suspended") {
      await Promise.race([ctx.resume().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 300))]);
    }
    if (token !== state.speakToken) return;
    if (ctx.state !== "running") throw new Error("音频上下文未解锁");
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.connect(ctx.destination);
    const session = { startedAt: Date.now(), recoveries:state.recoveries, kind: "pcm", analyser, samples:new Float32Array(analyser.fftSize) };
    state.speaking = session;
    const reader = response.body.getReader();
    let carry = new Uint8Array(0);   // 16bit 采样必须成对，奇数尾字节留到下一块
    let pending = new Float32Array(0); // 攒够一块再排期，减少 AudioBufferSourceNode 数量
    let nextStart = 0;               // 排期时间轴，相对 ctx.currentTime
    let lastEnd = 0;
    let blocks = 0;
    // 被新题或打断替换时，读端必须主动取消并 abort 这条请求：
    // 只 break 不 cancel，服务端会一直从上游读到 20 秒超时，日志里一堆「流式音频中断」。
    const abortStream = async () => {
      try { await reader.cancel(); } catch { /* 已关闭 */ }
      if (!controller.signal.aborted) { try { controller.abort(); } catch { /* 已结束 */ } }
    };
    const flush = (samples) => {
      const buffer = ctx.createBuffer(1, samples.length, sampleRate);
      buffer.copyToChannel(samples, 0);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(analyser);
      // 首块立刻起播；后续紧接上一块的结束时间。若已落后于当前时刻（网络抖动），重新对齐而不是加速播。
      if (!nextStart || nextStart < ctx.currentTime) nextStart = ctx.currentTime + 0.05;
      source.start(nextStart);
      nextStart += buffer.duration;
      lastEnd = nextStart;
      state.pcm.sources.push(source);
      source.onended = () => {
        const i=pcm.sources.indexOf(source);
        if(i>=0) pcm.sources.splice(i,1);
        source.disconnect();
      };
      blocks += 1;
    };
    while (true) {
      const { done, value } = await reader.read();
      if (token !== state.speakToken) { await abortStream(); break; }
      if (done) break;
      let chunk = value;
      if (carry.length) {
        chunk = new Uint8Array(carry.length + value.length);
        chunk.set(carry);
        chunk.set(value, carry.length);
      }
      const usable = chunk.length - (chunk.length % 2);
      carry = chunk.slice(usable);
      if (!usable) continue;
      const view = new DataView(chunk.buffer, chunk.byteOffset, usable);
      const samples = new Float32Array(usable / 2);
      for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
      // 上游每块只有 ~26ms（约 1263 字节），逐块建节点会堆出几百个 SourceNode；
      // 所以首块（只要够 1024 采样）立刻排期保低延迟，之后攒到 0.17 秒再排。
      const merged = new Float32Array(pending.length + samples.length);
      merged.set(pending);
      merged.set(samples, pending.length);
      pending = merged;
      if (!blocks ? pending.length < 1024 : pending.length < 4096) continue;
      flush(pending);
      pending = new Float32Array(0);
    }
    if (token !== state.speakToken) { analyser.disconnect(); return; }
    if (pending.length) { flush(pending); pending = new Float32Array(0); }
    if (!blocks) throw new Error("流式合成未返回音频");
    // 排期播完才 resolve，保持「播完才进下一题」的原有节奏。打断时由 stopSpeaking 直接 resolve。
    // 播放暂停时音频时钟停止，不能按墙上时间提前结束。
    await new Promise(resolve=>{
      let timer;
      const done=()=>{clearTimeout(timer);if(state.resolvePlay===done)state.resolvePlay=null;resolve();};
      const check=()=>{
        const left=(lastEnd-ctx.currentTime)*1000;
        if(token!==state.speakToken||left<=1||ctx.state==="closed")return done();
        timer=setTimeout(check,state.held?150:Math.max(20,left));
      };
      state.resolvePlay=done;
      check();
    });
    await abortStream();
    if (state.speaking === session) state.speaking = null;
    analyser.disconnect();
    if (pcm.abort === controller) pcm.abort = null;
  }

  async function fetchSegment(text) {
    const response = await fetch("/api/candidate/speech/tts", {
      method: "POST", headers: authHeaders(), body: JSON.stringify({ text })
    });
    const data = await response.json();
    if (!response.ok || !data.audio) throw new Error(data.error || "语音合成失败");
    return data.audio;
  }

  // 流式音频分析取自播放节点，按设备的真实播放时钟采样。浏览器朗读没有 PCM 输出。
  function playbackLevel() {
    const session=state.speaking;
    if(!session||state.held) return 0;
    if (!session.analyser) {
      if (state.player?.paused) return 0;
      const t=(Date.now()-session.startedAt)/1000;
      return Math.max(0,.35+.22*Math.sin(27*t)+.18*Math.sin(14*t));
    }
    session.analyser.getFloatTimeDomainData(session.samples);
    let energy=0;
    for(const sample of session.samples) energy+=sample*sample;
    return Math.min(1,Math.max(0,Math.sqrt(energy/session.samples.length)-.006)*6.4);
  }

  async function speak(text, manual=false, clip="", recoveries=0) {
    if((state.capture && !state.capture.waiting) || state.transcribing || state.busy || (!manual && !state.autoSpeak)) return;
    stopSpeaking("new-playback");
    const token=state.speakToken;
    state.promptText=text;
    state.recoveries=recoveries;
    state.preparing=true;
    try {
      if (clip) {
        const played = await playUrl("/opening-" + clip + ".mp3");
        if (played || token !== state.speakToken) return;
      }
      await playSpeech(text,token);
    }
    finally { if (token===state.speakToken) state.preparing=false; }
  }

  async function playSpeech(text, token) {
    const segments = splitForSpeech(hooks.speechText ? hooks.speechText(text) : text);
    if (!segments.length) return;
    if (!state.speech.tts?.ready) return browserSpeak(segments.join(""));
    // 流式优先：整段一次请求、边收边播。原来切段是为了「首句先合成先出声」，
    // 有了流式就不必再切，段与段之间的停顿也一并消失。
    try {
      if(state.rate<1)throw Error("慢速使用整段播放");
      await playPcmStream(segments.join(""), token);
      return;
    } catch {
      // 供应商不支持流式、网关缓冲、或无 AudioContext → 回退到整段 mp3 分段播。
      if (token !== state.speakToken) return;
      state.speaking?.analyser?.disconnect();
      state.speaking=null;
      stopPcm();
    }
    try {
      let pending = fetchSegment(segments[0]);
      for (let index = 0; index < segments.length; index++) {
        const audio = await pending;
        if (token !== state.speakToken) return;
        pending = index + 1 < segments.length ? fetchSegment(segments[index + 1]) : null;
        await playUrl(audio);
        if (token !== state.speakToken) return;
      }
    } catch {
      if (token === state.speakToken) return browserSpeak(segments.join(""));
    }
  }

  // ---------- 录音 ----------
  function resample(input, sourceRate) {
    if (sourceRate === TARGET_RATE) return input;
    const ratio = sourceRate / TARGET_RATE;
    const length = Math.floor(input.length / ratio);
    const output = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      const position = i * ratio;
      const left = Math.floor(position);
      const right = Math.min(left + 1, input.length - 1);
      const weight = position - left;
      output[i] = input[left] * (1 - weight) + input[right] * weight;
    }
    return output;
  }

  function encodeWav(samples, sampleRate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const write = (offset, text) => { for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
    write(0, "RIFF");
    view.setUint32(4, 36 + samples.length * 2, true);
    write(8, "WAVE");
    write(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    write(36, "data");
    view.setUint32(40, samples.length * 2, true);
    new Int16Array(buffer, 44).set(samples);
    return new Blob([buffer], { type: "audio/wav" });
  }

  const formatDuration = (ms) => {
    const total = Math.floor(ms / 1000);
    return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
  };

  // 待机只保留约 360ms 本地音频。连续人声才开录，避免丢掉第一个字。
  function activate(c,automatic=false) {
    c.waiting=false;
    c.interrupted=Boolean(bargeIn(automatic?c:null));
    c.startedAt=Date.now();
    c.elapsedMs=c.frames.reduce((sum,f)=>sum+f.length,0)*1000/TARGET_RATE;
    c.lastVoiceMs=c.elapsedMs;
    c.spoken=c.run>0;
    c.activeMs=c.run;
    hooks.onRecording(true);
    hooks.onHint(c.interrupted ? "已停止播报，正在听您说话" : "正在倾听，停顿后自动识别");
    state.timer=setInterval(()=>hooks.onTimer(formatDuration(Date.now()-c.startedAt)),200);
  }

  function dispose(c) {
    c.stopped=true;
    c.controller?.abort();
    c.node.onaudioprocess=null;
    c.node.disconnect();
    c.stream.getTracks().forEach(t=>t.stop());
    c.ctx.close();
  }

  function disarm() {
    state.arm++;
    if (state.capture?.waiting) stopRecording("discard");
  }

  function watchTrack(c){
    const track=c.stream.getAudioTracks?.()[0];
    if(!track)return;
    track.onended=()=>{
      if(state.capture!==c)return;
      if(c.auto)hooks.onAutoFailure();
      stopRecording(c.waiting?"discard":"pause");
    };
    // 来电或音频路由切换时，部分手机只上报 mute 或中断音频上下文。
    track.onmute=()=>{
      setTimeout(()=>{if(state.capture===c && track.muted)track.onended();},1200);
    };
    c.ctx.onstatechange=()=>{
      if(["interrupted","suspended"].includes(c.ctx.state) && state.capture===c)track.onended();
    };
    if(track.readyState==="ended")track.onended();
    else if(track.muted)track.onmute();
  }

  async function listen() {
    if(atLimit())return;
    if (!state.interviewId || state.capture || state.failed || state.busy || state.transcribing || document.hidden) return;
    if (state.openingMic===state.arm) return;
    const ticket=++state.arm;
    state.openingMic=ticket;
    try {
      const c=await openCapture(true);
      if(ticket!==state.arm || state.capture || document.hidden) return dispose(c);
      state.capture=c;
      hooks.onListening(c.echo);
      watchTrack(c);
    } catch {
      if(ticket===state.arm) { disarm(); hooks.onAutoFailure(); }
    } finally { if(state.openingMic===ticket)state.openingMic=null; }
  }

  function toPcm(frames) {
    const pcm=new Int16Array(frames.reduce((n,f)=>n+f.length,0));
    let index=0;
    for(const frame of frames) for(const s of frame){
      const v=Math.max(-1,Math.min(1,s));
      pcm[index++]=v<0?v*0x8000:v*0x7fff;
    }
    return pcm;
  }

  // 现有 ASR 接收 WAV。在自然停顿处流水转写，录音不中断，提交时按原顺序逐段验签。
  function queueSpeech(c) {
    if(c.fallback || c.pending || c.lastVoiceMs<=c.sentMs || c.elapsedMs-c.sentMs<650)return;
    if(c.sentFrames && c.elapsedMs-c.sentMs<1300 && c.silenceMs<1000)return;
    const samples=toPcm(c.frames.slice(c.sentFrames));
    if(state.clips.reduce((n,clip)=>n+clip.samples.length,0) + Math.round(c.elapsedMs*16)>TARGET_RATE*240){
      c.fallback=true;
      return;
    }
    const epoch=state.epoch;
    c.sentFrames=c.frames.length;
    c.sentMs=c.elapsedMs;
    c.controller=new AbortController();
    c.pending=recognize(samples,epoch,c.controller).then(data=>{
      if(!data || epoch!==state.epoch || c.stopped)return;
      c.segments.push({data,samples});
    }).catch(()=>{c.fallback=true;}).finally(()=>{c.pending=null;});
  }

  function streamFrames(c){
    if(!state.realtime || !c.spoken || !window.openInterviewVoice)return;
    if(!c.live){
      try{
        c.live=window.openInterviewVoice({token:state.token,interviewId:state.interviewId,turnId:state.turnId,
          continuous:state.continuous,
          ambient:()=>{
            if(state.capture!==c||c.hasTranscript)return;
            c.ambient=true;
            c.cloudSpeaking=false;
            if(c.silenceMs>=140)autoEnd(c);
          },
          boundary:(ended,text)=>{
            if(state.capture!==c)return;
            c.ambient=false;
            c.cloudSpeaking=!ended;
            c.boundary=ended;
            if(ended){c.hasTranscript=true;c.partial={text};}
          },
          partial:({text,intent})=>{
            if(state.capture!==c)return;
            c.ambient=false;
            c.partial={text,intent};
            hooks.onHint("实时转写 · "+text.slice(-32));
          }});
      }catch{state.realtime=false;return;}
    }
    if(c.frames.length===c.cursor)return;
    c.live.push(toPcm(c.frames.slice(c.cursor||0)));
    c.cursor=c.frames.length;
  }

  function autoEnd(c) {
    // 上游确认无效轮次后及早结束收音，仍以本轮最终结果为准。
    if(c.live&&c.ambient&&!c.hasTranscript&&c.silenceMs>=140&&c.elapsedMs>=610)return stopRecording("auto");
    // 长回答在较短的句间停顿也可预识别，不在连续发音中切词。
    if(c.silenceMs < (c.elapsedMs-c.sentMs>8000 ? 240 : 560))return;
    if(!c.live&&c.held&&c.activeMs<280&&!c.partial?.text&&!c.segments.length){
      if(c.silenceMs>=620)return stopRecording("noise");
      return;
    }
    if(!c.live)queueSpeech(c);
    const last=c.partial || c.segments.at(-1)?.data;
    const command=last?.intent && last.intent!=="answer";
    // 音频断句只决定何时交给语义判定。持续无边界时保留超时出口。
    const end=c.live&&state.continuous?(c.boundary?480:c.cloudSpeaking?6000:3500):
      command?900:last?.complete===false?4200:c.partial?1650:2200;
    if(c.pending && c.silenceMs>=end && !c.notified){
      c.notified=true;
      hooks.onHint("正在识别，您仍可继续说。");
    }
    if(c.silenceMs<end || c.pending || (!c.live && !c.fallback && c.lastVoiceMs>c.sentMs))return;
    stopRecording("auto");
  }

  async function openCapture(auto=false) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) throw new Error("当前浏览器不支持音频采集");
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    let ctx;
    try {
    ctx = new AudioCtx();
    if (ctx.state==="suspended") {
      let timer;
      try {
        await Promise.race([ctx.resume(),new Promise((_,reject)=>{timer=setTimeout(reject,1800);})]);
      } finally { clearTimeout(timer); }
      if(ctx.state!=="running")throw Error("无法启动麦克风");
    }
    const source = ctx.createMediaStreamSource(stream);
    const node = ctx.createScriptProcessor(auto?1024:4096, 1, 1);
    const capture = {
      auto, waiting:auto, budget:remainingSamples(), noise:.004, run:0, tail:0, echo:stream.getAudioTracks?.()[0]?.getSettings?.().echoCancellation===true,
      sentFrames:0,sentMs:0,segments:[],pending:null,fallback:false,
      ctx, stream, node, frames: [], elapsedMs: 0, lastVoiceMs: 0,
      silenceMs: 0, spoken: false, prompted: false, stopped: false, startedAt: Date.now(),
      // 声学特征累计（A 档语音表达画像用）：静音总时长、最大单次静音、有效语音时长、语音能量和
      activeMs: 0, maxSilenceMs: 0, voiceEnergy: 0, voiceFrameCount: 0
    };
    node.onaudioprocess = (event) => {
      if (capture.stopped || capture!==state.capture) return;
      if (auto && document.hidden) return;
      // 输出清零，否则麦克风会原样播回扬声器形成啸叫。
      event.outputBuffer.getChannelData(0).fill(0);
      // slice() 不能省：采样率正好 16k 时下面会原样返回可复用缓冲区，不拷贝会被下一帧覆盖。
      const input=resample(event.inputBuffer.getChannelData(0),ctx.sampleRate);
      // 免按键待机仅在激活时计入预录帧。识别、实时流与最终录音使用相同的末帧。
      const left=capture.budget-Math.round(capture.elapsedMs*TARGET_RATE/1000);
      const samples=input.slice(0,capture.waiting?input.length:Math.max(0,left));
      capture.frames.push(samples);
      const frameMs = (samples.length / TARGET_RATE) * 1000;
      capture.elapsedMs += frameMs;
      let sum = 0;
      for (let i = 0; i < samples.length; i += 4) sum += samples[i] * samples[i];
      const rms = Math.sqrt(sum / Math.max(1, samples.length / 4));
      state.micLevel=Math.min(1,rms*9);
      if (capture.waiting) {
        const c=capture;
        if(!c.prompted && c.elapsedMs>SILENCE_PROMPT_MS && !state.speaking){
          c.prompted=true;
          hooks.onHint("麦克风已开，可以直接说，也可以点击立即回答。");
        }
        const playing=Boolean(state.speaking||state.preparing);
        c.tail=playing?250:Math.max(0,c.tail-frameMs);
        const guard=playing || c.tail>0;
        const liveGuard=guard && state.realtime && c.echo;
        const threshold=liveGuard?Math.max(.026,c.noise*4,playbackLevel()*.045):
          guard?Math.max(.042,c.noise*4,playbackLevel()*.068):Math.max(.014,c.noise*3);
        if(!guard && rms<threshold)c.noise=.96*c.noise+.04*Math.min(.017,rms);
        // 没有确认系统回声消除时，仅在播报结束后自动起录。
        if(guard && (!c.echo || (state.speaking?.recoveries??state.recoveries)>=2)) {c.frames=[];c.run=0;return;}
        let crossings=0;
        for(let i=1;i<samples.length;i++) if((samples[i]>=0)!==(samples[i-1]>=0))crossings++;
        const speech=rms>threshold && crossings>1 && crossings<samples.length*.48;
        // 音节之间的短间隔不应抵消前一个音节。保留 0.6 秒以免截掉首字。
        c.run=speech?c.run+frameMs:Math.max(0,c.run-frameMs*(liveGuard ? .55 : 2));
        while(c.frames.length>Math.ceil((liveGuard?600:360)/frameMs))c.frames.shift();
        if(c.run>=(liveGuard?155:guard?200:115))activate(c,true);
        return;
      }
      if(capture.notified && rms>VOICE_RMS){
        capture.notified=false;
        hooks.onHint("正在倾听，停顿后自动识别");
      }
      if (rms > (capture.auto?Math.max(.012,capture.noise*2):VOICE_RMS)) {
        capture.maxSilenceMs = Math.max(capture.maxSilenceMs, capture.silenceMs);
        capture.activeMs += frameMs;
        capture.spoken = true;
        capture.boundary=false;
        capture.ambient=false;
        capture.lastVoiceMs = capture.elapsedMs;
        capture.silenceMs = 0;
        // 语音帧：累计能量，供 B 档「音量轨迹 / 均值」用
        capture.voiceEnergy += rms;
        capture.voiceFrameCount += 1;
      } else if (capture.spoken) {
        capture.silenceMs += frameMs;
      }
      streamFrames(capture);
      if(samples.length>=left)return stopRecording("limit");
      const secondsLeft=Math.ceil((left-samples.length)/TARGET_RATE);
      if(secondsLeft<=15 && capture.warning!==secondsLeft){
        capture.warning=secondsLeft;
        hooks.onHint("本题还可录 "+secondsLeft+" 秒，到时会暂停并保留录音。");
      }
      if(window.VoiceDraft?.enabled && capture.spoken && capture.elapsedMs >= (capture.checkpoint || 1500)){
        capture.checkpoint=capture.elapsedMs+5000;
        checkpoint(toPcm(capture.frames));
      }
      if(capture.auto && capture.spoken)return autoEnd(capture);
      if (capture.spoken && !capture.partial && secondsLeft>15) {
        const remain = Math.max(0, Math.ceil((SILENCE_STOP_MS - capture.silenceMs) / 1000));
        const prefix = capture.interrupted ? "已停止播报 · " : "";
        hooks.onHint(remain > 0 ? `${prefix}正在录音…停 ${remain} 秒不说话会自动停止并转写` : `${prefix}正在提交识别…`);
      }
      if (capture.spoken && capture.silenceMs >= SILENCE_STOP_MS) return stopRecording("silence");
      if (!capture.spoken && capture.elapsedMs >= SILENCE_PROMPT_MS && !capture.prompted) {
        capture.prompted = true;
        hooks.onHint("还没听到声音：请靠近麦克风并检查权限。");
      }
    };
    source.connect(node);
    node.connect(ctx.destination);
    return capture;
    } catch(error) {
      stream.getTracks().forEach(track=>track.stop());
      ctx?.close();
      throw error;
    }
  }

  async function startRecording() {
    if (state.busy || state.transcribing || state.failed || atLimit()) return;
    disarm();
    const epoch = state.epoch, ticket=state.arm;
    if (!navigator.mediaDevices?.getUserMedia) return hooks.onHint("当前环境不能录音（需要 HTTPS），请检查麦克风权限。");
    // 手动开始时先停播再开麦，否则麦克风会把 AI 念题的声音一起录进去。
    const interrupted = bargeIn();
    state.busy = true;
    try {
      const capture=await openCapture();
      if(epoch!==state.epoch||ticket!==state.arm||globalThis.document?.hidden){
        dispose(capture);
        if(epoch===state.epoch){hooks.onDiscard();hooks.onHint("录音已取消，回到面试后请重新开麦。");}
        return;
      }
      state.capture=capture;
      watchTrack(capture);
      if(capture.stopped)return;
      // 打断标记跟着这段录音走：提示文案每一帧都会被重写，标记挂在录音上才不会一闪就没。
      state.capture.interrupted = Boolean(interrupted);
      hooks.onRecording(true);
      hooks.onHint(interrupted ? "已停止播报 · 正在录音，说完停 4 秒自动停止并转写" : "正在录音…说完停 4 秒会自动停止并转写");
      state.timer = setInterval(() => {
        if (state.capture) hooks.onTimer(formatDuration(Date.now() - state.capture.startedAt));
      }, 200);
    } catch (error) {
      state.capture = null;
      hooks.onRecording(false);
      hooks.onDiscard();
      hooks.onHint(error?.name === "NotAllowedError"
        ? "麦克风被拒绝，请允许权限后重试或换设备。"
        : "无法启动录音，请检查麦克风权限。");
    } finally {
      state.busy = false;
    }
  }

  async function recognize(samples,epoch,controller) {
      const durationMs=Math.round(samples.length*1000/TARGET_RATE),blob=encodeWav(samples,TARGET_RATE);
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      if (epoch !== state.epoch || controller?.signal.aborted) return;
      const timeout=typeof AbortSignal!=="undefined" && AbortSignal.timeout ? AbortSignal.timeout(45000) : undefined;
      const signal=controller && timeout && AbortSignal.any
        ? AbortSignal.any([controller.signal,timeout]) : timeout || controller?.signal;
      const response = await fetch("/api/candidate/speech/asr", {
        signal,
        method: "POST", headers: authHeaders(),
        body: JSON.stringify({ audio: dataUrl, mime: blob.type, durationMs, turnId:state.turnId, interviewId: state.interviewId || undefined })
      });
      const data = await response.json();
      if (epoch !== state.epoch) return;
      if (!response.ok) throw Object.assign(new Error(data.error || "识别失败"),{code:data.code,status:response.status});
      if(!data.text?.trim())throw Error("没有听清");
      return data;
  }

  function checkpoint(extra){
    if(!window.VoiceDraft?.enabled)return;
    const parts=state.clips.map(c=>c.samples);
    if(extra)parts.push(extra);
    if(!parts.length)return window.VoiceDraft.clear();
    const pcm=new Int16Array(Math.min(TARGET_RATE*240,parts.reduce((n,p)=>n+p.length,0)));
    let offset=0;
    for(const p of parts){
      const segment=p.subarray(0,pcm.length-offset);
      pcm.set(segment,offset);offset+=segment.length;
    }
    window.VoiceDraft.save(pcm);
  }
  function restore(samples){
    if(!samples?.length || samples.length>TARGET_RATE*240)return false;
    // 用恢复的 PCM 重新测量能量与停顿，旧题的识别结果不复用。
    let activeMs=0,gap=0,maxSilenceMs=0,energy=0;
    for(let i=0;i<samples.length;i+=320){
      const frame=samples.subarray(i,i+320);
      const rms=Math.sqrt(frame.reduce((n,x)=>n+(x/32768)**2,0)/frame.length);
      const ms=frame.length*1000/TARGET_RATE;
      if(rms>VOICE_RMS){activeMs+=ms;energy+=rms*ms;gap=0;}
      else {gap+=ms;maxSilenceMs=Math.max(gap,maxSilenceMs);}
    }
    const totalMs=Math.round(samples.length*1000/TARGET_RATE);
    state.failed={samples,reason:"pause",speechFeatures:{totalMs,activeMs:Math.round(activeMs),
      silenceMs:totalMs-Math.round(activeMs),maxSilenceMs:Math.round(maxSilenceMs),avgEnergy:energy/(activeMs||1)}};
    return true;
  }

  async function transcribeBlob(clip,live) {
    const epoch=state.epoch;
    state.transcribing=true;
    hooks.onRecognizing(true);
    hooks.onHint("正在识别录音…");
    const stopIndicator=()=>{
      if(epoch===state.epoch && state.transcribing){
        state.transcribing=false;
        hooks.onRecognizing(false);
      }
    };
    try {
      let data;
      if(live){
        state.pendingLive=live;
        data=await live.finish();
        if(state.pendingLive===live)state.pendingLive=null;
        if(epoch!==state.epoch){data?.pcm?.cancel();return;}
        if(data?.stale)throw Object.assign(Error("进度变化"),{status:409});
        if(!data)hooks.onHint("实时连接中断，正在使用原语音服务识别…");
      }
      if(!data)data=await recognize(clip.samples,epoch);
      if(!data || epoch!==state.epoch)return;
      state.failed=null;
      const reason=clip.reason;
      const intent=data.intent||"confirm";
      if(intent==="ambient")stopIndicator();
      if(finishInterruption(clip,intent==="ambient")){data.pcm?.cancel();return;}
      if(["answer","confirm"].includes(intent))state.clips.push({...clip,part:data.part || {text:data.text}});
      checkpoint();
      stopIndicator();
      hooks.onTranscript(data.text,data.corrections || [],intent,reason,1,data.pcm,data.interaction||data.reply,data.complete,data.transcriptWarning);
    } catch (error) {
      if(epoch===state.epoch){
        stopIndicator();
        const empty=/未识别到有效语音|没有听清|没听清/.test(error.message);
        if(finishInterruption(clip,empty&&![401,403,409,410].includes(error.status)))return;
        state.failed=clip;
        hooks.onHint("识别未完成，录音已暂存。请重试识别或重新录制。");
        hooks.onFailure(false,error);
      }
    } finally {
      stopIndicator();
    }
  }

  // reason: manual 手动 / silence 静音超时 / limit 时长上限
  function stopRecording(reason = "manual") {
    const capture = state.capture;
    if (!capture || capture.stopped) return;
    state.capture = null;
    clearInterval(state.timer);
    dispose(capture);
    state.micLevel=0;
    if(reason==="discard"||reason==="pause"||reason==="manual")finishInterruption(capture,false);
    if(reason==="discard"||reason==="pause")capture.live?.cancel();
    if (reason === "discard") { hooks.onRecording(false); return; }
    const total = capture.frames.reduce((count, frame) => count + frame.length, 0);

    // 静音结束时剪掉尾部空白，既省传输也避免把静音识别成噪声文本。
    const keep = capture.live || reason === "manual" ? total : Math.min(total, Math.ceil(((capture.lastVoiceMs + 300) / 1000) * TARGET_RATE));
    const durationMs = Math.round((keep / TARGET_RATE) * 1000);

    hooks.onRecording(false);
    hooks.onTimer("00:00");
    if (reason==="noise"||!capture.spoken || durationMs < 600 || !keep) {
      capture.live?.cancel();
      if(finishInterruption(capture,true))return;
      hooks.onDiscard();
      return hooks.onHint("没有听到清晰的回答，请靠近麦克风重试。");
    }


    // 声学特征（A 档语音表达画像）：有效语音时长、静音时长、最大单次停顿、语音能量均值。
    // 都是客观信号，服务端只做展示与阈值标定，不参与判卷。
    const activeMs = Math.min(durationMs, Math.round(capture.activeMs));
    const tail = Math.max(0, durationMs - capture.lastVoiceMs);
    const speechFeatures = {
      totalMs: Math.round(durationMs),                 // 音频总时长（剪尾后）
      activeMs,
      silenceMs: durationMs - activeMs,
      maxSilenceMs: Math.min(durationMs - activeMs, Math.round(Math.max(tail, capture.maxSilenceMs))),
      avgEnergy: capture.voiceFrameCount > 0 ? +(capture.voiceEnergy / capture.voiceFrameCount).toFixed(4) : 0
    };
    // 留一份本地副本：提交答案时连同文字一起上传，服务端按留存期保存，供人工复核回放。
    if (state.clips.reduce((n, c) => n + c.samples.length, keep) > TARGET_RATE * RECORD_LIMIT_MS / 1000) {
      capture.live?.cancel();
      checkpoint();
      hooks.onDiscard();
      finishInterruption(capture,false);
      return hooks.onHint("本题录音累计超过 4 分钟，本段未加入，请提交已录内容。");
    }
    if(window.VoiceDraft?.enabled)checkpoint(toPcm(capture.frames).subarray(0,keep));
    if(reason==="pause"){
      state.failed={samples:toPcm(capture.frames).subarray(0,keep),speechFeatures,reason:"pause"};
      hooks.onFailure(true);
      return;
    }
    const parts=capture.segments;
    if(reason==="auto" && !capture.fallback && parts?.length &&
        (parts.length===1 || parts.every(p=>p.data.intent==="answer"))) {
      const transcript=parts.map(p=>p.data.text).join("，");
      const intent=parts[0].data.intent||"confirm";
      if(finishInterruption(capture,intent==="ambient"))return;
      if(["answer","confirm"].includes(intent)){
        if(state.clips.reduce((n,c)=>n+c.samples.length,0)+parts.reduce((n,p)=>n+p.samples.length,0)>TARGET_RATE*240){
          hooks.onDiscard();
          return hooks.onHint("已达四分钟上限，请先提交已有内容。");
        }
        let active=speechFeatures.activeMs;
        for(const part of parts){
          const totalMs=Math.round(part.samples.length*1000/TARGET_RATE);
          const activeMs=Math.min(totalMs,active);
          active-=activeMs;
          state.clips.push({samples:part.samples,part:part.data.part || {text:part.data.text},
            speechFeatures:{...speechFeatures,totalMs,activeMs,silenceMs:totalMs-activeMs}});
        }
      }
      checkpoint();
      hooks.onTranscript(transcript,parts.flatMap(p=>p.data.corrections||[]),intent,reason,parts.length,undefined,
        parts[0].data.reply,parts.at(-1).data.complete,parts.find(p=>p.data.transcriptWarning)?.data.transcriptWarning);
      return;
    }
    transcribeBlob({held:capture.held,samples:toPcm(capture.frames).subarray(0,keep),speechFeatures,reason},capture.live);
  }

  function clearClips() {
    disarm();
    if(state.held)stopSpeaking();
    state.epoch++;
    state.pendingLive?.cancel();state.pendingLive=null;
    if(state.transcribing)hooks.onRecognizing(false);
    state.transcribing = false;
    if (state.capture) stopRecording("discard");
    state.clips = [];state.failed=null;
  }

  // 合并原始 PCM 后只写一次 WAV 头。保留至服务端确认，网络重试复用相同的字节。
  function answerClip() {
    if (!state.clips.length) return null;
    const samples = new Int16Array(state.clips.reduce((n,c) => n + c.samples.length, 0));
    let offset = 0, activeMs = 0, maxSilenceMs = 0, energy = 0;
    for (const clip of state.clips) {
      samples.set(clip.samples, offset);
      offset += clip.samples.length;
      const f = clip.speechFeatures;
      activeMs += f.activeMs;
      maxSilenceMs = Math.max(maxSilenceMs, f.maxSilenceMs);
      energy += f.avgEnergy * f.activeMs;
    }
    const durationMs = Math.round(samples.length * 1000 / TARGET_RATE);
    activeMs = Math.min(durationMs, activeMs);
    return { blob: encodeWav(samples, TARGET_RATE), mime: "audio/wav", durationMs,
      speechFeatures: { totalMs: durationMs, activeMs, silenceMs: durationMs - activeMs,
        maxSilenceMs: Math.min(maxSilenceMs, durationMs - activeMs), avgEnergy: energy / (activeMs || 1) } };
  }

  async function init(options = {}) {
    Object.assign(hooks, options);
    state.token = options.token || "";
    state.autoSpeak = options.autoSpeak !== false;
    state.realtime=options.realtime===true;
    state.continuous=state.realtime && options.continuous===true;
    await refresh();
  }

  window.Voice = {
    init,
    setToken:token=>{state.token=token;},
    trialWav:(frames,rate)=>{
      const samples=resample(frames,rate).subarray(0,TARGET_RATE*15);
      return encodeWav(Int16Array.from(samples,x=>Math.max(-32768,Math.min(32767,x*32768))),TARGET_RATE);
    },
    refresh,
    speak,
    async speakReply(text,pcm,fallback){
      if(!pcm)return speak(text);
      stopSpeaking();
      const token=state.speakToken;
      state.liveReply=pcm;
      state.promptText=fallback||"";
      state.recoveries=0;
      pcm.reply.then(final=>{if(final&&token===state.speakToken)state.promptText=final;});
      try{
        if(state.autoSpeak&&!document.hidden)await playPcmStream(text,token,pcm);
        else await pcm.reply;
      }catch{
        const final=await pcm.reply;
        if(token===state.speakToken){
          if(final)return speak(final);
          stopSpeaking();
          hooks.onHint("播报中断，您可以说“请再说一遍”。");
        }
      }finally{if(state.liveReply===pcm)state.liveReply=null;}
    },
    slow: async text=>{ state.rate=.78; try{await speak(text,true);}finally{state.rate=1;} },
    stopSpeaking,
    listen,disarm,
    pause:()=>{disarm();if(state.capture)stopRecording("pause");},
    toggle: () => state.capture?.waiting ? activate(state.capture) : state.capture ? stopRecording("manual") : startRecording(),
    continuous:()=>state.continuous,
    reset: () => { window.closeInterviewVoice?.();state.continuous=false;state.interviewId = ""; stopSpeaking("leave"); clearClips(); },
    setInterview: (id) => { window.closeInterviewVoice?.();clearClips(); state.interrupts=[]; state.interviewId = String(id || ""); },
    micLevel: () => state.micLevel || 0,
    awaitingSpeech:()=>Boolean(state.capture?.waiting&&state.capture.run>0),
    listening:()=>Boolean(state.capture?.waiting),
    isRecording: () => Boolean(state.capture && !state.capture.waiting),
    isSpeaking: () => Boolean(state.speaking&&!state.held),
    isPreparing: () => state.preparing, playbackLevel,
    interrupts: () => state.interrupts.slice(),
    setAutoSpeak: (value) => { state.autoSpeak = Boolean(value); if (!value) stopSpeaking(); },
    status: () => state.speech,
    hasPendingAudio:()=>Boolean(state.failed),
    isProcessing: () => state.transcribing || state.busy || Boolean(state.held&&!state.capture),
    setTurn: id=>{if(state.turnId!==id&&state.held)stopSpeaking();state.turnId=id;},
    retry: ()=>{if(state.failed && !state.transcribing)return transcribeBlob(state.failed);},
    restore,
    discardFailed: ()=>{state.failed=null;checkpoint();},
    parts: ()=>state.clips.map(c=>c.part),
    dropPart: (count=1)=>{state.clips.splice(-count);checkpoint();},
    hasClip: () => state.clips.length>0, atLimit, answerClip, clearClips
  };
})();
