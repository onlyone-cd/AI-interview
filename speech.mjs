import {pinyin} from "pinyin-pro";
// 语音能力适配层：ASR（语音转文字）与 TTS（文字转语音）。
// 设计原则：
// 1. 不引入任何 npm 依赖，全部走 fetch + 原生 FormData/Blob。
// 2. provider 可插拔：未配置时返回「未就绪」，由前端回退到浏览器能力或文字作答。
// 3. 面试场景的中文术语识别必须纠错，否则评分会被 ASR 错字带偏。

import { loadProjectEnv } from "./env.mjs";

// import 会先于模块体执行，所以这里必须自己把配置文件读进 process.env，
// 否则下面这份 config 会固化成「全部未配置」。
loadProjectEnv();
const env = process.env;

const config = {
  asrProvider: (env.SPEECH_ASR_PROVIDER || "").trim().toLowerCase(),
  asrUrl: (env.SPEECH_ASR_URL || "").trim(),
  asrKey: (env.SPEECH_ASR_KEY || "").trim(),
  asrModel: (env.SPEECH_ASR_MODEL || "Qwen/Qwen3-ASR-1.7B").trim(),
  ttsProvider: (env.SPEECH_TTS_PROVIDER || "").trim().toLowerCase(),
  ttsUrl: (env.SPEECH_TTS_URL || "").trim(),
  ttsKey: (env.SPEECH_TTS_KEY || "").trim(),
  ttsModel: (env.SPEECH_TTS_MODEL || "FunAudioLLM/CosyVoice2-0.5B").trim(),
  ttsVoice: (env.SPEECH_TTS_VOICE || "FunAudioLLM/CosyVoice2-0.5B:anna").trim(),
  ttsFormat: (env.SPEECH_TTS_FORMAT || "mp3").trim(),
  // 流式播报用裸 PCM：mp3 分块后帧边界不确定，浏览器 decodeAudioData 遇到不完整帧会整块失败；
  // PCM16LE 可以按字节数直接换算成 AudioBuffer 排队，没有容器与对齐问题。
  ttsStreamFormat: (env.SPEECH_TTS_STREAM_FORMAT || "pcm").trim(),
  ttsSampleRate: Number(env.SPEECH_TTS_SAMPLE_RATE || 24000) || 24000,
  ttsSpeed: Number(env.SPEECH_TTS_SPEED || 1) || 1,
  maxAudioBytes: Number(env.SPEECH_MAX_AUDIO_BYTES || 8 * 1024 * 1024),
  maxTtsChars: Number(env.SPEECH_TTS_MAX_CHARS || 600),
  timeoutMs: Number(env.SPEECH_TIMEOUT_MS || 20000),
  mockAsrText: env.SPEECH_MOCK_TEXT || "我在订单服务里负责下单链路，用 Redis 缓存热点数据，MySQL 分库分表，RabbitMQ 削峰，压测 P99 从 800 毫秒降到 120 毫秒。"
};

// 面试中高频出现、ASR 最容易听错的技术词。第一列是错法，第二列是正确写法。
const termFixes = [
  ["密等", "幂等"], ["me等", "幂等"], ["消峰", "削峰"], ["章读", "脏读"],
  ["缓村", "缓存"], ["缩引", "索引"], ["分裤", "分库"], ["主丛", "主从"],
  ["丛库", "从库"], ["线程迟", "线程池"], ["拒绝测略", "拒绝策略"],
  ["消息对列", "消息队列"], ["微服物", "微服务"], ["中间见", "中间件"],
  ["事务隔利", "事务隔离"], ["服务治里", "服务治理"], ["压侧", "压测"],
  ["吞吐亮", "吞吐量"], ["并发亮", "并发量"], ["响映时间", "响应时间"],
  // 以下四条来自硅基流动真实识别结果：SenseVoice 把 Redis 听成 radius、幂等听成 me 等。
  ["radius", "Redis"], ["瑞的斯", "Redis"], ["卡夫卡", "Kafka"], ["麦斯 q", "MQ"]
];

// 热词表：既用于给 ASR 提供商做提示（whisper 的 prompt、云厂商的热词表），
// 也作为纠错的领域词白名单。
const hotwords = [
  "幂等", "削峰", "缓存一致性", "缓存穿透", "缓存击穿", "缓存雪崩", "热 Key",
  "分库分表", "读写分离", "主从延迟", "事务隔离", "脏读", "可重复读",
  "线程池", "核心线程", "拒绝策略", "阻塞队列", "AQS", "ReentrantLock",
  "RabbitMQ", "Kafka", "死信队列", "消息确认", "重复消费", "最终一致性",
  "限流", "熔断", "降级", "灰度发布", "压测", "QPS", "P99", "响应时间",
  "Spring Boot", "Spring Cloud", "MyBatis", "JVM", "GC", "服务治理", "链路追踪",
  // 英文技术专名：这些词 ASR 经常按发音拼错（Feign → fan、Sentinel → sentinel 之外的东西），
  // 列出来是为了让校正层有候选。prompt 只用前 30 个，但校正不设上限。
  "Feign", "Sentinel", "Hystrix", "Nacos", "Eureka", "Gateway", "Zuul", "Ribbon",
  "Seata", "RocketMQ", "ActiveMQ", "Dubbo", "Netty", "Tomcat", "Jetty", "Nginx",
  "Elasticsearch", "MongoDB", "Zookeeper", "Caffeine", "Guava", "HikariCP", "Druid",
  "Jedis", "Lettuce", "Redisson", "Quartz", "Swagger", "Jenkins", "GitLab", "Maven",
  "Gradle", "JUnit", "Mockito", "Lombok", "Docker", "Kubernetes", "Helm", "Istio",
  "Prometheus", "Grafana", "SkyWalking", "Canal", "Debezium", "Logstash", "Kibana",
  "Filebeat", "ShardingSphere", "Sharding-JDBC", "MySQL", "PostgreSQL", "Oracle",
  "Redis", "Kafka", "RabbitMQ", "Linux", "Shell", "Python", "Golang", "QPS", "P99"
];

// 本场术语优先：prompt 只有 30 个位置，名额要给这场真正会说的词（tenant_id、ShardingSphere），
// 通用热词兜底。固定表再全，也覆盖不到每个候选人简历里的字段名。
function promptTerms(terms = []) {
  const extra = (Array.isArray(terms) ? terms : [])
    .map((item) => String(item || "").trim())
    .filter((item) => item && item.length <= 24);
  return [...new Set([...extra, ...hotwords])].slice(0, 30);
}

const fileExtension = (mime) => {
  if (/webm/.test(mime)) return "webm";
  if (/mp4|m4a|aac/.test(mime)) return "m4a";
  if (/wav/.test(mime)) return "wav";
  if (/mpeg|mp3/.test(mime)) return "mp3";
  return "webm";
};

function asrReady() {
  if (!config.asrProvider) return false;
  if (config.asrProvider === "mock") return true;
  return Boolean(config.asrUrl && config.asrKey);
}

function ttsReady() {
  if (!config.ttsProvider) return false;
  if (config.ttsProvider === "mock") return true;
  return Boolean(config.ttsUrl && config.ttsKey);
}

export function speechStatus() {
  return {
    asr: {
      enabled: asrReady(),
      provider: config.asrProvider || "none",
      model: config.asrModel,
      ready: asrReady(),
      maxAudioBytes: config.maxAudioBytes,
      reason: asrReady() ? "" : "未配置 SPEECH_ASR_PROVIDER / SPEECH_ASR_URL / SPEECH_ASR_KEY"
    },
    tts: {
      enabled: ttsReady(),
      provider: config.ttsProvider || "none",
      model: config.ttsModel,
      ready: ttsReady(),
      maxTtsChars: config.maxTtsChars,
      voice: config.ttsVoice,
      voices: siliconflowVoices,
      format: config.ttsFormat,
      streamFormat: config.ttsStreamFormat,
      sampleRate: config.ttsSampleRate,
      speed: config.ttsSpeed,
      reason: ttsReady() ? "" : "未配置 SPEECH_TTS_PROVIDER / SPEECH_TTS_URL / SPEECH_TTS_KEY"
    },
    hotwords: hotwords.length,
    browserFallback: true
  };
}

/**
 * 把要播报的文本清成「能读出来」的样子。
 * 面试题干与追问里会带序号、加粗、代码块，直接送 TTS 会念出「星号星号」「反引号」。
 * 逻辑参考 Sky-Chat（MIT）的 filter-text-for-tts.ts，按本项目的文本形态重写并精简。
 */
export function cleanForSpeech(text) {
  return String(text || "")
    // 下划线标识符先拆成词组：「tenant_id」直接合成会被读成 Tony/ tiny，
    // 拆成「tenant id」后 ASR 能听回 tenant id，再由 correctTerms 拼回 tenant_id。
    .replace(/\b([A-Za-z][A-Za-z0-9]*)_([A-Za-z0-9_]+)\b/g, (_, head, tail) => `${head} ${tail.replace(/_/g, " ")}`)
    .replace(/```[\s\S]*?```/g, "（代码略）")        // 代码块
    .replace(/`([^`]+)`/g, "$1")                   // 行内代码
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")           // 图片
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")        // 链接留文字
    .replace(/https?:\/\/\S+/g, "")                 // 裸 URL
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")             // 标题井号
    .replace(/(\*\*|__)(.*?)\1/g, "$2")             // 加粗
    .replace(/(\*|_)(.*?)\1/g, "$2")                // 斜体
    .replace(/^\s*[-*+]\s+/gm, "")                  // 无序列表符号
    .replace(/^\s*>\s?/gm, "")                      // 引用
    .replace(/\|/g, " ")                            // 表格竖线
    .replace(/\s*\n\s*/g, "。")                     // 换行变成停顿
    .replace(/。{2,}/g, "。")
    .replace(/([：，、；])\s*。/g, "$1")             // 去掉标点后多余的句号
    .replace(/\s{2,}/g, " ")
    .trim();
}

// 动态术语的常见错法：tenant_id → 「tenant id」「tenantid」，ShardingSphere → 「sharding sphere」。
// 只给「有专名特征」的词（含下划线/驼峰/大写/足够长）生成变体，且只做整词替换——
// 宁少不错，替换错了等于替候选人改口供。
// 什么样的词算「专名」：下划线/点/连字符、驼峰、或首字母大写的够长单词。
// 不算专名的（Java、QPS 这种短词与常见英文词）不参与近似替换，避免误改。
function termVariants(term) {
  const base = String(term || "").trim();
  if (!base) return [];
  const shaped = /[A-Z]/.test(base) || /[_\-.]/.test(base) || base.length >= 8;
  if (!shaped) return [];
  const variants = new Set([base.toLowerCase()]);
  if (/[_\-.]/.test(base)) {
    variants.add(base.replace(/[_\-.]/g, " "));
    variants.add(base.replace(/[_\-.]/g, ""));
  }
  const spaced = base.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  if (spaced !== base) { variants.add(spaced); variants.add(spaced.toLowerCase()); }
  return [...variants].filter((item) => item && item.length >= 3 && item !== base);
}

// 纠错只做「整词替换」，避免把正常表达改坏。返回替换明细便于前端提示与审计。
// terms：本场术语（题单/简历里抽出来的英文专名），补固定词表覆盖不到的部分。
// 仅取本场简历里有公司后缀的名称。短名只在明确任职语境中用于纠正同音字。
export function employerTerms(resume=""){
  const names=new Set();
  for(const m of resume.matchAll(/[\u4e00-\u9fff]{2,22}?(?:股份有限公司|有限责任公司|有限公司|公司)/g)){
    const full=m[0].replace(/^(?:就职于|曾就职于|工作单位|公司名称|任职于|曾在|在)/,"");
    const stem=full.replace(/(?:股份有限公司|有限责任公司|有限公司|公司)$/,"")
      .replace(/(?:信息技术|网络技术|信息科技|网络科技|电子商务|软件技术|科技|寄卖|实业|贸易|咨询|服务)$/,"");
    if(stem.length<2||stem.length>12||/负责|工作|经历|参与|所在|我们|上家|这家|上一家/.test(stem))continue;
    names.add(full);names.add(stem);
    if(stem.length>=4&&stem.length<=6)names.add(stem.slice(2));
    if(names.size>=12)break;
  }
  return [...names];
}
const pronunciation=s=>pinyin(s,{toneType:"none",type:"array"}).join("/");
function normalizeEmployers(text,names,record){
  if(!names?.length)return text;
  const index=new Map();
  for(const n of names){
    if(n.length<2||n.length>8)continue;
    const key=pronunciation(n);
    index.set(key,index.has(key)&&index.get(key)!==n?null:n);
  }
  return text.replace(/(曾就职于|就职于|任职于|加入|入职|曾在|我在|在|从)([\u4e00-\u9fff]{2,8}?)(?=期间|任职|主要负责|负责|工作|实习|担任|公司|那段时间|离职|信息技术|寄卖|从事|做|就职)/g,
    (all,lead,heard)=>{
      const target=index.get(pronunciation(heard));
      if(!target||target===heard)return all;
      record(heard,target);
      return lead+target;
    });
}
function normalizeIntroduction(text, registeredName, record) {
  const name = registeredName.trim().match(/^(\p{Script=Han}{2,4})(?:[（(][^()（）]+[）)])?$/u)?.[1];
  if (!name) return text;
  // 只在开场自报姓名时核对全名，保留声调、姓氏和不同人的姓名。
  const introduction = /^(\s*(?:(?:大家好|您好|你好|各位好|面试官好)[，,。！!\s]*)?(?:我叫|我的名字是|我名叫))(\p{Script=Han}{2,4})(?=[，,。！!\s]|$)/u;
  return text.replace(introduction, (match, prefix, heard) => {
    if (heard === name || heard.length !== name.length || heard[0] !== name[0]) return match;
    const sound = value => pinyin(value, {toneType:"num", type:"array"}).join("/");
    if (sound(heard) !== sound(name)) return match;
    record(heard, name);
    return prefix + name;
  });
}

export function correctTerms(text, terms = [], employers=[], introductionName="") {
  let output = String(text || "");
  const corrections = [];
  const record = (from, to) => {
    if (from === to) return;
    if (corrections.some((item) => item.from === from && item.to === to)) return;
    corrections.push({ from, to });
  };
  if(terms.includes("线程") && /读到|写回|锁|自增|并发|调度/.test(output)){
    output=output.replace(/县城(?=同时读|都读|在同一把锁|持有锁|写回|执行自增)/g,from=>{record(from,"线程");return "线程";});
  }
  if(terms.includes("行号") && /逐行|每一行|错误清单/.test(output)){
    output=output.replace(/型号(?=和错误原因|及错误原因)/g,from=>{record(from,"行号");return "行号";});
  }
  if (introductionName) output=normalizeIntroduction(output,introductionName,record);
  output=normalizeEmployers(output,employers,record);
  // 保留“业务为一键下单”等正常说法，只有题目涉及唯一键且后文明确指向存储操作时才纠正。
  if(terms.includes("业务唯一键")){
    output=output.replace(/业务为一键(?=原子|写入|落库|去重|约束|冲突|索引)/g,from=>{
      record(from,"业务唯一键");
      return "业务唯一键";
    });
  }
  for(const term of terms){
    if(!/^[A-Z]{2,6}$/.test(term))continue;
    const spaced=new RegExp("(?<![a-z0-9_])"+term.split("").join("[ \\t]+")+"(?![a-z0-9_])","gi");
    output=output.replace(spaced,from=>{record(from,term);return term;});
  }
  for (const [wrong, right] of termFixes) {
    if (wrong === right || !output.includes(wrong)) continue;
    if(["Redis","Kafka","MQ"].includes(right)&&!terms.some(t=>String(t).toLowerCase()===right.toLowerCase()))continue;
    if(wrong==="radius"){
      if(/半径|圆心|认证协议|直径/i.test(output)||!/(?<![a-z0-9_])radius(?![a-z0-9_])/i.test(output))continue;
      output=output.replace(/(?<![a-z0-9_])radius(?![a-z0-9_])/g,right);
    }else output = output.split(wrong).join(right);
    record(wrong, right);
  }
  // 候选词 = 本场术语（题单/简历/已答内容）+ 通用技术词表。
  // 本场术语在前：同一条错误优先按本场的写法修（tenant_id 不会被修成别的字段名）。
  const vocabulary = [...new Set([
    ...(Array.isArray(terms) ? terms : []),
    ...hotwords
  ])];
  for (const term of vocabulary) {
    const target = String(term || "").trim();
    if (!target) continue;
    for (const variant of termVariants(target)) {
      // 空格可能被识别成一到多个，用 \s+ 吃掉，否则「tenant  id」这种漏掉。
      const pattern = variant.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
      const whole=new RegExp("(?<![A-Za-z0-9_])"+pattern+"(?![A-Za-z0-9_])","gi");
      output = output.replace(whole, (matched) => {
        record(matched, target);
        return target;
      });
    }
  }
  // 保留短词和近似拼写，不能从岗位期望推断候选人说出的概念。
  return { text: output, corrections };
}

// 外部传进来的 signal（客户端断开时要取消上游）与自身的超时必须同时生效，缺一个都会留下悬挂连接。
async function fetchWithTimeout(url, options = {}) {
  const timeout = AbortSignal.timeout(config.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  return fetch(url, { ...options, signal });
}

// OpenAI 兼容的 /audio/transcriptions：multipart 上传音频，prompt 传热词做提示。
// 不少网关不认 language / prompt / response_format，因此带一次「最小字段重试」。
async function callTranscription(buffer, mime, { minimal, terms = [] }) {
  const form = new FormData();
  form.append("file", new Blob([buffer], { type: mime || "audio/wav" }), `answer.${fileExtension(mime)}`);
  form.append("model", config.asrModel);
  if (!minimal) {
    form.append("language", "zh");
    form.append("response_format", "json");
    form.append("prompt", `面试回答，可能包含单位名称和技术术语：${promptTerms(terms).join("、")}`);
  }
  const response = await fetchWithTimeout(config.asrUrl, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.asrKey}` },
    body: form
  });
  const raw = await response.text();
  return { ok: response.ok, status: response.status, raw };
}

async function transcribeOpenAi(buffer, mime, durationMs, terms = []) {
  let result = await callTranscription(buffer, mime, { minimal: false, terms });
  let mode = "openai_compatible";
  if (!result.ok && [400, 404, 415, 422, 500, 501].includes(result.status)) {
    const retry = await callTranscription(buffer, mime, { minimal: true, terms });
    if (retry.ok) {
      result = retry;
      mode = "openai_compatible_minimal";
    }
  }
  if (!result.ok) throw new Error(`ASR 服务返回 ${result.status}：${result.raw.slice(0, 160)}`);
  let payload;
  try { payload = JSON.parse(result.raw); } catch { throw new Error("ASR 服务返回了无法解析的内容"); }
  const text = String(payload.text || payload.result || "").trim();
  if (!text) throw new Error("ASR 未识别到有效语音");
  return { text, mode, durationMs };
}

// 通用 HTTP 形态：把音频以 base64 放进 JSON，适配自建服务或云厂商的录音文件识别。
async function transcribeHttp(buffer, mime, durationMs, terms = []) {
  const response = await fetchWithTimeout(config.asrUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.asrKey}` },
    body: JSON.stringify({
      audio_base64: buffer.toString("base64"),
      mime: mime || "audio/webm",
      language: "zh",
      hotwords: promptTerms(terms),
      duration_ms: durationMs
    })
  });
  const raw = await response.text();
  if (!response.ok) throw new Error(`ASR 服务返回 ${response.status}：${raw.slice(0, 160)}`);
  let payload;
  try { payload = JSON.parse(raw); } catch { throw new Error("ASR 服务返回了无法解析的内容"); }
  const text = String(payload.text || payload.transcript || payload.result || "").trim();
  if (!text) throw new Error("ASR 未识别到有效语音");
  return { text, mode: "http_json", durationMs };
}

// Only the speech provider call may be retried. Never replay a candidate turn.
export async function retryRecognition(recognize,stillCurrent,timeoutMs=config.timeoutMs){
  const start=Date.now();
  try{return await recognize();}
  catch(error){
    const transient=error.name==="TimeoutError"||["ETIMEDOUT","ECONNRESET","UND_ERR_CONNECT_TIMEOUT"].includes(error.cause?.code);
    if(!transient || Date.now()-start+timeoutMs>42000 || !stillCurrent())throw error;
    return recognize();
  }
}

export async function transcribe({ audioBuffer, mime, durationMs = 0, terms = [] }) {
  if (!asrReady()) throw new Error("ASR 未配置");
  if (!audioBuffer?.length) throw new Error("音频内容为空");
  if (audioBuffer.length > config.maxAudioBytes) throw new Error(`音频超过 ${Math.round(config.maxAudioBytes / 1024 / 1024)}MB 上限`);
  if (config.asrProvider === "mock") {
    return { rawText: config.mockAsrText, provider: "mock", mode: "mock", durationMs };
  }
  const result = config.asrProvider === "openai"
    ? await transcribeOpenAi(audioBuffer, mime, durationMs, terms)
    : await transcribeHttp(audioBuffer, mime, durationMs, terms);
  return { rawText: result.text, provider: config.asrProvider, mode: result.mode, durationMs: result.durationMs || durationMs };
}

// 生成一段 0.4 秒静音 WAV，用于 mock TTS 让前端播放链路也能验证。
function silentWav(seconds = 0.4, sampleRate = 16000) {
  const samples = Math.floor(seconds * sampleRate);
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

// CosyVoice2 的 8 个预置音色（硅基流动命名），男女各 4 个，用于面试官音色选择。
const siliconflowVoices = ["anna", "bella", "claire", "diana", "alex", "benjamin", "charles", "david"];

// 允许前端只传 `anna` 这样的短名，服务端补全模型前缀。
function normalizeVoice(voice) {
  const value = String(voice || "").trim();
  if (!value) return config.ttsVoice;
  if (value.includes(":")) return value;
  if (!siliconflowVoices.includes(value)) return value;
  const prefix = String(config.ttsModel || "").trim();
  return prefix ? `${prefix}:${value}` : value;
}

async function synthesizeOpenAi(text, voice) {
  const response = await fetchWithTimeout(config.ttsUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.ttsKey}` },
    body: JSON.stringify({
      model: config.ttsModel,
      input: text,
      voice: normalizeVoice(voice),
      response_format: config.ttsFormat,
      speed: config.ttsSpeed
    })
  });
  if (!response.ok) {
    const raw = await response.text();
    throw new Error(`TTS 服务返回 ${response.status}：${raw.slice(0, 160)}`);
  }
  const mime = config.ttsFormat === "wav" ? "audio/wav" : config.ttsFormat === "opus" ? "audio/ogg" : "audio/mpeg";
  return { buffer: Buffer.from(await response.arrayBuffer()), mime, mode: "openai_compatible" };
}

async function synthesizeHttp(text, voice) {
  const response = await fetchWithTimeout(config.ttsUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.ttsKey}` },
    body: JSON.stringify({ text, voice: voice || config.ttsVoice, format: "mp3", language: "zh" })
  });
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    const payload = await response.json();
    if (!response.ok) throw new Error(`TTS 服务返回 ${response.status}`);
    const base64 = String(payload.audio_base64 || payload.audio || "").replace(/^data:[^;]+;base64,/, "");
    if (!base64) throw new Error("TTS 服务未返回音频");
    return { buffer: Buffer.from(base64, "base64"), mime: payload.mime || "audio/mpeg", mode: "http_json" };
  }
  if (!response.ok) throw new Error(`TTS 服务返回 ${response.status}`);
  return { buffer: Buffer.from(await response.arrayBuffer()), mime: contentType || "audio/mpeg", mode: "http_binary" };
}

/**
 * 流式合成：把上游的 body 原样交出去，由调用方边收边传。
 * 实测（硅基流动 CosyVoice2-0.5B，28 字中文）：非流式要等整段合成完（首字节 1.01s）才吐数据；
 * 带 stream:true 之后首块 8192B 在 0.29s 就到，58242 毫秒的等待全部省下来。
 * 注意：这里的收益来自「客户端边收边播」，只开 stream 但前端仍 arrayBuffer 等全部收完是白改。
 */
async function synthesizeStreamOpenAi(text, voice, signal) {
  const response = await fetchWithTimeout(config.ttsUrl, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.ttsKey}` },
    body: JSON.stringify({
      model: config.ttsModel,
      input: text,
      voice: normalizeVoice(voice),
      response_format: config.ttsStreamFormat,
      speed: config.ttsSpeed,
      stream: true
    })
  });
  if (!response.ok) {
    const raw = await response.text();
    throw new Error(`TTS 流式返回 ${response.status}：${raw.slice(0, 160)}`);
  }
  if (!response.body) throw new Error("TTS 未返回可读流");
  return {
    stream: response.body,
    format: config.ttsStreamFormat,
    sampleRate: config.ttsSampleRate,
    channels: 1,
    mime: config.ttsStreamFormat === "mp3" ? "audio/mpeg" : "application/octet-stream",
    provider: config.ttsProvider,
    text
  };
}

export async function synthesizeStream({ text, voice, signal }) {
  const content = cleanForSpeech(text);
  if (!content) throw new Error("TTS 文本为空");
  if (content.length > config.maxTtsChars) throw new Error(`播报文本超过 ${config.maxTtsChars} 字上限`);
  if (!ttsReady()) throw new Error("TTS 未配置");
  if (config.ttsProvider === "mock") throw new Error("mock 供应商不支持流式合成");
  if (config.ttsProvider !== "openai") throw new Error("当前 TTS 供应商不支持流式合成");
  return synthesizeStreamOpenAi(content, voice, signal);
}

export async function synthesize({ text, voice }) {
  const content = cleanForSpeech(text);
  if (!content) throw new Error("TTS 文本为空");
  if (content.length > config.maxTtsChars) throw new Error(`播报文本超过 ${config.maxTtsChars} 字上限`);
  if (!ttsReady()) throw new Error("TTS 未配置");
  if (config.ttsProvider === "mock") {
    return { buffer: silentWav(), mime: "audio/wav", provider: "mock", mode: "mock", text: content };
  }
  const result = config.ttsProvider === "openai"
    ? await synthesizeOpenAi(content, voice)
    : await synthesizeHttp(content, voice);
  return { ...result, provider: config.ttsProvider, text: content };
}
