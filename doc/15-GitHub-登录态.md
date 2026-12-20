# GitHub 登录态

> [← 返回文档目录](../README.md) ｜ 本分册由 README 的「GitHub 登录态与隐私合规」章节拆分而来。

## 当前架构：Worker 只剩 `/oauth`

登录态全部下放浏览器，由 `assets/js/session.js` 直接读写 cookie；`assets/js/gh-api.js`
从 cookie 取 key 直连 GitHub REST API。**Worker 唯一动态端点是 `/oauth`**（OAuth 协议要求
`client_secret` 在服务端换 token），其余 `/api/*` 一律 404 兜底。

| 位置 | 职责 |
|---|---|
| `assets/js/session.js` | 读/写/清三个会话 cookie、生成 OAuth state、拼授权 URL |
| `/auth-config.json` | 构建期静态产物：`oauth_configured`、公开的 `client_id`、`oauth_scope`、`pat_enabled` |
| `worker.js` `/oauth` | 校验 state cookie → 用 `client_secret` 换 token → 302 `/#gh_login_token=...` |
| `assets/js/gh-api.js` | 取 cookie 里的 key 直连 GitHub API（只放内存变量） |

## 两种登录链路

**① Personal Access Token（无需任何站点配置）**

登录弹窗填 PAT → 浏览器直连 `GET /user` 与 `/user/emails` 校验并取已验证主邮箱 →
`BlogSession.set()` 直接写三个 cookie → 刷新页面。classic PAT 建议勾 `user:email` +
`public_repo`；缺 `public_repo` 时提示写操作可能失败，仍允许登录。

**② GitHub OAuth（需管理员配置）**

打开弹窗时前端读 `/auth-config.json`，未配置则 OAuth 选项灰色不可点击。点击已启用的选项 →
`BlogSession.beginOAuth()` 生成 32 位 state 写进普通 cookie，拼出
`github.com/login/oauth/authorize?...` 直接跳转 → GitHub 回调 `/oauth`，Worker 校验 state 并换
token，以 fragment 回传浏览器 → 前端立即 `replaceState` 清 hash，直连 `/user` +
`/user/emails` 校验 → `BlogSession.set()` 写 cookie。

## Cookie

| Cookie | 内容 | 属性 |
|---|---|---|
| `blog_key` | OAuth access_token 或 PAT（临时登录态 key） | Secure / SameSite=Lax / 8h |
| `blog_email` | 已验证主邮箱 | Secure / SameSite=Lax / 8h |
| `blog_login` | GitHub 登录名，供个人页定位自己的归档 | Secure / SameSite=Lax / 8h |
| `blog_oauth_state` | 一次性 CSRF state | Secure / SameSite=Lax / 10min，回调后清除 |

**均为普通 cookie（非 HttpOnly）**：前端要直接读 key 直连 GitHub API，HttpOnly 已无意义
（早期 `/api/token` 把 HttpOnly cookie 回传前端，防护本就已被打折）。按原设计
**不用 JWT、不存 KV 或任何服务端存储**；会话只在浏览器 cookie 中，key 绝不写
localStorage / sessionStorage。点「退出」由前端 `BlogSession.clear()` 清掉全部 cookie。

`blog_login` 在登录时一次性写入，刷新页面零网络请求也不会丢用户名。

## 配置

**PAT 方式无需任何站点配置**：GitHub → Settings → Developer settings → Personal access tokens
生成 classic PAT（`user:email` + `public_repo`）或等价权限的 fine-grained PAT 即可。

**OAuth 方式（可选）**：

1. GitHub → Settings → Developer settings → OAuth Apps → New OAuth App：
   - Homepage URL：`https://blog.diaoyunxi3878.workers.dev/`
   - Authorization callback URL：`https://blog.diaoyunxi3878.workers.dev/oauth`
2. 把 Client ID / Client Secret 配成 **Worker Secrets**（`wrangler secret put` 或
   Cloudflare 控制台）：`GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET`；可选
   `GITHUB_OAUTH_SCOPE`，默认 `user:email public_repo`。
3. 同名 **Actions Secrets** `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` 也要配：
   `deploy-worker.yml` 的构建步骤据此生成 `/auth-config.json`（**只写公开的 Client ID，
   绝不把 Secret 写进 dist**）。可选 Variable `GITHUB_OAUTH_SCOPE` 同步 scope。

两处配置缺一不可：Worker 侧用于换 token，Actions 侧用于让前端知道 OAuth 已可用。

## 安全口径

- 登录态 key 是用户自给的 GitHub token，这是原设计明确接受的取舍。用 Secure /
  SameSite=Lax / 8 小时 / 最小 scope 收敛风险；CSP `script-src` 限定 `self` 与
  `cdn.jsdelivr.net`，若将来引入 XSS 风险较高的第三方脚本，应重新评估。
- 浏览器校验 PAT 后直接写 cookie，Worker 不做令牌真伪校验：伪造 `login` / `email`
  只影响展示，后续写操作一律用 key 调 GitHub API，无效 key 自然失败。
- fragment 不发给服务器，前端立即清掉，令牌不留在地址栏/历史。
- 站点 CSP `connect-src` 含 `https://api.github.com`；GitHub REST API 支持任意源 CORS，
  不要加 `X-GitHub-Api-Version` / `User-Agent`（会令预检失败）。

## 回归

`test_pat_login.mjs`（cookie 读写/属性/编码/清除）、`test_pat_session.mjs`（state 与授权 URL）、
`test_worker.mjs`（`/oauth` 是唯一动态端点、旧 `/api/*` 全 404）、`test_worker_525.mjs`
（Worker 唯一出站是 OAuth 换 token）。
