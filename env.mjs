// 极简 env 文件加载器（不引入第三方依赖）。
// 规则：先读到的生效，已存在的 process.env 不被覆盖，
// 因此「系统环境变量」优先级最高，其次是在 .env 里写的覆盖项。
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function loadEnvFiles(paths) {
  const loaded = [];
  for (const path of paths) {
    let raw;
    try { raw = readFileSync(path, "utf8"); }
    catch { continue; }
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const index = trimmed.indexOf("=");
      if (index < 1) continue;
      const key = trimmed.slice(0, index).trim();
      let value = trimmed.slice(index + 1).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
    loaded.push(path);
  }
  return loaded;
}

// 幂等：任何模块都可以在顶层调用，只有第一次真正读盘。
// 注意 ESM 的 import 会先于模块体执行，所以 speech.mjs 这类在顶层读 env 的模块
// 必须自己调用本函数，否则会读到还没加载的空值。
let projectEnvLoaded = false;
export function loadProjectEnv() {
  if (projectEnvLoaded) return;
  projectEnvLoaded = true;
  const root = process.cwd();
  loadEnvFiles([
    join(root, "config", "llm.env"),
    join(root, "config", "speech.env"),
    join(root, ".env")
  ]);
}
