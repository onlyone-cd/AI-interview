// 身份与权限。
//
// 三条边界：
//   1. 管理端（HR / 面试官）必须登录，凭 HttpOnly Cookie 里的会话令牌；
//   2. 候选人永不登录，只凭 room token 进自己那一场；
//   3. 候选人 token 由服务端 HMAC 签发，带过期时间，不能靠改 URL 越权看别人的。
//
// 不引第三方库：密码用 scrypt，会话用 HMAC-SHA256 签名的自包含令牌（结构与 JWT 类似）。
import { randomBytes, scryptSync, timingSafeEqual, createHmac } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";

// 角色与权限：照会战那套收窄到本产品需要的三条。
export const ROLES = ["admin", "interviewer"];
export const PERMISSIONS = {
  admin: new Set([
    "jobs:manage", "kb:manage", "candidates:manage", "candidates:view", "assignments:manage",
    "reports:view", "reports:view_all", "exports:run", "users:manage", "audit:view", "settings:manage"
  ]),
  interviewer: new Set(["reports:view", "feedback:write", "candidates:view"])
};
export const rolePermissions = (role) => [...(PERMISSIONS[role] || new Set())];
export const hasPermission = (user, permission) => Boolean(user && PERMISSIONS[user.role]?.has(permission));

const dataDirectory = join(process.cwd(), "data");
const secretFile = join(dataDirectory, "session.secret");

/**
 * 会话签名密钥。首次启动时生成并落盘（0600），
 * 否则每次重启都会让所有登录态失效，运维会以为「总是莫名退出」。
 */
function loadSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  try {
    if (!existsSync(dataDirectory)) mkdirSync(dataDirectory, { recursive: true });
    if (existsSync(secretFile)) return readFileSync(secretFile, "utf8").trim();
    const secret = randomBytes(48).toString("hex");
    writeFileSync(secretFile, secret, { mode: 0o600 });
    return secret;
  } catch {
    // 极端情况下（只读文件系统）退化为进程内密钥，功能可用、重启失效。
    return randomBytes(48).toString("hex");
  }
}
const SECRET = loadSecret();

export function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(String(password), salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, stored) {
  const [scheme, salt, expected] = String(stored || "").split("$");
  if (scheme !== "scrypt" || !salt || !expected) return false;
  const derived = scryptSync(String(password), salt, 64);
  const target = Buffer.from(expected, "hex");
  // 长度不等时 timingSafeEqual 会抛错，先比长度。
  if (target.length !== derived.length) return false;
  return timingSafeEqual(derived, target);
}

const b64url = (value) => Buffer.from(value).toString("base64url");
const sign = (payload) => createHmac("sha256", SECRET).update(payload).digest("base64url");

export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const CANDIDATE_TTL_MS = 4 * 60 * 60 * 1000;

/**
 * 会话分两种作用域，互不通用：
 *   scope=admin     管理端（HR / 面试官），浏览器 Cookie
 *   scope=candidate 候选人（小程序），Bearer 头
 * 候选人令牌进不了管理端接口，管理端令牌也调不了候选人接口。
 */
export function issueSession(user, ttlMs = SESSION_TTL_MS, scope = "admin") {
  const payload = b64url(JSON.stringify({ uid: user.id, role: user.role, name: user.name, scope, exp: Date.now() + ttlMs }));
  return `${payload}.${sign(payload)}`;
}

export function verifySession(token) {
  const [payload, signature] = String(token || "").split(".");
  if (!payload || !signature) return null;
  const expected = sign(payload);
  if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!data?.uid || !data?.exp || data.exp < Date.now()) return null;
    return { id: data.uid, role: data.role, name: data.name, scope: data.scope || "admin" };
  } catch {
    return null;
  }
}

export function parseCookies(header) {
  const jar = {};
  for (const part of String(header || "").split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    jar[key] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return jar;
}

export const SESSION_COOKIE = "ai_session";
export function sessionCookie(token, ttlMs = SESSION_TTL_MS) {
  const maxAge = Math.floor(ttlMs / 1000);
  // HttpOnly 防脚本读取；SameSite=Lax 兼容直接打开链接；公网已由 Nginx 终止 TLS。
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}
export const clearSessionCookie = () => `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;

/**
 * 候选人房间令牌：不存明文，库里只存它的 sha256，
 * 这样即使数据库被拿走也无法伪造别人的房间链接。
 */
export function issueRoomToken() {
  return randomBytes(24).toString("base64url");
}
export function fingerprintToken(token) {
  return createHmac("sha256", SECRET).update(String(token || "")).digest("hex");
}
