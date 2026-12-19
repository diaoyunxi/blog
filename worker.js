/*
 * worker.js — Cloudflare Workers 入口（Static Assets + GitHub 登录态 + 互动写入）
 * 何时会执行到这里（其余请求由资产层直出，0 调用、0 费用）：
 *   1. wrangler.toml 的 [assets].run_worker_first 列出的动态路径
 *      （/auth、/oauth、/logout、/api/*）
 *   2. 未命中任何静态资产、且未被 _redirects / not_found_handling 接住的请求
 *
 * 动态接口分两组：
 *   - GitHub 登录态：/auth /oauth /api/me /logout（需求②）
 *   - 互动与投稿：/api/love /api/comment /api/new-post（需求④⑤⑥，
 *     共用「临时登录态 key → GitHub API → fork → 写互动 json → 同步 PR」链路）
 */

// 安全头（与 _headers 的 /* 规则一致；动态响应补一份，静态资产由资产层注入）
const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data: https:; " +
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net; " +
    "font-src 'self' https://fonts.gstatic.com https://cdn.jsdelivr.net; " +
    "script-src 'self' https://cdn.jsdelivr.net; " +
    "connect-src 'self' https://api.github.com https://edge.microsoft.com; frame-ancestors 'none'",
};

const UA = "diaoyunxi-blog";
const API_ROOT = "https://api.github.com";

/* ============================================================
   GitHub 登录态（需求②）
   链路：/auth → GitHub 授权页 → /oauth 回调 → 写临时 cookie → 回首页
   口径：不用 JWT、不存 KV；临时登录态 key（OAuth token）+ email 只放 cookie。
   Worker Secrets：GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET（不写入仓库）。
   ============================================================ */
const OAUTH_AUTHORIZE = "https://github.com/login/oauth/authorize";
const OAUTH_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_EMAILS_URL = `${API_ROOT}/user/emails`;

const COOKIE_KEY = "blog_key";           // 临时登录态 key（GitHub OAuth access_token）
const COOKIE_EMAIL = "blog_email";       // 前端可读，用于展示登录态
const COOKIE_LOGIN = "blog_login";       // 登录时写入的 GitHub login，避免每次刷新都查 API
const COOKIE_STATE = "blog_oauth_state"; // 一次性 state，防 CSRF
const SESSION_MAX_AGE = 60 * 60 * 8;     // 临时 cookie：8 小时
const STATE_MAX_AGE = 600;               // state 有效期：10 分钟

function cookieBase(maxAge) {
  return `Path=/; Max-Age=${maxAge}; Secure; SameSite=Lax`;
}

function setCookie(name, value, maxAge, httpOnly) {
  return `${name}=${encodeURIComponent(value)}; ${cookieBase(maxAge)}${httpOnly ? "; HttpOnly" : ""}`;
}

function clearCookie(name) {
  return `${name}=; ${cookieBase(0)}; HttpOnly`;
}

function parseCookies(header) {
  const out = {};
  (header || "").split(";").forEach((part) => {
    const i = part.indexOf("=");
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    if (!k) return;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch (_) {
      out[k] = part.slice(i + 1).trim();
    }
  });
  return out;
}

function randomState() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function withHeaders(headers, extra) {
  for (const [k, v] of Object.entries(extra || {})) headers.set(k, v);
  return headers;
}

function dynHeaders(extra) {
  return withHeaders(new Headers(SECURITY_HEADERS), {
    "Cache-Control": "no-store",
    ...(extra || {}),
  });
}

function dynText(body, status, extra) {
  return new Response(body, { status, headers: dynHeaders(extra) });
}

function dynJson(obj, status) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: dynHeaders({ "Content-Type": "application/json; charset=utf-8" }),
  });
}

function oauthConfig(env) {
  return {
    clientId: env.GITHUB_CLIENT_ID || "",
    clientSecret: env.GITHUB_CLIENT_SECRET || "",
    scope: env.GITHUB_OAUTH_SCOPE || "user:email public_repo",
  };
}

function oauthConfigured(env) {
  const cfg = oauthConfig(env);
  return !!(cfg.clientId && cfg.clientSecret);
}

function callbackUri(origin) {
  return new URL("/oauth", origin).toString();
}

// 登录成功后统一写会话 cookie（OAuth 与 PAT 两条链路共用，绝不回传 key）
function applySessionCookies(headers, token, email, login) {
  [
    setCookie(COOKIE_KEY, token, SESSION_MAX_AGE, true),
    setCookie(COOKIE_EMAIL, email, SESSION_MAX_AGE, false),
    setCookie(COOKIE_LOGIN, login || "", SESSION_MAX_AGE, false),
  ].forEach((c) => headers.append("Set-Cookie", c));
}

// /auth：带 client_id 与一次性 state 跳到 GitHub 授权页
function handleAuth(request, env) {
  const cfg = oauthConfig(env);
  if (!oauthConfigured(env)) {
    // 旧缓存的 app.js 可能仍会把「登入」直接跳到 /auth；给个可操作的引导页，
    // 而不是冷冰冰的 503 文本，让没配 OAuth 的用户也能走 PAT 登录。
    return dynText(`<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>登录方式</title>
<body style="font:16px/1.7 system-ui,sans-serif;max-width:34rem;margin:12vh auto;padding:0 1.2rem;color:#333">
<h1>GitHub OAuth 暂未配置</h1>
<p>本站尚未配置 OAuth App，请使用 <strong>Personal Access Token</strong> 登录。</p>
<p><a href="/">返回站点</a> → 点右上角「使用 GitHub 登入」→ 选择「使用 Personal Access Token」。</p>
<p style="color:#888;font-size:.85rem">若弹窗里没有 PAT 选项，请强制刷新一次页面（Ctrl/Cmd + Shift + R）以加载最新前端。</p>
</body></html>`, 503, { "Content-Type": "text/html; charset=utf-8" });
  }
  const url = new URL(request.url);
  const state = randomState();
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: callbackUri(url.origin),
    scope: cfg.scope,
    state,
    allow_signup: "false",
  });
  const headers = dynHeaders({ Location: `${OAUTH_AUTHORIZE}?${params.toString()}` });
  headers.append("Set-Cookie", setCookie(COOKIE_STATE, state, STATE_MAX_AGE, true));
  return new Response(null, { status: 302, headers });
}

// /oauth：用 code 换 token → 拿 primary verified email → 写临时 cookie
async function handleOAuth(request, env) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookies = parseCookies(request.headers.get("Cookie"));
  if (!code || !state || !cookies[COOKIE_STATE] || state !== cookies[COOKIE_STATE]) {
    return dynText("OAuth state 校验失败或缺少 code，请重新登录。", 400, {
      "Content-Type": "text/plain; charset=utf-8",
    });
  }
  const cfg = oauthConfig(env);
  if (!oauthConfigured(env)) {
    return dynText("GitHub OAuth 未配置", 503, { "Content-Type": "text/plain; charset=utf-8" });
  }

  const tokenRes = await fetch(OAUTH_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      "User-Agent": UA,
    },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: callbackUri(url.origin),
    }),
  });
  const tokenData = await tokenRes.json().catch(() => ({}));
  const token = tokenData.access_token;
  if (!tokenRes.ok || !token) {
    return dynText(`GitHub 换取 token 失败：${tokenData.error_description || tokenData.error || tokenRes.status}`, 502, {
      "Content-Type": "text/plain; charset=utf-8",
    });
  }

  const emailRes = await fetch(GITHUB_EMAILS_URL, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": UA,
    },
  });
  const emails = await emailRes.json().catch(() => []);
  if (!emailRes.ok || !Array.isArray(emails)) {
    return dynText("读取 GitHub 邮箱失败", 502, { "Content-Type": "text/plain; charset=utf-8" });
  }
  const picked = emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified);
  if (!picked || !picked.email) {
    return dynText("GitHub 账号没有已验证邮箱，无法登录。", 400, {
      "Content-Type": "text/plain; charset=utf-8",
    });
  }

  // 登录时一次性取 login 写进 cookie：之后每次刷新 /api/me 不再打 GitHub API，
  // 消除「刷新页面才偶发 1101」的外部依赖（取不到时降级为空，不影响登录）。
  let login = "";
  try {
    const u = await gh(token, "/user");
    if (u.ok && u.data) login = safeLogin(u.data.login || "");
  } catch (_) { /* gh 已收口，这里只做双保险 */ }

  const headers = dynHeaders({ Location: "/" });
  applySessionCookies(headers, token, picked.email, login);
  headers.append("Set-Cookie", clearCookie(COOKIE_STATE));
  return new Response(null, { status: 302, headers });
}

// /api/me：前端查登录态，绝不回传 key；login 供个人页定位自己的 json
async function handleMe(request, env) {
  const cookies = parseCookies(request.headers.get("Cookie"));
  const key = loginKey(request);
  const loggedIn = !!(key && cookies[COOKIE_EMAIL]);
  // 优先用登录时写入的 cookie，刷新页面零外部请求；旧会话（无该 cookie）才回退查一次
  let login = safeLogin(cookies[COOKIE_LOGIN] || "");
  if (key && !login) {
    try {
      const u = await gh(key, "/user");
      if (u.ok && u.data) login = safeLogin(u.data.login || "");
    } catch (e) {
      console.log(`[worker] /api/me 取 login 失败：${(e && e.message) || e}`);
    }
  }
  return dynJson({
    logged_in: loggedIn,
    email: loggedIn ? cookies[COOKIE_EMAIL] : null,
    login,
    scope: oauthConfig(env).scope,
  }, 200);
}

// /api/auth-config：登录弹窗打开时查询，决定「使用 OAuth」是否可点击
function handleAuthConfig(env) {
  return dynJson({
    ok: true,
    oauth_configured: oauthConfigured(env),
    oauth_scope: oauthConfig(env).scope,
    pat_enabled: true,
  }, 200);
}

// 兼容 classic（ghp_/gho_/ghu_/ghs_/ghr_）、fine-grained（github_pat_）与其它长 token
const PAT_RE = /^(gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|[A-Za-z0-9_]{32,})$/;
function validPat(token) {
  return typeof token === "string" && token.length <= 256 && PAT_RE.test(token);
}
function safeEmail(s) {
  const v = String(s == null ? "" : s).trim().slice(0, 200);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : "";
}

// /api/session：浏览器已直连 GitHub 校验过 PAT 后，只把 token 交给 Worker 写临时 cookie。
// 关键：Worker 不再向 api.github.com 发子请求。Cloudflare 部分边缘节点的出站 TLS
// 握手会稳定返回 525（与 zone 的后量子混合出站设置有关，workers.dev 用户不可配置），
// 此时任何服务端校验路径都 100% 失败；浏览器直连 GitHub API 走自己的网络栈，绕开该链路。
// GitHub REST API 官方支持任意源 CORS 且预检允许 Authorization（见 README 出站 525 章节），
// 站点 CSP connect-src 已含 https://api.github.com。
// 安全口径不变：key 仍是用户自给的 PAT，不落服务端存储，伪造 login/email 只影响展示，
// 后续写操作一律用 key 调 GitHub API，无效 key 自然失败。
function handleSession(request) {
  return request.json().catch(() => null).then((payload) => {
    const token = typeof (payload && payload.token) === "string" ? payload.token.trim() : "";
    if (!validPat(token)) return dynJson({ ok: false, error: "PAT 格式不合法" }, 400);
    const email = safeEmail(payload && payload.email);
    if (!email) return dynJson({ ok: false, error: "缺少已验证邮箱，PAT 需要 user:email 权限" }, 400);
    const login = safeLogin(payload && payload.login);
    if (!login) return dynJson({ ok: false, error: "缺少 GitHub 用户名" }, 400);

    const headers = dynHeaders({ "Content-Type": "application/json; charset=utf-8" });
    applySessionCookies(headers, token, email, login);
    return new Response(JSON.stringify({
      ok: true, email, login,
      note: "登录态已写入浏览器临时 cookie（PAT 已由浏览器直连 GitHub 校验）",
    }), { status: 200, headers });
  });
}

// /api/login：直接输入 GitHub Personal Access Token 登录（无需 OAuth App）
// 旧链路：由 Worker 校验 PAT。保留用于 CI 自检与不便于浏览器直连的环境；
// 主登录流程已改用 /api/session（浏览器直连校验），避免边缘节点出站 525。
async function handlePatLogin(request) {
  let payload;
  try { payload = await request.json(); } catch (_) {
    return dynJson({ ok: false, error: "请求体不是合法 JSON" }, 400);
  }
  const token = typeof (payload && payload.token) === "string" ? payload.token.trim() : "";
  if (!validPat(token)) return dynJson({ ok: false, error: "PAT 格式不合法" }, 400);

  // 用 /user 校验 token 是否有效，同时拿到 login
  const u = await gh(token, "/user");
  if (!u.ok || !u.data || !u.data.login) {
    const hint = outboundHint(u);
    const msg = hint || (u.status === 401 ? "PAT 无效或已过期" : `校验 PAT 失败（${u.status}）${apiMessage(u)}`);
    return dynJson({ ok: false, error: msg, outbound_error: !!hint }, u.status === 401 ? 401 : 502);
  }
  const login = safeLogin(u.data.login);

  // 邮箱：优先 /user/emails 的已验证主邮箱；失败时退回 /user.email
  let email = "";
  const em = await gh(token, "/user/emails");
  if (em.status === 525 || em.status === 0) {
    return dynJson({ ok: false, error: outboundHint(em), outbound_error: true }, 502);
  }
  const emails = Array.isArray(em.data) ? em.data : [];
  const picked = emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified);
  if (picked && picked.email) email = picked.email;
  else if (typeof u.data.email === "string" && u.data.email) email = u.data.email;
  if (!email) {
    return dynJson({ ok: false, error: "无法读取已验证邮箱，PAT 需要 user:email 权限" }, 400);
  }

  // classic PAT 会返回 x-oauth-scopes；fine-grained PAT 不返回，此时不做判断
  const scopes = u.scopes || [];
  const canWrite = scopes.some((s) => s === "repo" || s === "public_repo");
  const warning = scopes.length && !canWrite
    ? "该 PAT 缺少 public_repo 权限，点赞 / 评论 / 请求新文章可能失败"
    : "";

  const headers = dynHeaders({ "Content-Type": "application/json; charset=utf-8" });
  applySessionCookies(headers, token, email, login);
  return new Response(JSON.stringify({
    ok: true, email, login, warning,
    note: warning ? "" : "登录态已写入浏览器临时 cookie",
  }), { status: 200, headers });
}

// /logout：清掉临时 cookie
function handleLogout() {
  const res = new Response(null, { status: 302, headers: dynHeaders({ Location: "/" }) });
  res.headers.append("Set-Cookie", clearCookie(COOKIE_KEY));
  res.headers.append("Set-Cookie", clearCookie(COOKIE_EMAIL));
  res.headers.append("Set-Cookie", clearCookie(COOKIE_LOGIN));
  res.headers.append("Set-Cookie", clearCookie(COOKIE_STATE));
  return res;
}

// 读取临时登录态 key（供点赞 / 评论 / 新文章 / 进度条轮询共用）
export function loginKey(request) {
  return parseCookies(request.headers.get("Cookie"))[COOKIE_KEY] || "";
}

/* ============================================================
   互动与投稿写入（需求④⑤⑥）
   共用链路：loginKey → GitHub API → 校验文章 → fork → 同步上游 →
             写 interactions.json 的 love / comment 字段 → 同步 PR
   ⑥ 单独走：loginKey → GitHub API 创建 issue
   ============================================================ */
const UPSTREAM_OWNER = "diaoyunxi";
const UPSTREAM_REPO = "blog";
const UPSTREAM = `${UPSTREAM_OWNER}/${UPSTREAM_REPO}`;
const BRANCH = "main";
const INTERACTION_FILE = "interactions.json";
const USER_DIR = "interactions/users"; // 优化①：每个用户一个 json，个人页只读一个文件
const MAX_COMMENT = 1000;
const MAX_INTERACTIONS = 500; // 单个文件每个字段最多保留的条数（防无限膨胀）
const MAX_USER_ITEMS = 500;

// GitHub login 只含字母数字与连字符，可直接用作文件名
function safeLogin(s) {
  return typeof s === "string" && /^[A-Za-z0-9-]{1,39}$/.test(s) ? s : "";
}

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// 统一 GitHub REST 调用；token 为空时用于只读公开仓库。
// 注意：subrequest 失败/超时会抛异常，必须在这里收口成结构化失败返回，
// 否则异常冒泡出 fetch handler → Cloudflare Error 1101（Worker threw exception）。
// 单次 GitHub API 子请求（不做重试）
async function ghOnce(o) {
  try {
    const res = await fetch(API_ROOT + o.path, {
      method: o.method || "GET",
      headers: {
        ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}),
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": UA,
        ...(o.body ? { "Content-Type": "application/json" } : {}),
      },
      body: o.body ? JSON.stringify(o.body) : undefined,
    });
    const txt = await res.text();
    let data = null;
    try { data = txt ? JSON.parse(txt) : null; } catch (_) { data = txt; }
    const scopes = (res.headers.get("x-oauth-scopes") || "")
      .split(",").map((s) => s.trim()).filter(Boolean);
    return { ok: res.ok, status: res.status, data, scopes };
  } catch (e) {
    const msg = String((e && e.message) || e || "network error").slice(0, 200);
    console.log(`[worker] GitHub API 请求异常：${o.method || "GET"} ${o.path} — ${msg}`);
    return { ok: false, status: 0, data: null, scopes: [], error: msg };
  }
}

// Cloudflare 的 Error 525 = 出站 TLS 握手失败。Worker 里 fetch() 第三方时，
// 该错误会以「status=525 的 Response」形式返回（而不是抛异常），常见于
// 边缘节点的后量子混合出站加密与目标源站（api.github.com）的 key group 不匹配，
// 且只在部分边缘节点出现。此时请求并未到达 GitHub，重试是安全的（含 POST）。
// status=0 是 ghOnce 捕获的网络异常，仅对 GET 重试，避免写操作重复执行。
const GH_MAX_ATTEMPTS = 3;
function ghRetryable(r, method) {
  if (r.status === 525) return true;
  return r.status === 0 && (!method || method === "GET");
}

async function gh(token, path, opts) {
  const o = { ...(opts || {}), token, path };
  let r;
  for (let attempt = 1; attempt <= GH_MAX_ATTEMPTS; attempt++) {
    r = await ghOnce(o);
    if (!ghRetryable(r, o.method) || attempt === GH_MAX_ATTEMPTS) return r;
    console.log(`[worker] GitHub API 出站握手失败（${r.status}），第 ${attempt} 次重试：${o.method || "GET"} ${path}`);
  }
  return r;
}

// 统一给前端的可读错误：把平台层的 525 与 GitHub 自身的错误区分开
function outboundHint(r) {
  if (!r) return "";
  if (r.status === 525) return "Cloudflare 到 GitHub 的 TLS 握手失败（525），已自动重试，请稍后再试或换个网络";
  if (r.status === 0) return "到 GitHub 的网络连接失败，请稍后重试";
  return "";
}

function ghPath(p) {
  return p.split("/").map(encodeURIComponent).join("/");
}

function apiMessage(r) {
  const m = r && r.data && typeof r.data === "object" ? r.data.message : "";
  return m ? ` ${m}` : "";
}

// base64（UTF-8 安全），用于 Contents API
function base64Encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(bin);
}

function base64Decode(b64) {
  const bin = atob(String(b64 || "").replace(/\s/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function cleanText(s, max) {
  return String(s == null ? "" : s)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .trim()
    .slice(0, max);
}

// slug 只允许中英文数字、空格、_、-、. 和层级分隔符/，杜绝路径穿越
function safeSlug(s) {
  const v = String(s == null ? "" : s).trim();
  if (!v || v.length > 200 || v.startsWith("/") || v.endsWith("/") ||
      v.includes("..") || v.includes("\\") || v.includes("//")) return "";
  if (!/^[\u4e00-\u9fa5A-Za-z0-9 _.\/-]+$/.test(v)) return "";
  return v;
}

// 文章必须真实存在于上游 main，避免往不存在的目录写互动文件
async function interactionPathFor(slug) {
  const r = await gh("", `/repos/${UPSTREAM}/contents/${ghPath(`blog/${slug}/cn.md`)}?ref=${BRANCH}`);
  if (!r.ok) throw new ApiError(404, "文章不存在或路径非法");
  return `blog/${slug}/${INTERACTION_FILE}`;
}

// fork 我的仓库 + fork 前校验与上游一致（落后则 merge-upstream 同步）
async function ensureFork(token) {
  const me = await gh(token, "/user");
  if (!me.ok || !me.data || !me.data.login) throw new ApiError(401, "登录态失效，请重新登入");
  const login = me.data.login;
  const forkName = `${login}/${UPSTREAM_REPO}`;

  let r = await gh(token, `/repos/${forkName}`);
  if (r.status === 404) {
    const f = await gh(token, `/repos/${UPSTREAM}/forks`, {
      method: "POST",
      body: { name: UPSTREAM_REPO, default_branch_only: true },
    });
    if (!f.ok && f.status !== 202) {
      throw new ApiError(502, `创建 fork 失败（${f.status}）${apiMessage(f)}`);
    }
    // fork 是异步的，等它出现
    for (let i = 0; i < 10 && !r.ok; i++) {
      await sleep(1000);
      r = await gh(token, `/repos/${forkName}`);
    }
  }
  if (!r.ok) throw new ApiError(502, `无法访问 fork 仓库 ${forkName}（${r.status}）`);
  const parent = ((r.data.parent || {}).full_name || "").toLowerCase();
  if (!r.data.fork || parent !== UPSTREAM.toLowerCase()) {
    throw new ApiError(409, `你已有一个同名仓库 ${forkName}，但它不是 ${UPSTREAM} 的 fork，请先重命名或删除它`);
  }

  const cmpPath = `/repos/${forkName}/compare/${UPSTREAM_OWNER}:${BRANCH}...${login}:${BRANCH}`;
  let cmp = await gh(token, cmpPath);
  if (!cmp.ok) throw new ApiError(502, `比对 fork 与上游失败（${cmp.status}）${apiMessage(cmp)}`);
  if ((cmp.data.behind_by || 0) > 0) {
    const m = await gh(token, `/repos/${forkName}/merge-upstream`, {
      method: "POST",
      body: { branch: BRANCH },
    });
    if (!m.ok) throw new ApiError(409, `fork 落后上游，自动同步失败（${m.status}）${apiMessage(m)}`);
    cmp = await gh(token, cmpPath);
  }
  if (!cmp.ok || (cmp.data.behind_by || 0) > 0) {
    throw new ApiError(409, "fork 与上游状态不一致，请先同步后重试");
  }
  return { login, forkName };
}

// 规范化互动数据：只保留约定字段，丢掉其它内容，限制长度与条数
function normalizeInteractions(d) {
  const str = (v, n) => cleanText(v, n);
  const out = { love: [], comment: [] };
  for (const kind of ["love", "comment"]) {
    const arr = d && Array.isArray(d[kind]) ? d[kind] : [];
    out[kind] = arr
      .filter((x) => x && typeof x === "object")
      .map((x) => {
        const o = {
          name: str(x.name, 80),
          email_name: str(x.email_name, 120),
          email: str(x.email, 200),
          at: str(x.at, 40),
        };
        if (kind === "comment") o.text = str(x.text, MAX_COMMENT);
        return o;
      })
      .slice(-MAX_INTERACTIONS);
  }
  return out;
}

async function readInteractions(token, forkName, path) {
  const r = await gh(token, `/repos/${forkName}/contents/${ghPath(path)}?ref=${BRANCH}`);
  if (r.status === 404) return { sha: null, data: normalizeInteractions(null) };
  if (!r.ok) throw new ApiError(502, `读取互动数据失败（${r.status}）${apiMessage(r)}`);
  let parsed = null;
  try { parsed = JSON.parse(base64Decode(r.data.content)); } catch (_) { /* 非法内容按空处理 */ }
  return { sha: r.data.sha, data: normalizeInteractions(parsed) };
}

async function writeInteractions(token, forkName, path, cur, entry, kind) {
  if (kind === "love" && cur.data.love.some((x) => x.name === entry.name)) {
    return { duplicated: true };
  }
  cur.data[kind].push(entry);
  if (cur.data[kind].length > MAX_INTERACTIONS) {
    cur.data[kind] = cur.data[kind].slice(-MAX_INTERACTIONS);
  }
  const body = {
    message: `互动：${kind === "love" ? "点赞" : "评论"} ${path.replace(`/${INTERACTION_FILE}`, "")}`,
    content: base64Encode(JSON.stringify(cur.data, null, 2) + "\n"),
    branch: BRANCH,
  };
  if (cur.sha) body.sha = cur.sha;
  const r = await gh(token, `/repos/${forkName}/contents/${ghPath(path)}`, { method: "PUT", body });
  if (!r.ok) throw new ApiError(502, `写入互动数据失败（${r.status}）${apiMessage(r)}`);
  return { duplicated: false, commit: (r.data.commit || {}).sha || "" };
}

// 优化①：把本次互动同时写进「该用户自己的 json」，个人页无需遍历全站文章
async function writeUserRecord(token, forkName, login, slug, kind, text) {
  const loginName = safeLogin(login);
  if (!loginName) return; // 不合法 login 直接跳过，不影响主链路
  const path = `${USER_DIR}/${loginName}.json`;
  const r = await gh(token, `/repos/${forkName}/contents/${ghPath(path)}?ref=${BRANCH}`);
  let sha = null;
  let items = [];
  if (r.status === 404) {
    // 首次互动，新建用户文件
  } else if (!r.ok) {
    throw new ApiError(502, `读取用户互动文件失败（${r.status}）${apiMessage(r)}`);
  } else {
    sha = r.data.sha;
    try {
      const d = JSON.parse(base64Decode(r.data.content));
      if (d && Array.isArray(d.items)) {
        items = d.items
          .filter((x) => x && typeof x === "object")
          .map((x) => ({
            slug: cleanText(x.slug, 200),
            kind: x.kind === "comment" ? "comment" : "love",
            at: cleanText(x.at, 40),
            text: cleanText(x.text, MAX_COMMENT),
          }))
          .filter((x) => x.slug)
          .slice(-MAX_USER_ITEMS);
      }
    } catch (_) { /* 非法内容按空处理 */ }
  }
  // 同一篇文章的同类互动只记一条（点赞本来就是每人每篇一次）
  if (items.some((x) => x.slug === slug && x.kind === kind)) return;
  items.push({ slug, kind, at: new Date().toISOString(), text: kind === "comment" ? text : "" });
  if (items.length > MAX_USER_ITEMS) items = items.slice(-MAX_USER_ITEMS);
  const body = {
    message: `互动归档：${loginName} ${kind === "love" ? "点赞" : "评论"} ${slug}`,
    content: base64Encode(JSON.stringify({ login: loginName, items }, null, 2) + "\n"),
    branch: BRANCH,
  };
  if (sha) body.sha = sha;
  const w = await gh(token, `/repos/${forkName}/contents/${ghPath(path)}`, { method: "PUT", body });
  if (!w.ok) throw new ApiError(502, `写入用户互动文件失败（${w.status}）${apiMessage(w)}`);
}

// 把 fork 的改动开成同步 PR（已有 open PR 则复用）
async function ensureInteractionPR(token, login, path) {
  const q = `/repos/${UPSTREAM}/pulls?state=open&head=${encodeURIComponent(login + ":" + BRANCH)}&base=${BRANCH}&per_page=5`;
  const list = await gh(token, q);
  if (list.ok && Array.isArray(list.data)) {
    const mine = list.data.find((p) => ((p.head && p.head.label) || "").toLowerCase() === `${login.toLowerCase()}:${BRANCH}`);
    if (mine) return { url: mine.html_url, number: mine.number, created: false };
  }
  const r = await gh(token, `/repos/${UPSTREAM}/pulls`, {
    method: "POST",
    body: {
      title: `互动数据更新：${path.replace(`/${INTERACTION_FILE}`, "")}`,
      head: `${login}:${BRANCH}`,
      base: BRANCH,
      body: [
        `由站点互动功能自动提交（@${login}）。`,
        "",
        `改动文件：\`${path}\``,
        "写入前已校验 fork 与上游一致，仅追加 love / comment 记录。",
      ].join("\n"),
      maintainer_can_modify: true,
    },
  });
  if (r.status === 422) return { url: "", number: 0, created: false, note: "已有同类 PR 或无新提交" };
  if (!r.ok) throw new ApiError(502, `创建同步 PR 失败（${r.status}）${apiMessage(r)}`);
  return { url: r.data.html_url, number: r.data.number, created: true };
}

async function handleInteraction(request, env, kind) {
  const key = loginKey(request);
  const cookies = parseCookies(request.headers.get("Cookie"));
  if (!key || !cookies[COOKIE_EMAIL]) {
    return dynJson({ ok: false, error: "请先使用 GitHub 登入" }, 401);
  }
  let payload;
  try { payload = await request.json(); } catch (_) {
    return dynJson({ ok: false, error: "请求体不是合法 JSON" }, 400);
  }
  const slug = safeSlug(payload && payload.slug);
  if (!slug) return dynJson({ ok: false, error: "文章路径非法" }, 400);
  const text = kind === "comment" ? cleanText(payload && payload.text, MAX_COMMENT) : "";
  if (kind === "comment" && (!text || text.length < 1)) {
    return dynJson({ ok: false, error: "评论内容不能为空" }, 400);
  }

  try {
    const path = await interactionPathFor(slug);
    const { login, forkName } = await ensureFork(key);
    const cur = await readInteractions(key, forkName, path);
    const email = cookies[COOKIE_EMAIL];
    const entry = {
      name: login,
      email_name: email.split("@")[0],
      email,
      at: new Date().toISOString(),
    };
    if (kind === "comment") entry.text = text;
    const w = await writeInteractions(key, forkName, path, cur, entry, kind);
    if (w.duplicated) {
      return dynJson({ ok: true, duplicated: true, message: "你已经为这篇文章点过赞了" });
    }
    // 优化①：同步写一份到该用户自己的 json（失败不阻断主链路）
    try { await writeUserRecord(key, forkName, login, slug, kind, text); }
    catch (e) { console.log(`[worker] 用户互动归档失败：${e && e.message}`); }
    const pr = await ensureInteractionPR(key, login, path);
    return dynJson({
      ok: true,
      kind,
      slug,
      path,
      fork: forkName,
      commit: w.commit,
      pr: pr.url,
      pr_number: pr.number,
      pr_created: pr.created,
      note: pr.note || "",
      message: "已提交到你的 fork，同步 PR 合并并部署后显示",
    });
  } catch (e) {
    const status = e instanceof ApiError ? e.status : 500;
    const msg = e instanceof ApiError ? e.message : `互动写入失败：${e && e.message}`;
    const hint = status === 401 || status === 403
      ? "（如提示权限不足，请在 Worker 配置 GITHUB_OAUTH_SCOPE=user:email public_repo 并重新授权）"
      : "";
    return dynJson({ ok: false, error: msg + hint }, status === 500 ? 502 : status);
  }
}

// ⑥ 请求新文章：用临时登录态 key 创建 GitHub Issue
async function handleNewPost(request) {
  const key = loginKey(request);
  if (!key) return dynJson({ ok: false, error: "请先使用 GitHub 登入" }, 401);
  let payload;
  try { payload = await request.json(); } catch (_) {
    return dynJson({ ok: false, error: "请求体不是合法 JSON" }, 400);
  }
  const title = cleanText(payload && payload.title, 200);
  const body = cleanText(payload && payload.body, 20000);
  if (title.length < 2) return dynJson({ ok: false, error: "标题至少 2 个字符" }, 400);
  if (body.length < 10) return dynJson({ ok: false, error: "正文至少 10 个字符" }, 400);

  try {
    const r = await gh(key, `/repos/${UPSTREAM}/issues`, { method: "POST", body: { title, body } });
    if (!r.ok) {
      const hint = r.status === 403 || r.status === 401
        ? "（需要 public_repo 权限，请重新授权）"
        : "";
      throw new ApiError(r.status === 403 ? 403 : 502, `创建 Issue 失败（${r.status}）${apiMessage(r)}${hint}`);
    }
    return dynJson({
      ok: true,
      number: r.data.number,
      url: r.data.html_url,
      message: "Issue 已创建，Agent 将自动生成文章",
    });
  } catch (e) {
    const status = e instanceof ApiError ? e.status : 502;
    return dynJson({ ok: false, error: e && e.message }, status);
  }
}

/* ============================================================
   进度条轮询（需求⑦）
   - CI：用「登录态 key」查 GitHub Actions runs（只做只读请求）
   - Cloudflare 部署：用 Worker 侧的 API token 或 global key 查 deployments
   两种凭据都只在 Worker 内使用，不会发给浏览器。
   优化②（sha 对比）按要求不实现。
   ============================================================ */
const CF_API = "https://api.cloudflare.com/client/v4";
const DEPLOY_WORKFLOW = "Deploy to Cloudflare Workers";

const PROGRESS_STAGES = [
  { key: "github_api", label: "请求 GitHub API" },
  { key: "ci", label: "运行 CI" },
  { key: "deploy", label: "Cloudflare 部署" },
  { key: "refresh", label: "自动刷新" },
];

// Cloudflare 凭据：优先 API Token，其次 Global API Key + Email
function cfAuth(env) {
  const account = env.CLOUDFLARE_ACCOUNT_ID || "";
  const script = env.CLOUDFLARE_WORKER_NAME || "blog";
  if (env.CLOUDFLARE_API_TOKEN && account) {
    return { headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` }, account, script, via: "api_token" };
  }
  if (env.CLOUDFLARE_GLOBAL_API_KEY && env.CLOUDFLARE_EMAIL && account) {
    return {
      headers: { "X-Auth-Email": env.CLOUDFLARE_EMAIL, "X-Auth-Key": env.CLOUDFLARE_GLOBAL_API_KEY },
      account, script, via: "global_key",
    };
  }
  return null;
}

// 查部署列表，返回「since 之后是否有新部署」
async function cfDeployStatus(env, sinceMs) {
  const auth = cfAuth(env);
  if (!auth) {
    return { checked: false, status: "unknown", detail: "未配置 Cloudflare 部署查询凭据，按 CI 完成判定" };
  }
  const url = `${CF_API}/accounts/${encodeURIComponent(auth.account)}/workers/scripts/${encodeURIComponent(auth.script)}/deployments`;
  let res;
  try {
    res = await fetch(url, { headers: { ...auth.headers, Accept: "application/json", "User-Agent": UA } });
  } catch (e) {
    return { checked: false, status: "unknown", detail: `Cloudflare API 请求失败：${e && e.message}` };
  }
  const raw = await res.json().catch(() => ({}));
  if (!res.ok || raw.success === false) {
    const err = (raw.errors && raw.errors[0] && raw.errors[0].message) || res.status;
    return { checked: false, status: "unknown", detail: `Cloudflare API 返回 ${res.status}：${err}` };
  }
  let list = raw.result;
  if (list && !Array.isArray(list)) list = list.deployments || list.items || [];
  if (!Array.isArray(list)) list = [];
  const times = list
    .map((d) => Date.parse(d.created_on || d.modified_on || ""))
    .filter((n) => !Number.isNaN(n));
  const latest = times.length ? Math.max(...times) : 0;
  return {
    checked: true,
    via: auth.via,
    status: latest && latest >= sinceMs - 5000 ? "done" : "pending",
    latest: latest ? new Date(latest).toISOString() : "",
    detail: latest ? `最近部署 ${new Date(latest).toISOString()}` : "暂无部署记录",
  };
}

async function handleProgress(request, env) {
  const key = loginKey(request);
  if (!key) return dynJson({ ok: false, error: "请先使用 GitHub 登入" }, 401);
  const url = new URL(request.url);
  const sinceRaw = url.searchParams.get("since") || "";
  const parsedSince = Date.parse(sinceRaw);
  const sha = url.searchParams.get("sha") || "";
  if (!Number.isFinite(parsedSince)) return dynJson({ ok: false, error: "since 参数非法" }, 400);
  // 夹到合理范围：既防 new Date() 越界抛 RangeError（会变成 1101），也避免查过久的历史 run
  const now = Date.now();
  const sinceMs = Math.min(Math.max(parsedSince, now - 24 * 60 * 60 * 1000), now + 60 * 1000);
  // 最多轮询 15 分钟，超时后前端停止
  const timedOut = now - sinceMs > 15 * 60 * 1000;

  let run = null;
  const query = `/repos/${UPSTREAM}/actions/runs?per_page=20&created=%3E%3D${encodeURIComponent(new Date(sinceMs - 60000).toISOString())}`;
  const rr = await gh(key, query);
  if (!rr.ok || !rr.data || !Array.isArray(rr.data.workflow_runs)) {
    return dynJson({ ok: false, error: `查询 CI 运行失败（${rr.status}）${apiMessage(rr)}` }, 502);
  }
  const runs = rr.data.workflow_runs.filter((x) => x.name === DEPLOY_WORKFLOW);
  if (sha) run = runs.find((x) => x.head_sha === sha) || null;
  if (!run) run = runs[0] || null;

  const runInfo = run ? {
    id: run.id,
    status: run.status,
    conclusion: run.conclusion || "",
    sha: run.head_sha,
    url: run.html_url,
    created_at: run.created_at,
  } : null;

  const ciStatus = !run ? "pending" : run.status === "completed"
    ? (run.conclusion === "success" ? "done" : "failed") : "running";

  const deploy = ciStatus === "done" ? await cfDeployStatus(env, sinceMs) : { checked: false, status: "pending", detail: "等待 CI 完成" };
  const deployStatus = deploy.checked
    ? deploy.status
    : (ciStatus === "done" ? "done" : "pending"); // 未配置凭据时以 CI 成功近似

  let overall = "running";
  if (ciStatus === "failed" || deploy.status === "failed") overall = "failed";
  else if (ciStatus === "done" && deployStatus === "done") overall = "done";
  if (timedOut) overall = overall === "done" ? "done" : "failed";

  const statusOf = {
    github_api: "done",
    ci: ciStatus,
    deploy: deployStatus,
    refresh: overall === "done" ? "running" : "pending",
  };
  const stages = PROGRESS_STAGES.map((s) => ({ ...s, status: statusOf[s.key] }));
  return dynJson({
    ok: true,
    status: overall,
    stages,
    run: runInfo,
    deploy,
    timed_out: timedOut,
    should_refresh: overall === "done",
    elapsed_ms: Date.now() - sinceMs,
  });
}

// 缓存策略（对应 _headers 的路径级规则）
function cacheFor(pathname) {
  if (pathname === "/deploy.json") return "no-store"; // CI 验证部署必须读到最新产物
  if (pathname === "/" || pathname === "/index.html") return "no-cache";
  // 前端代码每次部署都可能变：URL 已带 ?v=<短哈希>，但仍要求可重新验证，
  // 避免老用户被 immutable 缓存钉死在旧版 app.js（会出现「没配 OAuth 就看不到 PAT 登录」）。
  if (pathname.startsWith("/assets/js/") || pathname.startsWith("/assets/css/")) {
    return "public, max-age=0, must-revalidate";
  }
  if (pathname.startsWith("/assets/")) return "public, max-age=31536000, immutable";
  if (pathname.startsWith("/blog/")) return "public, max-age=3600";
  return null;
}

// 取某条静态资产；ASSETS.fetch 期望绝对 URL，host 不影响匹配。
// 绑定必须来自 wrangler.toml 的 [assets].binding = "ASSETS"。
// 注意：不能用同源 fetch() 代替 ASSETS.fetch —— Worker fetch 同 zone 的 Worker
// 会返回 Cloudflare Error 1042（伪装成 200 的 "error code: 1042"）。
// 绑定缺失时抛明确错误，由主入口的兜底 try/catch 收口，绝不冒泡成 1101。
async function getAsset(env, request, origin, path) {
  if (!env || !env.ASSETS || typeof env.ASSETS.fetch !== "function") {
    throw new Error('ASSETS 绑定缺失：wrangler.toml 的 [assets] 需配置 binding = "ASSETS"');
  }
  return env.ASSETS.fetch(new Request(new URL(path, origin), { method: "GET" }));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = url.origin;
    const pathname = url.pathname;

    // 最后一道防线：任何未预期的异常都在这里收口成正常响应。
    // 一旦异常冒泡出 fetch handler，Cloudflare 会直接返回 Error 1101（Worker threw exception）。
    try {
      return await handleRequest(request, env, origin, pathname);
    } catch (e) {
      console.error(`[worker] 未捕获异常 ${pathname}：${(e && e.stack) || e}`);
      const isApi = pathname.startsWith("/api/") ||
        ["/auth", "/oauth", "/logout"].includes(pathname);
      if (isApi) {
        return dynJson({ ok: false, error: "服务暂时不可用，请稍后重试" }, 502);
      }
      // 静态/页面请求尽量退回 SPA 外壳，避免整页 1101
      try {
        const fallback = await getAsset(env, request, origin, "/index.html");
        const headers = new Headers(fallback.headers);
        for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
        headers.set("Content-Type", "text/html; charset=utf-8");
        return new Response(fallback.body, { status: 200, headers });
      } catch (_) { /* 资产层也不可用时走纯文本 502 */ }
      return new Response("Service temporarily unavailable", {
        status: 502,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
  },
};

// 实际请求处理（被 fetch 的兜底 try/catch 包裹）
async function handleRequest(request, env, origin, pathname) {

    // ---- 扩展点：动态接口在这里分派 ----
    // 别忘了把路径登记进 wrangler.toml 的 [assets].run_worker_first 数组。
    if (pathname === "/auth") return handleAuth(request, env);
    if (pathname === "/oauth") return handleOAuth(request, env);
    if (pathname === "/api/me") return handleMe(request, env);
    if (pathname === "/api/auth-config") return handleAuthConfig(env);
    if (pathname === "/api/login" && request.method === "POST") return handlePatLogin(request);
    if (pathname === "/api/session" && request.method === "POST") return handleSession(request);
    if (pathname === "/logout") return handleLogout();
    if (pathname === "/api/love" && request.method === "POST") return handleInteraction(request, env, "love");
    if (pathname === "/api/comment" && request.method === "POST") return handleInteraction(request, env, "comment");
    if (pathname === "/api/new-post" && request.method === "POST") return handleNewPost(request);
    if (pathname === "/api/progress") return handleProgress(request, env);
    if (pathname.startsWith("/api/")) return dynJson({ ok: false, error: "未知接口" }, 404);

    // 1) /feed → /rss.xml（301）
    if (pathname === "/feed") {
      return Response.redirect(origin + "/rss.xml", 301);
    }

    // 2) 精确匹配资产（根路径归一化为 index.html）
    const want = pathname === "/" ? "/index.html" : pathname;
    let res = await getAsset(env, request, origin, want);
    let status = res.status;

    // 3) 未命中回退：/post/*、/new、/me 走 SPA 外壳，其余走 404
    if (status === 404) {
      if (pathname.startsWith("/post/") || pathname === "/new" || pathname === "/me") {
        res = await getAsset(env, request, origin, "/index.html");
        status = 200;
      } else {
        res = await getAsset(env, request, origin, "/404.html");
        status = 404;
      }
    }

    // 4) 附加响应头
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
    const cache = cacheFor(pathname);
    if (cache) headers.set("Cache-Control", cache);

    return new Response(res.body, { status, headers });
}
