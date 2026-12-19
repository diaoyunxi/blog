/*
 * worker.js — Cloudflare Workers 入口（Static Assets + GitHub 登录态）
 * 何时会执行到这里（其余请求由资产层直出，0 调用、0 费用）：
 *   1. wrangler.toml 的 [assets].run_worker_first 列出的动态路径
 *      （/auth、/oauth、/logout、/api/*，含本次加入的 GitHub 登录态）
 *   2. 未命中任何静态资产、且未被 _redirects / not_found_handling 接住的请求
 *
 * 静态资产的常规工作已交给资产层原生能力：
 *   _headers（安全头 + 缓存）、_redirects（/feed 301、/post/* → index.html 200）、
 *   not_found_handling = "404-page"。
 * 下面这些分支是动态路径的兜底，保证即使经由 Worker 返回，行为也与 Pages 一致。
 *
 * 👉 后续加功能：在 wrangler.toml 的 run_worker_first 数组里登记路径，
 *    然后在本文件的 fetch() 顶部「扩展点」按 pathname 分派即可。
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
    "connect-src 'self' https://api.github.com; frame-ancestors 'none'",
};

/* ============================================================
   GitHub 登录态（需求②）
   链路：/auth → GitHub 授权页 → /oauth 回调 → 写临时 cookie → 回首页
   口径：不用 JWT、不存 KV；临时登录态 key（OAuth token）+ email 只放 cookie。
   Worker Secrets：GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET（不写入仓库）。
   ============================================================ */
const OAUTH_AUTHORIZE = "https://github.com/login/oauth/authorize";
const OAUTH_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_EMAILS_URL = "https://api.github.com/user/emails";
const UA = "diaoyunxi-blog";

const COOKIE_KEY = "blog_key";        // 临时登录态 key（GitHub OAuth access_token）
const COOKIE_EMAIL = "blog_email";    // 前端可读，用于展示登录态
const COOKIE_STATE = "blog_oauth_state"; // 一次性 state，防 CSRF
const SESSION_MAX_AGE = 60 * 60 * 8; // 临时 cookie：8 小时
const STATE_MAX_AGE = 600;            // state 有效期：10 分钟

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
    scope: env.GITHUB_OAUTH_SCOPE || "user:email",
  };
}

function callbackUri(origin) {
  return new URL("/oauth", origin).toString();
}

// /auth：带 client_id 与一次性 state 跳到 GitHub 授权页
function handleAuth(request, env) {
  const cfg = oauthConfig(env);
  if (!cfg.clientId || !cfg.clientSecret) {
    return dynText("GitHub OAuth 未配置：请在 Worker Secrets 中设置 GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET", 503, {
      "Content-Type": "text/plain; charset=utf-8",
    });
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
  if (!cfg.clientId || !cfg.clientSecret) {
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

  const headers = dynHeaders({ Location: "/" });
  [
    setCookie(COOKIE_KEY, token, SESSION_MAX_AGE, true),
    setCookie(COOKIE_EMAIL, picked.email, SESSION_MAX_AGE, false),
    clearCookie(COOKIE_STATE),
  ].forEach((c) => headers.append("Set-Cookie", c));
  return new Response(null, { status: 302, headers });
}

// /api/me：前端查登录态，绝不回传 key
function handleMe(request, env) {
  const cookies = parseCookies(request.headers.get("Cookie"));
  const loggedIn = !!(cookies[COOKIE_KEY] && cookies[COOKIE_EMAIL]);
  return dynJson({
    logged_in: loggedIn,
    email: loggedIn ? cookies[COOKIE_EMAIL] : null,
    scope: oauthConfig(env).scope,
  }, 200);
}

// /logout：清掉临时 cookie
function handleLogout() {
  const res = new Response(null, { status: 302, headers: dynHeaders({ Location: "/" }) });
  res.headers.append("Set-Cookie", clearCookie(COOKIE_KEY));
  res.headers.append("Set-Cookie", clearCookie(COOKIE_EMAIL));
  res.headers.append("Set-Cookie", clearCookie(COOKIE_STATE));
  return res;
}

// 读取临时登录态 key（供后续点赞 / 评论 / 新文章 / 进度条轮询接线）
export function loginKey(request) {
  return parseCookies(request.headers.get("Cookie"))[COOKIE_KEY] || "";
}

// 缓存策略（对应 _headers 的路径级规则）
function cacheFor(pathname) {
  if (pathname.startsWith("/assets/")) return "public, max-age=31536000, immutable";
  if (pathname.startsWith("/blog/")) return "public, max-age=3600";
  return null;
}

// 取某条静态资产；ASSETS.fetch 期望绝对 URL，host 不影响匹配
function getAsset(env, request, origin, path) {
  const req = new Request(new URL(path, origin), request);
  return env.ASSETS.fetch(req);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = url.origin;
    const pathname = url.pathname;

    // ---- 扩展点：动态接口在这里分派 ----
    // 别忘了把路径登记进 wrangler.toml 的 [assets].run_worker_first 数组。
    if (pathname === "/auth") return handleAuth(request, env);
    if (pathname === "/oauth") return handleOAuth(request, env);
    if (pathname === "/api/me") return handleMe(request, env);
    if (pathname === "/logout") return handleLogout();

    // 1) /feed → /rss.xml（301）
    if (pathname === "/feed") {
      return Response.redirect(origin + "/rss.xml", 301);
    }

    // 2) 精确匹配资产（根路径归一化为 index.html）
    const want = pathname === "/" ? "/index.html" : pathname;
    let res = await getAsset(env, request, origin, want);
    let status = res.status;

    // 3) 未命中回退：/post/* 走 SPA 外壳，其余走 404
    if (status === 404) {
      if (pathname.startsWith("/post/")) {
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
  },
};
