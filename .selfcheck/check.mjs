/**
 * 文档自检 · 对照本项目真实实现
 *
 * v0.3 起检查基准从「会战宿主 routes.py」改为本项目 server.mjs。
 * 01–08 是宿主方案阶段的立项稿（已标注历史），其接口描述不再参与路由比对；
 * 09 / 10 / 11 描述的是当前实现，必须与 server.mjs 一致。
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const DOCS = join(ROOT, "docs");
const files = readdirSync(DOCS).filter((f) => f.endsWith(".md")).sort();
const all = Object.fromEntries(files.map((f) => [f, readFileSync(join(DOCS, f), "utf8")]));

const problems = [];
const add = (file, msg) => problems.push(`[${file}] ${msg}`);

// 文档中必须原文引用错误写法或旧设计的文件，豁免部分检查
const HISTORY = new Set([
  "01-立项一页纸.md", "02-产品策划书-PRD.md", "03-系统架构.md",
  "04-技术方案.md", "05-开发文档.md", "06-技术栈清单.md",
  "07-自检报告.md", "08-开源方案评估与许可证.md"
]);
const CURRENT = new Set(["00-README.md", "09-云端部署记录.md", "10-简历与JD解析实现.md", "11-系统架构与双端设计.md"]);

// ---------- 1. 接口真实性：抽 server.mjs 的路由 ----------
const serverSrc = readFileSync(join(ROOT, "server.mjs"), "utf8");
const actual = new Set();
for (const m of serverSrc.matchAll(/path\s*===\s*"(\/api\/[^"]+)"/g)) actual.add(m[1]);
for (const m of serverSrc.matchAll(/\/\^([^$]+)\$\/\.test\(path\)/g)) {
  const p = m[1].replace(/\\\//g, "/");
  if (p.startsWith("/api/")) actual.add(p.replace(/\[\^\/\]\+/g, ":p"));
}
// 三个前缀本身就是命名空间，文档里单独出现时算合法
for (const ns of ["/api/admin", "/api/candidate", "/api/auth"]) actual.add(ns);
// 管理端可以用 /api/admin/xxx 访问同一批接口（server.mjs 内部去掉前缀）
for (const p of [...actual]) {
  if (p.startsWith("/api/") && !/^\/api\/(candidate|auth)\//.test(p) && p !== "/api/candidate" && p !== "/api/auth") {
    actual.add("/api/admin/" + p.slice(5));
  }
}
const normalize = (raw) =>
  raw.replace(/[`'"]/g, "").replace(/\?.*$/, "")
    .replace(/<[^>]+>|\{[^}]+\}/g, ":p")
    .replace(/:[A-Za-z]\w*/g, ":p")
    .replace(/\/$/, "");

const docPaths = new Map();
for (const f of files.filter((x) => CURRENT.has(x))) {
  for (const m of all[f].matchAll(/\/api\/[A-Za-z0-9_\-/:<>{}.$]+/g)) {
    const p = normalize(m[0]);
    if (!docPaths.has(p)) docPaths.set(p, new Set());
    docPaths.get(p).add(f);
  }
}
for (const [p, fs] of docPaths) {
  if (!actual.has(p)) add([...fs].join(","), `文档写了但服务端没有这条路由: ${p}`);
}
const referenced = new Set();
for (const [p, fs] of docPaths) if (actual.has(p)) for (const f of fs) referenced.add(f);
for (const f of CURRENT) if (f !== "00-README.md" && !referenced.has(f)) add(f, "整篇没有引用任何真实路由");
console.log("服务端路由:", actual.size, "条；文档引用:", docPaths.size, "条");

// ---------- 2. 表格结构 ----------
for (const f of files) {
  const lines = all[f].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*\|/.test(lines[i])) continue;
    const block = [];
    while (i < lines.length && /^\s*\|/.test(lines[i])) block.push(lines[i++]);
    if (block.length < 2) continue;
    const cells = (r) => (r.trim().match(/\|/g) || []).length;
    const head = cells(block[0]);
    if (!/^\s*\|[\s:|-]+\|\s*$/.test(block[1])) add(f, `表格缺少分隔行: ${block[0].slice(0, 40)}`);
    block.forEach((r, idx) => {
      if (cells(r) !== head) add(f, `表格列数不一致(第${idx + 1}行): ${r.slice(0, 50)}`);
    });
  }
}

// ---------- 3. 文档互链 ----------
for (const f of files) {
  for (const m of all[f].matchAll(/\]\(\.\/([^)#]+)(#[^)]*)?\)/g)) {
    if (!existsSync(resolve(DOCS, m[1]))) add(f, `链接目标不存在: ./${m[1]}`);
  }
}

// ---------- 4. mermaid ----------
const allowed = /^(sequenceDiagram|flowchart|graph|stateDiagram-v2|erDiagram|classDiagram|gantt|pie|journey|mindmap|timeline|quadrantChart|C4Context)\b/;
let mermaidCount = 0;
for (const f of files) {
  if ((all[f].match(/^```/gm) || []).length % 2) add(f, "代码块围栏数量为奇数");
  for (const m of all[f].matchAll(/```mermaid\r?\n([\s\S]*?)```/g)) {
    mermaidCount++;
    const first = m[1].trim().split(/\n/)[0].trim();
    if (!allowed.test(first)) add(f, `mermaid 首行不是合法图表类型: ${first}`);
    for (const [o, c, name] of [["[", "]", "方括号"], ["(", ")", "圆括号"]]) {
      const lo = (m[1].match(new RegExp(`\\${o}`, "g")) || []).length;
      const lc = (m[1].match(new RegExp(`\\${c}`, "g")) || []).length;
      if (lo !== lc) add(f, `mermaid ${name}不配对: ${lo} vs ${lc}`);
    }
  }
}
console.log("mermaid 图:", mermaidCount, "个");

// ---------- 5. 核心口径（以当前实现为准） ----------
const joined = Object.values(all).join("\n");
const roundSrc = readFileSync(join(ROOT, "kb.mjs"), "utf8");
const roundCounts = [...roundSrc.matchAll(/id:\s*"(r[123])"[\s\S]{0,400}?count:\s*(\d+)/g)].map((m) => `${m[1]}=${m[2]}`);
const checks = [
  ["三轮次", ["一面", "二面", "终面"].every((x) => joined.includes(x)) && roundCounts.length === 3,
    "文档未完整描述一面/二面/终面三轮"],
  ["轮次题量", /6/.test(joined) && /5/.test(joined) && /4/.test(joined), "缺少 6/5/4 的题量口径"],
  ["双端", /管理端/.test(joined) && /候选人端/.test(joined), "未区分管理端与候选人端"],
  ["知识库为资产", /kb_items/.test(joined), "未说明知识点落在 kb_items 表"],
  ["判卷三级", /rubric/.test(joined) && /规则/.test(joined), "未说明规则 + rubric + 复核的判卷链"],
  ["维度无题不给分", /未考察/.test(joined), "缺少「该维度没抽到题就不给分」的口径"],
  ["P95 2.0", !/1\.5\s*s|≤ 1\.5/.test(joined), "存在与 P95 ≤2.0 s 冲突的指标"],
  ["单场 ≤3 元", /≤ 3 元|3\.0 元/.test(joined), "缺少单场成本上限"]
];
for (const [name, pass, msg] of checks) if (!pass) add("跨文档", `${name}: ${msg}`);
console.log("轮次题量:", roundCounts.join(" / "));

// ---------- 6. 占位符 ----------
for (const f of files) {
  for (const bad of ["TODO", "TBD", "XXX", "待补充"]) {
    if (all[f].includes(bad)) add(f, `存在待补占位: ${bad}`);
  }
}

// ---------- 7. 索引与文件一一对应 ----------
const indexSrc = all["00-README.md"];
const indexed = new Set([...indexSrc.matchAll(/\]\(\.\/([^/)]+\.md)\)/g)].map((m) => m[1]));
const realDocs = new Set(files.filter((f) => f !== "00-README.md"));
for (const f of realDocs) if (!indexed.has(f)) add("00-README.md", `文档未列入索引: ${f}`);
for (const f of indexed) if (!realDocs.has(f)) add(f, `索引引用了不存在的文档: ${f}`);
console.log("文档数:", realDocs.size, "；索引条目:", indexed.size);

// ---------- 8. 配置键名一致 ----------
// 只检查描述当前实现的文档；01–08 是历史稿，其中出现的键名属当时设计
const legacyKeys = ["SPEECH_PROVIDER", "SPEECH_ASR_API_URL", "SPEECH_TTS_API_URL", "SPEECH_API_KEY"];
for (const f of files.filter((x) => CURRENT.has(x))) {
  for (const k of legacyKeys) if (new RegExp(`\\b${k}\\b`).test(all[f])) add(f, `残留旧配置键名: ${k}`);
}
const keys04 = new Set([...(all["04-技术方案.md"] || "").matchAll(/\bSPEECH_[A-Z0-9_]+\b/g)].map((m) => m[0]));
const keys05 = new Set([...(all["05-开发文档.md"] || "").matchAll(/\bSPEECH_[A-Z0-9_]+\b/g)].map((m) => m[0]));
for (const k of keys04) if (!keys05.has(k)) add("04-技术方案.md", `配置键未在 05 §3 登记: ${k}`);
console.log("语音配置键:", keys04.size, "个在 04 中提到，05 登记", keys05.size, "个");

// 当前实现类文档里的键名必须真的被代码读取
const envSrc = [serverSrc, readFileSync(join(ROOT, "speech.mjs"), "utf8"), readFileSync(join(ROOT, "env.mjs"), "utf8")].join("\n");
const currentText = [...CURRENT].map((f) => all[f] || "").join("\n");
for (const k of new Set([...currentText.matchAll(/\b(?:SPEECH|LLM|DEEPSEEK|ADMIN|HOST|PORT)_[A-Z0-9_]+\b/g)].map((m) => m[0]))) {
  if (!envSrc.includes(k)) add("跨文档", `文档写了配置键 ${k}，但代码没有读取它`);
}

// ---------- 9. 许可证声明 ----------
const licSrc = all["08-开源方案评估与许可证.md"] || "";
for (const kw of ["MIT", "CC BY-NC-SA", "无 LICENSE"]) {
  if (!licSrc.includes(kw)) add("08-开源方案评估与许可证.md", `缺少许可证判断: ${kw}`);
}

// ---------- 10. 版本号一致 ----------
const versions = new Map();
for (const f of files) {
  const m = all[f].match(/版本：v(\d+\.\d+)|\*\*文档版本\*\*：v(\d+\.\d+)|文档集 v(\d+\.\d+)/);
  if (m) versions.set(f, m[1] || m[2] || m[3]);
}
const uniq = new Set(versions.values());
if (uniq.size > 1) add("00-README.md", `文档版本号不一致: ${[...versions].map(([f, v]) => `${f}=v${v}`).join(", ")}`);
const declared = indexSrc.match(/\*\*文档版本\*\*：v(\d+\.\d+)/)?.[1];
for (const [f, v] of versions) if (declared && v !== declared) add(f, `版本 v${v} 与索引声明的 v${declared} 不一致`);
console.log("版本号:", [...uniq].join("/"), "覆盖", versions.size, "份文档");

// ---------- 11. 部署产物与文档一致 ----------
for (const p of ["deploy/ai-interview.service", "deploy/nginx-ai-interview.conf", "deploy/setup.sh"]) {
  if (!existsSync(join(ROOT, p))) add("09-云端部署记录.md", `部署产物缺失: ${p}`);
}
const setupSrc = existsSync(join(ROOT, "deploy/setup.sh")) ? readFileSync(join(ROOT, "deploy/setup.sh"), "utf8") : "";
for (const m of setupSrc.matchAll(/https?:\/\/[^\s"]*?(\/api\/[A-Za-z0-9_\-/]+)/g)) {
  if (!actual.has(m[1])) add("deploy/setup.sh", `自检命令打了不存在的接口: ${m[1]}`);
}
const nginxSrc = existsSync(join(ROOT, "deploy/nginx-ai-interview.conf")) ? readFileSync(join(ROOT, "deploy/nginx-ai-interview.conf"), "utf8") : "";
if (/auth_basic\s+"/.test(nginxSrc)) add("deploy/nginx-ai-interview.conf", "候选人端要走小程序接口，Nginx 层不能再挂 basic auth（应用层已有登录）");

console.log("\n问题数:", problems.length);
problems.forEach((p) => console.log(" -", p));
process.exitCode = problems.length ? 1 : 0;
