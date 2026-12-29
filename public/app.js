const setup = document.querySelector('#setup');
const interview = document.querySelector('#interview');
const report = document.querySelector('#report');
const start = document.querySelector('#start');
const submit = document.querySelector('#submit');
const repeat = document.querySelector('#repeat');
const change = document.querySelector('#change');
const skip = document.querySelector('#skip');
const answer = document.querySelector('#answer');
const saveLlm = document.querySelector('#saveLlm');
const provider = document.querySelector('#provider');
const providerHint = document.querySelector('#providerHint');
const modelInput = document.querySelector('#model');
const baseUrlInput = document.querySelector('#baseUrl');
const modelOptions = document.querySelector('#modelOptions');
let llmPresets = {};
const history = document.querySelector('#history');
const openHistory = document.querySelector('#openHistory');
const micBtn = document.querySelector('#micBtn');
const micLabel = document.querySelector('#micLabel');
const micTimer = document.querySelector('#micTimer');
const micHint = document.querySelector('#micHint');
const wave = document.querySelector('#wave');
const speakBtn = document.querySelector('#speakBtn');
const autoSpeak = document.querySelector('#autoSpeak');
const speechState = document.querySelector('#speechState');
const speechBadge = document.querySelector('#speechBadge');
let interviewId;
let turnId;

// 岗位库与简历/JD 预解析状态
const jobSelect = document.querySelector('#jobSelect');
const jobTitle = document.querySelector('#jobTitle');
const jdTextInput = document.querySelector('#jdText');
const jdFileInput = document.querySelector('#jdFile');
const parseJdBtn = document.querySelector('#parseJd');
const saveJobBtn = document.querySelector('#saveJob');
const jdState = document.querySelector('#jdState');
const jdResult = document.querySelector('#jdResult');
const jdEditor = document.querySelector('#jdEditor');
const resumeFileInput = document.querySelector('#resumeFile');
const resumeBrief = document.querySelector('#resume');
const resumeState = document.querySelector('#resumeState');
const resumeResult = document.querySelector('#resumeResult');
const startState = document.querySelector('#startState');
const deleteJob = document.querySelector('#deleteJob');
let jobs = [];
let currentJdProfile = null;
let jdPreviewSig = '';
let currentResumeProfile = null;
let resumePreviewSig = '';

// 语音状态：服务端识别/播报优先，未配置时回退到浏览器能力。
let speech = { asr: { ready: false }, tts: { ready: false } };
let capture = null;
let recordTimer = 0;
let micBusy = false;
let audioPlayer = null;
let resolvePlay = null;
let speakToken = 0;
let browserRec = null;

// 录音参数：16kHz 单声道 16-bit，1 分钟约 1.9MB；静音 4 秒自动结束，单题最长 4 分钟。
const TARGET_RATE = 16000;
const SILENCE_STOP_MS = 4000;
const SILENCE_PROMPT_MS = 20000;
const RECORD_LIMIT_MS = 240000;
const VOICE_RMS = 0.02;

const browserRecognition = () => window.SpeechRecognition || window.webkitSpeechRecognition || null;

async function refreshSpeech() {
  try {
    speech = await (await fetch('/api/speech/status')).json();
  } catch {
    speech = { asr: { ready: false }, tts: { ready: false } };
  }
  const asrLabel = speech.asr?.ready ? `服务端识别（${speech.asr.provider}）` : browserRecognition() ? '浏览器识别兜底' : '仅文字作答';
  const ttsLabel = speech.tts?.ready ? `服务端播报（${speech.tts.provider}）` : window.speechSynthesis ? '浏览器播报' : '不播报';
  if (speechState) speechState.textContent = `语音：${asrLabel} · ${ttsLabel}`;
  if (speechBadge) speechBadge.textContent = `语音能力：${asrLabel} · ${ttsLabel}`;
}

function stopAudio() {
  speakToken += 1;
  if (audioPlayer) {
    audioPlayer.onended = null;
    audioPlayer.onerror = null;
    audioPlayer.pause();
    audioPlayer = null;
  }
  // 让被中断的 playUrl 立刻返回，避免播报循环一直挂着。
  if (resolvePlay) { const done = resolvePlay; resolvePlay = null; done(); }
  window.speechSynthesis?.cancel();
}

function browserSpeak(text) {
  if (!window.speechSynthesis) return;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'zh-CN';
  utterance.rate = 1.02;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(utterance);
}

// 按句切分：首句先合成先出声，避免 100 字题干要等整段 2 秒才开始播。
function splitForSpeech(text, maxSegments = 4) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const parts = clean.split(/(?<=[。！？；!?;])/).map((part) => part.trim()).filter(Boolean);
  const merged = [];
  for (const part of parts) {
    if (merged.length && merged[merged.length - 1].length < 30) merged[merged.length - 1] += part;
    else merged.push(part);
  }
  if (merged.length <= maxSegments) return merged;
  return [...merged.slice(0, maxSegments - 1), merged.slice(maxSegments - 1).join('')];
}

function playUrl(url) {
  return new Promise((resolve) => {
    const element = new Audio(url);
    audioPlayer = element;
    resolvePlay = () => resolve();
    const done = () => {
      if (audioPlayer === element) audioPlayer = null;
      resolvePlay = null;
      resolve();
    };
    element.onended = done;
    element.onerror = done;
    // iOS Safari 要求首句由用户手势触发，播放失败时直接交给浏览器播报兜底。
    element.play().catch(done);
  });
}

async function fetchSegment(text) {
  const response = await fetch('/api/speech/tts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text })
  });
  const data = await response.json();
  if (!response.ok || !data.audio) throw new Error(data.error || 'TTS 失败');
  return data.audio;
}

async function speak(text) {
  const segments = splitForSpeech(text);
  if (!segments.length || !autoSpeak.checked) return;
  stopAudio();
  const token = speakToken;
  if (!speech.tts?.ready) return browserSpeak(segments.join(''));
  try {
    // 边播边取下一句：首句只等一句的合成时间（约 0.4 秒），而不是整段。
    let pending = fetchSegment(segments[0]);
    for (let index = 0; index < segments.length; index++) {
      const audio = await pending;
      if (token !== speakToken) return;
      pending = index + 1 < segments.length ? fetchSegment(segments[index + 1]) : null;
      await playUrl(audio);
      if (token !== speakToken) return;
    }
  } catch {
    if (token === speakToken) browserSpeak(segments.join(''));
  }
}

function formatDuration(ms) {
  const total = Math.floor(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function resetMicUI() {
  clearInterval(recordTimer);
  recordTimer = 0;
  micBtn.classList.remove('recording');
  micLabel.textContent = '开始说话';
  micTimer.textContent = '00:00';
  wave.classList.add('hidden');
}

// 浏览器采样率不一定是 16k（Safari 常见 48k），统一重采样，避免 WAV 头与实际数据不符。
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
  write(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  new Int16Array(buffer, 44).set(samples);
  return new Blob([buffer], { type: 'audio/wav' });
}

function updateVadHint(state) {
  if (!state.spoken) return;
  const remain = Math.max(0, Math.ceil((SILENCE_STOP_MS - state.silenceMs) / 1000));
  micHint.textContent = remain > 0 ? `正在录音…停 ${remain} 秒不说话会自动提交` : '正在提交识别…';
}

async function transcribeBlob(blob, durationMs) {
  micHint.textContent = '识别中…';
  micBtn.disabled = true;
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    const response = await fetch('/api/speech/asr', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audio: dataUrl, mime: blob.type, durationMs })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '识别失败');
    const existing = answer.value.trim();
    answer.value = [existing, data.text].filter(Boolean).join(existing ? '\n' : '');
    answer.focus();
    micHint.textContent = data.corrections?.length
      ? `已识别，并纠正 ${data.corrections.length} 处术语：${data.corrections.map((item) => `${item.from}→${item.to}`).join('、')}`
      : '识别完成，可直接修改文字后提交。';
  } catch (error) {
    micHint.textContent = `${error.message || '识别失败'}，可以直接打字作答。`;
  } finally {
    micBtn.disabled = false;
  }
}

function startBrowserRecognition() {
  const Recognition = browserRecognition();
  if (!Recognition) return;
  const recognition = new Recognition();
  browserRec = recognition;
  let recognized = '';
  recognition.lang = 'zh-CN';
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.onresult = (event) => {
    recognized = Array.from(event.results).map((result) => result[0]?.transcript || '').join('');
    answer.value = recognized;
  };
  recognition.onerror = () => {
    micHint.textContent = '浏览器识别不可用（国内 Chrome 常受限），请直接打字作答。';
  };
  recognition.onend = () => {
    browserRec = null;
    micBtn.classList.remove('recording');
    micLabel.textContent = '开始说话';
    wave.classList.add('hidden');
    micHint.textContent = recognized ? '识别完成，可修改后提交。' : '没有识别到内容，请重试或打字作答。';
  };
  micBtn.classList.add('recording');
  micLabel.textContent = '点这里结束';
  wave.classList.remove('hidden');
  micHint.textContent = '正在使用浏览器识别（可能不稳定）';
  recognition.start();
}

// 把麦克风流接进 ScriptProcessor，逐块累积 PCM，同时用 RMS 判断是否静音。
async function openCapture() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) throw new Error('当前浏览器不支持音频采集');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
  });
  const ctx = new AudioCtx();
  const source = ctx.createMediaStreamSource(stream);
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const state = {
    ctx, stream, node, frames: [], elapsedMs: 0, lastVoiceMs: 0,
    silenceMs: 0, spoken: false, prompted: false, stopped: false, startedAt: Date.now()
  };
  node.onaudioprocess = (event) => {
    if (state.stopped) return;
    // 必须把输出清零，否则麦克风声音会被原样播回扬声器形成啸叫。
    event.outputBuffer.getChannelData(0).fill(0);
    // slice() 不能省：采样率正好 16k 时 resample 会原样返回 getChannelData 的可复用缓冲区，
    // 不拷贝就会被下一帧覆盖。
    const samples = resample(event.inputBuffer.getChannelData(0), ctx.sampleRate).slice();
    state.frames.push(samples);
    const frameMs = (samples.length / TARGET_RATE) * 1000;
    state.elapsedMs += frameMs;
    let sum = 0;
    for (let i = 0; i < samples.length; i += 4) sum += samples[i] * samples[i];
    const rms = Math.sqrt(sum / Math.max(1, samples.length / 4));
    if (rms > VOICE_RMS) {
      state.spoken = true;
      state.lastVoiceMs = state.elapsedMs;
      state.silenceMs = 0;
    } else if (state.spoken) {
      state.silenceMs += frameMs;
    }
    updateVadHint(state);
    if (state.spoken && state.silenceMs >= SILENCE_STOP_MS) return stopRecording('silence');
    if (!state.spoken && state.elapsedMs >= SILENCE_PROMPT_MS && !state.prompted) {
      state.prompted = true;
      micHint.textContent = '还没听到声音：请靠近麦克风，或直接打字作答。';
    }
    if (state.elapsedMs >= RECORD_LIMIT_MS) stopRecording('limit');
  };
  source.connect(node);
  node.connect(ctx.destination);
  return state;
}

async function startRecording() {
  if (micBusy) return;
  if (browserRec) { browserRec.stop(); return; }
  if (capture) { stopRecording('manual'); return; }
  if (!speech.asr?.ready) {
    if (browserRecognition()) return startBrowserRecognition();
    micHint.textContent = '服务端识别未配置，当前浏览器也不支持识别，请直接打字作答。';
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    micHint.textContent = '当前环境不支持录音（需要 HTTPS 或 localhost），请直接打字。';
    return;
  }
  micBusy = true;
  try {
    capture = await openCapture();
    micBtn.classList.add('recording');
    micLabel.textContent = '说完了，点这里';
    micHint.textContent = '正在录音…说完停 4 秒会自动提交';
    wave.classList.remove('hidden');
    recordTimer = setInterval(() => {
      if (capture) micTimer.textContent = formatDuration(Date.now() - capture.startedAt);
    }, 200);
  } catch (error) {
    resetMicUI();
    micHint.textContent = error?.name === 'NotAllowedError'
      ? '麦克风被拒绝，请允许麦克风权限后重试，或直接打字。'
      : '无法启动录音，请直接打字作答。';
  } finally {
    micBusy = false;
  }
}

// reason: manual 手动结束 / silence 静音超时 / limit 时长上限。
// 静音结束时剪掉尾部静音，避免把 4 秒空白也送去识别（既慢又容易识别成噪声文本）。
function stopRecording(reason = 'manual') {
  const state = capture;
  if (!state || state.stopped) return;
  state.stopped = true;
  capture = null;
  try { state.node.disconnect(); } catch { /* 已经断开 */ }
  try { state.stream.getTracks().forEach((track) => track.stop()); } catch { /* 已经停止 */ }
  try { state.ctx.close(); } catch { /* 已经关闭 */ }

  const total = state.frames.reduce((count, frame) => count + frame.length, 0);
  const merged = new Float32Array(total);
  let offset = 0;
  for (const frame of state.frames) { merged.set(frame, offset); offset += frame.length; }
  const keep = reason === 'manual' ? total : Math.min(total, Math.ceil(((state.lastVoiceMs + 300) / 1000) * TARGET_RATE));
  const trimmed = merged.subarray(0, Math.max(keep, 0));
  const durationMs = Math.round((trimmed.length / TARGET_RATE) * 1000);

  resetMicUI();
  if (durationMs < 600 || !trimmed.length) {
    micHint.textContent = '录音太短，请重新说一次。';
    return;
  }
  const samples = new Int16Array(trimmed.length);
  for (let i = 0; i < trimmed.length; i++) {
    const value = Math.max(-1, Math.min(1, trimmed[i]));
    samples[i] = value < 0 ? value * 0x8000 : value * 0x7fff;
  }
  transcribeBlob(encodeWav(samples, TARGET_RATE), durationMs);
}

function needsBaseUrl(id) {
  const preset = llmPresets[id];
  return preset ? preset.protocol === 'compatible' : id === 'compatible';
}

function updateProviderFields() {
  const preset = llmPresets[provider.value];
  document.querySelector('#baseUrlGroup').classList.toggle('hidden', !needsBaseUrl(provider.value));
  providerHint.textContent = preset?.note || '';
  modelOptions.innerHTML = (preset?.models || []).map(name => `<option value="${name}"></option>`).join('');
}

// 切换接口类型时套用该服务商默认地址与模型，避免用户手填错端点。
function applyPreset(id, { force = false } = {}) {
  const preset = llmPresets[id];
  if (!preset) return;
  if (force || !baseUrlInput.value.trim()) baseUrlInput.value = preset.baseUrl || '';
  if (force || !modelInput.value.trim()) modelInput.value = preset.model || '';
}

async function refreshLlmStatus() {
  const response = await fetch('/api/settings/llm');
  const data = await response.json();
  if (Array.isArray(data.presets) && data.presets.length) {
    llmPresets = Object.fromEntries(data.presets.map(preset => [preset.id, preset]));
    provider.innerHTML = data.presets
      .map(preset => `<option value="${escapeHtml(preset.id)}">${escapeHtml(preset.label)}</option>`)
      .join('');
  }
  const state = data.lastError ? `调用失败：${data.lastError}` : data.lastSuccessAt ? `调用正常 · ${data.model}` : data.configured ? `已配置 · ${data.model}（待验证）` : '未配置';
  document.querySelector('#llmStatus').textContent = state;
  provider.value = data.provider || 'openai';
  baseUrlInput.value = data.baseUrl || '';
  modelInput.value = data.model || '';
  if (data.lastError) document.querySelector('#settingsMessage').textContent = `未使用模型兜底：${data.lastError}`;
  updateProviderFields();
}

saveLlm.addEventListener('click', async () => {
  const apiKey = document.querySelector('#apiKey').value;
  const model = modelInput.value;
  const baseUrl = baseUrlInput.value;
  const message = document.querySelector('#settingsMessage');
  saveLlm.disabled = true;
  try {
    const response = await fetch('/api/settings/llm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ apiKey, model, baseUrl, provider: provider.value }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '保存失败');
    document.querySelector('#apiKey').value = '';
    message.textContent = `已配置 ${data.providerLabel || ''} ${data.model}。开始面试时勾选数据授权即可启用 LLM。`;
    await refreshLlmStatus();
  } catch (error) { message.textContent = error.message || '保存失败，请重试。'; }
  finally { saveLlm.disabled = false; }
});

refreshLlmStatus();
refreshSpeech();
loadJobs();
provider.addEventListener('change', () => { applyPreset(provider.value, { force: true }); updateProviderFields(); });
openHistory.addEventListener('click', loadHistory);
micBtn.addEventListener('click', startRecording);
speakBtn.addEventListener('click', () => speak(document.querySelector('#questionText').textContent));

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function escapeHtml(value) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

// ---------- 岗位库 / 简历 / JD 预解析 ----------
// 预解析只在前端留存结果；开始面试时随请求回传，服务端就不必重复调用模型。
const signature = (file, text) => `${file ? `${file.name}:${file.size}` : ''}|${(text || '').trim().length}`;

const chipList = (items, className = 'chip') => items?.length
  ? `<span class="chips">${items.map((item) => `<span class="${className}">${escapeHtml(String(item))}</span>`).join('')}</span>`
  : '<span class="hint">—</span>';

function renderJd(profile, { source = '本次粘贴', characters = 0 } = {}) {
  if (!profile) { jdResult.classList.add('hidden'); return; }
  jdResult.innerHTML = `
    <div class="parsed-head"><b>${escapeHtml(profile.title || '未命名岗位')}</b>
      <span class="hint">${escapeHtml(source)} · ${characters ? `${characters} 字 · ` : ''}${profile.method === 'llm' ? '大模型解析' : '规则解析'}</span></div>
    <p class="parsed-line"><span>职级</span>${escapeHtml(profile.level || '未识别')}</p>
    <p class="parsed-line"><span>考察关键词</span>${chipList(profile.keywords)}</p>
    <p class="parsed-line"><span>硬性要求</span>${profile.mustHave?.length ? `<ul>${profile.mustHave.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : '—'}</p>
    ${profile.niceToHave?.length ? `<p class="parsed-line"><span>加分项</span><ul>${profile.niceToHave.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul></p>` : ''}`;
  jdResult.classList.remove('hidden');
}

function renderResume(profile, meta = {}) {
  if (!profile) { resumeResult.classList.add('hidden'); return; }
  const projects = (profile.projects || []).slice(0, 4);
  resumeResult.innerHTML = `
    <div class="parsed-head"><b>${escapeHtml(profile.name || '候选人简历')}</b>
      <span class="hint">${escapeHtml(meta.source || '')}${meta.pages ? ` · ${meta.pages} 页` : ''} · ${meta.characters || 0} 字 · ${profile.method === 'llm' ? '大模型解析' : '规则解析'}</span></div>
    <p class="parsed-line"><span>年限 / 学历</span>${profile.years || '未识别'} 年 · ${escapeHtml(profile.degree || '未识别')} · ${escapeHtml(profile.seniority || '职级未识别')}</p>
    <p class="parsed-line"><span>技能栈</span>${chipList((profile.skills || []).slice(0, 12))}</p>
    <p class="parsed-line"><span>项目</span>${projects.length ? `<ul>${projects.map((item) => `<li><b>${escapeHtml(item.name || '未命名')}</b>${item.summary ? `：${escapeHtml(item.summary)}` : ''}</li>`).join('')}</ul>` : '—'}</p>
    ${profile.gaps?.length ? `<p class="parsed-line"><span>待核实</span><ul>${profile.gaps.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul></p>` : ''}`;
  resumeResult.classList.remove('hidden');
}

async function loadJobs(preferId) {
  try {
    const response = await fetch('/api/jobs');
    jobs = response.ok ? await response.json() : [];
  } catch { jobs = []; }
  jobSelect.innerHTML = '<option value="">＋ 新建岗位（粘贴 JD 文本）</option>'
    + jobs.map((job) => `<option value="${escapeHtml(job.id)}">${escapeHtml(job.title)}${job.level ? ` · ${escapeHtml(job.level)}` : ''}</option>`).join('');
  if (preferId && jobs.some((job) => job.id === preferId)) {
    jobSelect.value = preferId;
  } else if (jobs.length) {
    jobSelect.value = jobs[0].id;
  }
  syncJdEditor();
  const selected = jobs.find((job) => job.id === jobSelect.value);
  currentJdProfile = selected?.profile || null;
  jdPreviewSig = selected ? `saved:${selected.id}` : '';
  if (selected) { jobTitle.value = selected.title; renderJd(selected.profile, { source: '岗位库', characters: selected.characters }); }
}

function syncJdEditor() {
  const usingSaved = Boolean(jobSelect.value);
  jdEditor.classList.toggle('hidden', usingSaved);
  deleteJob.classList.toggle('hidden', !usingSaved);
}

deleteJob.addEventListener('click', async () => {
  const job = jobs.find((item) => item.id === jobSelect.value);
  if (!job || !confirm(`确认删除岗位「${job.title}」？已完成的面试记录不受影响。`)) return;
  deleteJob.disabled = true;
  try {
    const response = await fetch(`/api/jobs/${encodeURIComponent(job.id)}`, { method: 'DELETE' });
    if (!response.ok) throw new Error((await response.json()).error || '删除失败');
    jdResult.classList.add('hidden');
    jdState.textContent = '已删除该岗位。可重新粘贴 JD 并保存。';
    await loadJobs();
  } catch (error) { jdState.textContent = error.message || '删除失败，请重试。'; }
  finally { deleteJob.disabled = false; }
});

jobSelect.addEventListener('change', () => {
  syncJdEditor();
  const job = jobs.find((item) => item.id === jobSelect.value);
  currentJdProfile = job?.profile || null;
  jdPreviewSig = job ? `saved:${job.id}` : '';
  saveJobBtn.disabled = true;
  if (job) { jobTitle.value = job.title; renderJd(job.profile, { source: '岗位库', characters: job.characters }); }
  else { jdResult.classList.add('hidden'); jdState.textContent = '解析后可先确认拆出的硬性要求是否准确。'; }
});

jdTextInput.addEventListener('input', () => {
  currentJdProfile = null; jdPreviewSig = ''; saveJobBtn.disabled = true;
});
jdFileInput.addEventListener('change', () => {
  const file = jdFileInput.files[0];
  currentJdProfile = null; jdPreviewSig = '';
  saveJobBtn.disabled = true;
  if (file) jdState.textContent = `已选择 ${file.name}，点「解析 JD」读取文件内容。`;
});

parseJdBtn.addEventListener('click', async () => {
  const file = jdFileInput.files[0];
  const text = jdTextInput.value.trim();
  if (!file && !text) { jdState.textContent = '请先粘贴 JD 文本或选择 JD 文件。'; return; }
  parseJdBtn.disabled = true;
  jdState.textContent = '正在解析 JD…';
  try {
    const filePayload = file ? { name: file.name, type: file.type, data: await fileToBase64(file) } : null;
    const response = await fetch('/api/jobs/parse', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jdText: text, file: filePayload, title: jobTitle.value.trim(), llmConsent: document.querySelector('#llmConsent').checked })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'JD 解析失败');
    currentJdProfile = data.profile;
    jdPreviewSig = `parsed:${signature(file, text)}`;
    if (!jobTitle.value.trim() && data.profile.title) jobTitle.value = data.profile.title;
    jdState.textContent = `解析完成：${data.profile.mustHave?.length || 0} 条硬性要求、${data.profile.keywords?.length || 0} 个考察关键词。确认无误后点「保存到岗位库」。`;
    saveJobBtn.disabled = false;
    renderJd(data.profile, { characters: data.characters });
  } catch (error) { jdState.textContent = error.message || '解析失败，请重试。'; }
  finally { parseJdBtn.disabled = false; }
});

saveJobBtn.addEventListener('click', async () => {
  const text = jdTextInput.value.trim();
  if (!text) { jdState.textContent = '请先粘贴 JD 文本再保存。'; return; }
  saveJobBtn.disabled = true;
  try {
    const response = await fetch('/api/jobs', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jdText: text, title: jobTitle.value.trim(), profile: currentJdProfile, llmConsent: document.querySelector('#llmConsent').checked })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '保存失败');
    jdState.textContent = `已保存「${data.title}」。下次可直接在下拉框选择。`;
    await loadJobs(data.id);
  } catch (error) { jdState.textContent = error.message || '保存失败，请重试。'; saveJobBtn.disabled = false; }
});

async function previewResume() {
  const file = resumeFileInput.files[0];
  const text = resumeBrief.value.trim();
  if (!file && !text) return;
  resumeState.textContent = file ? `正在读取 ${file.name} 并结构化…` : '正在结构化简历文本…';
  try {
    const filePayload = file ? { name: file.name, type: file.type, data: await fileToBase64(file) } : null;
    const response = await fetch('/api/resume/parse', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, file: filePayload, llmConsent: document.querySelector('#llmConsent').checked })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '简历解析失败');
    currentResumeProfile = data.profile;
    resumePreviewSig = signature(file, text);
    resumeState.textContent = '解析完成。下面的项目与待核实项会直接影响出题方向。';
    renderResume(data.profile, { source: data.source, pages: data.pages, characters: data.characters });
  } catch (error) {
    currentResumeProfile = null; resumePreviewSig = '';
    resumeState.textContent = error.message || '简历解析失败，请重试。';
    resumeResult.classList.add('hidden');
  }
}

resumeFileInput.addEventListener('change', () => { resumePreviewSig = ''; previewResume(); });
resumeBrief.addEventListener('input', () => { resumePreviewSig = ''; });

let idleTimer = 0;

// 题干出来后长时间没有任何操作时给一句提示，避免候选人盯着页面不知道要做什么。
function armIdleHint() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!answer.value.trim() && !capture && !browserRec) {
      micHint.textContent = '想好了就点「开始说话」，也可以直接打字作答。';
    }
  }, 45000);
}

function showQuestion(data) {
  turnId = data.turnId;
  document.querySelector('#progress').textContent = `第 ${data.questionNumber} / ${data.totalQuestions} 题${data.isFollowUp ? ' · 追问' : ''}`;
  document.querySelector('#category').textContent = data.question.category;
  document.querySelector('#questionText').textContent = data.question.question;
  document.querySelector('#note').textContent = data.note || '';
  const transcript = document.querySelector('#transcript');
  if (data.note !== '我重复一次当前问题。') transcript.insertAdjacentHTML('beforeend', `<p class="turn interviewer"><b>AI 面试官</b>${escapeHtml(data.question.question)}</p>`);
  answer.value = '';
  answer.focus();
  micHint.textContent = '点「开始说话」作答，说完停 4 秒会自动提交。';
  armIdleHint();
  speak(data.question.question);
}

start.addEventListener('click', async () => {
  const file = resumeFileInput.files[0];
  const brief = resumeBrief.value.trim();
  const usingSavedJob = Boolean(jobSelect.value);
  if (!usingSavedJob && !jdTextInput.value.trim()) {
    startState.textContent = '请先选择已有岗位，或粘贴 JD 文本。';
    return;
  }
  if (!file && !brief) {
    startState.textContent = '请上传简历，或在「补充项目简介」里写清你的经历。';
    return;
  }
  start.disabled = true;
  start.textContent = '正在解析并出题…';
  startState.textContent = '模型正在读简历和 JD。第一次通常 10–20 秒，已预解析过会快很多。';
  try {
    const payload = {
      experience: document.querySelector('#experience').value,
      resume: brief,
      llmConsent: document.querySelector('#llmConsent').checked
    };
    if (usingSavedJob) payload.jobId = jobSelect.value;
    else { payload.jdText = jdTextInput.value.trim(); payload.role = jobTitle.value.trim(); }
    if (file) payload.resumeFile = { name: file.name, type: file.type, data: await fileToBase64(file) };
    // 预解析结果仍然有效时直接复用，避免重复调用模型。
    if (currentResumeProfile && resumePreviewSig === signature(file, brief)) payload.resumeProfile = currentResumeProfile;

    const response = await fetch('/api/interviews', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '创建面试失败');
    interviewId = data.interviewId;
    document.querySelector('#transcript').innerHTML = '';
    const profile = data.resume?.profile;
    const jdInfo = data.jd;
    if (jdInfo) {
      document.querySelector('#transcript').insertAdjacentHTML('beforeend',
        `<p class="intake-note">岗位：${escapeHtml(jdInfo.title || '')}${jdInfo.source ? ` · ${escapeHtml(jdInfo.source)}` : ''}${profile?.skills?.length ? ` ｜ 简历技能：${escapeHtml(profile.skills.slice(0, 6).join('、'))}` : ''}</p>`);
    }
    setup.classList.add('hidden'); interview.classList.remove('hidden'); showQuestion(data);
  } catch (error) {
    startState.textContent = error.message || '启动失败，请重试。';
  } finally {
    start.disabled = false;
    start.textContent = '开始面试';
  }
});

async function loadHistory() {
  openHistory.disabled = true;
  try {
    const response = await fetch('/api/interviews');
    const records = await response.json();
    if (!response.ok) throw new Error(records.error || '加载历史记录失败');
    const cards = records.map((item) => {
      const status = item.status === 'completed' ? `已完成 · ${item.total ?? '--'} 分` : '未完成';
      const feedback = item.feedback.count ? ` · ${item.feedback.count} 条试跑反馈` : '';
      return `<button class="history-item" data-history-id="${item.id}"><span><b>${escapeHtml(item.role)}</b><small>${formatTime(item.startedAt)} · ${escapeHtml(item.experience)}</small></span><span>${status}${feedback}</span></button>`;
    }).join('');
    setup.classList.add('hidden'); history.classList.remove('hidden');
    history.innerHTML = `<div class="history-head"><div><p class="eyebrow">历史记录</p><h2>过去的模拟面试</h2></div><button id="backSetup" type="button" class="secondary">返回开始页</button></div>${cards || '<article class="card"><p class="hint">暂时没有面试记录，完成一场模拟后会显示在这里。</p></article>'}`;
    document.querySelector('#backSetup').addEventListener('click', () => { history.classList.add('hidden'); setup.classList.remove('hidden'); });
    history.querySelectorAll('[data-history-id]').forEach((button) => button.addEventListener('click', () => openRecord(button.dataset.historyId)));
  } catch (error) { alert(error.message || '加载失败，请重试。'); }
  finally { openHistory.disabled = false; }
}

async function openRecord(id) {
  const response = await fetch(`/api/interviews/${id}`);
  const data = await response.json();
  if (!response.ok) return alert(data.error || '打开记录失败');
  if (!data.report) return alert('这场面试尚未完成，暂时没有报告。');
  interviewId = id;
  history.classList.add('hidden');
  showReport(data.report);
}

function formatTime(value) {
  return value ? new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value)) : '时间未知';
}

submit.addEventListener('click', async () => {
  if (!answer.value.trim()) return;
  if (capture || browserRec) {
    micHint.textContent = '请先结束录音再提交。';
    return;
  }
  submit.disabled = true;
  try {
    const response = await fetch(`/api/interviews/${interviewId}/answers`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ turnId, answer: answer.value }) });
    const data = await response.json();
    if (!response.ok) return alert(data.error || '提交失败，请重试');
    document.querySelector('#transcript').insertAdjacentHTML('beforeend', `<p class="turn candidate"><b>你的回答</b>${escapeHtml(answer.value)}</p>`);
    if (data.completed) return showReport(data.report);
    showQuestion(data);
  } finally { submit.disabled = false; }
});

async function interviewAction(action) {
  const response = await fetch(`/api/interviews/${interviewId}/actions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ turnId, action }) });
  const data = await response.json();
  if (!response.ok) return alert(data.error || '操作失败');
  if (action === 'skip') document.querySelector('#transcript').insertAdjacentHTML('beforeend', '<p class="turn candidate skipped"><b>你的回答</b>已跳过</p>');
  if (data.completed) return showReport(data.report);
  showQuestion(data);
}

repeat.addEventListener('click', () => interviewAction('repeat'));
change.addEventListener('click', () => interviewAction('change'));
skip.addEventListener('click', () => interviewAction('skip'));

function showReport(data) {
  stopAudio();
  interview.classList.add('hidden'); report.classList.remove('hidden');
  const dimensions = data.dimensions.map(item => `<div class="metric"><strong>${item.score}</strong><span>${item.name}</span></div>`).join('');
  const radar = createRadar(data.dimensions);
  const details = data.questions.map((item, index) => {
    const scoreNote = item.firstAnswerScore === undefined ? '' : ` · 首答 ${item.firstAnswerScore}/4${item.followUpScore ? ` · 追问 ${item.followUpScore}/4` : ''}`;
    return `<article class="card feedback"><p class="label">第 ${index + 1} 题 · ${escapeHtml(item.category)} · 总评 ${item.score}/4${scoreNote}</p><h3>${escapeHtml(item.question)}</h3><p>${escapeHtml(item.feedback)}</p><p><b>建议复练：</b>${escapeHtml(item.practice)}</p></article>`;
  }).join('');
  report.innerHTML = `<div class="report-head"><p class="eyebrow">面试报告</p><h2>${data.total} / 100</h2><p>${escapeHtml(data.recommendation)}</p></div><section class="report-overview"><article class="card radar-card"><h3>能力雷达</h3>${radar}</article><article class="card score-guide"><h3>如何看分数</h3><p><b>总评</b>按本轮各维度权重加权得出；没抽到题的维度不参与分母，权重见能力雷达。</p><p><b>逐题总评</b>以首答为主；追问用于补充，不能替代首答表现。</p><p><b>建议</b>优先复练总评低于 3/4 的题目。</p></article></section><div class="metrics">${dimensions}</div>${details}<article class="card feedback-form"><p class="label">试跑反馈</p><h3>这场面试体验是否自然？</h3><label>追问自然度<select id="followUpNaturalness"><option value="">请选择</option><option value="1">1 · 很像题库</option><option value="2">2 · 不太自然</option><option value="3">3 · 一般</option><option value="4">4 · 比较自然</option><option value="5">5 · 很自然</option></select></label><label>报告评分合理性<select id="reportFairness"><option value="">请选择</option><option value="1">1 · 明显不合理</option><option value="2">2 · 偏差较大</option><option value="3">3 · 基本合理</option><option value="4">4 · 比较合理</option><option value="5">5 · 很合理</option></select></label><label>问题或建议（可选）<textarea id="feedbackComment" rows="4" placeholder="例如：第 3 题的追问没有结合我的回答；报告对项目真实性评分偏高。"></textarea></label><button id="saveFeedback" type="button">提交反馈</button><p id="feedbackMessage" class="hint" aria-live="polite"></p></article><button onclick="location.reload()">再进行一次模拟</button>`;
  document.querySelector('#saveFeedback').addEventListener('click', saveFeedback);
}

function createRadar(dimensions) {
  const values = dimensions.map((item) => Math.max(0, Math.min(100, Number(item.score) || 0)));
  const labels = dimensions.map((item) => escapeHtml(item.name));
  const cx = 150, cy = 142, radius = 86;
  const point = (index, ratio = 1) => {
    const angle = (-90 + index * 90) * Math.PI / 180;
    return `${(cx + Math.cos(angle) * radius * ratio).toFixed(1)},${(cy + Math.sin(angle) * radius * ratio).toFixed(1)}`;
  };
  const grid = [0.25, 0.5, 0.75, 1].map((ratio) => `<polygon points="${[0, 1, 2, 3].map((index) => point(index, ratio)).join(' ')}" />`).join('');
  const axes = [0, 1, 2, 3].map((index) => `<line x1="${cx}" y1="${cy}" x2="${point(index)}" />`).join('');
  const shape = values.map((value, index) => point(index, value / 100)).join(' ');
  const text = [
    `<text x="150" y="18" text-anchor="middle">${labels[0] || ''}</text>`,
    `<text x="286" y="147" text-anchor="end">${labels[1] || ''}</text>`,
    `<text x="150" y="278" text-anchor="middle">${labels[2] || ''}</text>`,
    `<text x="14" y="147">${labels[3] || ''}</text>`
  ].join('');
  return `<svg class="radar" viewBox="0 0 300 292" role="img" aria-label="四项能力雷达图"><g class="radar-grid">${grid}${axes}</g><polygon class="radar-value" points="${shape}" />${text}</svg>`;
}

async function saveFeedback() {
  const button = document.querySelector('#saveFeedback');
  const message = document.querySelector('#feedbackMessage');
  button.disabled = true;
  try {
    const response = await fetch(`/api/interviews/${interviewId}/feedback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ followUpNaturalness: document.querySelector('#followUpNaturalness').value, reportFairness: document.querySelector('#reportFairness').value, comment: document.querySelector('#feedbackComment').value })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '提交失败');
    message.textContent = '反馈已保存，感谢参与试跑。';
    button.remove();
  } catch (error) { message.textContent = error.message || '提交失败，请重试。'; button.disabled = false; }
}
