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

/* ============================================================
   GitHub 登录态（需求②）
   链路：/auth → GitHub 授权页 → /oauth 回调 → 写临时 cookie → 回首页
   口径：不用 JWT、不存 KV；临时登录态 key（OAuth token）+ email 只放 cookie。
   Worker Secrets：GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET（不写入仓库）。
   ============================================================ */
const OAUTH_AUTHORIZE = "https://github.com/login/oauth/authorize";
const OAUTH_TOKEN_URL = "https://github.com/login/oauth/access_token";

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

// GitHub login 只含字母数字与连字符，可直接用作文件名
function safeLogin(s) {
  return typeof s === "string" && /^[A-Za-z0-9-]{1,39}$/.test(s) ? s : "";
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

  // OAuth 协议要求用 client_secret 在服务端换 token，这是唯一无法下放到浏览器的
  // github.com 请求（不是 REST API）。换到 token 后立刻用 URL fragment 交回前端，
  // 由浏览器直连 /user + /user/emails 校验，再 POST /api/session 写 cookie ——
  // Worker 不再访问 api.github.com。fragment 不发给服务器，前端会立即用
  // history.replaceState 清掉，避免令牌留在地址栏/历史。
  const headers = dynHeaders({ Location: "/#gh_login_token=" + encodeURIComponent(token) });
  headers.append("Set-Cookie", clearCookie(COOKIE_STATE));
  return new Response(null, { status: 302, headers });
}

// /api/me：前端查登录态，绝不回传 key；login 供个人页定位自己的 json
async function handleMe(request, env) {
  const cookies = parseCookies(request.headers.get("Cookie"));
  const key = loginKey(request);
  const loggedIn = !!(key && cookies[COOKIE_EMAIL]);
  // 纯读 cookie：Worker 不再为查 login 打 GitHub API（旧会话无 blog_login 时，
  // 前端可用 /api/token 直连 /user 补齐，不影响登录态判定）。
  const login = safeLogin(cookies[COOKIE_LOGIN] || "");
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
  return /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(v) ? v : "";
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

// /api/login：/api/session 的兼容别名（CI 自检仍用它空 token 返回 400）。
// 旧实现由 Worker 出站校验 PAT，现已全部下放浏览器，Worker 不再访问 api.github.com。
const handlePatLogin = handleSession;

// /api/token：把 HttpOnly cookie 里的登录态 key 回传给同源前端。
// 浏览器需要它直连 GitHub API（点赞 / 评论 / 新文章 / CI 轮询），
// 这是「所有 GitHub API 操作由用户端进行」的必要一步：纯读 cookie，零外部请求。
// 仅允许同源读取，避免被其它站点诱导取走令牌；响应 no-store。
function handleToken(request, origin) {
  const site = request.headers.get("Sec-Fetch-Site");
  const from = request.headers.get("Origin");
  if (site && site !== "same-origin" && site !== "none") return dynJson({ ok: false, error: "仅允许同源访问" }, 403);
  if (from && from !== origin) return dynJson({ ok: false, error: "仅允许同源访问" }, 403);
  const token = loginKey(request);
  if (!token) return dynJson({ ok: false, error: "请先使用 GitHub 登入" }, 401);
  return dynJson({ ok: true, token }, 200);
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
   需求④⑤⑥ 的互动与投稿写入已全部下放到浏览器（assets/js/gh-api.js）。
   Worker 不再访问 api.github.com：部分 Cloudflare 边缘节点的出站 TLS 握手
   会稳定失败（Error 525），而 workers.dev 的 zone 出站设置用户不可配置。
   Worker 只保留 cookie 会话、Cloudflare 部署状态查询与静态资产服务。
   ============================================================ */

/* ============================================================
   进度条轮询（需求⑦）
   - CI：用「登录态 key」查 GitHub Actions runs（只做只读请求）
   - Cloudflare 部署：用 Worker 侧的 API token 或 global key 查 deployments
   两种凭据都只在 Worker 内使用，不会发给浏览器。
   优化②（sha 对比）按要求不实现。
   ============================================================ */
const CF_API = "https://api.cloudflare.com/client/v4";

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

// 查部署列表，返回「since 之后是否有新部署」。仅作为进度条 detail 展示，
// 是否刷新由前端按线上产物（deploy.json sha + 本次互动记录）判定。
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
    // 严格晚于发起时刻：原先的 -5000 容忍窗口会把「互动之前」的部署算成本次完成
    status: latest && latest >= sinceMs ? "done" : "pending",
    latest: latest ? new Date(latest).toISOString() : "",
    detail: latest ? `最近部署 ${new Date(latest).toISOString()}` : "暂无部署记录",
  };
}

async function handleProgress(request, env) {
  const url = new URL(request.url);
  const sinceRaw = url.searchParams.get("since") || "";
  const parsedSince = Date.parse(sinceRaw);
  if (!Number.isFinite(parsedSince)) return dynJson({ ok: false, error: "since 参数非法" }, 400);
  const now = Date.now();
  const sinceMs = Math.min(Math.max(parsedSince, now - 24 * 60 * 60 * 1000), now + 60 * 1000);
  const ci = url.searchParams.get("ci") || "pending"; // 前端直连 GitHub Actions 判定的结果
  const ciDone = ci === "done";
  // 只有 CI 成功后才查部署；Cloudflare API 凭据只在 Worker 内，不下发浏览器。
  const deploy = ciDone ? await cfDeployStatus(env, sinceMs)
    : { checked: false, status: "pending", detail: "等待 CI 完成" };
  const deployStatus = deploy.checked ? deploy.status : (ciDone ? "done" : "pending");
  return dynJson({
    ok: true,
    ci,
    deploy,
    deploy_status: deployStatus,
    since_ms: sinceMs,
  });
}

// 缓存策略（对应 _headers 的路径级规则）
function cacheFor(pathname) {
  // 构建产物：/deploy.json 供 CI 验证部署，/mentions.json 供 /me 看被 @，都必须读最新
  if (pathname === "/deploy.json" || pathname === "/mentions.json" || pathname === "/structure.json")
    return "no-store";
  // 版本历史索引与快照随部署更新，需可重新验证
  if (pathname === "/history.json" || pathname.startsWith("/history/"))
    return "public, max-age=0, must-revalidate";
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
    if (pathname === "/api/token") return handleToken(request, origin);
    // 旧互动端点已下放浏览器：明确返回 410，便于识别旧缓存前端
    if (["/api/love", "/api/comment", "/api/new-post"].includes(pathname)) {
      return dynJson({ ok: false, error: "该操作已改为浏览器直连 GitHub API，请刷新页面加载最新前端" }, 410);
    }
    if (pathname === "/logout") return handleLogout();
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
