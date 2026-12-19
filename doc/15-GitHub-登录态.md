> [← 返回文档目录](../README.md) ｜ 对应需求②：右上角「使用 GitHub 登入」→ 弹窗选 OAuth / PAT 任一方式 → 写临时 cookie。

## GitHub 登录态与隐私合规

### 链路

```
右上角「使用 GitHub 登入」(button#login-btn)
   → 打开登录方式弹窗 #login-overlay，同时 GET /api/auth-config
        · 未配置 OAuth App → 「使用 GitHub OAuth 授权」灰色 disabled
        · 已配置 → 可点击
   ├── 方式一 OAuth（/auth）
   │     → worker.js handleAuth：读 Worker Secret 的 client_id，生成一次性 state
   │     → 302 https://github.com/login/oauth/authorize?...&scope=user:email public_repo&state=...
   │     → 用户授权后 GitHub 回调 /oauth?code=...&state=...
   │     → handleOAuth：校验 state → POST 换 access_token → GET /user/emails 取主邮箱
   │          → GET /user 取 login（失败可降级，不阻断登录）
   └── 方式二 PAT（浏览器直连校验 + POST /api/session，主流程）
         → 弹窗内填入 Personal Access Token
         → app.js 的 ghDirect() 由浏览器直连 https://api.github.com/user 与 /user/emails
              （GitHub REST API 支持任意源 CORS、预检允许 Authorization；不加 X-GitHub-Api-Version）
              → 取 login 与已验证主邮箱（emails 失败回退 /user.email）
              → classic PAT 从 x-oauth-scopes 判断缺 public_repo 时给 warning
         → 校验通过后 POST /api/session，Worker 只做格式校验并写 cookie，零外部子请求
   兼容端点 POST /api/login（handlePatLogin）：由 Worker 自身校验 PAT，保留给 CI 自检；
        主流程不用它，因为部分 Cloudflare 边缘节点出站 api.github.com 会稳定 525
   两条链路统一 applySessionCookies：
   → Set-Cookie: blog_key（HttpOnly，临时 key）+ blog_email（前端可读）+ blog_login（GitHub 用户名）
   → OAuth 为 302 回 /；PAT 为 200 JSON，前端刷新页面进入登录态
```

**未配置 OAuth App 时**：弹窗里 OAuth 选项灰显，PAT 选项是唯一可用方式，
`handlePatLogin` 不读 `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`，链路完全独立。
旧缓存的 `app.js` 若还把「登入」直接跳 `/auth`，`/auth` 会返回 503 引导页指向 PAT 登录，
并提示强制刷新加载最新前端；本站 CSS/JS 引用构建时带 `?v=<短哈希>`，正常访问不会撞上这个旧缓存。

**525 与 PAT**：525 是 Cloudflare 边缘出站 TLS 握手失败，不是 PAT 无效、也不是 OAuth 未配置。
它是 zone/节点级确定性差异（`workers.dev` 属于 Cloudflare 管理的 zone，用户改不了出站设置），
所以可能「国内 100% 复现、美国 CI 节点全好」，同节点重试也不会好转。
主流程已改为浏览器直连 GitHub 校验 + `/api/session` 写 cookie，登录这一步不再经 Worker 出站，
因此不会再撞 525；点赞/评论/新文章等仍需 Worker 出站，在受影响节点上依旧可能失败。
详见 README「出站 TLS 握手失败（Error 525）」。

前端 `initAuth()` 调 `/api/me` 判断是否登录并展示邮箱与「退出」；`/logout` 清 cookie。
登出链接带 `data-no-spa`，前端的站内链接拦截器会放行顶层跳转；OAuth 选项由 JS 设置
`window.location.href = "/auth"` 顶层跳转。

### 端点与 Cookie

| 路径 | 作用 |
|---|---|
| `/auth` | 发起 OAuth，跳 GitHub 授权页 |
| `/oauth` | GitHub 回调（OAuth App 的 Authorization callback URL 填 `https://<站点域名>/oauth`） |
| `/api/auth-config` | 返回 `{oauth_configured, oauth_scope, pat_enabled}`，登录弹窗据此禁用 OAuth 选项 |
| `/api/login` | POST `{token}` 用 PAT 登录：校验 `/user`、取邮箱与 login、写 cookie；响应**不回传 token** |
| `/api/me` | 返回 `{logged_in, email, login, scope}`，**绝不回传 key**；`login` 供个人页定位自己的归档 json |
| `/api/love` / `/api/comment` / `/api/new-post` | 用登录态 key 调 GitHub API（见 16-互动与投稿.md） |
| `/api/progress` | 用登录态 key 查 Actions run 判 CI 阶段（见 17-进度条与部署闭环.md） |
| `/logout` | 清除临时 cookie 并回首页 |

| Cookie | 内容 | 属性 |
|---|---|---|
| `blog_key` | GitHub OAuth access_token 或 PAT（临时登录态 key） | HttpOnly / Secure / SameSite=Lax / 8h |
| `blog_email` | 已验证主邮箱 | Secure / SameSite=Lax / 8h |
| `blog_login` | GitHub 登录名，供 `/api/me` 与个人页使用 | Secure / SameSite=Lax / 8h |
| `blog_oauth_state` | 一次性 CSRF state | HttpOnly / Secure / SameSite=Lax / 10min，回调后清除 |

`blog_login` 在登录时一次性写入：`/api/me` 优先读它，**刷新页面不再打 GitHub API**；
旧会话没有该 cookie 时才回退查一次 `/user`（失败降级为空 login，不影响登录态）。
这是「刷新页面偶发 Error 1101」的根治措施之一，见 [README 异常兜底](../README.md)。

按原设计：**不用 JWT、不存 KV 或任何服务端存储**；会话只在浏览器 cookie 中。
`worker.js` 导出 `loginKey(request)`，点赞 / 评论 / 新文章（需求④⑤⑥，见
[16-互动与投稿.md](16-互动与投稿.md)）以及后续进度条轮询（需求⑦）
直接从 cookie 读取该 key 调用 GitHub API，不需要再落盘会话。

### 配置

**PAT 方式无需任何站点配置**：在 GitHub → Settings → Developer settings →
Personal access tokens 生成 classic PAT（勾 `user:email` 与 `public_repo`）或
fine-grained PAT（至少给邮箱读取与对应仓库的写权限），在登录弹窗填入即可。
`public_repo` 用于点赞 / 评论 / 请求新文章所需的 fork、写 fork、创建 Issue、开 PR。

**OAuth 方式（可选，站点管理员配置）**：

1. GitHub → Settings → Developer settings → OAuth Apps → New OAuth App：
   - Homepage URL：`https://blog.diaoyunxi3878.workers.dev/`
   - Authorization callback URL：`https://blog.diaoyunxi3878.workers.dev/oauth`
   - （绑定自定义域名后改成对应域名，两边保持一致）
2. 把 Client ID / Client Secret 配到 **Cloudflare Worker Secrets**（不是 GitHub Actions Secrets）：

```bash
npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET
# 或在 Cloudflare 控制台 → Workers & Pages → blog → Settings → Variables and Secrets
```

可选 `[vars]` / Worker variable：`GITHUB_OAUTH_SCOPE`，默认 `user:email public_repo`
（需求④⑤⑥ 的 fork 仓库、写 fork、创建 Issue、开 PR 都需要 `public_repo`）。
从旧 `user:email` scope 授权过的账号需**退出后重新登入**才会带上新权限。

3. `wrangler.toml` 的 `[assets].run_worker_first` 已登记 `/auth`、`/oauth`、`/logout`、`/api/*`，
   因此 `/api/auth-config` 与 `/api/login` 自动走 Worker，无需改配置；
   未配置两个 Secret 时登录弹窗里 OAuth 选项灰色不可点击、`/auth` 返回 503 提示，
   PAT 登录与站点其余功能不受影响。

### 隐私合规（需求③）

- 页脚「隐私政策」链接指向仓库中的 [doc/14-隐私政策.md](14-隐私政策.md)。
- 首次访问弹窗（`assets/js/app.js` 的 `initPrivacy()`）明确告知：公开 email 地址、
  公开点赞/评论等站内活动记录、登录态仅存临时 cookie；确认后写入
  `localStorage` 的 `blog-privacy-ack-v1`，之后不再弹出。政策实质变更时需同步更新弹窗文案与 key 版本。

### 安全边界

- `state` 用一次性 HttpOnly cookie 校验，不依赖 KV/JWT；
- `blog_key` 是 OAuth token 或 PAT 且存于 cookie，属原设计明确接受的取舍（「虽然很不安全」）：
  已用 HttpOnly、Secure、SameSite=Lax、短时效、最小 scope 收敛风险；PAT 只在提交时经过
  `/api/login`，不写日志、不落服务端存储，前端输入框关闭/刷新即清空；
  用 PAT 登录建议单独生成只含 `user:email` + `public_repo` 的令牌，不用全权限 PAT；
- 若将来引入 XSS 风险较高的第三方脚本，应改用服务端会话或短期签名令牌，不要把 token 放浏览器 cookie。
