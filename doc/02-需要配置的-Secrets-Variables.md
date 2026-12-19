> [← 返回文档目录](../README.md) ｜ 本分册由 `README.md` 的「需要配置的 Secrets / Variables」章节拆分而来。

## 需要配置的 Secrets / Variables

| 名称 | 位置 | 必填 | 说明 |
|---|---|---|---|
| `LLM_BASE_URL` | Secrets | ✅ | OpenAI 兼容地址，当前 `https://apihub.agnes-ai.com/v1` |
| `LLM_API_KEY` | Secrets | ✅ | 模型 Key |
| `LLM_MODEL` | Variables | 推荐 | 当前 `agnes-3.0-flash`，必须支持 function calling |
| `MAX_429_RETRIES` | Variables | 可选 | 429 最大退避次数，默认 5（等待 2/4/8/16/32s） |
| `BASE_BACKOFF` | Variables | 可选 | 首次退避秒数，默认 2 |
| `SEARCH_API_KEY` | Secrets | 可选 | 配了走 Tavily，不配回退 DuckDuckGo / Bing |
| `SEARCH_PROVIDER` | Variables | 可选 | `auto` / `tavily` / `serper` / `brave` / `ddg` / `bing` |
| `BLOG_DIR` | Variables | 可选 | 默认 `blog` |
| `MAX_ROUNDS` | Variables | 可选 | Agent 最大工具轮数，默认 16 |
| `MAX_ATTEMPTS` | Variables | 可选 | Agent 整轮重跑次数上限，默认 2（即失败最多再跑一次） |
| `MERGE_METHOD` | Variables | 可选 | PR 自动合并方式：`squash`（默认）/ `merge` / `rebase` |
| `DELETE_BRANCH` | Variables | 可选 | 自动合并后是否删除源分支，默认 `true` |
| `ABORT_ON_CONFLICT` | Variables | 可选 | PR 冲突时放弃合并并留言，默认 `true` |
| `CLOUDFLARE_API_TOKEN` | Secrets | 部署用 | Cloudflare API Token（需 **Workers Scripts 编辑**权限，不是 Pages 权限） |
| `CLOUDFLARE_ACCOUNT_ID` | Secrets | 部署用 | Cloudflare Account ID |
| `SITE_URL` | Variables | 推荐 | RSS / sitemap 根地址；当前 `https://blog.diaoyunxi3878.workers.dev`，绑定自定义域名后改之 |
| `GITHUB_CLIENT_ID` | Worker Secret | 登录用（OAuth 可选） | GitHub OAuth App 的 Client ID；不配则登录弹窗里 OAuth 灰显，仍可用 PAT 登录 |
| `GITHUB_CLIENT_SECRET` | Worker Secret | 登录用（OAuth 可选） | GitHub OAuth App 的 Client Secret；同上 |
| `GITHUB_OAUTH_SCOPE` | Worker Variable | 可选 | 默认 `user:email public_repo`（点赞/评论/新文章需要 fork 与写权限） |
| `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` | Worker Secret / Variable | 进度条用 | Worker 侧代查部署状态；或 `CLOUDFLARE_GLOBAL_API_KEY` + `CLOUDFLARE_EMAIL` |
| `CLOUDFLARE_WORKER_NAME` | Worker Variable | 可选 | 查部署用，默认 `blog` |

> 前几行是 **GitHub Actions 的 Secrets / Variables**；`GITHUB_CLIENT_*` 属于
> **Cloudflare Worker Secrets**，用 `npx wrangler secret put <名称>` 或在 Cloudflare 控制台配置，
> 不写进仓库、也不放在 Actions 里。这两个 Secret 只影响 OAuth 方式：
> 未配置时登录弹窗里 OAuth 选项灰色不可点击，可直接用 PAT 登录，无需创建 OAuth App。
> OAuth App 的回调地址与两种登录链路见 [15-GitHub-登录态.md](15-GitHub-登录态.md)。
>
> 同名的 `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` 在 **Actions** 里用于 `wrangler deploy`，
> 在 **Worker** 里用于进度条查部署状态。Worker 侧无需手动配置：
> `deploy-worker.yml` 每次部署成功后会用 Actions 的 Token 调 `.github/ci/sync_worker_secrets.py`
> 自动同步到 `blog` Worker。未同步成功时进度条按 CI 成功近似判定，
> 见 [17-进度条与部署闭环.md](17-进度条与部署闭环.md)。
>
> `CLOUDFLARE_WORKER_NAME` 是进度条查 deployments 用的 script 名，默认 `blog`，
> 必须与 `wrangler.toml` 的 `name` 一致。
>
> 单语文章的机器翻译走浏览器直连的 `client.edge` 通道，**不需要任何 Secret / Variable**；
> 只需 `_headers` 与 `worker.js` 的 CSP `connect-src` 放行 `https://edge.microsoft.com`（已配置），
> 见 [20-单语文章机器翻译.md](20-单语文章机器翻译.md)。
