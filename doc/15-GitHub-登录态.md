> [← 返回文档目录](../README.md) ｜ 对应需求②：右上角「使用 github 登入」→ worker.js 携 secret → 跳鉴权页 → /oauth 拿 email → 写临时 cookie。

## GitHub 登录态与隐私合规

### 链路

```
右上角「使用 GitHub 登入」(href=/auth)
   → worker.js handleAuth：读 Worker Secret 的 client_id，生成一次性 state
   → 302 https://github.com/login/oauth/authorize?...&scope=user:email public_repo&state=...
   → 用户授权后 GitHub 回调 /oauth?code=...&state=...
   → worker.js handleOAuth：校验 state → POST 换 access_token → GET /user/emails 取主邮箱
        → GET /user 取 login（失败可降级，不阻断登录）
   → Set-Cookie: blog_key（HttpOnly，临时 key）+ blog_email（前端可读）+ blog_login（GitHub 用户名）
   → 302 回 /
```

前端 `initAuth()` 调 `/api/me` 判断是否登录并展示邮箱与「退出」；`/logout` 清 cookie。
登录/登出链接带 `data-no-spa`，前端的站内链接拦截器会放行顶层跳转。

### 端点与 Cookie

| 路径 | 作用 |
|---|---|
| `/auth` | 发起 OAuth，跳 GitHub 授权页 |
| `/oauth` | GitHub 回调（OAuth App 的 Authorization callback URL 填 `https://<站点域名>/oauth`） |
| `/api/me` | 返回 `{logged_in, email, login, scope}`，**绝不回传 key**；`login` 供个人页定位自己的归档 json |
| `/api/love` / `/api/comment` / `/api/new-post` | 用登录态 key 调 GitHub API（见 16-互动与投稿.md） |
| `/api/progress` | 用登录态 key 查 Actions run 判 CI 阶段（见 17-进度条与部署闭环.md） |
| `/logout` | 清除临时 cookie 并回首页 |

| Cookie | 内容 | 属性 |
|---|---|---|
| `blog_key` | GitHub OAuth access_token（临时登录态 key） | HttpOnly / Secure / SameSite=Lax / 8h |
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

3. `wrangler.toml` 的 `[assets].run_worker_first` 已登记 `/auth`、`/oauth`、`/logout`、`/api/*`；
   未配置两个 Secret 时 `/auth` 返回 503 提示，`/api/me` 正常返回未登录，站点其余功能不受影响。

### 隐私合规（需求③）

- 页脚「隐私政策」链接指向仓库中的 [doc/14-隐私政策.md](14-隐私政策.md)。
- 首次访问弹窗（`assets/js/app.js` 的 `initPrivacy()`）明确告知：公开 email 地址、
  公开点赞/评论等站内活动记录、登录态仅存临时 cookie；确认后写入
  `localStorage` 的 `blog-privacy-ack-v1`，之后不再弹出。政策实质变更时需同步更新弹窗文案与 key 版本。

### 安全边界

- `state` 用一次性 HttpOnly cookie 校验，不依赖 KV/JWT；
- `blog_key` 是 OAuth token 且存于 cookie，属原设计明确接受的取舍（「虽然很不安全」）：
  已用 HttpOnly、Secure、SameSite=Lax、短时效、最小 scope 收敛风险；
- 若将来引入 XSS 风险较高的第三方脚本，应改用服务端会话或短期签名令牌，不要把 token 放浏览器 cookie。
