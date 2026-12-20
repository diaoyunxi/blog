/* ============================================================
   浏览器端 GitHub API 层（所有与 api.github.com 的交互都在这里）
   Worker 完全不再出站 GitHub：部分 Cloudflare 边缘节点的出站 TLS
   握手会稳定失败（525），而 workers.dev 属于 Cloudflare 管理的 zone，
   用户无法调整其出站加密策略。浏览器直连走自己的网络栈，绕开该链路。

   GitHub REST API 官方支持任意源 CORS，预检允许 Authorization / Content-Type，
   Access-Control-Allow-Methods 含 GET/POST/PUT/PATCH/DELETE，
   Access-Control-Expose-Headers 含 X-OAuth-Scopes。
   因此不要加 X-GitHub-Api-Version / User-Agent 等不在白名单里的头。
   ============================================================ */
(function (root) {
  "use strict";

  var API_ROOT = "https://api.github.com";
  var UPSTREAM_OWNER = "diaoyunxi";
  var UPSTREAM_REPO = "blog";
  var UPSTREAM = UPSTREAM_OWNER + "/" + UPSTREAM_REPO;
  var BRANCH = "main";
  var INTERACTION_FILE = "interactions.json";
  var USER_DIR = "interactions/users";
  var MAX_COMMENT = 1000;
  var MAX_INTERACTIONS = 500;
  var MAX_USER_ITEMS = 500;
  var DEPLOY_WORKFLOW = "Deploy to Cloudflare Workers";
  var BOT_MENTION = "blog.bot";
  // @blog.bot 是保留名（含点），必须排在普通 GitHub login 规则前面；
  // 前置字符排除邮箱 / 域名里的 @，避免把邮箱误判成 @用户。
  var MENTION_RE = /(^|[^A-Za-z0-9._%+-])@(blog\.bot|[A-Za-z0-9-]{1,39})(?![A-Za-z0-9-])/g;

  // token 只放在内存里，绝不写 localStorage / sessionStorage
  var tokenCache = "";

  function clearToken() { tokenCache = ""; }

  // /api/token 由 Worker 从 HttpOnly cookie 读出并回传（纯读 cookie，零出站）
  async function token() {
    if (tokenCache) return tokenCache;
    var r = await fetch("/api/token", { credentials: "same-origin" });
    var d = await r.json().catch(function () { return {}; });
    if (!r.ok || !d.ok || !d.token) throw new Error(d.error || "请先使用 GitHub 登入");
    tokenCache = d.token;
    return tokenCache;
  }

  // 统一 REST 调用；失败转成结构化结果，异常由调用方处理
  async function api(path, opts) {
    var o = opts || {};
    var t = await token();
    var res = await fetch(API_ROOT + path, {
      method: o.method || "GET",
      headers: Object.assign(
        { Authorization: "Bearer " + t, Accept: "application/vnd.github+json" },
        o.body ? { "Content-Type": "application/json" } : {}
      ),
      body: o.body ? JSON.stringify(o.body) : undefined,
    });
    var txt = await res.text();
    var data = null;
    try { data = txt ? JSON.parse(txt) : null; } catch (_) { data = txt; }
    var scopes = (res.headers.get("x-oauth-scopes") || "")
      .split(",").map(function (s) { return s.trim(); }).filter(Boolean);
    return { ok: res.ok, status: res.status, data: data, scopes: scopes };
  }

  function ghPath(p) {
    return p.split("/").map(encodeURIComponent).join("/");
  }
  function apiMessage(r) {
    var m = r && r.data && typeof r.data === "object" ? r.data.message : "";
    return m ? " " + m : "";
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function cleanText(s, max) {
    return String(s == null ? "" : s)
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
      .trim().slice(0, max);
  }
  function safeSlug(s) {
    var v = String(s == null ? "" : s).trim();
    if (!v || v.length > 200 || v.startsWith("/") || v.endsWith("/") ||
        v.indexOf("..") >= 0 || v.indexOf("\\") >= 0 || v.indexOf("//") >= 0) return "";
    if (!/^[\u4e00-\u9fa5A-Za-z0-9 _.\/-]+$/.test(v)) return "";
    return v;
  }
  function safeLogin(s) {
    return typeof s === "string" && /^[A-Za-z0-9-]{1,39}$/.test(s) ? s : "";
  }
  function base64Encode(str) {
    var bytes = new TextEncoder().encode(str);
    var bin = "";
    for (var i = 0; i < bytes.length; i += 8192) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    }
    return btoa(bin);
  }
  function base64Decode(b64) {
    var bin = atob(String(b64 || "").replace(/\s/g, ""));
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  function fail(status, message) {
    var e = new Error(message);
    e.status = status;
    return e;
  }

  /* ---------- 评论区 @ ---------- */
  // 按语法解析，不校验 GitHub 用户是否真实存在（零额外 API 请求）；
  // 同一条评论内同一 login 去重；@blog.bot 作为保留名也进入索引。
  function parseMentions(text) {
    var s = String(text == null ? "" : text);
    var out = [], seen = Object.create(null), m;
    MENTION_RE.lastIndex = 0;
    while ((m = MENTION_RE.exec(s)) !== null) {
      var login = m[2];
      if (seen[login]) continue;
      seen[login] = 1;
      out.push(login);
    }
    return out;
  }
  // 互动 json 里的 mentions 字段只接受合法 login 或保留名，防止写入垃圾数据
  function normalizeMentions(arr) {
    if (!Array.isArray(arr)) return [];
    var out = [], seen = Object.create(null);
    for (var i = 0; i < arr.length; i++) {
      var v = arr[i];
      if (typeof v !== "string") continue;
      if (v !== BOT_MENTION && !safeLogin(v)) continue;
      if (seen[v]) continue;
      seen[v] = 1;
      out.push(v);
    }
    return out.slice(0, 30);
  }

  // 文章必须真实存在于上游 main，避免往不存在的目录写互动文件
  async function interactionPathFor(slug) {
    var r = await api("/repos/" + UPSTREAM + "/contents/" + ghPath("blog/" + slug + "/cn.md") + "?ref=" + BRANCH);
    if (!r.ok) throw fail(404, "文章不存在或路径非法");
    return "blog/" + slug + "/" + INTERACTION_FILE;
  }

  // fork 仓库 + fork 前校验与上游一致（落后则 merge-upstream 同步）。
  // 特例：登录者就是上游仓库拥有者时，「login/blog」本身就是上游，不能当 fork 校验
  // （否则 r.data.fork=false 会误报 409「同名仓库不是 fork」，点赞/评论全部无法继续）。
  // 本人有 main 写权限，直接写上游、不开同步 PR；push 触发的部署 CI 与进度条判据不变。
  async function ensureFork() {
    var me = await api("/user");
    if (!me.ok || !me.data || !me.data.login) throw fail(401, "登录态失效，请重新登入");
    var login = me.data.login;
    if (login.toLowerCase() === UPSTREAM_OWNER.toLowerCase()) {
      return { login: login, forkName: UPSTREAM, isUpstreamOwner: true };
    }
    var forkName = login + "/" + UPSTREAM_REPO;
    var r = await api("/repos/" + forkName);
    if (r.status === 404) {
      var f = await api("/repos/" + UPSTREAM + "/forks", {
        method: "POST", body: { name: UPSTREAM_REPO, default_branch_only: true },
      });
      if (!f.ok && f.status !== 202) throw fail(502, "创建 fork 失败（" + f.status + "）" + apiMessage(f));
      for (var i = 0; i < 10 && !r.ok; i++) {
        await sleep(1000);
        r = await api("/repos/" + forkName);
      }
    }
    if (!r.ok) throw fail(502, "无法访问 fork 仓库 " + forkName + "（" + r.status + "）");
    var parent = ((r.data.parent || {}).full_name || "").toLowerCase();
    if (!r.data.fork || parent !== UPSTREAM.toLowerCase()) {
      throw fail(409, "你已有一个同名仓库 " + forkName + "，但它不是 " + UPSTREAM + " 的 fork，请先重命名或删除它");
    }
    var cmpPath = "/repos/" + forkName + "/compare/" + UPSTREAM_OWNER + ":" + BRANCH + "..." + login + ":" + BRANCH;
    var cmp = await api(cmpPath);
    if (!cmp.ok) throw fail(502, "比对 fork 与上游失败（" + cmp.status + "）" + apiMessage(cmp));
    if ((cmp.data.behind_by || 0) > 0) {
      var m = await api("/repos/" + forkName + "/merge-upstream", { method: "POST", body: { branch: BRANCH } });
      if (!m.ok) throw fail(409, "fork 落后上游，自动同步失败（" + m.status + "）" + apiMessage(m));
      cmp = await api(cmpPath);
    }
    if (!cmp.ok || (cmp.data.behind_by || 0) > 0) throw fail(409, "fork 与上游状态不一致，请先同步后重试");
    return { login: login, forkName: forkName };
  }

  function normalizeInteractions(d) {
    var out = { love: [], comment: [] };
    ["love", "comment"].forEach(function (kind) {
      var arr = d && Array.isArray(d[kind]) ? d[kind] : [];
      out[kind] = arr.filter(function (x) { return x && typeof x === "object"; })
        .map(function (x) {
          var o = {
            name: cleanText(x.name, 80),
            email_name: cleanText(x.email_name, 120),
            email: cleanText(x.email, 200),
            at: cleanText(x.at, 40),
          };
          if (kind === "comment") {
            o.text = cleanText(x.text, MAX_COMMENT);
            // 历史评论没有 mentions 字段时，构建时索引会回退解析 text；
            // 这里保留原字段（若存在），写新评论时一定会生成。
            if (Array.isArray(x.mentions)) o.mentions = normalizeMentions(x.mentions);
          }
          return o;
        }).slice(-MAX_INTERACTIONS);
    });
    return out;
  }

  async function readInteractions(forkName, path) {
    var r = await api("/repos/" + forkName + "/contents/" + ghPath(path) + "?ref=" + BRANCH);
    if (r.status === 404) return { sha: null, data: normalizeInteractions(null) };
    if (!r.ok) throw fail(502, "读取互动数据失败（" + r.status + "）" + apiMessage(r));
    var parsed = null;
    try { parsed = JSON.parse(base64Decode(r.data.content)); } catch (_) { /* 非法内容按空处理 */ }
    return { sha: r.data.sha, data: normalizeInteractions(parsed) };
  }

  async function writeInteractions(forkName, path, cur, entry, kind) {
    if (kind === "love" && cur.data.love.some(function (x) { return x.name === entry.name; })) {
      return { duplicated: true };
    }
    cur.data[kind].push(entry);
    if (cur.data[kind].length > MAX_INTERACTIONS) {
      cur.data[kind] = cur.data[kind].slice(-MAX_INTERACTIONS);
    }
    var body = {
      message: "互动：" + (kind === "love" ? "点赞" : "评论") + " " + path.replace("/" + INTERACTION_FILE, ""),
      content: base64Encode(JSON.stringify(cur.data, null, 2) + "\n"),
      branch: BRANCH,
    };
    if (cur.sha) body.sha = cur.sha;
    var r = await api("/repos/" + forkName + "/contents/" + ghPath(path), { method: "PUT", body: body });
    if (!r.ok) throw fail(502, "写入互动数据失败（" + r.status + "）" + apiMessage(r));
    return { duplicated: false, commit: (r.data.commit || {}).sha || "" };
  }

  // 优化①：把本次互动同时写进「该用户自己的 json」，个人页无需遍历全站文章
  async function writeUserRecord(forkName, login, slug, kind, text) {
    var loginName = safeLogin(login);
    if (!loginName) return;
    var path = USER_DIR + "/" + loginName + ".json";
    var r = await api("/repos/" + forkName + "/contents/" + ghPath(path) + "?ref=" + BRANCH);
    var sha = null, items = [];
    if (r.status === 404) {
      // 首次互动，新建用户文件
    } else if (!r.ok) {
      throw fail(502, "读取用户互动文件失败（" + r.status + "）" + apiMessage(r));
    } else {
      sha = r.data.sha;
      try {
        var d = JSON.parse(base64Decode(r.data.content));
        if (d && Array.isArray(d.items)) {
          items = d.items.filter(function (x) { return x && typeof x === "object"; })
            .map(function (x) {
              return {
                slug: cleanText(x.slug, 200),
                kind: x.kind === "comment" ? "comment" : "love",
                at: cleanText(x.at, 40),
                text: cleanText(x.text, MAX_COMMENT),
              };
            }).filter(function (x) { return x.slug; }).slice(-MAX_USER_ITEMS);
        }
      } catch (_) { /* 非法内容按空处理 */ }
    }
    if (items.some(function (x) { return x.slug === slug && x.kind === kind; })) return;
    items.push({ slug: slug, kind: kind, at: new Date().toISOString(), text: kind === "comment" ? text : "" });
    if (items.length > MAX_USER_ITEMS) items = items.slice(-MAX_USER_ITEMS);
    var body = {
      message: "互动归档：" + loginName + " " + (kind === "love" ? "点赞" : "评论") + " " + slug,
      content: base64Encode(JSON.stringify({ login: loginName, items: items }, null, 2) + "\n"),
      branch: BRANCH,
    };
    if (sha) body.sha = sha;
    var w = await api("/repos/" + forkName + "/contents/" + ghPath(path), { method: "PUT", body: body });
    if (!w.ok) throw fail(502, "写入用户互动文件失败（" + w.status + "）" + apiMessage(w));
  }

  // 把 fork 的改动开成同步 PR（已有 open PR 则复用）
  async function ensureInteractionPR(login, path) {
    var q = "/repos/" + UPSTREAM + "/pulls?state=open&head=" + encodeURIComponent(login + ":" + BRANCH) + "&base=" + BRANCH + "&per_page=5";
    var list = await api(q);
    if (list.ok && Array.isArray(list.data)) {
      var mine = list.data.find(function (p) {
        return ((p.head && p.head.label) || "").toLowerCase() === (login.toLowerCase() + ":" + BRANCH);
      });
      if (mine) return { url: mine.html_url, number: mine.number, created: false };
    }
    var r = await api("/repos/" + UPSTREAM + "/pulls", {
      method: "POST",
      body: {
        title: "互动数据更新：" + path.replace("/" + INTERACTION_FILE, ""),
        head: login + ":" + BRANCH,
        base: BRANCH,
        body: [
          "由站点互动功能自动提交（@" + login + "）。",
          "",
          "改动文件：`" + path + "`",
          "写入前已校验 fork 与上游一致，仅追加 love / comment 记录。",
        ].join("\n"),
        maintainer_can_modify: true,
      },
    });
    if (r.status === 422) return { url: "", number: 0, created: false, note: "已有同类 PR 或无新提交" };
    if (!r.ok) throw fail(502, "创建同步 PR 失败（" + r.status + "）" + apiMessage(r));
    return { url: r.data.html_url, number: r.data.number, created: true };
  }

  // 需求④⑤：点赞 / 评论。返回值沿用旧 /api/love 的口径，前端改动最小
  async function interact(kind, payload) {
    var slug = safeSlug(payload && payload.slug);
    if (!slug) throw fail(400, "文章路径非法");
    var text = kind === "comment" ? cleanText(payload && payload.text, MAX_COMMENT) : "";
    if (kind === "comment" && !text) throw fail(400, "评论内容不能为空");
    var email = String((payload && payload.email) || "").trim();
    if (!email) throw fail(400, "缺少登录邮箱，请重新登入");

    var path = await interactionPathFor(slug);
    var f = await ensureFork();
    var cur = await readInteractions(f.forkName, path);
    var entry = {
      name: f.login,
      email_name: email.split("@")[0],
      email: email,
      at: new Date().toISOString(),
    };
    if (kind === "comment") {
      entry.text = text;
      entry.mentions = parseMentions(text);
    }
    var w = await writeInteractions(f.forkName, path, cur, entry, kind);
    if (w.duplicated) return { ok: true, duplicated: true, message: "你已经为这篇文章点过赞了" };
    try { await writeUserRecord(f.forkName, f.login, slug, kind, text); }
    catch (e) { /* 归档失败不阻断主链路 */ }
    // 上游作者本人：改动已直接落 main，无需（也无法）开「自己 → 自己」的同步 PR。
    // 其余访客仍走 fork + 同步 PR 原链路。
    var pr = f.isUpstreamOwner
      ? { url: "", number: 0, created: false, note: "上游作者本人，直接写入 main，无需同步 PR" }
      : await ensureInteractionPR(f.login, path);
    return {
      ok: true, kind: kind, slug: slug, path: path, fork: f.forkName,
      direct: !!f.isUpstreamOwner,
      at: entry.at, name: entry.name, mentions: entry.mentions || [],
      commit: w.commit, pr: pr.url, pr_number: pr.number, pr_created: pr.created,
      note: pr.note || "",
      message: f.isUpstreamOwner
        ? "已直接提交到主仓库，部署后显示"
        : "已提交到你的 fork，同步 PR 合并并部署后显示",
    };
  }

  // 需求⑥：创建 Issue
  async function newPost(payload) {
    var title = cleanText(payload && payload.title, 200);
    var body = cleanText(payload && payload.body, 20000);
    if (title.length < 2) throw fail(400, "标题至少 2 个字符");
    if (body.length < 10) throw fail(400, "正文至少 10 个字符");
    var r = await api("/repos/" + UPSTREAM + "/issues", { method: "POST", body: { title: title, body: body } });
    if (!r.ok) {
      var hint = (r.status === 403 || r.status === 401) ? "（需要 public_repo 权限，请重新授权）" : "";
      throw fail(r.status === 403 ? 403 : 502, "创建 Issue 失败（" + r.status + "）" + apiMessage(r) + hint);
    }
    return { ok: true, number: r.data.number, url: r.data.html_url, message: "Issue 已创建，Agent 将自动生成文章" };
  }

  // 评论 @blog.bot：同时落普通评论（由 interact 完成）+ 建修订 Issue。
  // 正文只有两行：目标文章路径 + 评论原文；文章地址/标题/评论者都不写，
  // 「用 edit_article 整篇重写、保留 source_issue」由 Agent 提示词规则承担。
  async function botFeedback(payload) {
    var slug = safeSlug(payload && payload.slug);
    var text = cleanText(payload && payload.text, MAX_COMMENT);
    if (!slug) throw fail(400, "文章路径非法");
    if (!text) throw fail(400, "评论内容不能为空");
    var body = "目标文章：blog/" + slug + "/cn.md\n" + text;
    var r = await api("/repos/" + UPSTREAM + "/issues", {
      method: "POST", body: { title: "[文章修订]", body: body },
    });
    if (!r.ok) {
      var hint = (r.status === 403 || r.status === 401) ? "（需要 public_repo 权限，请重新授权）" : "";
      throw fail(r.status === 403 ? 403 : 502, "创建修订 Issue 失败（" + r.status + "）" + apiMessage(r) + hint);
    }
    return { ok: true, number: r.data.number, url: r.data.html_url, message: "修订请求已提交" };
  }

  // 文章作者判定：meta/posts 的 source_issue 反查 Issue 提出者，与当前登录者比对。
  // 与 check_changes.py 的 creator_of 口径一致，因此该 Issue 提出者一定在 owned 清单里。
  async function isArticleAuthor(sourceIssue, login) {
    var m = /\/issues\/(\d+)/.exec(String(sourceIssue || "")) || /#(\d+)/.exec(String(sourceIssue || ""));
    var me = String(login || "").toLowerCase();
    if (!m || !me) return false;
    var r = await api("/repos/" + UPSTREAM + "/issues/" + m[1]);
    var who = r.ok && r.data && r.data.user && r.data.user.login;
    return !!who && String(who).toLowerCase() === me;
  }

  // 需求⑦：直连查 GitHub Actions runs，判定 CI 阶段。
  // excludeSha 是发起互动时线上 deploy.json 的 sha：对应它的 run 属于「互动之前」的部署，
  // 必须排除，否则进度条会把上一次已完成的 CI 当成本次，立刻显示完成（进度条不准的主因）。
  async function ciStatus(sinceMs, excludeSha) {
    var q = "/repos/" + UPSTREAM + "/actions/runs?per_page=20&created=%3E%3D"
      + encodeURIComponent(new Date(sinceMs - 60000).toISOString());
    var rr = await api(q);
    if (!rr.ok || !rr.data || !Array.isArray(rr.data.workflow_runs)) {
      throw new Error("查询 CI 运行失败（" + rr.status + "）" + apiMessage(rr));
    }
    var runs = rr.data.workflow_runs.filter(function (x) {
      return x.name === DEPLOY_WORKFLOW && (!excludeSha || x.head_sha !== excludeSha);
    });
    runs.sort(function (a, b) { return String(b.created_at || "").localeCompare(String(a.created_at || "")); });
    var run = runs[0] || null;
    var info = run ? {
      id: run.id, status: run.status, conclusion: run.conclusion || "",
      sha: run.head_sha, url: run.html_url, created_at: run.created_at,
    } : null;
    var status = !run ? "pending"
      : run.status === "completed" ? (run.conclusion === "success" ? "done" : "failed") : "running";
    return { ci: status, run: info };
  }

  // 读线上实际生效的部署版本。deploy.json 是 no-store，带 ?t= 再加 no-store 破缓存。
  async function liveDeploy() {
    try {
      var r = await fetch("/deploy.json?t=" + Date.now(), { cache: "no-store" });
      if (!r.ok) return { ok: false, sha: "", short: "" };
      var d = await r.json().catch(function () { return {}; });
      return { ok: true, sha: typeof d.sha === "string" ? d.sha : "", short: d.short || "", time: d.time || "" };
    } catch (e) {
      return { ok: false, sha: "", short: "" };
    }
  }

  // 进度条「准」的最终判据：本次互动记录是否真的出现在站点产物里。
  // 只看 CI run / Cloudflare deployments 会被别人的部署或上一次部署误判为完成。
  async function liveInteraction(slug, kind, at) {
    if (!slug || !at) return false;
    try {
      var path = "/blog/" + slug.split("/").map(encodeURIComponent).join("/")
        + "/interactions.json?t=" + Date.now();
      var r = await fetch(path, { cache: "no-store" });
      if (!r.ok) return false;
      var d = await r.json().catch(function () { return null; });
      var arr = d && Array.isArray(d[kind]) ? d[kind] : [];
      return arr.some(function (x) { return x && x.at === at; });
    } catch (e) {
      return false;
    }
  }

  // 纯决策函数（可单测）：以「线上产物是否真的生效」为权威判据。
  // ci 只是可选的展示增强信号（来自 Actions runs API）：该 API 可能因 PAT 权限、
  // 分页（per_page=20 被其它 workflow 占满）、或时间窗内无匹配 run 而查不到，
  // 绝不能因此把进度条钉死在「CI 未完成」——部署上线本身就意味着 CI 已成功。
  function progressDecision(o) {
    o = o || {};
    var ci = o.ci || "unknown";
    var deploy = o.deployStatus || "pending";
    var timedOut = !!o.timedOut;
    var live = !!o.live;
    var status = "running";
    if (ci === "failed") status = "failed";
    else if (deploy === "done" && live) status = "done";
    if (timedOut && status !== "done") status = "failed";
    // CI 阶段显示：部署已上线即视为 CI 完成；否则有信号用信号，没有就显示运行中
    var ciStage = deploy === "done" ? "done"
      : (ci === "unknown" || ci === "pending" ? "running" : ci);
    return {
      status: status,
      stages: [
        { key: "github_api", status: "done" },
        { key: "ci", status: ciStage },
        { key: "deploy", status: deploy },
        { key: "refresh", status: status === "done" ? "running" : "pending" },
      ],
    };
  }

  root.BlogGh = {
    token: token, clearToken: clearToken, api: api,
    interact: interact, newPost: newPost, botFeedback: botFeedback,
    isArticleAuthor: isArticleAuthor, parseMentions: parseMentions, ciStatus: ciStatus,
    liveDeploy: liveDeploy, liveInteraction: liveInteraction,
    progressDecision: progressDecision,
    // 内部函数暴露给回归测试使用
    _internal: {
      ghPath: ghPath, safeSlug: safeSlug, normalizeInteractions: normalizeInteractions,
      normalizeMentions: normalizeMentions,
      base64Encode: base64Encode, base64Decode: base64Decode,
    },
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
