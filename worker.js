/*
 * worker.js — Cloudflare Workers 入口（Static Assets + OAuth 换 token）
 *
 * 只保留一个动态端点：/oauth（OAuth 协议要求 client_secret 在服务端换 token）。
 * 其余全部由用户端完成：
 *   - PAT / OAuth token 只放浏览器 cookie，前端直接读写（见 assets/js/session.js）
 *   - GitHub REST API 由 assets/js/gh-api.js 直连
 *   - 进度条按线上静态产物判定，Cloudflare deployments 不再查询
 * Worker 零出站（除 github.com/login/oauth/access_token）、零密钥（除 OAuth 两个 Secret）。
 */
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
const OAUTH_TOKEN_URL = "https://github.com/login/oauth/access_token";
const COOKIE_STATE = "blog_oauth_state";

function cookieBase(maxAge) { return `Path=/; Max-Age=${maxAge}; Secure; SameSite=Lax`; }
function clearCookie(name) { return `${name}=; ${cookieBase(0)}`; }
function parseCookies(header) {
  const out = {};
  (header || "").split(";").forEach((part) => {
    const i = part.indexOf("=");
    if (i < 0) return;
    const k = part.slice(0, i).trim();
    if (!k) return;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); }
    catch (_) { out[k] = part.slice(i + 1).trim(); }
  });
  return out;
}
function withHeaders(headers, extra) {
  for (const [k, v] of Object.entries(extra || {})) headers.set(k, v);
  return headers;
}
function dynHeaders(extra) {
  return withHeaders(new Headers(SECURITY_HEADERS), { "Cache-Control": "no-store", ...(extra || {}) });
}
function dynText(body, status, extra) {
  return new Response(body, { status, headers: dynHeaders(extra) });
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
function callbackUri(origin) { return new URL("/oauth", origin).toString(); }

/* 唯一的动态端点：/oauth —— 用 client_secret 换 token，再用 fragment 交回浏览器。
   state 由前端生成并写进普通 cookie（非 HttpOnly），此处只做一致性校验。
   fragment 不发给服务器，前端立即清掉 hash 并把 token 写进自己的 cookie。 */
async function handleOAuth(request, env) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const cookies = parseCookies(request.headers.get("Cookie"));
  if (!code || !state || !cookies[COOKIE_STATE] || state !== cookies[COOKIE_STATE]) {
    return dynText("OAuth state 校验失败或缺少 code，请重新登录。", 400,
      { "Content-Type": "text/plain; charset=utf-8" });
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
    return dynText(`GitHub 换取 token 失败：${tokenData.error_description || tokenData.error || tokenRes.status}`, 502,
      { "Content-Type": "text/plain; charset=utf-8" });
  }
  const headers = dynHeaders({ Location: "/#gh_login_token=" + encodeURIComponent(token) });
  headers.append("Set-Cookie", clearCookie(COOKIE_STATE));
  return new Response(null, { status: 302, headers });
}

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
    // 最后一道防线：异常不冒泡出 fetch handler，否则 Cloudflare 返回 Error 1101
    try {
      return await handleRequest(request, env, origin, pathname);
    } catch (e) {
      console.error(`[worker] 未捕获异常 ${pathname}：${(e && e.stack) || e}`);
      if (pathname.startsWith("/api/") || pathname === "/oauth") {
        return new Response(JSON.stringify({ ok: false, error: "服务暂时不可用，请稍后重试" }), {
          status: 502, headers: dynHeaders({ "Content-Type": "application/json; charset=utf-8" }),
        });
      }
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

async function handleRequest(request, env, origin, pathname) {
  if (pathname === "/oauth") return handleOAuth(request, env);
  // /api/* 已全部下放：明确 404，避免旧缓存前端把 SPA 外壳当 JSON 解析
  if (pathname.startsWith("/api/")) {
    return new Response(JSON.stringify({ ok: false, error: "本站已无服务端 API，请刷新页面加载最新前端" }), {
      status: 404, headers: dynHeaders({ "Content-Type": "application/json; charset=utf-8" }),
    });
  }
  if (pathname === "/feed") return Response.redirect(origin + "/rss.xml", 301);

  const want = pathname === "/" ? "/index.html" : pathname;
  let res = await getAsset(env, request, origin, want);
  let status = res.status;
  if (status === 404) {
    if (pathname.startsWith("/post/") || pathname === "/new" || pathname === "/me") {
      res = await getAsset(env, request, origin, "/index.html");
      status = 200;
    } else {
      res = await getAsset(env, request, origin, "/404.html");
      status = 404;
    }
  }
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) headers.set(k, v);
  const cache = cacheFor(pathname);
  if (cache) headers.set("Cache-Control", cache);
  return new Response(res.body, { status, headers });
}

// 缓存策略（对应 _headers 的路径级规则）
function cacheFor(pathname) {
  // 构建产物：/deploy.json 供 CI 验证部署，/mentions.json 供 /me 看被 @，都必须读最新
  if (["/deploy.json", "/mentions.json", "/structure.json", "/auth-config.json"].includes(pathname))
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
