> [← 返回文档目录](../README.md) ｜ 本分册由 `README.md` 的「🌐 静态站点（Cloudflare Workers + Static Assets）」章节拆分而来。

## 🌐 静态站点（Cloudflare Workers + Static Assets）

仓库同时是一个**纯静态博客站点**：Agent 只负责往 `blog/` 写 Markdown，站点由前端在运行时读取并渲染，
因此**新增文章不需要改任何前端代码**——推送即上线。

站点部署为一个 **Cloudflare Worker + 静态资产**：`dist/` 经 `wrangler.toml` 的 `[assets]`
挂载，`worker.js` 作为动态入口保留备用。**绝大多数请求根本不会进 Worker**——
静态文件由边缘直出，免费且不限量。与旧 Pages 部署的关键差别：

| Pages | Workers |
|---|---|
| `pages_build_output_dir` | `[assets].directory = "dist"` |
| Pages Functions 先于静态资产执行 | 默认资产优先；只有 `run_worker_first` 列出的动态路径先跑 Worker |
| 自动识别 `index.html` / `404.html` | 显式声明 `not_found_handling = "single-page-application"`：未命中资产由资产层直出 `index.html`（SPA 回退），不进 Worker；Worker 内取资产还需 `[assets].binding = "ASSETS"` |
| `_headers` / `_redirects` | Workers 原生同样支持，两个文件保留在 `dist/` 中 |

> ✅ `_headers` / `_redirects` 在 Workers 静态资产里**依然原生生效**，
> 安全头、`/feed` 跳转、`/post/*` SPA 回退与 404 都由资产层处理，不需要跑 Worker。
> `worker.js` 保留这些分支只是给动态路径做兜底。

### 架构

```
浏览器
 ├── GET /                    → index.html（唯一 HTML 外壳）
 ├── GET /posts.json          → build.mjs 生成的文章索引（每篇含 similar 前 2 个 slug）
 ├── GET /similarity.json     → build.mjs 生成的标签距离矩阵（构建时算好，不含自己）
 ├── GET /mentions.json       → build.mjs 扫全站互动数据生成的被 @ 全局索引（/me 按 login 过滤）
 ├── GET /history.json        → build.mjs 生成的文章版本历史索引（见 21-文章版本历史.md）
 ├── GET /history/<hash>.json → 某文件历次提交的 md 原文快照
 ├── GET /blog/<分类>/<主题>/cn.md → 原始 Markdown（运行时按需拉取）
 ├── GET /blog/<slug>/interactions.json → 该文章的点赞 / 评论数据
 ├── GET /blog/<slug>/meta.json → 该文章的元数据（优化③，构建生成）
 ├── GET /interactions/users/<login>.json → 该用户的互动归档（优化①）
 ├── GET /auth /oauth /logout → Worker：GitHub OAuth 登录态
 ├── GET /api/auth-config     → Worker：登录方式可用性（OAuth 是否配置）
 ├── POST /api/session        → Worker：浏览器直连校验 PAT 后写临时 cookie（零出站）
 ├── POST /api/login          → /api/session 兼容别名（CI 自检用）
 ├── GET /api/me              → Worker：当前登录态（纯读 cookie，不含 key）
 ├── GET /api/token           → Worker：把 cookie 里的 key 回传同源前端（零出站）
 ├── GET /api/progress        → Worker：Cloudflare 部署状态（ci 参数由前端传入，需求⑦）
 ├── POST /api/love /comment /new-post → 410：已下放浏览器
 ├── 浏览器直连 api.github.com → gh-api.js：登录校验 / 互动 / 投稿 / Actions 轮询
 ├── GET /deploy.json         → 构建写入的部署版本（sha / 时间 / run_id），CI 据此验证线上产物
 ├── POST edge.microsoft.com/translate/translatetext → 浏览器直连客户端翻译通道（仅单语文章，见 20-单语文章机器翻译.md）
 ├── GET /new /me             → 请求新文章页 / 个人页（SPA 回退）
 └── 渲染：marked + DOMPurify + highlight.js + KaTeX
```

- **全外链**：HTML 通过 `<link>` / `<script src>` 引用 `assets/` 下的样式与脚本，无内联样式表；
  渲染依赖走 CDN（marked / DOMPurify / highlight.js / KaTeX）。
  `app.js` 的 `ensureStrictTilde()` 禁用 marked 12 的单波浪线删除线（单 `~` 表示「约」，
  否则成对 `~` 会把大段文字误划掉），双 `~~` 删除线仍可用，见 README「Markdown 渲染口径」。
- **样式分离**：`assets/css/base.css` 管整页与组件，`assets/css/markdown.css` 专管 Markdown 正文排版。
- **路由**：真实路径（`/`、`/post/<中文分类>/<中文主题>/`），由
  `[assets].not_found_handling = "single-page-application"` 做 SPA 回退（`_redirects` 只保留 `/feed → /rss.xml`）；
  链接走 History API，中键/新标签页打开等原生行为不受影响。
- **交互**：站内搜索、分类筛选、文章目录（TOC）、代码一键复制、阅读进度、上下篇导航、明暗主题、中英切换、GitHub 登入（OAuth / PAT 二选一）、首次访问隐私确认弹窗、点赞、评论、请求新文章、部署进度条、个人页、猜你想看、单语文章机器翻译。
- **树形导航栏**：首页主导航与文章页左侧栏共用同一个组件，按「根节点 → 分类 → 年份 → 文章」分组，每层带文章数徽标，文章行展示日期、标签与阅读时长；支持「全部展开 / 全部折叠」与当前文章高亮。配色全部沿用主题变量，图片只描述形状。

### 构建

```bash
npm run build     # = node build.mjs
```

`build.mjs` 会：扫描 `blog/` 下的 `cn.md` / `en.md` → 解析 front matter → 生成
`dist/posts.json`（文章索引，站点据此渲染列表与树形导航，含 `meta` / `similar` 字段）、`dist/similarity.json`、`dist/mentions.json`、`dist/history.json` 与 `dist/history/`、`dist/rss.xml`、`dist/sitemap.xml`、`dist/robots.txt`
→ 拷贝 `index.html` / `assets/` / `blog/`（含各文章 `interactions.json`）/ `interactions/`（用户归档）/ `_headers` / `_redirects` 到 `dist/`
→ `extractMeta()` 把每篇 front matter 抽成 `dist/blog/<slug>/meta.json`，dist 内 md 覆写为纯正文（优化③，见 18-数据结构与性能.md）
→ `computeSimilarity()` 用 front matter 的 `tags` 算每篇与其它各篇的 Jaccard 距离，写入 `dist/similarity.json`（猜你想看，见 19-猜你想看.md）
→ `buildMentions()` 扫 `interactions.json` 的 `comment.mentions`（历史评论回退解析 `text`），写入 `dist/mentions.json`（评论区 @，见 16-互动与投稿.md）
→ `buildHistory()` 由 `git log --follow --full-history` + `git show` 生成 `dist/history.json` 与 `dist/history/*.json`（需 checkout `fetch-depth: 0`，见 21-文章版本历史.md）
→ `deployInfo()` 用 CI 显式传入的 `DEPLOY_SHA`（= `github.sha`）写 `dist/deploy.json`，并把页脚最底部占位的「部署提交 dev」注入为本次提交的短哈希与部署时间（完整 sha 放 `title`）
→ `versionAssets()` 给 `index.html` / `404.html` 中本站 CSS/JS 引用加 `?v=<短哈希>`：
  `/assets/*` 是 `immutable`，URL 不带版本会让老用户一直用旧缓存的 `app.js`，
  出现「未配 OAuth 时看不到 PAT 登录」；`/assets/js/*`、`/assets/css/*` 另在 `_headers` 与
  `worker.js` 的 `cacheFor` 两处设为 `max-age=0, must-revalidate` 双保险。

> `dist/` 即 Workers 的静态资产目录。仓库里保留了一份快照，但每次部署前都会先跑
> `node build.mjs` 重新生成，**新文章会自动进入索引**。

### 部署到 Cloudflare Workers

**方式一（推荐，CI 自动部署）**：已内置 `.github/workflows/deploy-worker.yml`。在仓库
Settings → Secrets and variables 配置 `CLOUDFLARE_API_TOKEN`（需 Workers Scripts 编辑权限）与
`CLOUDFLARE_ACCOUNT_ID` 后，`main` 每次推送都会自动构建并执行 `wrangler deploy`。
未配置这两个 Secret 时该 workflow 会安全跳过，不会让主分支 CI 变红。
`[assets]` + `run_worker_first` 数组需要较新的 wrangler（v3.87+ / 推荐 v4）；若 CI 报配置不支持，
在 `deploy-worker.yml` 的 `cloudflare/wrangler-action@v3` 上补 `with: wranglerVersion: "4"`。

**方式二（手动）**：

```bash
npm install
SITE_URL=https://你的域名 npm run deploy   # = node build.mjs && wrangler deploy
```

> `wrangler.toml` 的 `name = "blog"`，部署目标就是账户里已存在的 `blog` Worker
> （2026-11-08 创建的旧 Worker，会被本次部署覆盖）。默认地址为
> `https://blog.diaoyunxi3878.workers.dev`，`build.mjs` 的默认 `SITE_URL` 已与之对齐。
> 绑定自定义域名后请把 Actions Variable `SITE_URL` 设为该域名，否则 RSS / sitemap 仍指向 workers.dev 地址。
> GitHub OAuth App 的回调也要用同一个域名：`https://<站点域名>/oauth`。

### 请求计费与扩展 Worker 功能

Workers 的计费单位是「**Worker 脚本被调用的次数**」，不是 HTTP 请求总数。

| 请求类型 | 是否跑 Worker | 计费 |
|---|---|---|
| 命中 `dist/` 的静态文件（HTML/CSS/JS/图片/Markdown） | ❌ | 免费、不限量 |
| `_redirects` / `_headers` / `404-page` 处理的请求 | ❌ | 免费、不限量 |
| `run_worker_first` 列出的动态路径 | ✅ | 计入 Worker 请求数 |
| 未命中资产、需动态兜底的请求 | ✅ | 计入 Worker 请求数 |

免费版 10 万次/天（UTC 重置），付费版 $5/月含 1000 万次/月，超出 $0.30/百万次。
**不要**把 `run_worker_first` 改回 `true`：那会让每个 CSS、每张图片都变成一次计费调用，
一次页面打开十几个；免费版超额后这些请求还会直接返回 429 而不是退回静态资产，等于站点挂掉。

**已上线的动态路径**：`/auth`、`/oauth`、`/logout`、`/api/*` 已登记在
`wrangler.toml` 的 `[assets].run_worker_first`，由 `worker.js` 顶部「扩展点」分派
（`/api/me` 登录态，`/api/auth-config` 登录方式可用性，`/api/session` 与
`/api/login` 会话写入，`/api/token` 回传 key，`/api/progress` Cloudflare 部署状态查询，
旧互动端点返回 410）。**Worker 不再访问 `api.github.com`**，GitHub API 全部由浏览器
`assets/js/gh-api.js` 直连。`/new`、`/me`、`/post/*` 未命中资产时由资产层的
`single-page-application` 直接回 `index.html`，无需进 Worker（Worker 内另有 ASSETS binding 兜底）。
GitHub 登录态链路见 [15-GitHub-登录态.md](15-GitHub-登录态.md)，
互动写入链路见 [16-互动与投稿.md](16-互动与投稿.md)，
进度条轮询见 [17-进度条与部署闭环.md](17-进度条与部署闭环.md)。

**后续要加功能**（计数器、评论、订阅、动态 API 等）：

1. 在 `wrangler.toml` 的 `[assets].run_worker_first` 数组里登记路径。由于
   `not_found_handling = "404-page"` 会先接住未命中资产的请求，且默认资产优先会绕过 Worker，
   这一步对动态路径是必须的（作用于已存在的静态资产路径如 `/blog/*.md` 时同样必须）。
2. 在 `worker.js` 的 `fetch()` 顶部「扩展点」按 `url.pathname` 分派，需要静态文件时用
   `env.ASSETS.fetch()` 取回。
3. 需要绑定 KV / D1 / R2 / 环境变量时，加在 `wrangler.toml` 顶层；Worker Secret 用
   `npx wrangler secret put`，`worker.js` 通过 `env` 读取（当前登录态用 `GITHUB_CLIENT_*`）。

### 本地预览

```bash
npm install
npm run dev       # = node build.mjs && wrangler dev
# 或：npm run build && python3 -m http.server -d dist
```

### 修改站点外观

- 配色、字号、间距、组件 → `assets/css/base.css`（顶部 `:root` 即设计令牌）
- 正文排版（表格、代码块、公式）→ `assets/css/markdown.css`
- 交互逻辑 → `assets/js/app.js`
- 首页 / 文章页树形导航栏 → `assets/js/app.js` 的 `renderNavBar()` / `bindNavBar()` 与 `assets/css/base.css` 的 `.nav-bar` 段
- 站点标题 / 描述 / 默认域名 → `index.html` 与 `build.mjs` 顶部的 `SITE_URL`
- 动态功能（接口、鉴权、计数、A/B）→ `worker.js` 的「扩展点」+ `wrangler.toml` 的 `run_worker_first`
