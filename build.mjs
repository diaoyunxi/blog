/* ============================================================
   build.mjs — 静态站构建脚本（Node 原生，无依赖）
   作用：扫描 blog/ 下的 cn.md / en.md，解析 front matter，
        生成 dist/posts.json、dist/rss.xml、dist/sitemap.xml，
        并把站点文件打包进 dist/（Workers Static Assets 目录）。
   优化③：构建阶段把每篇 md 开头的 front matter 抽成同目录 meta.json，
        dist 里的 md 只留纯正文；源码 blog/ 保持不动（Agent 仅能写 .md）。
   猜你想看：基于 md front matter 的 tags 计算「每篇 ↔ 其它各篇」的 Jaccard 距离
        （不与自己算），全量写入 dist/similarity.json，前端取前 2 个展示。
   评论区 @：扫全站 interactions.json 的 comment.mentions（历史数据回退解析 text），
        生成 dist/mentions.json 全局索引，/me 按登录名读取自己被 @ 的记录。
   每次 push 由 CI 重新运行，自动纳入新增文章与互动数据。
   ============================================================ */
import { readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync, existsSync, statSync, rmSync } from "node:fs";
import { join, dirname, relative, extname, sep } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;
const DIST = join(ROOT, "dist");
const BLOG = join(ROOT, "blog");

// 站点根地址（部署到 Cloudflare Pages 后按需修改，例如 https://你的域名）
const SITE_URL = process.env.SITE_URL || "https://blog.diaoyunxi3878.workers.dev";
const SITE_TITLE = "diaoyunxi · 博客";
const SITE_DESC = "由 Issue 驱动的 AI 双语博客";

/* ---------- 递归列举文件 ---------- */
function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/* ---------- 解析 front matter ---------- */
function parseFrontMatter(text) {
  const fm = {};
  if (!text.startsWith("---")) return fm;
  const end = text.indexOf("\n---", 3);
  if (end === -1) return fm;
  const block = text.slice(3, end).trim();
  for (const line of block.split("\n")) {
    const m = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    let key = m[1], val = m[2].trim();
    if (val.startsWith("[") && val.endsWith("]")) {
      fm[key] = val.slice(1, -1).split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    } else {
      fm[key] = val.replace(/^["']|["']$/g, "");
    }
  }
  return fm;
}

/* ---------- 生成文章索引 ---------- */
function buildPosts() {
  const files = walk(BLOG);
  const byDir = {}; // dir -> { cn, en }
  for (const f of files) {
    if (extname(f) !== ".md") continue;
    const base = relative(BLOG, f);
    const dir = dirname(base);
    const name = base.slice(dir.length + 1);
    if (name === "cn.md") (byDir[dir] = byDir[dir] || {}).cn = "/blog/" + base;
    else if (name === "en.md") (byDir[dir] = byDir[dir] || {}).en = "/blog/" + base;
  }

  const posts = [];
  for (const dir of Object.keys(byDir)) {
    const entry = byDir[dir];
    const primary = entry.cn || entry.en;
    const text = readFileSync(join(BLOG, primary.replace(/^\/blog\//, "")), "utf8");
    const fm = parseFrontMatter(text);
    const segs = dir.split("/");
    posts.push({
      slug: dir,
      category: segs.slice(0, -1).join(" / ") || segs[0],
      title: fm.title || segs[segs.length - 1],
      date: fm.date || "",
      tags: fm.tags || [],
      summary: fm.summary || "",
      lang: fm.lang || "zh-CN",
      source_issue: fm.source_issue || "",
      cn: entry.cn || null,
      en: entry.en || null,
      // 优化③：构建后该文章元数据会落到这里，前端/外部可直接按篇读取
      meta: "/blog/" + dir + "/meta.json",
    });
  }
  posts.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
  return posts;
}

/* ---------- 猜你想看：基于 tags 的文章距离（构建时全量计算） ----------
   - 距离 = Jaccard 距离：1 - |A∩B| / |A∪B|（A、B 为两篇文章的标签集合）
   - 只与其它文章算，明确跳过自己；无标签 / 无并集时距离为 1（最远）
   - 同距离时的稳定次序：共享标签多 → 分类路径重合多 → 日期新 → slug 字典序
   - 结果写入 dist/similarity.json：每篇对应「所有其它文章」的有序距离列表，
     前端只取前 2 个；posts.json 另存 similar（前 2 个 slug）便于外部消费。 */
function tagSet(post) {
  const m = new Map();
  for (const raw of Array.isArray(post.tags) ? post.tags : []) {
    const s = String(raw || "").trim();
    if (!s) continue;
    const key = s.toLowerCase();
    if (!m.has(key)) m.set(key, s); // key 用于比较，value 保留原文用于展示
  }
  return m;
}

function commonPathSegments(a, b) {
  const x = String(a || "").split("/");
  const y = String(b || "").split("/");
  let n = 0;
  while (n < x.length && n < y.length && x[n] === y[n]) n++;
  return n;
}

function computeSimilarity(posts) {
  const sets = posts.map(tagSet);
  const matrix = {};
  for (let i = 0; i < posts.length; i++) {
    const a = posts[i], sa = sets[i];
    const rows = [];
    for (let j = 0; j < posts.length; j++) {
      if (i === j) continue; // 不与自己算
      const b = posts[j], sb = sets[j];
      let inter = 0;
      const shared = [];
      for (const [k, label] of sa) {
        if (sb.has(k)) { inter++; shared.push(label); }
      }
      const union = sa.size + sb.size - inter;
      const distance = union > 0 ? 1 - inter / union : 1;
      rows.push({
        slug: b.slug,
        distance: Math.round(distance * 10000) / 10000,
        shared_tags: shared,
        _inter: inter,
        _path: commonPathSegments(a.slug, b.slug),
        _date: b.date || "",
      });
    }
    rows.sort((x, y) =>
      x.distance - y.distance ||
      y._inter - x._inter ||
      y._path - x._path ||
      (y._date || "").localeCompare(x._date || "") ||
      x.slug.localeCompare(y.slug, "zh-Hans-CN")
    );
    matrix[a.slug] = rows.map((r) => ({
      slug: r.slug, distance: r.distance, shared_tags: r.shared_tags,
    }));
  }
  return matrix;
}

/* ---------- 生成目录树 ----------
   树结构与 blog/ 下的真实目录一一对应：
     - 目录里直接有 cn.md/en.md → 该节点本身也是一篇文章（node.post 非空）
     - 目录里还有子目录 → 该节点同时是「分类」和「文章」
       （细分型子文章就挂在它下面，这是允许的嵌套）
   前端据此渲染 tree 视图。 */
function buildTree(posts) {
  const index = Object.create(null);
  const root = { name: "", path: "", post: null, children: [], count: 0 };
  index[""] = root;

  for (const p of posts) {
    const segs = p.slug.split("/").filter(Boolean);
    let parentPath = "";
    let node = root;
    for (let i = 0; i < segs.length; i++) {
      const path = segs.slice(0, i + 1).join("/");
      if (!index[path]) {
        node = { name: segs[i], path, post: null, children: [], count: 0 };
        index[path] = node;
        index[parentPath].children.push(node);
      } else {
        node = index[path];
      }
      parentPath = path;
    }
    node.post = p;
  }

  // 统计每棵子树下的文章数
  (function countAll(n) {
    let c = n.post ? 1 : 0;
    for (const ch of n.children) c += countAll(ch);
    n.count = c;
    return c;
  })(root);

  // 排序：先按是否有子目录（纯文章节点靠前），再按名称
  (function sortAll(n) {
    n.children.sort((a, b) => {
      const af = a.children.length ? 1 : 0;
      const bf = b.children.length ? 1 : 0;
      if (af !== bf) return af - bf;
      return a.name.localeCompare(b.name, "zh-Hans-CN");
    });
    n.children.forEach(sortAll);
  })(root);

  return root.children;
}

/* ---------- 生成 RSS ---------- */
function buildRss(posts) {
  const items = posts.map((p) => {
    const link = `${SITE_URL}/post/${p.slug.split("/").map(encodeURIComponent).join("/")}/`;
    return `    <item>
      <title>${escapeXml(p.title)}</title>
      <link>${escapeXml(link)}</link>
      <guid isPermaLink="false">${escapeXml(p.slug)}</guid>
      <pubDate>${p.date ? new Date(p.date).toUTCString() : ""}</pubDate>
      <description>${escapeXml(p.summary || "")}</description>
    </item>`;
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${escapeXml(SITE_TITLE)}</title>
    <link>${escapeXml(SITE_URL)}</link>
    <description>${escapeXml(SITE_DESC)}</description>
    <language>zh-CN</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
${items}
  </channel>
</rss>`;
}

/* ---------- 生成 Sitemap ---------- */
function buildSitemap(posts) {
  const urls = [`<url><loc>${escapeXml(SITE_URL)}/</loc></url>`].concat(
    posts.map((p) => `<url><loc>${escapeXml(SITE_URL)}/post/${p.slug.split("/").map(encodeURIComponent).join("/")}/</loc></url>`)
  ).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>`;
}

function escapeXml(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c])
  );
}

/* ---------- 优化③：front matter → meta.json ----------
   只在构建产物 dist/ 上做：解析 dist/blog 下各 cn.md / en.md 开头的 YAML front matter，
   写成同目录 meta.json，md 覆写为纯正文。源码 blog/ 不动，
   这样 Agent 仍只写 .md（改动白名单不变），而产物结构更清晰。 */
function stripFrontMatter(text) {
  if (!text.startsWith("---")) return text;
  const end = text.indexOf("\n---", 3);
  if (end === -1) return text;
  return text.slice(end + 4).replace(/^[\r\n]+/, "");
}

function extractMeta() {
  const blogDist = join(DIST, "blog");
  const files = walk(blogDist).filter((f) => /(^|\/)cn\.md$|(^|\/)en\.md$/.test(f));
  const dirs = [...new Set(files.map(dirname))];
  for (const dir of dirs) {
    const cn = join(dir, "cn.md"), en = join(dir, "en.md");
    const primary = existsSync(cn) ? cn : en;
    const text = readFileSync(primary, "utf8");
    const fm = parseFrontMatter(text);
    const slug = relative(blogDist, dir).split(sep).join("/");
    const meta = {
      slug,
      title: fm.title || slug.split("/").pop(),
      date: fm.date || "",
      lang: fm.lang || "zh-CN",
      tags: fm.tags || [],
      summary: fm.summary || "",
      source_issue: fm.source_issue || "",
      cn: existsSync(cn) ? "/blog/" + slug + "/cn.md" : null,
      en: existsSync(en) ? "/blog/" + slug + "/en.md" : null,
    };
    writeFileSync(join(dir, "meta.json"), JSON.stringify(meta, null, 2) + "\n", "utf8");
    for (const f of [cn, en]) {
      if (!existsSync(f)) continue;
      const raw = readFileSync(f, "utf8");
      const body = stripFrontMatter(raw);
      if (body !== raw) writeFileSync(f, body, "utf8");
    }
  }
  return dirs.length;
}

/* ---------- 拷贝文件到 dist ---------- */
function copyToDist() {
  if (existsSync(DIST)) rmSync(DIST, { recursive: true, force: true });
  mkdirSync(DIST, { recursive: true });

  const copyList = ["index.html", "404.html", "assets", "blog", "interactions", "_headers", "_redirects"];
  for (const item of copyList) {
    const src = join(ROOT, item);
    if (!existsSync(src)) continue;
    const st = statSync(src);
    if (st.isDirectory()) copyDir(src, join(DIST, item));
    else copyFileSync(src, join(DIST, item));
  }
}
function copyDir(src, dest) {
  mkdirSync(dest, { recursive: true });
  for (const name of readdirSync(src)) {
    if (name.startsWith(".")) continue;
    const s = join(src, name), d = join(dest, name);
    if (statSync(s).isDirectory()) copyDir(s, d);
    else copyFileSync(s, d);
  }
}

/* ---------- 部署版本：CI 构建时写入 commit hash，供页面底部展示与 CI 验证 ---------- */
function deployInfo() {
  // 优先用 workflow 显式传入的 DEPLOY_*（github.sha / github.run_id 等上下文），
  // 再回退 GITHUB_* 默认变量；都没有时本地构建回退到 git HEAD。
  const pick = (...names) => names.map((n) => (process.env[n] || "").trim()).find(Boolean) || "";
  let sha = pick("DEPLOY_SHA", "GITHUB_SHA");
  if (!sha) {
    try { sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim(); }
    catch (_) { /* 不在 git 仓库内时保持占位 */ }
  }
  sha = sha || "dev";
  return {
    sha,
    short: sha === "dev" ? "dev" : sha.slice(0, 7),
    deployed_at: new Date().toISOString(),
    repository: pick("DEPLOY_REPOSITORY", "GITHUB_REPOSITORY") || "diaoyunxi/blog",
    run_id: pick("DEPLOY_RUN_ID", "GITHUB_RUN_ID"),
    run_number: pick("DEPLOY_RUN_NUMBER", "GITHUB_RUN_NUMBER"),
    workflow: pick("DEPLOY_WORKFLOW", "GITHUB_WORKFLOW"),
    note: "由 deploy-worker.yml 构建写入；CI 站点自检据此确认线上产物与本次提交一致",
  };
}

function writeDeployInfo(info) {
  writeFileSync(join(DIST, "deploy.json"), JSON.stringify(info, null, 2) + "\n", "utf8");
  // 把页脚占位替换成本次部署的提交哈希（dist 快照里保留 "dev" 占位，CI 构建后注入真值）
  const p = join(DIST, "index.html");
  let html = readFileSync(p, "utf8");
  html = html.replace(/(<span id="deploy-sha"[^>]*)>[^<]*(<\/span>)/,
    (m, open, close) => `${open.replace(/ title="[^"]*"/, "")} title="${info.sha}">${info.short}${close}`);
  html = html.replace(/(<span id="deploy-time"[^>]*)>[^<]*(<\/span>)/,
    (m, open, close) => `${open}>${info.deployed_at.replace("T", " ").replace(/\.\d+Z$/, " UTC")}${close}`);
  html = versionAssets(html, info.short);
  writeFileSync(p, html, "utf8");
  // 404 外壳同样引用 assets，需一并版本化
  const p404 = join(DIST, "404.html");
  if (existsSync(p404)) writeFileSync(p404, versionAssets(readFileSync(p404, "utf8"), info.short), "utf8");
  console.log(`🔖 部署版本：${info.short}（${info.sha}），静态资源引用已带版本参数`);
}

// 给 index.html / 404.html 里的本站 CSS/JS 引用加 ?v=<短哈希>。
// /assets/* 的 Cache-Control 是 immutable，URL 不带版本时老用户浏览器会一直用旧缓存的
// app.js（例如还停留在只有 OAuth 登录的版本），导致「没配 OAuth 时看不到 PAT 登录」。
// 每次部署短哈希变化 → 引用 URL 变化 → 缓存必然失效，同时保留 immutable 的性能收益。
function versionAssets(html, ver) {
  if (!ver || ver === "dev") return html;
  return html.replace(/((?:src|href)=")(\/assets\/[^"?]+)(\?[^"]*)?(")/g,
    (m, open, path, query, close) => `${open}${path}?v=${ver}${close}`);
}


/* ---------- 被 @ 全局索引（构建时生成，供 /me 按 login 过滤） ---------- */
const MENTION_RE = /(^|[^A-Za-z0-9._%+-])@(blog\.bot|[A-Za-z0-9-]{1,39})(?![A-Za-z0-9-])/g;
const MENTION_VALID = /^(blog\.bot|[A-Za-z0-9-]{1,39})$/;
const MAX_MENTIONS_PER_USER = 200;

function parseMentionsFromText(text) {
  const out = [];
  const seen = new Set();
  MENTION_RE.lastIndex = 0;
  let m;
  while ((m = MENTION_RE.exec(String(text || ""))) !== null) {
    const login = m[2];
    if (!seen.has(login)) { seen.add(login); out.push(login); }
  }
  return out;
}

// 扫 dist 下所有文章的 interactions.json：优先读 comment.mentions 字段，
// 历史评论无该字段时回退解析 text（与前端 parseMentions 同一套正则）。
// 抽成纯函数便于回归测试；users 的 key 统一小写（GitHub login 大小写不敏感）。
function scanMentions(blogDist, titles) {
  const files = walk(blogDist).filter((f) => /(^|\/)interactions\.json$/.test(f));
  const users = {};
  for (const f of files) {
    let d = null;
    try { d = JSON.parse(readFileSync(f, "utf8")); } catch (_) { continue; }
    const comments = d && Array.isArray(d.comment) ? d.comment : [];
    const slug = relative(blogDist, dirname(f)).split(sep).join("/");
    for (const c of comments) {
      if (!c || typeof c !== "object") continue;
      const raw = Array.isArray(c.mentions)
        ? c.mentions.filter((x) => typeof x === "string")
        : parseMentionsFromText(c.text || "");
      const seen = new Set();
      for (const name of raw) {
        const key = String(name).toLowerCase();
        if (seen.has(key) || !MENTION_VALID.test(String(name))) continue;
        seen.add(key);
        (users[key] = users[key] || []).push({
          slug,
          title: titles[slug] || slug,
          by: String(c.name || c.email_name || "").slice(0, 80),
          at: String(c.at || "").slice(0, 40),
          text: String(c.text || "").slice(0, 1000),
        });
      }
    }
  }
  for (const key of Object.keys(users)) {
    users[key].sort((a, b) => String(a.at).localeCompare(String(b.at)));
    users[key] = users[key].slice(-MAX_MENTIONS_PER_USER);
  }
  return { users, files: files.length };
}

function buildMentions(posts) {
  const titles = {};
  for (const p of posts) titles[p.slug] = p.title || p.slug;
  const r = scanMentions(join(DIST, "blog"), titles);
  writeFileSync(join(DIST, "mentions.json"), JSON.stringify({
    v: 1,
    generated: new Date().toISOString(),
    note: "构建时扫描全站 interactions.json 生成；/me 按登录名读取自己被 @ 的记录，bot 也入索引",
    users: r.users,
  }, null, 2) + "\n", "utf8");
  return { users: Object.keys(r.users).length, files: r.files };
}


/* ---------- 文章版本历史（构建时静态索引 + 版本快照） ---------- */
// deploy-worker.yml 的 checkout 已设 fetch-depth: 0，这里能拿到全量 git 历史。
// 对每个 cn.md / en.md 用 `git log --follow` 取「该文件所有有变更的提交」，
// 再用 `git show <sha>:<path>` 把那一版的完整 md 原文（含 front matter）快照下来。
// 运行时不访问 GitHub API：前端读 dist/history.json 索引与 dist/history/<hash>.json。
const MAX_VERSIONS_PER_FILE = 1000;
// 部署可能走 Cloudflare Workers Builds（Git 集成），其 checkout 是 --depth 1 浅克隆，
// git log 只能看到 1 个提交，版本历史下拉就会「只显示一个版本」。
// 浅克隆时改由 GitHub REST API 取提交列表、raw.githubusercontent.com 取各版原文补全。
const REPO = (process.env.GITHUB_REPOSITORY || process.env.DEPLOY_REPOSITORY || "diaoyunxi/blog").trim();
const RAW_BASE = "https://raw.githubusercontent.com/" + REPO + "/";

// 「总览」下沉时的新旧路径映射：新路径在移动提交之前的 sha 上不存在，
// 取历史列表/内容时回退到旧路径，避免整理存量后版本历史凭空少一批提交。
// 相对 blog/ 的路径为键，值为移动前的旧路径。
const PATH_RENAMES = {
  "人工智能/生成式模型/文生图扩散原理/总览/cn.md": "人工智能/生成式模型/文生图扩散原理/cn.md",
  "人工智能/生成式模型/文生图扩散原理/总览/en.md": "人工智能/生成式模型/文生图扩散原理/en.md",
  "人工智能/生成式模型/本地小模型各任务能力评估/总览/cn.md": "人工智能/生成式模型/本地小模型各任务能力评估/cn.md",
};

function httpGet(url, asJson) {
  // 同步取自 GitHub：优先用 Actions 的 GITHUB_TOKEN 提配额，无 token 时匿名（公开仓库可读）
  const token = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "").trim();
  const args = ["-fsSL", "--max-time", "25", "-H", "Accept: application/vnd.github+json"];
  if (token) args.push("-H", "Authorization: Bearer " + token);
  args.push(url);
  const out = execFileSync("curl", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  return asJson ? JSON.parse(out) : out;
}

function isShallowClone() {
  try { return gitOut(["rev-parse", "--is-shallow-repository"]).trim() === "true"; }
  catch (_) { return true; }
}

// 浅克隆优先就地补全历史：Workers Builds 的 remote 带临时 token，
// 一次 fetch --unshallow 即可拿到全历史，之后完全复用 git log/show 路径，零 API 请求。
function tryUnshallow() {
  if (!isShallowClone()) return true;
  try { gitOut(["fetch", "--unshallow", "-q", "origin"]); }
  catch (_) { /* 平台不允许 fetch 时回退到 REST + raw 补全 */ }
  return !isShallowClone();
}

// 用 REST 取「该文件所有有变更的提交」（比 git log --follow 更不依赖 clone 深度）
function apiCommits(repoPath) {
  const url = "https://api.github.com/repos/" + REPO + "/commits?path="
    + encodeURIComponent(repoPath) + "&per_page=100";
  const list = httpGet(url, true);
  return (Array.isArray(list) ? list : [])
    .filter((c) => c && /^[0-9a-f]{40}$/.test(c.sha || ""))
    .slice(0, MAX_VERSIONS_PER_FILE)
    .map((c) => ({
      sha: c.sha,
      date: (c.commit && c.committer && c.commit.committer.date) || "",
      message: String((c.commit && c.commit.message) || "").split("\n")[0].slice(0, 200),
    }));
}

// raw CDN 无 API 配额限制，直接拿该提交的文件原文
function rawAt(sha, repoPath) {
  const parts = repoPath.split("/").map(encodeURIComponent).join("/");
  return httpGet(RAW_BASE + sha + "/" + parts, false);
}

function gitLogLines(repoPath) {
  const fmt = "--format=%H%x09%cI%x09%s";
  try {
    const out = gitOut(["log", "--follow", "--full-history", fmt, "--", repoPath]).trim();
    if (out) return out.split("\n").filter(Boolean);
  } catch (_) { /* 下面回退旧路径 */ }
  // 本地沙盒 HEAD 尚不含移动提交时，新路径的 git log 为空 → 用旧路径取完整历史
  const rel = repoPath.replace(/^blog\//, "");
  const old = PATH_RENAMES[rel];
  if (old) {
    try {
      return gitOut(["log", "--follow", "--full-history", fmt, "--", "blog/" + old])
        .trim().split("\n").filter(Boolean);
    } catch (_) { /* ignore */ }
  }
  return [];
}

function gitShowAt(sha, repoPath) {
  try { return gitOut(["show", sha + ":" + repoPath]); }
  catch (_) {
    const old = PATH_RENAMES[repoPath.replace(/^blog\//, "")];
    if (old) { try { return gitOut(["show", sha + ":blog/" + old]); } catch (_) { /* ignore */ } }
  }
  return null;
}

function historyKey(file) {
  return createHash("sha1").update(file).digest("hex").slice(0, 12);
}

function gitOut(args, opts) {
  // -c safe.directory=* 兜底：CI 容器/build 进程与 checkout 目录属主不同时，
  // git 会报 "dubious ownership"，静默降级会让版本列表直接变成空的（历史查看不全）。
  return execFileSync("git", ["-c", "safe.directory=*"].concat(args), Object.assign(
    { cwd: ROOT, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }, opts || {}
  ));
}

function historyFiles() {
  return walk(BLOG)
    .filter((f) => /(^|\/)(cn|en)\.md$/.test(f))
    .map((f) => relative(BLOG, f).split(sep).join("/"));
}

function buildHistory() {
  // 不含时间戳：索引内容由 git 历史决定，快照需保持确定性
  const index = {
    v: 1,
    note: "构建时由 git log --follow --full-history 生成的文章版本历史索引",
    files: {}, warnings: [], versions_total: 0, files_count: 0,
  };
  const dir = join(DIST, "history");
  mkdirSync(dir, { recursive: true });
  const unshallowOk = tryUnshallow();
  for (const file of historyFiles()) {
    const repoPath = "blog/" + file;
    const shallow = isShallowClone();
    let lines = [];
    try {
      // --full-history 把合并提交也纳入；--follow 跟随重命名；最新在前
      lines = gitLogLines(repoPath);
    } catch (e) {
      index.warnings.push("无法读取 " + repoPath + " 的 git 历史：" + String(e.message || e).slice(0, 160));
    }
    // 仍为浅克隆（unshallow 失败）：git 历史必然不全，用 REST 列表替换
    let apiList = null;
    if (shallow && !unshallowOk) {
      try {
        apiList = apiCommits(repoPath);
        lines = apiList.map((c) => [c.sha, c.date, c.message].join("\t"));
      } catch (e) {
        index.warnings.push(repoPath + " 浅克隆且 REST 补全失败：" + String(e.message || e).slice(0, 160));
      }
    }
    if (!lines.length && !apiList) continue;
    if (lines.length > MAX_VERSIONS_PER_FILE) {
      index.warnings.push(repoPath + " 历史超过 " + MAX_VERSIONS_PER_FILE + " 条，已截断");
      lines = lines.slice(0, MAX_VERSIONS_PER_FILE);
    }
    const versions = [];
    for (const line of lines) {
      const [sha, date, ...rest] = line.split("\t");
      if (!sha || !/^[0-9a-f]{40}$/.test(sha)) continue;
      let content = "";
      if (apiList) {
        try { content = rawAt(sha, repoPath); }
        catch (_) { continue; } // 该提交不存在此路径（删除/重命名前）时跳过
      } else {
        content = gitShowAt(sha, repoPath);
        if (content === null) continue; // 删除提交 / 重命名前旧路径等无内容可展示
      }
      versions.push({
        sha, short: sha.slice(0, 7), date: date || "",
        message: rest.join("\t").slice(0, 200), content,
      });
    }
    if (!versions.length) {
      index.warnings.push(repoPath + " 未取到任何含内容的版本");
      continue;
    }
    const name = historyKey(file) + ".json";
    writeFileSync(join(dir, name), JSON.stringify({ v: 1, file, versions }, null, 0), "utf8");
    index.files[file] = "/history/" + name;
    index.versions_total += versions.length;
  }
  index.files_count = Object.keys(index.files).length;
  if (index.warnings.length) console.warn("⚠️ 版本历史索引告警：\n  " + index.warnings.join("\n  "));
  writeFileSync(join(DIST, "history.json"), JSON.stringify(index, null, 2) + "\n", "utf8");
  return { files: index.files_count, versions: index.versions_total, warnings: index.warnings.length };
}

/* ---------- 登录方式静态配置 ---------- */
// 原本由 Worker 的 /api/auth-config 动态读 env。OAuth 是否配置是部署期事实，
// 构建时写进静态文件即可；client_id 是公开值（client_secret 绝不写入）。
function writeAuthConfig() {
  const id = (process.env.OAUTH_CLIENT_ID || process.env.GITHUB_CLIENT_ID || "").trim();
  const secret = (process.env.OAUTH_CLIENT_SECRET || process.env.GITHUB_CLIENT_SECRET || "").trim();
  const configured = !!(id && secret);
  const cfg = {
    v: 1,
    oauth_configured: configured,
    client_id: configured ? id : "",
    oauth_scope: (process.env.OAUTH_SCOPE || "user:email public_repo").trim(),
    pat_enabled: true,
    note: "构建期生成；PAT 登录始终可用，OAuth 仅在配置 Client ID/Secret 后可点击",
  };
  writeFileSync(join(DIST, "auth-config.json"), JSON.stringify(cfg, null, 2) + "\n", "utf8");
  return cfg;
}

/* ---------- 目录结构校验：禁止「一个文件作为一个目录」 ---------- */
// 一个目录要么是文章（含 cn.md/en.md、下面不再有子文章），要么是纯分类。
// 存量已按「总览」下沉整理完毕，例外列表为空；任何新增违规直接让构建失败。
const KNOWN_STRUCTURE_EXCEPTIONS = [];

function validateStructure() {
  const articleDirs = new Set();
  for (const f of walk(BLOG)) {
    if (!/(^|\/)(cn|en)\.md$/.test(f)) continue;
    articleDirs.add(relative(BLOG, dirname(f)).split(sep).join("/"));
  }
  const list = [...articleDirs].sort();
  const violations = [];
  for (const a of list) {
    if (list.some((b) => b !== a && b.startsWith(a + "/"))) violations.push(a);
  }
  const added = violations.filter((v) => !KNOWN_STRUCTURE_EXCEPTIONS.includes(v));
  if (added.length) {
    throw new Error(
      "禁止一个文件作为一个目录：以下文章目录又挂了子文章 -> " + added.join("、")
      + "。请先用 move_article 把父文章下沉为 <原目录>/总览/cn.md，再让子主题独立成篇。"
    );
  }
  writeFileSync(join(DIST, "structure.json"),
    JSON.stringify({
      v: 1,
      rule: "no-file-as-dir",
      note: "一个目录要么是文章（含 cn.md/en.md），要么是纯分类；禁止把文章当目录挂子文章",
      known_exceptions: KNOWN_STRUCTURE_EXCEPTIONS,
      violations,
      article_dirs: list.length,
    }, null, 2) + "\n", "utf8");
  return { article_dirs: list.length, exceptions: violations.length };
}

/* ---------- 主流程 ---------- */
function main() {
  const posts = buildPosts();
  const tree = buildTree(posts);
  copyToDist();
  const metas = extractMeta();
  writeDeployInfo(deployInfo());
  const mentions = buildMentions(posts);
  const history = buildHistory();
  const structure = validateStructure();
  const authConfig = writeAuthConfig();

  // 猜你想看：构建时算好全量距离（不含自己），前端只取前 2 个
  const matrix = computeSimilarity(posts);
  for (const p of posts) {
    p.similar = (matrix[p.slug] || []).slice(0, 2).map((r) => r.slug);
  }
  writeFileSync(
    join(DIST, "similarity.json"),
    JSON.stringify({
      v: 1,
      method: "jaccard-tags",
      note: "基于 md front matter 的 tags 计算每篇与其它各篇的距离（不含自己）；距离越小越相似",
      posts: matrix,
    }, null, 2) + "\n",
    "utf8"
  );
  writeFileSync(
    join(DIST, "posts.json"),
    JSON.stringify({ generated: new Date().toISOString(), count: posts.length, tree, posts }, null, 2),
    "utf8"
  );
  writeFileSync(join(DIST, "rss.xml"), buildRss(posts), "utf8");
  writeFileSync(join(DIST, "sitemap.xml"), buildSitemap(posts), "utf8");
  // robots
  writeFileSync(join(DIST, "robots.txt"),
    `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}/sitemap.xml\n`, "utf8");
  console.log(`✅ 构建完成：${posts.length} 篇文章、${metas} 份 meta.json、`
    + `${Object.keys(matrix).length} 组文章距离、`
    + `${mentions.users} 位用户被 @ 索引（扫 ${mentions.files} 份互动数据）、`
    + `${history.files} 个文件的版本历史（${history.versions} 个版本快照）、`
    + `结构校验 ${structure.article_dirs} 篇文章（${structure.exceptions} 处存量例外）、`
    + `OAuth ${authConfig.oauth_configured ? "已配置" : "未配置"} -> dist/`);
}

main();
