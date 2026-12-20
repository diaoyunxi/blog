/* ============================================================
   app.js — 博客前端逻辑
   - 真实路径路由： /            首页（?q=关键词&cat=分类）
                  /post/<slug>/ 文章
     （配合 Cloudflare Pages 的 _redirects 做 SPA 回退）
   - 读取 posts.json 索引，按需 fetch 并渲染 /blog/<path>/cn.md | en.md
   - 站内搜索 / 分类筛选 / 目录导航 / 代码复制 / 阅读进度 / 上下篇
   - 中文·EN 切换 与 明暗主题
   ============================================================ */
(function () {
  "use strict";

  /* ---------- 配置 ---------- */
  var CONFIG = {
    postsUrl: "/posts.json",
    siteName: "diaoyunxi · 博客",
    i18n: {
      "zh-CN": {
        heroEyebrow: "ISSUE 驱动的 AI 双语博客",
        heroTitle: "记录 AI 与工程的思考",
        heroSubtitle: "每一篇文章都源于一个 GitHub Issue，由 AI 联网检索、撰写并自动归档。",
        articlesTitle: "全部文章",
        articlesCount: "篇",
        allCategories: "全部分类",
        back: "返回首页",
        loading: "正在加载文章…",
        empty: "没有匹配的文章。",
        emptyHint: "换个关键词，或点「全部分类」重置筛选。",
        postedOn: "发布于",
        category: "分类",
        source: "来源 Issue",
        notFound: "未找到该文章",
        notFoundHint: "文章可能已被移动或删除。",
        searchPlaceholder: "搜索标题、摘要、标签…",
        searchEmpty: "没有匹配的结果",
        copy: "复制",
        copied: "已复制",
        tocTitle: "目录",
        prev: "上一篇",
        next: "下一篇",
        minutes: "分钟",
        treeTitle: "目录",
        browseTree: "按目录浏览",
        enterFolder: "只看这个目录",
        love: "点赞",
        loved: "已点赞",
        loveCount: "人点赞",
        commentTitle: "评论",
        commentPlaceholder: "写下你的评论…",
        commentSubmit: "发表评论",
        commentEmpty: "还没有评论，来抢个沙发。",
        interactionPending: "已提交，待同步 PR 合并并部署后显示",
        interactionDirect: "已直接提交到主仓库，部署后显示",
        loginFirst: "请先使用 GitHub 登入",
        newPost: "请求新文章",
        newPostSubtitle: "填写标题与正文，提交后会创建 GitHub Issue，由 AI Agent 自动生成文章。",
        issueTitleLabel: "标题",
        issueTitlePlaceholder: "想了解的主题，例如：Rust 异步运行时 Tokio",
        issueBodyLabel: "正文",
        issueBodyPlaceholder: "说清楚背景、想解决的问题、期望覆盖的要点…",
        newPostSubmit: "提交请求",
        newPostDone: "提交成功",
        commentRequired: "评论内容不能为空",
        botOnlyAuthor: "只有文章作者可以使用 @blog.bot 请求修订",
        botChecking: "正在核验文章作者身份…",
        botIssueDone: "修订请求已提交，AI 将按评论改写这篇文章",
        mentionTitle: "被 @",
        mentionEmpty: "还没有人 @ 你。",
        mentionBy: "来自",
        historyToggle: "历史版本",
        historyLoading: "正在读取版本列表…",
        historyEmpty: "暂无历史版本",
        historyView: "查看此版本",
        historySetA: "设为 A",
        historySetB: "设为 B",
        historyCompare: "查看改动",
        historyPickBoth: "请先分别设为 A 与 B",
        historyVersionAt: "该版本",
        historyDiffTitle: "版本对比",
        historyIdentical: "两个版本内容完全一致",
        historyAddLines: "行新增",
        historyDelLines: "行删除",
        historyClose: "关闭",
        historyBack: "返回当前版本",
        submitFailed: "提交失败",
        progressRunning: "运行中",
        progressDone: "已完成",
        progressFailed: "未完成",
        progressWaiting: "正在等待部署…",
        progressFinished: "部署完成，正在刷新…",
        progressFailedTitle: "部署未完成，可稍后重试",
        progressWaitingLive: "部署已上线，正在等待本次内容生效…",
        progressGitHubApi: "请求 GitHub API",
        progressCi: "运行 CI",
        progressDeploy: "Cloudflare 部署",
        progressRefresh: "自动刷新",
        progressManualRefresh: "立即刷新",
        progressExpand: "展开部署进度",
        progressCollapse: "收起部署进度",
        meTitle: "我的互动",
        meSub: "你在站内点赞与评论过的文章，读取你自己名下的一个 json 即可，无需遍历全站。",
        meEmpty: "还没有互动记录，去文章页点个赞或留个言吧。",
        meLike: "点赞",
        meComment: "评论",
        guessNext: "猜你想看：",
        translateBadge: "机器翻译",
        translateRunning: "正在翻译…",
        translateFailed: "翻译暂不可用，显示原文",
        loginTitle: "选择登录方式",
        loginDesc: "登录态仅保存在浏览器临时 cookie 中，不使用 JWT、不存 KV 或数据库。",
        loginOauth: "使用 GitHub OAuth 授权",
        loginOauthChecking: "正在检查配置…",
        loginOauthReady: "跳转到 GitHub 授权页完成登录",
        loginOauthDisabled: "站点未配置 GitHub OAuth App，暂不可用",
        loginOauthFailed: "无法检查登录配置，请重试",
        loginPat: "使用 Personal Access Token",
        loginPatHint: "直接填入 GitHub PAT，无需创建 OAuth App",
        loginPatLabel: "GitHub Personal Access Token",
        loginPatPlaceholder: "ghp_… 或 github_pat_…",
        loginPatScopeHint: "需要 user:email 与 public_repo 权限；令牌只用于本站 Worker 代你调用 GitHub API，并写入浏览器临时 cookie。",
        loginPatSubmit: "登入",
        loginPatRequired: "请先填入 PAT",
        loginSubmitting: "正在验证…",
        loginFailed: "登入失败，请稍后重试",
        loginCancel: "取消",
      },
      en: {
        heroEyebrow: "ISSUE-DRIVEN AI BILINGUAL BLOG",
        heroTitle: "Notes on AI & Engineering",
        heroSubtitle:
          "Every post starts from a GitHub Issue, researched and written by AI, then archived automatically.",
        articlesTitle: "All Articles",
        articlesCount: "posts",
        allCategories: "All",
        back: "Back to home",
        loading: "Loading articles…",
        empty: "No matching articles.",
        emptyHint: "Try another keyword, or reset the filter with “All”.",
        postedOn: "Posted on",
        category: "Category",
        source: "Source Issue",
        notFound: "Article not found",
        notFoundHint: "It may have been moved or removed.",
        searchPlaceholder: "Search title, summary, tags…",
        searchEmpty: "No matches",
        copy: "Copy",
        copied: "Copied",
        tocTitle: "On this page",
        prev: "Previous",
        next: "Next",
        minutes: " min read",
        treeTitle: "Directory",
        browseTree: "Browse by folder",
        enterFolder: "Only this folder",
        love: "Like",
        loved: "Liked",
        loveCount: "likes",
        commentTitle: "Comments",
        commentPlaceholder: "Write a comment…",
        commentSubmit: "Post comment",
        commentEmpty: "No comments yet. Be the first!",
        interactionPending: "Submitted; visible after the sync PR is merged and deployed",
        interactionDirect: "Committed directly to the main repo; visible after deploy",
        loginFirst: "Please sign in with GitHub first",
        newPost: "Request an article",
        newPostSubtitle: "Fill in a title and body; a GitHub Issue is created and the AI agent writes the article.",
        issueTitleLabel: "Title",
        issueTitlePlaceholder: "Topic, e.g. Rust async runtime Tokio",
        issueBodyLabel: "Body",
        issueBodyPlaceholder: "Describe the background, the problem and the points to cover…",
        newPostSubmit: "Submit request",
        newPostDone: "Submitted",
        commentRequired: "Comment cannot be empty",
        botOnlyAuthor: "Only the article author can use @blog.bot to request a revision",
        botChecking: "Verifying article authorship…",
        botIssueDone: "Revision requested; the AI will rewrite this article",
        mentionTitle: "Mentions",
        mentionEmpty: "No one has mentioned you yet.",
        mentionBy: "from",
        historyToggle: "Revisions",
        historyLoading: "Loading revisions…",
        historyEmpty: "No revisions yet",
        historyView: "View this version",
        historySetA: "Set as A",
        historySetB: "Set as B",
        historyCompare: "Compare",
        historyPickBoth: "Set A and B first",
        historyVersionAt: "Version",
        historyDiffTitle: "Version diff",
        historyIdentical: "These two versions are identical",
        historyAddLines: "added",
        historyDelLines: "deleted",
        historyClose: "Close",
        historyBack: "Back to current",
        submitFailed: "Submit failed",
        progressRunning: "Running",
        progressDone: "Done",
        progressFailed: "Failed",
        progressWaiting: "Waiting for deployment…",
        progressFinished: "Deployed, refreshing…",
        progressFailedTitle: "Deployment did not finish, try again later",
        progressWaitingLive: "Deployed, waiting for this change to go live…",
        progressGitHubApi: "GitHub API request",
        progressCi: "Running CI",
        progressDeploy: "Cloudflare deploy",
        progressRefresh: "Auto refresh",
        progressManualRefresh: "Refresh now",
        progressExpand: "Expand deploy status",
        progressCollapse: "Collapse deploy status",
        meTitle: "My activity",
        meSub: "Posts you liked or commented on — loaded from one JSON file under your name.",
        meEmpty: "No activity yet. Like a post or leave a comment.",
        meLike: "Like",
        meComment: "Comment",
        guessNext: "You might also like:",
        translateBadge: "Machine translated",
        translateRunning: "Translating…",
        translateFailed: "Translation unavailable, showing original",
        loginTitle: "Choose a sign-in method",
        loginDesc: "Your session lives only in a temporary browser cookie — no JWT, no KV or database.",
        loginOauth: "Authorize with GitHub OAuth",
        loginOauthChecking: "Checking configuration…",
        loginOauthReady: "Redirect to GitHub to finish sign-in",
        loginOauthDisabled: "Site has no GitHub OAuth App configured",
        loginOauthFailed: "Could not check sign-in configuration, try again",
        loginPat: "Use a Personal Access Token",
        loginPatHint: "Paste a GitHub PAT — no OAuth App needed",
        loginPatLabel: "GitHub Personal Access Token",
        loginPatPlaceholder: "ghp_… or github_pat_…",
        loginPatScopeHint: "Requires user:email and public_repo. The token is used only by this site's Worker to call GitHub API on your behalf, then stored in a temporary browser cookie.",
        loginPatSubmit: "Sign in",
        loginPatRequired: "Enter a PAT first",
        loginSubmitting: "Verifying…",
        loginFailed: "Sign-in failed, please try again",
        loginCancel: "Cancel",
      },
    },
  };

  /* ---------- 状态 ---------- */
  var state = {
    posts: [],
    lang: localStorage.getItem("blog-lang") || "zh-CN",
    theme:
      localStorage.getItem("blog-theme") ||
      (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"),
    query: "",
    // 目录树聚焦路径（对应 blog/ 下的真实目录路径，如 "系统工具/包管理器"）
    category: "",
    tree: [],
    tocObserver: null,
    // 构建时算好的标签距离（dist/similarity.json），按需只加载一次
    similarity: null,
    similarityPromise: null,
  };

  var app = document.getElementById("app");

  /* ---------- 工具 ---------- */
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function t(key) {
    var m = CONFIG.i18n[state.lang] || CONFIG.i18n["zh-CN"];
    return m[key] !== undefined ? m[key] : key;
  }
  function fmtDate(d) {
    if (!d) return "";
    var dt = new Date(d);
    if (isNaN(dt.getTime())) return d;
    return dt.toISOString().slice(0, 10);
  }
  function byDateDesc(a, b) {
    return (b.date || "").localeCompare(a.date || "");
  }
  function normalized(s) {
    return String(s || "").toLowerCase();
  }

  /* ---------- URL ---------- */
  function postUrl(slug) {
    return "/post/" + String(slug).split("/").map(encodeURIComponent).join("/") + "/";
  }
  function parseRoute() {
    var path;
    try { path = decodeURIComponent(location.pathname); } catch (e) { path = location.pathname; }
    var m = path.match(/^\/post\/(.+?)\/?$/);
    if (m) return { view: "post", slug: m[1] };
    if (path === "/new" || path === "/new/") return { view: "new" };
    if (path === "/me" || path === "/me/") return { view: "me" };
    var params = new URLSearchParams(location.search);
    return { view: "home", q: params.get("q") || "", cat: normPath(params.get("cat") || "") };
  }
  function navigate(url, replace) {
    if (replace) history.replaceState(null, "", url);
    else history.pushState(null, "", url);
    router();
  }
  function syncUrl() {
    var url = "/";
    var parts = [];
    if (state.query) parts.push("q=" + encodeURIComponent(state.query));
    if (state.category) parts.push("cat=" + encodeURIComponent(state.category));
    if (parts.length) url += "?" + parts.join("&");
    history.replaceState(null, "", url);
  }

  /* ---------- 主题 / 语言 ---------- */
  function applyTheme() {
    document.documentElement.setAttribute("data-theme", state.theme);
    localStorage.setItem("blog-theme", state.theme);
  }
  function applyLang() {
    localStorage.setItem("blog-lang", state.lang);
    document.documentElement.setAttribute("lang", state.lang);
    document.querySelectorAll(".lang-switch button").forEach(function (b) {
      b.setAttribute("aria-pressed", String(b.getAttribute("data-lang") === state.lang));
    });
    var sp = document.getElementById("search-input");
    if (sp) sp.placeholder = t("searchPlaceholder");
    applyLoginI18n();
  }
  function setMeta(name, content) {
    var el = document.querySelector('meta[name="' + name + '"]');
    if (el) el.setAttribute("content", content);
  }
  function setTitle(title) {
    document.title = title ? title + " · " + CONFIG.siteName : CONFIG.siteName;
  }

  /* ---------- Markdown 渲染 ---------- */
  // marked@12 的 GFM 删除线正则是 /^(~~?).../，单个 ~ 也会开启 <del>，且 [\s\S]*? 可跨行。
  // AI 生成的文章常用 "~4.5GB" 表示「约」，成对的单 ~ 会把中间一大段文字划掉
  // （看起来像被一条横线划掉），并非作者本意。用扩展 tokenizer 把单 ~ 当普通字符，
  // 双 ~~ 仍交回内置 del 规则，保留删除线能力。
  var strictTildeInstalled = false;
  function ensureStrictTilde() {
    if (strictTildeInstalled || !window.marked || !window.marked.use) return;
    strictTildeInstalled = true;
    window.marked.use({
      extensions: [{
        name: "strictTilde",
        level: "inline",
        start: function (src) { return src.indexOf("~"); },
        tokenizer: function (src) {
          if (src.slice(0, 2) === "~~") return; // 双波浪线：交回内置 del 规则
          if (src.charAt(0) === "~") return { type: "text", raw: "~", text: "~" };
        },
      }],
    });
  }

  function stripFrontMatter(md) {
    if (!md.startsWith("---")) return md;
    var end = md.indexOf("\n---", 3);
    if (end === -1) return md;
    return md.slice(end + 4).replace(/^[\r\n]+/, "");
  }

  function renderMarkdown(md) {
    var body = stripFrontMatter(md);
    var html;
    if (window.marked) {
      marked.setOptions({ gfm: true, breaks: false });
      ensureStrictTilde();
      html = marked.parse(body);
    } else {
      html = "<p>" + esc(body).replace(/\n{2,}/g, "</p><p>") + "</p>";
    }
    if (window.DOMPurify) {
      html = DOMPurify.sanitize(html, {
        ADD_TAGS: ["math", "semantics", "mrow", "mi", "mo", "mn", "annotation"],
        ADD_ATTR: ["href", "target", "rel", "aria-hidden"],
      });
    }
    return html;
  }

  function highlightAndMath(root) {
    if (window.hljs) {
      root.querySelectorAll("pre code").forEach(function (el) { hljs.highlightElement(el); });
    }
    if (window.renderMathInElement) {
      try {
        renderMathInElement(root, {
          delimiters: [
            { left: "$$", right: "$$", display: true },
            { left: "$", right: "$", display: false },
          ],
          throwOnError: false,
        });
      } catch (e) { /* 单篇公式渲染失败不影响正文 */ }
    }
  }

  /* ---------- 正文增强：代码复制 + 标题锚点 ---------- */
  function decorateProse(prose) {
    // 可横向滚动的区域（代码块 / 宽表格）需可聚焦，便于键盘用户滚动
    prose.querySelectorAll("pre, table, pre code").forEach(function (el) {
      if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0");
    });
    prose.querySelectorAll("pre").forEach(function (pre) {
      if (pre.parentElement && pre.parentElement.classList.contains("code-wrap")) return;
      var wrap = document.createElement("div");
      wrap.className = "code-wrap";
      pre.parentNode.insertBefore(wrap, pre);
      wrap.appendChild(pre);

      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "copy-btn";
      btn.textContent = t("copy");
      btn.setAttribute("aria-label", t("copy"));
      btn.addEventListener("click", function () {
        var code = wrap.querySelector("code");
        var text = code ? code.innerText : "";
        var done = function () {
          btn.textContent = t("copied");
          btn.classList.add("is-done");
          setTimeout(function () {
            btn.textContent = t("copy");
            btn.classList.remove("is-done");
          }, 1600);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done).catch(fallbackCopy);
        } else {
          fallbackCopy();
        }
        function fallbackCopy() {
          var ta = document.createElement("textarea");
          ta.value = text;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          try { document.execCommand("copy"); done(); } catch (e) { /* 忽略 */ }
          document.body.removeChild(ta);
        }
      });
      wrap.appendChild(btn);
    });
  }

  /* ---------- 目录（TOC） ---------- */
  function buildToc(prose) {
    var heads = Array.prototype.slice.call(prose.querySelectorAll("h2, h3"));
    return heads.map(function (h, i) {
      if (!h.id) h.id = "sec-" + i;
      return { id: h.id, text: (h.textContent || "").trim(), level: h.tagName === "H2" ? 2 : 3 };
    });
  }

  function renderToc(items) {
    if (!items.length) return "";
    var html = '<details class="toc" id="toc">';
    html += '<summary class="toc__title">' + esc(t("tocTitle")) + "</summary>";
    html += '<ul class="toc__list">';
    items.forEach(function (it) {
      html += '<li class="toc__item toc__item--h' + it.level + '">' +
        '<a href="#' + esc(it.id) + '" data-toc="' + esc(it.id) + '">' + esc(it.text) + "</a></li>";
    });
    html += "</ul></details>";
    return html;
  }

  function syncTocOpen() {
    var d = document.getElementById("toc");
    if (!d) return;
    var wide = window.matchMedia("(min-width: 1100px)").matches;
    d.open = wide;
  }

  function bindToc(prose, aside) {
    if (!aside) return;
    aside.querySelectorAll("[data-toc]").forEach(function (a) {
      a.addEventListener("click", function (e) {
        e.preventDefault();
        var el = document.getElementById(a.getAttribute("data-toc"));
        if (!el) return;
        var top = el.getBoundingClientRect().top + window.pageYOffset - 88;
        window.scrollTo({ top: top, behavior: "smooth" });
      });
    });

    if (state.tocObserver) state.tocObserver.disconnect();
    var links = Array.prototype.slice.call(aside.querySelectorAll("[data-toc]"));
    if (!("IntersectionObserver" in window)) return;
    state.tocObserver = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (en) {
          if (!en.isIntersecting) return;
          var id = en.target.id;
          links.forEach(function (l) {
            l.classList.toggle("is-active", l.getAttribute("data-toc") === id);
          });
        });
      },
      { rootMargin: "-88px 0px -70% 0px", threshold: 0 }
    );
    prose.querySelectorAll("h2, h3").forEach(function (h) { state.tocObserver.observe(h); });
  }

  /* ---------- 数据加载 ---------- */
  function loadPosts() {
    return fetch(CONFIG.postsUrl + "?t=" + Date.now())
      .then(function (r) { return r.ok ? r.json() : { posts: [] }; })
      .then(function (data) {
        state.posts = data.posts || [];
        state.tree = data.tree || [];
        return state.posts;
      });
  }

  /* ---------- 筛选 ---------- */
  function queryMatches(p, q) {
    if (!q) return true;
    var hay = normalized(
      [p.title, p.summary, p.category, p.slug].concat(p.tags || []).join(" ")
    );
    return hay.indexOf(q) !== -1;
  }

  // 分类筛选改为「目录前缀」匹配：选中某目录就只看它（含全部子目录）下的文章
  function normPath(s) { return String(s || "").replace(/\s*\/\s*/g, "/").replace(/^\/|\/$/g, ""); }
  function inPath(p, prefix) {
    if (!prefix) return true;
    return p.slug === prefix || p.slug.indexOf(prefix + "/") === 0;
  }
  function filteredPosts() {
    var q = normalized(state.query.trim());
    var prefix = normPath(state.category);
    return state.posts
      .filter(function (p) {
        if (!inPath(p, prefix)) return false;
        return queryMatches(p, q);
      })
      .sort(byDateDesc);
  }

  function findNode(nodes, path) {
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].path === path) return nodes[i];
      var r = findNode(nodes[i].children || [], path);
      if (r) return r;
    }
    return null;
  }

  /* ---------- 渲染：目录树 ---------- */
  var ICON_FOLDER =
    '<svg class="tree__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2a2 2 0 0 1 1.5.7l1 1.1H18.5A2.5 2.5 0 0 1 21 9.3v7.2a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 16.5v-9z"/></svg>';
  var ICON_FILE =
    '<svg class="tree__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3.5H7.5A2 2 0 0 0 5.5 5.5v13a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8.5z"/><path d="M14 3.5v5h5"/></svg>';
  var ICON_CHEV =
    '<svg class="tree__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

  function renderTree(nodes, depth, focusPath) {
    var html = '<ul class="tree' + (depth === 0 ? " tree--root" : "") + '">';
    nodes.forEach(function (n) {
      var kids = n.children || [];
      var hasKids = kids.length > 0;
      // 聚焦路径上的祖先节点默认展开
      var open =
        depth < 1 ||
        !focusPath ||
        (focusPath + "/").indexOf(n.path + "/") === 0 ||
        (n.path + "/").indexOf(focusPath + "/") === 0;

      html += '<li class="tree__item">';
      html += '<div class="tree__row' + (n.post ? " tree__row--post" : "") + '">';

      if (hasKids) {
        html +=
          '<button type="button" class="tree__toggle" data-toggle="' + esc(n.path) +
          '" aria-expanded="' + (open ? "true" : "false") +
          '" aria-label="' + esc(n.name) + '">' + ICON_CHEV + "</button>";
      } else {
        html += '<span class="tree__toggle tree__toggle--leaf" aria-hidden="true"></span>';
      }

      html += n.post ? ICON_FILE : ICON_FOLDER;
      html += '<span class="tree__name">' + esc(n.name) + "</span>";

      if (n.post) {
        html +=
          '<a class="tree__post" href="' + postUrl(n.post.slug) + '">' +
          esc(n.post.title) + "</a>";
        html += '<span class="tree__date">' + esc(fmtDate(n.post.date)) + "</span>";
      }
      if (hasKids) {
        html +=
          '<button type="button" class="tree__enter" data-cat="' + esc(n.path) +
          '" title="只看这个目录下的文章">进入 →</button>';
      }
      html += '<span class="tree__count">' + (n.count || 0) + "</span>";
      html += "</div>";

      if (hasKids) {
        html +=
          '<div class="tree__children"' + (open ? "" : " hidden") + ">" +
          renderTree(kids, depth + 1, focusPath) +
          "</div>";
      }
      html += "</li>";
    });
    html += "</ul>";
    return html;
  }

  function renderBreadcrumb() {
    var prefix = normPath(state.category);
    if (!prefix) return "";
    var segs = prefix.split("/");
    var html = '<nav class="crumb" aria-label="目录路径">';
    html += '<button type="button" class="crumb__item" data-cat="">全部</button>';
    var acc = "";
    segs.forEach(function (s, i) {
      acc = acc ? acc + "/" + s : s;
      html += '<span class="crumb__sep">/</span>';
      html +=
        '<button type="button" class="crumb__item' + (i === segs.length - 1 ? " is-current" : "") +
        '" data-cat="' + esc(acc) + '">' + esc(s) + "</button>";
    });
    html += "</nav>";
    return html;
  }

  /* ---------- 渲染：首页（目录树视图） ---------- */
  function renderHome() {
    var L = t;
    var posts = filteredPosts();
    var prefix = normPath(state.category);
    var q = state.query.trim();

    setTitle("");
    setMeta("description", "由 Issue 驱动的 AI 双语博客，涵盖人工智能、工程实践与技术随笔。");

    var html = "";
    html += '<section class="hero">';
    html += '<span class="hero__eyebrow">' + esc(L("heroEyebrow")) + "</span>";
    html += '<h1 class="hero__title">' + esc(L("heroTitle")) + "</h1>";
    html += '<p class="hero__subtitle">' + esc(L("heroSubtitle")) + "</p>";
    html += "</section>";

    html += '<div class="section-head">';
    html += "<h2>" + esc(L("articlesTitle")) + "</h2>";
    html += '<span class="count">' + posts.length + " " + esc(L("articlesCount")) + "</span>";
    html += "</div>";

    html += renderBreadcrumb();

    if (!posts.length) {
      html += '<div class="empty-state">';
      html += "<p>" + esc(L("empty")) + "</p>";
      html += "<small>" + esc(L("emptyHint")) + "</small>";
      html += "</div>";
    } else if (q) {
      // 有搜索词时给扁平结果列表，比在树里找更好扫
      html += renderCards(posts);
    } else {
      var roots = state.tree;
      if (prefix) {
        var node = findNode(state.tree, prefix);
        roots = node ? [node] : [];
      }
      if (!roots.length) {
        // 兜底：索引里没有 tree（旧版 posts.json）时退化成卡片列表
        html += roots === state.tree && state.posts.length
          ? renderCards(posts)
          : '<div class="empty-state"><p>' + esc(L("empty")) + "</p></div>";
      } else {
        html += '<div class="tree-wrap">' + renderTree(roots, 0, prefix) + "</div>";
      }
    }

    app.innerHTML = html;
    bindHome();
    window.scrollTo(0, 0);
    updateSearchPanel();
    updateProgress();
  }

  /* 搜索结果 / 无树数据时的扁平卡片列表 */
  function renderCards(posts) {
    var html = '<div class="post-grid">';
    posts.forEach(function (p) {
      html += '<article class="post-card" tabindex="0" role="link" aria-label="' + esc(p.title) + '">';
      html += '<a class="post-card__link" href="' + postUrl(p.slug) + '">';
      html += '<div class="post-card__cat">' + esc(pathLabel(p.slug)) + "</div>";
      html += '<h3 class="post-card__title">' + esc(p.title) + "</h3>";
      html += '<p class="post-card__summary">' + esc(p.summary || "") + "</p>";
      html += '<div class="post-card__meta"><span>' + esc(fmtDate(p.date)) + "</span>";
      var langs = [];
      if (p.cn) langs.push("中文");
      if (p.en) langs.push("EN");
      html += '<span class="post-card__lang">' + langs.join(" · ") + "</span></div>";
      html += "</a></article>";
    });
    html += "</div>";
    return html;
  }

  // 文章所在目录（去掉最后一段）作为路径标签
  function pathLabel(slug) {
    var segs = String(slug || "").split("/");
    return segs.slice(0, -1).join(" / ") || segs[0] || "";
  }

  function bindHome() {
    // 展开 / 收起
    app.querySelectorAll(".tree__toggle[data-toggle]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var box = btn.parentElement && btn.parentElement.nextElementSibling;
        if (!box || !box.classList.contains("tree__children")) return;
        var open = box.hasAttribute("hidden");
        if (open) box.removeAttribute("hidden");
        else box.setAttribute("hidden", "");
        btn.setAttribute("aria-expanded", open ? "true" : "false");
      });
    });
    // 进入某个目录（只看它下面的文章）
    app.querySelectorAll("[data-cat]").forEach(function (b) {
      b.addEventListener("click", function () {
        state.category = normPath(b.getAttribute("data-cat"));
        state.query = "";
        var si = document.getElementById("search-input");
        if (si) si.value = "";
        syncUrl();
        renderHome();
      });
    });
  }

  /* ---------- 猜你想看：构建时算好的标签距离，取前 2 个 ---------- */
  function loadSimilarity() {
    if (state.similarity) return Promise.resolve(state.similarity);
    if (!state.similarityPromise) {
      state.similarityPromise = fetch("/similarity.json?t=" + Date.now())
        .then(function (r) { if (!r.ok) throw new Error("404"); return r.json(); })
        .then(function (d) { state.similarity = (d && d.posts) || {}; return state.similarity; })
        .catch(function () { state.similarity = {}; return state.similarity; });
    }
    return state.similarityPromise;
  }

  function renderGuessNext(slug) {
    var box = document.getElementById("guess-next");
    if (!box) return;
    loadSimilarity().then(function (matrix) {
      var cur = document.getElementById("guess-next");
      if (!cur) return; // 期间已切到别的页面
      var rows = (matrix[slug] || []).slice(0, 2); // 前 2 个最相似（不含自己）
      if (!rows.length) return;
      var bySlug = {};
      state.posts.forEach(function (p) { bySlug[p.slug] = p; });
      var html = '<h3 class="guess-next__title">' + esc(t("guessNext")) + "</h3>";
      html += '<div class="guess-next__list">';
      rows.forEach(function (r) {
        var p = bySlug[r.slug];
        if (!p) return;
        html += '<a class="guess-next__item" href="' + postUrl(r.slug) + '">';
        html += '<span class="guess-next__name">' + esc(p.title) + "</span>";
        if (r.shared_tags && r.shared_tags.length) {
          html += '<span class="guess-next__tags">' +
            r.shared_tags.map(function (x) { return '<span class="tag">' + esc(x) + "</span>"; }).join("") +
            "</span>";
        }
        html += "</a>";
      });
      html += "</div>";
      cur.innerHTML = html;
      cur.hidden = false;
    });
  }

  /* ---------- 单语文章按需机器翻译（借鉴 xnx3/translate） ---------- */
  // 只有 cn.md 或只有 en.md、且用户语言与源文件不同时才调用；
  // 中英文件都有的文章走不到这里（needTranslate 为 false），直接显示原文。
  function maybeTranslatePost(roots, from, to, needTranslate) {
    if (!needTranslate) return;
    var badge = document.getElementById("translate-badge");
    if (!window.BlogTranslate) {
      if (badge) { badge.textContent = t("translateFailed"); badge.setAttribute("data-state", "failed"); }
      return;
    }
    var started = window.BlogTranslate.run(roots, from, to, function (st) {
      var b = document.getElementById("translate-badge");
      if (!b) return;
      b.setAttribute("data-state", st);
      b.textContent = st === "done" ? t("translateBadge")
        : st === "failed" ? t("translateFailed") : t("translateRunning");
    });
    if (!started && badge) {
      badge.textContent = t("translateFailed");
      badge.setAttribute("data-state", "failed");
    }
  }

  /* ---------- 渲染：文章 ---------- */
  function renderPost(slug) {
    var sorted = state.posts.slice().sort(byDateDesc);
    var idx = -1;
    for (var i = 0; i < sorted.length; i++) {
      if (sorted[i].slug === slug) { idx = i; break; }
    }
    var post = sorted[idx];
    if (!post) { renderNotFound(); return; }

    var file = state.lang === "en" && post.en ? post.en : (post.cn || post.en);
    var actualLang = file === post.en ? "en" : "zh-CN";
    if (!file) { renderNotFound(); return; }
    // 中英文件都有的文章直接按语言读对应 md，绝不翻译；
    // 只有 cn.md 或只有 en.md 时，若所选语言与源文件不同才做按需机器翻译。
    var bilingual = !!(post.cn && post.en);
    var targetLang = state.lang === "en" ? "en" : "zh-CN";
    var needTranslate = !bilingual && targetLang !== actualLang;

    setTitle(post.title);
    setMeta("description", post.summary || post.title);

    app.innerHTML = '<div class="loading">' + esc(t("loading")) + "</div>";

    fetch(file + "?t=" + Date.now())
      .then(function (r) { if (!r.ok) throw new Error("404"); return r.text(); })
      .then(function (md) {
        var L = t;
        var mins = Math.max(1, Math.round(stripFrontMatter(md).length / 500));

        var html = "";
        html += '<div class="article-layout">';

        // 标题区
        html += '<header class="article-head">';
        html += '<a class="back-link" href="/">';
        html += '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>';
        html += esc(L("back")) + "</a>";
        html += '<nav class="crumb crumb--post" aria-label="目录路径">';
        var segs2 = String(post.slug || "").split("/");
        var acc2 = "";
        segs2.forEach(function (s, i) {
          acc2 = acc2 ? acc2 + "/" + s : s;
          if (i > 0) html += '<span class="crumb__sep">/</span>';
          if (i === segs2.length - 1) {
            html += '<span class="crumb__item is-current">' + esc(s) + "</span>";
          } else {
            html += '<a class="crumb__item" href="/?cat=' + encodeURIComponent(acc2) + '">' + esc(s) + "</a>";
          }
        });
        html += "</nav>";
        // 标题最右侧：该文件历次变更提交的下拉框 + A/B 对比栏
        html += '<div class="article-head__titlerow">';
        html += '<h1 class="article-head__title">' + esc(post.title) + "</h1>";
        html += '<div class="history-box" id="history-box">';
        html += '<button type="button" class="history-box__toggle" id="history-toggle" aria-expanded="false">'
          + esc(L("historyToggle")) + ' <span aria-hidden="true">▾</span></button>';
        html += '<div class="history-box__panel" id="history-panel" hidden>'
          + '<p class="history-box__loading">' + esc(L("historyLoading")) + "</p></div>";
        html += "</div></div>";
        html += '<div class="history-compare" id="history-compare" hidden>';
        html += '<span>A <b id="history-a">—</b></span><span>B <b id="history-b">—</b></span>';
        html += '<button type="button" class="history-compare__btn" id="history-compare-btn" disabled>'
          + esc(L("historyCompare")) + "</button></div>";
        html += '<div class="article-head__meta">';
        html += "<span>" + esc(L("postedOn")) + " " + esc(fmtDate(post.date)) + "</span>";
        html += '<span class="post-card__lang">' + (actualLang === "en" ? "EN" : "中文") + "</span>";
        if (needTranslate) {
          html += '<span class="translate-badge" id="translate-badge" data-state="running">'
            + esc(L("translateRunning")) + "</span>";
        }
        html += "<span>" + mins + esc(L("minutes")) + "</span>";
        html += "</div>";
        if (post.tags && post.tags.length) {
          html += '<div class="article-head__tags tag-row">';
          post.tags.forEach(function (tg) { html += '<span class="tag">' + esc(tg) + "</span>"; });
          html += "</div>";
        }
        if (post.source_issue) {
          html += '<div class="article-head__source"><a href="' + esc(post.source_issue) +
            '" target="_blank" rel="noopener">' + esc(L("source")) + " ↗</a></div>";
        }
        html += "</header>";

        // 目录区（渲染后填充）—— 可滚动，需可聚焦
        html += '<aside class="article-side" id="article-side" tabindex="0" aria-label="'
          + esc(t("tocTitle")) + '"></aside>';

        // 正文区
        html += '<div class="article-body">';
        // 版本历史视图：与当前正文同处文章界面，切换时互相隐藏，不另开窗口
        html += '<div class="history-view" id="history-view" hidden></div>';
        html += '<div class="prose" id="prose"></div>';

        // 互动区（需求④⑤）：点赞 + 评论，数据来自 /blog/<slug>/interactions.json
        html += '<section class="interactions" id="interactions" aria-label="' + esc(L("commentTitle")) + '">';
        html += '<div class="interactions__bar">';
        html += '<button type="button" class="love-btn" id="love-btn" disabled>'
          + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21.2l7.8-7.7 1.1-1.1a5.5 5.5 0 0 0-.1-7.8z"/></svg>'
          + '<span id="love-label">' + esc(L("love")) + '</span>'
          + '<span class="love-count" id="love-count">0</span></button>';
        html += '<span class="interactions__hint" id="interactions-hint"></span>';
        html += '</div>';
        html += '<h3 class="interactions__title">' + esc(L("commentTitle")) + '</h3>';
        html += '<div class="comment-list" id="comment-list"><p class="comment-list__empty">' + esc(L("commentEmpty")) + '</p></div>';
        html += '<div class="comment-form">';
        html += '<textarea id="comment-text" rows="3" maxlength="1000" placeholder="' + esc(L("commentPlaceholder")) + '"></textarea>';
        html += '<button type="button" class="btn-primary comment-form__submit" id="comment-submit">' + esc(L("commentSubmit")) + '</button>';
        html += '</div>';
        html += '<div class="interactions__msg" id="interactions-msg" hidden></div>';
        html += '</section>';

        var prev = sorted[idx + 1];
        var next = sorted[idx - 1];
        if (prev || next) {
          html += '<nav class="post-nav" aria-label="' + esc(L("articlesTitle")) + '">';
          if (prev) {
            html += '<a class="post-nav__item post-nav__item--prev" href="' + postUrl(prev.slug) + '">';
            html += '<span class="post-nav__label">← ' + esc(L("prev")) + "</span>";
            html += '<span class="post-nav__title">' + esc(prev.title) + "</span></a>";
          }
          if (next) {
            html += '<a class="post-nav__item post-nav__item--next" href="' + postUrl(next.slug) + '">';
            html += '<span class="post-nav__label">' + esc(L("next")) + " →</span>";
            html += '<span class="post-nav__title">' + esc(next.title) + "</span></a>";
          }
          html += "</nav>";
        }
        // 猜你想看：紧跟「上一篇 / 下一篇」的下一行，取构建时算好的前 2 个相似文章
        html += '<section class="guess-next" id="guess-next" hidden></section>';
        html += "</div>";
        html += "</div>";

        app.innerHTML = html;
        renderGuessNext(slug);
        initHistory(post.slug, file);

        var prose = document.getElementById("prose");
        prose.innerHTML = renderMarkdown(md);
        decorateProse(prose);
        highlightAndMath(prose);

        var tocItems = buildToc(prose);
        var side = document.getElementById("article-side");
        side.innerHTML = renderToc(tocItems);
        syncTocOpen();
        bindToc(prose, side);

        window.scrollTo(0, 0);
        updateProgress();
        initInteractions(post.slug, post.source_issue || "");
        // 只翻译 md 渲染出来的标题与正文（连同目录标题），不动 UI 文案与其它页面区域
        maybeTranslatePost(
          [document.querySelector(".article-head__title"), prose, side].filter(Boolean),
          actualLang, targetLang, needTranslate
        );
      })
      .catch(function () { renderNotFound(); });
  }

  function renderNotFound() {
    setTitle(t("notFound"));
    app.innerHTML =
      '<div class="container" style="padding:64px 0;text-align:center">' +
      '<h1 class="hero__title" style="font-size:2rem">' + esc(t("notFound")) + "</h1>" +
      '<p style="color:var(--text-2)">' + esc(t("notFoundHint")) + "</p>" +
      '<p><a class="back-link" href="/" style="justify-content:center">' + esc(t("back")) + "</a></p>" +
      "</div>";
  }

  /* ---------- 文章版本历史：构建时静态索引 + A/B 并排对比 ---------- */
  // 不另开弹窗：单版本 / 双栏对比都直接显示在文章界面内，
  // 隐藏当前正文与互动区，用「返回当前版本」恢复。
  var HISTORY_HIDE_IDS = ["prose", "interactions", "guess-next"];
  function historyViewEl() { return document.getElementById("history-view"); }

  // 并排双栏（窄屏堆叠后为上下两栏）的横向滑动联动：
  // 滑动任意一栏，另一栏 scrollLeft / scrollTop 同步，长行对照不错位。
  //
  // 防抖动关键：不能两栏互绑 scroll 后直接互写。惯性/触摸滚动是异步持续的，
  // 被动栏被程序赋值后自己也会触发 scroll，反过来把主动栏往回拉，两栏互相拉扯就抖。
  // 这里只认一个「leader」：用户按下 / 滚轮 / 触摸的那一栏（无交互时取首个 scroll 源），
  // 惯性滚动期间 debounce 保持 leader 不变；被动栏的 scroll 一律忽略。
  // 一帧内的多次 scroll 用 rAF 合并成一次写入。
  function bindDiffScrollSync(root) {
    var cols = root.querySelectorAll(".history-diff__lines");
    if (cols.length < 2) return;
    var leader = null, frame = 0, releaseTimer = 0; // frame 只作「本帧已排队」标志，不存 rAF 句柄

    // 两栏内容最长行不同时，被动栏的 scrollLeft 会被自身 scrollWidth 上限 clamp，
    // 造成"跟不上"的视觉回弹。用零高度占位把两栏可滚宽度拉齐。
    function alignWidths() {
      var maxW = 0;
      for (var i = 0; i < cols.length; i++) maxW = Math.max(maxW, cols[i].scrollWidth);
      if (!maxW) return;
      for (var j = 0; j < cols.length; j++) {
        var sp = document.createElement("div");
        sp.className = "history-diff__spacer";
        sp.style.width = maxW + "px";
        cols[j].appendChild(sp);
      }
    }
    alignWidths();

    function apply() {
      frame = 0;
      if (!leader) return;
      var x = leader.scrollLeft, y = leader.scrollTop;
      for (var i = 0; i < cols.length; i++) {
        var c = cols[i];
        if (c === leader) continue;
        if (c.scrollLeft !== x) c.scrollLeft = x;
        if (c.scrollTop !== y) c.scrollTop = y;
      }
    }
    function keepLeader() {
      if (releaseTimer) clearTimeout(releaseTimer);
      // 滚动停止后再释放；惯性滚动全程只由同一栏主导
      releaseTimer = setTimeout(function () { releaseTimer = 0; leader = null; }, 260);
    }
    function onScroll(src) {
      if (leader && leader !== src) {
        // 被动栏（含程序化赋值触发的 scroll）：静默对齐到 leader，不抢主导权、
        // 不安排新帧。值相等时什么都不做，天然无回环、无惯性互拉。
        var x = leader.scrollLeft, y = leader.scrollTop;
        if (src.scrollLeft !== x) src.scrollLeft = x;
        if (src.scrollTop !== y) src.scrollTop = y;
        return;
      }
      if (!leader) leader = src;
      keepLeader();
      // 先占位再排队：apply 里清 0。避免「rAF 回调先于句柄赋值返回」的竞态，
      // 也无需 cancelAnimationFrame。
      if (!frame) { frame = 1; requestAnimationFrame(apply); }
    }
    function claim(src) { leader = src; keepLeader(); }

    for (var i = 0; i < cols.length; i++) {
      (function (c) {
        c.addEventListener("scroll", function () { onScroll(c); }, { passive: true });
        // 用户意图先于 scroll 到达，避免惯性中途被另一栏抢走 leader
        ["pointerdown", "wheel", "touchstart"].forEach(function (ev) {
          c.addEventListener(ev, function () { claim(c); }, { passive: true });
        });
      })(cols[i]);
    }
  }

  function showHistoryView(label, innerHtml) {
    var view = historyViewEl();
    if (!view) return;
    // 记录各区块原本的 hidden 状态，恢复时不能把本来就空的区块（如无相似文章的猜你想看）显示出来
    var prev = {};
    HISTORY_HIDE_IDS.forEach(function (id) {
      var el = document.getElementById(id);
      if (el) { prev[id] = el.hidden; el.hidden = true; }
    });
    var nav = document.querySelector(".post-nav");
    if (nav) { prev["__post_nav"] = nav.hidden; nav.hidden = true; }
    view.dataset.prevHidden = JSON.stringify(prev);
    var side = document.getElementById("article-side");
    if (side) side.innerHTML = "";
    view.innerHTML = '<div class="history-view__bar">'
      + '<span class="history-view__label">' + esc(label) + "</span>"
      + '<button type="button" class="history-view__back" id="history-view-back">'
      + esc(t("historyBack")) + "</button></div>"
      + '<div class="history-view__content">' + innerHtml + "</div>";
    view.hidden = false;
    bindDiffScrollSync(view);
    var back = document.getElementById("history-view-back");
    if (back) back.addEventListener("click", restoreCurrentView);
    window.scrollTo(0, 0);
    updateProgress();
  }

  function restoreCurrentView() {
    var view = historyViewEl();
    var prev = {};
    if (view) {
      try { prev = JSON.parse(view.dataset.prevHidden || "{}"); } catch (_) { prev = {}; }
      view.hidden = true;
      view.innerHTML = "";
      delete view.dataset.prevHidden;
    }
    HISTORY_HIDE_IDS.forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.hidden = !!prev[id];
    });
    var prose = document.getElementById("prose");
    if (prose) prose.hidden = false;
    var nav = document.querySelector(".post-nav");
    if (nav) nav.hidden = !!prev["__post_nav"];
    // 目录按恢复后的正文重建
    if (prose) {
      var side = document.getElementById("article-side");
      if (side) {
        side.innerHTML = renderToc(buildToc(prose));
        syncTocOpen();
        bindToc(prose, side);
      }
    }
    updateProgress();
  }

  // 行级 LCS 对齐：返回 [{a, b, changed}]，a/b 为 null 表示另一侧缺行
  function diffRows(aLines, bLines) {
    var n = aLines.length, m = bLines.length;
    var dp = [];
    for (var i = n; i >= 0; i--) {
      dp[i] = new Array(m + 1);
      dp[i][m] = 0;
      for (var j = m - 1; j >= 0; j--) {
        dp[i][j] = i === n ? 0
          : (aLines[i] === bLines[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]));
      }
    }
    var rows = [], x = 0, y = 0;
    while (x < n && y < m) {
      if (aLines[x] === bLines[y]) { rows.push({ a: aLines[x], b: bLines[y], changed: false }); x++; y++; }
      else if (dp[x + 1][y] >= dp[x][y + 1]) { rows.push({ a: aLines[x], b: null, changed: true }); x++; }
      else { rows.push({ a: null, b: bLines[y], changed: true }); y++; }
    }
    while (x < n) rows.push({ a: aLines[x++], b: null, changed: true });
    while (y < m) rows.push({ a: null, b: bLines[y++], changed: true });
    return rows;
  }

  function renderSideBySide(va, vb) {
    var a = String(va.content || "").replace(/\r\n/g, "\n").split("\n");
    var b = String(vb.content || "").replace(/\r\n/g, "\n").split("\n");
    if (a[a.length - 1] === "") a.pop();
    if (b[b.length - 1] === "") b.pop();
    var rows = diffRows(a, b);
    var la = 0, lb = 0, left = "", right = "", nAdd = 0, nDel = 0;
    rows.forEach(function (r) {
      if (r.a !== null) {
        la++;
        if (r.changed) nDel++;
        left += '<div class="history-diff__line' + (r.changed ? " is-del" : "") + '">'
          + '<span class="history-diff__no">' + la + "</span>"
          + '<span class="history-diff__sign">' + (r.changed ? "&minus;" : "") + "</span>"
          + "<code>" + esc(r.a || " ") + "</code></div>";
      } else {
        left += '<div class="history-diff__line is-empty"><span class="history-diff__no"></span>'
          + '<span class="history-diff__sign"></span><code> </code></div>';
      }
      if (r.b !== null) {
        lb++;
        if (r.changed) nAdd++;
        right += '<div class="history-diff__line' + (r.changed ? " is-add" : "") + '">'
          + '<span class="history-diff__no">' + lb + "</span>"
          + '<span class="history-diff__sign">' + (r.changed ? "+" : "") + "</span>"
          + "<code>" + esc(r.b || " ") + "</code></div>";
      } else {
        right += '<div class="history-diff__line is-empty"><span class="history-diff__no"></span>'
          + '<span class="history-diff__sign"></span><code> </code></div>';
      }
    });
    var identical = rows.every(function (r) { return !r.changed; });
    var stat = '<div class="history-diff__stat">'
      + '<span class="history-diff__badge is-add">+' + nAdd + " " + esc(t("historyAddLines")) + "</span>"
      + '<span class="history-diff__badge is-del">&minus;' + nDel + " " + esc(t("historyDelLines")) + "</span>"
      + (identical ? '<span class="history-diff__badge">' + esc(t("historyIdentical")) + "</span>" : "")
      + "</div>";
    return stat
      + '<div class="history-diff"><div class="history-diff__col">'
      + '<h3 class="history-diff__label">A · ' + esc(va.short) + " · " + esc(String(va.date || "").slice(0, 10)) + "</h3>"
      + '<div class="history-diff__lines">' + left + "</div></div>"
      + '<div class="history-diff__col">'
      + '<h3 class="history-diff__label">B · ' + esc(vb.short) + " · " + esc(String(vb.date || "").slice(0, 10)) + "</h3>"
      + '<div class="history-diff__lines">' + right + "</div></div></div>";
  }

  function initHistory(slug, file) {
    var box = document.getElementById("history-box");
    var toggle = document.getElementById("history-toggle");
    var panel = document.getElementById("history-panel");
    var cmp = document.getElementById("history-compare");
    var aEl = document.getElementById("history-a");
    var bEl = document.getElementById("history-b");
    var cmpBtn = document.getElementById("history-compare-btn");
    if (!box || !toggle || !panel || !cmp || !cmpBtn) return;
    var key = slug + "/" + (/(^|\/)en\.md$/.test(file || "") ? "en.md" : "cn.md");
    var versions = [], pickA = "", pickB = "";

    function bySha(sha) {
      for (var i = 0; i < versions.length; i++) if (versions[i].sha === sha) return versions[i];
      return null;
    }
    function renderPanel() {
      if (!versions.length) {
        panel.innerHTML = '<p class="history-box__loading">' + esc(t("historyEmpty")) + "</p>";
        return;
      }
      panel.innerHTML = versions.map(function (v) {
        var cls = "history-box__item" + (v.sha === pickA ? " is-a" : "") + (v.sha === pickB ? " is-b" : "");
        return '<div class="' + cls + '">'
          + '<div class="history-box__meta"><code>' + esc(v.short) + "</code>"
          + '<time>' + esc(String(v.date || "").slice(0, 10)) + "</time></div>"
          + '<div class="history-box__msg">' + esc(v.message || "") + "</div>"
          + '<div class="history-box__acts">'
          + '<button type="button" data-act="view" data-sha="' + esc(v.sha) + '">' + esc(t("historyView")) + "</button>"
          + '<button type="button" data-act="a" data-sha="' + esc(v.sha) + '">' + esc(t("historySetA")) + "</button>"
          + '<button type="button" data-act="b" data-sha="' + esc(v.sha) + '">' + esc(t("historySetB")) + "</button>"
          + "</div></div>";
      }).join("");
    }
    function syncCompare() {
      cmp.hidden = !pickA && !pickB;
      if (aEl) aEl.textContent = pickA ? pickA.slice(0, 7) : "—";
      if (bEl) bEl.textContent = pickB ? pickB.slice(0, 7) : "—";
      cmpBtn.disabled = !(pickA && pickB);
      cmpBtn.title = cmpBtn.disabled ? t("historyPickBoth") : t("historyCompare");
    }

    toggle.addEventListener("click", function () {
      panel.hidden = !panel.hidden;
      toggle.setAttribute("aria-expanded", String(!panel.hidden));
    });
    panel.addEventListener("click", function (e) {
      var btn = e.target && e.target.closest ? e.target.closest("button[data-act]") : null;
      if (!btn) return;
      var v = bySha(btn.getAttribute("data-sha"));
      if (!v) return;
      var act = btn.getAttribute("data-act");
      if (act === "view") {
        panel.hidden = true;
        toggle.setAttribute("aria-expanded", "false");
        showHistoryView(t("historyVersionAt") + " " + v.short + " · " + String(v.date || "").slice(0, 10),
          '<article class="prose" id="history-prose">' + renderMarkdown(v.content || "") + "</article>");
        // 复用站点正文装饰（代码高亮 / 公式 / 外链），目录同步到该版本
        var hp = document.getElementById("history-prose");
        if (hp) {
          decorateProse(hp);
          highlightAndMath(hp);
          var side = document.getElementById("article-side");
          if (side) { side.innerHTML = renderToc(buildToc(hp)); syncTocOpen(); bindToc(hp, side); }
        }
        return;
      }
      if (act === "a") pickA = v.sha;
      if (act === "b") pickB = v.sha;
      renderPanel();
      syncCompare();
    });
    cmpBtn.addEventListener("click", function () {
      var va = bySha(pickA), vb = bySha(pickB);
      if (!va || !vb) return;
      panel.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      showHistoryView(t("historyDiffTitle") + " " + va.short + " → " + vb.short,
        renderSideBySide(va, vb));
    });

    // 静态索引：dist/history.json → 该文件的版本快照（构建时由 git log --follow 生成）
    fetch("/history.json?t=" + Date.now())
      .then(function (r) { return r.ok ? r.json() : { files: {} }; })
      .then(function (idx) {
        var url = (idx && idx.files && idx.files[key]) || "";
        if (!url) { renderPanel(); return null; }
        return fetch(url + "?t=" + Date.now())
          .then(function (r) { return r.ok ? r.json() : { versions: [] }; })
          .then(function (d) {
            versions = (d && Array.isArray(d.versions) ? d.versions : []).filter(function (v) {
              return v && typeof v.sha === "string" && typeof v.content === "string";
            });
            renderPanel();
          });
      })
      .catch(function () { renderPanel(); });
  }

  /* ---------- 互动与投稿（需求④⑤⑥） ---------- */
  function postJson(url, body) {
    return fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok || d.ok === false) throw new Error(d.error || ("HTTP " + r.status));
        return d;
      });
    });
  }

  function showInteractionMsg(text, isError) {
    var el = document.getElementById("interactions-msg");
    if (!el) return;
    el.textContent = text;
    el.className = "interactions__msg" + (isError ? " is-error" : " is-ok");
    el.hidden = false;
  }

  // 把已转义过的评论文本里的 @login 渲染成 GitHub 主页链接。
  // 输入必须是 esc() 之后的结果；@blog.bot 是保留名，不链到任何主页。
  function linkMentions(escaped) {
    return String(escaped || "").replace(
      /(^|[^A-Za-z0-9._%+-])@(blog\.bot|[A-Za-z0-9-]{1,39})(?![A-Za-z0-9-])/g,
      function (all, pre, login) {
        if (login === "blog.bot") return pre + "@blog.bot";
        return pre + '<a class="comment-item__mention" href="https://github.com/'
          + login + '" target="_blank" rel="noopener">@' + login + "</a>";
      }
    );
  }

  function renderInteractions(data, email) {
    var loves = data && Array.isArray(data.love) ? data.love : [];
    var comments = data && Array.isArray(data.comment) ? data.comment : [];
    var cnt = document.getElementById("love-count");
    var label = document.getElementById("love-label");
    var btn = document.getElementById("love-btn");
    if (cnt) cnt.textContent = String(loves.length);
    if (email && loves.some(function (x) { return x.email && x.email === email; })) {
      if (label) label.textContent = t("loved");
      if (btn) { btn.classList.add("is-active"); btn.disabled = true; }
    }
    var list = document.getElementById("comment-list");
    if (!list) return;
    if (!comments.length) {
      list.innerHTML = '<p class="comment-list__empty">' + esc(t("commentEmpty")) + "</p>";
      return;
    }
    var html = "";
    comments.slice().reverse().forEach(function (c) {
      html += '<div class="comment-item">';
      html += '<div class="comment-item__head"><span class="comment-item__name">'
        + esc(c.name || c.email_name || "?") + "</span>";
      if (c.at) html += '<time class="comment-item__time">' + esc(String(c.at).slice(0, 10)) + "</time>";
      html += "</div>";
      html += '<p class="comment-item__text">' + linkMentions(esc(c.text || "")) + "</p></div>";
    });
    list.innerHTML = html;
  }

  function initInteractions(slug, sourceIssue) {
    var btn = document.getElementById("love-btn");
    var submit = document.getElementById("comment-submit");
    var textarea = document.getElementById("comment-text");
    var hint = document.getElementById("interactions-hint");
    var logged = false;
    var email = "";
    var login = "";
    var authorPromise = null;

    // 仅文章作者可 @blog.bot：source_issue 反查 Issue 提出者，与 /api/me 的 login 比对。
    // 与 check_changes.py 的 creator_of 同口径，保证修订 Issue 的提出者一定在 owned 清单里。
    // 查不到（无 source_issue / API 失败）时保守返回 false，普通 @ 不受影响。
    function checkBotAllowed() {
      if (!logged || !login || !sourceIssue) return Promise.resolve(false);
      if (!authorPromise) {
        authorPromise = window.BlogGh.isArticleAuthor(sourceIssue, login)
          .catch(function () { return false; });
      }
      return authorPromise;
    }

    fetch("/api/me", { credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.json() : { logged_in: false }; })
      .then(function (d) {
        logged = !!d.logged_in;
        email = d.email || "";
        login = d.login || "";
        if (btn) btn.disabled = false;
        if (!logged && hint) hint.textContent = t("loginFirst");
      })
      .catch(function () { if (btn) btn.disabled = false; });

    // 互动数据由同步 PR 合并、CI 重新构建部署后才进入 dist
    fetch("/blog/" + slug.split("/").map(encodeURIComponent).join("/") + "/interactions.json?t=" + Date.now())
      .then(function (r) { return r.ok ? r.json() : { love: [], comment: [] }; })
      .then(function (d) { renderInteractions(d, email); })
      .catch(function () { /* 还没有互动数据 */ });

    function submitInteraction(kind, body, after) {
      if (!logged) { showInteractionMsg(t("loginFirst"), true); return; }
      if (btn) btn.disabled = true;
      if (submit) submit.disabled = true;
      // 浏览器直连 GitHub API（Worker 完全不参与，避开边缘节点出站 525）
      window.BlogGh.interact(kind, Object.assign({ email: email }, body))
        .then(function (d) {
          showInteractionMsg(d.duplicated ? (d.message || t("loved"))
            : (d.direct ? t("interactionDirect") : t("interactionPending")), false);
          if (after) after(d);
          if (!d.duplicated) startDeployProgress({ type: "interaction", slug: slug, kind: kind, at: d.at });
        })
        .catch(function (e) { showInteractionMsg(e.message || t("submitFailed"), true); })
        .then(function () {
          if (btn && !btn.classList.contains("is-active")) btn.disabled = false;
          if (submit) submit.disabled = false;
        });
    }

    if (btn) {
      btn.addEventListener("click", function () {
        submitInteraction("love", { slug: slug }, function (d) {
          if (d.duplicated) return;
          var cnt = document.getElementById("love-count");
          if (cnt) cnt.textContent = String((parseInt(cnt.textContent, 10) || 0) + 1);
          var label = document.getElementById("love-label");
          if (label) label.textContent = t("loved");
          btn.classList.add("is-active");
        });
      });
    }
    // @blog.bot 分支：评论照常落盘，同时创建修订 Issue 让 Agent 改写这篇文章。
    // 进度条仍按本次评论记录上线判定，不等待 Agent 修订（耗时更长）。
    function submitComment(text) {
      submitInteraction("comment", { slug: slug, text: text }, function (d) {
        if (textarea) textarea.value = "";
        if (d && d.mentions && d.mentions.indexOf("blog.bot") >= 0) {
          window.BlogGh.botFeedback({ slug: slug, text: text })
            .then(function (r) { showInteractionMsg(t("botIssueDone") + " #" + r.number, false); })
            .catch(function (e) { showInteractionMsg(e.message || t("submitFailed"), true); });
        }
      });
    }

    if (submit) {
      submit.addEventListener("click", function () {
        var text = textarea ? textarea.value.trim() : "";
        if (!text) { showInteractionMsg(t("commentRequired"), true); return; }
        if (/@blog\.bot/.test(text)) {
          if (!logged) { showInteractionMsg(t("loginFirst"), true); return; }
          showInteractionMsg(t("botChecking"), false);
          checkBotAllowed().then(function (ok) {
            if (!ok) { showInteractionMsg(t("botOnlyAuthor"), true); return; }
            submitComment(text);
          });
          return;
        }
        submitComment(text);
      });
    }
  }

  /* ---------- ⑥ 请求新文章页 ---------- */
  function renderNewPage() {
    setTitle(t("newPost"));
    setMeta("description", t("newPostSubtitle"));
    var html = '<div class="new-post">';
    html += '<a class="back-link" href="/">';
    html += '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>';
    html += esc(t("back")) + "</a>";
    html += '<h1 class="new-post__title">' + esc(t("newPost")) + "</h1>";
    html += '<p class="new-post__sub">' + esc(t("newPostSubtitle")) + "</p>";
    html += '<form class="new-post__form" id="new-post-form">';
    html += '<label for="np-title">' + esc(t("issueTitleLabel")) + "</label>";
    html += '<input id="np-title" type="text" maxlength="200" autocomplete="off" placeholder="' + esc(t("issueTitlePlaceholder")) + '" />';
    html += '<label for="np-body">' + esc(t("issueBodyLabel")) + "</label>";
    html += '<textarea id="np-body" rows="10" maxlength="20000" placeholder="' + esc(t("issueBodyPlaceholder")) + '"></textarea>';
    html += '<button type="submit" class="btn-primary" id="np-submit">' + esc(t("newPostSubmit")) + "</button>";
    html += "</form>";
    html += '<div class="new-post__msg" id="new-post-msg" hidden></div>';
    html += "</div>";
    app.innerHTML = html;
    window.scrollTo(0, 0);

    var form = document.getElementById("new-post-form");
    var msg = document.getElementById("new-post-msg");
    var submitBtn = document.getElementById("np-submit");

    function setMsg(text, isError) {
      if (!msg) return;
      msg.textContent = text;
      msg.className = "new-post__msg" + (isError ? " is-error" : " is-ok");
      msg.hidden = false;
    }

    fetch("/api/me", { credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.json() : { logged_in: false }; })
      .then(function (d) { if (!d.logged_in) setMsg(t("loginFirst"), true); })
      .catch(function () {});

    if (form) {
      form.addEventListener("submit", function (e) {
        e.preventDefault();
        var title = (document.getElementById("np-title") || {}).value || "";
        var body = (document.getElementById("np-body") || {}).value || "";
        if (title.trim().length < 2 || body.trim().length < 10) {
          setMsg(t("issueBodyPlaceholder"), true);
          return;
        }
        if (submitBtn) submitBtn.disabled = true;
        // 浏览器直连 GitHub API 创建 Issue（Worker 不再出站）
        window.BlogGh.newPost({ title: title, body: body })
          .then(function (d) {
            setMsg(t("newPostDone") + "：" + (d.message || ""), false);
            if (d.url && msg) {
              var a = document.createElement("a");
              a.href = d.url;
              a.target = "_blank";
              a.rel = "noopener";
              a.textContent = "Issue #" + d.number;
              msg.appendChild(document.createElement("br"));
              msg.appendChild(a);
            }
            form.reset();
            startDeployProgress({ type: "issue", number: d.number });
          })
          .catch(function (err) { setMsg(err.message || t("submitFailed"), true); })
          .then(function () { if (submitBtn) submitBtn.disabled = false; });
      });
    }
  }

  /* ---------- 部署进度条（需求⑦） ---------- */
  var PROGRESS_SINCE_KEY = "blog-progress-since";
  var PROGRESS_POS_KEY = "blog-refresh-pos";
  var PROGRESS_EXPECT_KEY = "blog-progress-expect";
  var PROGRESS_BASE_SHA_KEY = "blog-progress-base-sha";
  var PROGRESS_STAGE_LABEL = {
    github_api: "progressGitHubApi",
    ci: "progressCi",
    deploy: "progressDeploy",
    refresh: "progressRefresh",
  };
  var progressTimer = null;
  var progressLoading = false;

  function clearProgressStorage() {
    try {
      sessionStorage.removeItem(PROGRESS_SINCE_KEY);
      sessionStorage.removeItem(PROGRESS_EXPECT_KEY);
      sessionStorage.removeItem(PROGRESS_BASE_SHA_KEY);
    } catch (e) {}
  }
  function readProgress(key) {
    try { return sessionStorage.getItem(key) || ""; } catch (e) { return ""; }
  }
  function writeProgress(key, value) {
    try { sessionStorage.setItem(key, value); } catch (e) {}
  }

  // 刷新前把滚动位置写进 #，刷新后恢复（笔记要求「url 带 # 回到刷新前位置」）
  function refreshPageWithHash() {
    var y = Math.round(window.scrollY || window.pageYOffset || 0);
    try { sessionStorage.setItem(PROGRESS_POS_KEY, String(y)); } catch (e) {}
    history.replaceState(null, "", location.pathname + location.search + "#pos=" + y);
    location.reload();
  }

  function restoreScrollFromHash() {
    var m = /^#pos=(\d+)$/.exec(location.hash || "");
    var y = m ? parseInt(m[1], 10) : NaN;
    if (isNaN(y)) {
      try { y = parseInt(sessionStorage.getItem(PROGRESS_POS_KEY) || "", 10); } catch (e) {}
    }
    if (isNaN(y)) return;
    try { sessionStorage.removeItem(PROGRESS_POS_KEY); } catch (e) {}
    history.replaceState(null, "", location.pathname + location.search);
    var tries = 0;
    var apply = function () {
      window.scrollTo(0, y);
      tries++;
      if (tries < 8) setTimeout(apply, 250); // 等 SPA / markdown 渲染完
    };
    setTimeout(apply, 100);
  }

  function renderProgress(d) {
    var box = document.getElementById("deploy-progress");
    var stateEl = document.getElementById("deploy-progress-state");
    var titleEl = document.getElementById("deploy-progress-title");
    var stagesEl = document.getElementById("deploy-progress-stages");
    var detailEl = document.getElementById("deploy-progress-detail");
    var badgeEl = document.getElementById("deploy-progress-badge");
    var refreshBtn = document.getElementById("deploy-progress-refresh");
    if (!box) return;
    box.hidden = false;
    box.classList.toggle("is-done", d.status === "done");
    box.classList.toggle("is-failed", d.status === "failed");
    var stateKey = d.status === "done" ? "progressDone" : (d.status === "failed" ? "progressFailed" : "progressRunning");
    if (stateEl) stateEl.textContent = t(stateKey);
    if (titleEl) {
      titleEl.textContent = d.status === "done" ? t("progressFinished")
        : (d.status === "failed" ? t("progressFailedTitle") : t("progressWaiting"));
    }
    var list = (d.stages || []).map(function (s) {
      return '<li class="deploy-progress__stage is-' + esc(s.status) + '">'
        + '<span class="deploy-progress__dot"></span>'
        + '<span>' + esc(t(PROGRESS_STAGE_LABEL[s.key] || s.key)) + '</span></li>';
    }).join("");
    if (stagesEl) stagesEl.innerHTML = list;
    if (badgeEl) {
      var done = (d.stages || []).filter(function (s) { return s.status === "done"; }).length;
      badgeEl.textContent = done + "/" + (d.stages || []).length;
    }
    if (detailEl) {
      var bits = [];
      if (d.deploy && d.deploy.detail) bits.push(d.deploy.detail);
      if (d.run && d.run.url) bits.push("CI #" + d.run.id);
      if (d.timed_out) bits.push(t("progressFailed"));
      if (d.waiting_live) bits.push(t("progressWaitingLive"));
      detailEl.textContent = bits.join(" · ");
    }
    if (refreshBtn) refreshBtn.hidden = d.status !== "failed";
  }

  // 进度条不准的根因：旧实现只按「时间窗内是否有 deploy run / 是否有新部署」判定，
  // 会把上一次部署或别人触发的部署当成本次，刚提交就显示完成并刷新，但数据根本没合并。
  // 新口径：记录发起时的线上 sha 作为基线，CI run 排除该基线；
  // 最终必须在线上产物里真的看到本次改动（liveInteraction / 新部署 sha）才刷新。
  function pollProgress() {
    if (progressTimer) { clearTimeout(progressTimer); progressTimer = null; }
    var since = readProgress(PROGRESS_SINCE_KEY);
    if (!since || progressLoading) return;
    var sinceMs = Date.parse(since);
    if (isNaN(sinceMs)) { clearProgressStorage(); return; }
    var baseSha = readProgress(PROGRESS_BASE_SHA_KEY);
    var expect = null;
    try { expect = JSON.parse(readProgress(PROGRESS_EXPECT_KEY) || "null"); } catch (e) {}
    progressLoading = true;

    // 权威判据是线上产物（deploy.json sha + 本次互动记录）；Actions runs 查询只是
    // 可选的展示增强，失败/无匹配时降级为 unknown，绝不阻塞进度条完成。
    Promise.all([
      window.BlogGh.ciStatus(sinceMs, baseSha)
        .catch(function () { return { ci: "unknown", run: null }; }),
      window.BlogGh.liveDeploy(),
    ]).then(async function (arr) {
      var ciInfo = arr[0];
      var ci = ciInfo.ci;
      var live = arr[1];
      // Cloudflare deployments 详情仅用于展示；凭据仍在 Worker 内，失败不影响判定
      // ci 参数在这里仅用于告诉 Worker「是否值得查 CF deployments 作展示 detail」；
      // 线上新部署已上线时才查，Actions 查询不可用时也能正常展示。
      var dep = await fetch("/api/progress?since=" + encodeURIComponent(since)
          + "&ci=" + encodeURIComponent(live.ok && live.sha && live.sha !== baseSha ? "done" : "pending"),
          { credentials: "same-origin" })
        .then(function (r) { return r.json().catch(function () { return {}; }); })
        .catch(function () { return {}; }) || {};
      // 部署阶段：线上 deploy.json 的 sha 相对基线变化即为新部署上线，
      // 不再要求与 Actions run 的 head_sha 一致（避免依赖那个不稳定的查询）
      // baseSha 为空（发起时 liveDeploy 失败 / 旧会话残留）：以当前线上 sha 补基线，
      // 本轮视为「刚开始等待」，避免把任何已有部署误判成本次完成。
      var sawNewDeploy = false;
      if (!baseSha && live.ok && live.sha) {
        writeProgress(PROGRESS_BASE_SHA_KEY, live.sha);
        baseSha = live.sha;
      }
      if (live.ok && live.sha && baseSha && live.sha !== baseSha) sawNewDeploy = true;
      var deployStatus = sawNewDeploy ? "done" : "pending";
      // 最终判据：本次改动是否真的出现在站点产物里
      var liveOk = false;
      if (expect && expect.type === "interaction") {
        liveOk = await window.BlogGh.liveInteraction(expect.slug, expect.kind, expect.at)
          .catch(function () { return false; });
      } else if (deployStatus === "done") {
        // 新文章（Issue → Agent → 新构建）：至少要有一次新的构建真正上线
        liveOk = true;
      }
      var timedOut = Date.now() - sinceMs > 15 * 60 * 1000;
      var dec = window.BlogGh.progressDecision({
        ci: ci, deployStatus: deployStatus, live: liveOk, timedOut: timedOut,
      });
      renderProgress({
        status: dec.status, stages: dec.stages,
        deploy: dep.deploy || null, run: ciInfo.run, timed_out: timedOut,
        waiting_live: deployStatus === "done" && !liveOk,
      });
      if (dec.status === "done") {
        clearProgressStorage();
        setTimeout(refreshPageWithHash, 1200);
        return;
      }
      if (dec.status === "failed" || timedOut) return;
      progressTimer = setTimeout(pollProgress, 5000);
    }).catch(function (e) {
      var detail = document.getElementById("deploy-progress-detail");
      if (detail) detail.textContent = e.message || t("submitFailed");
      progressTimer = setTimeout(pollProgress, 8000);
    }).then(function () { progressLoading = false; });
  }

  function startDeployProgress(expect) {
    var since = new Date().toISOString();
    writeProgress(PROGRESS_SINCE_KEY, since);
    writeProgress(PROGRESS_EXPECT_KEY, JSON.stringify(expect || null));
    var box = document.getElementById("deploy-progress");
    var panel = document.getElementById("deploy-progress-panel");
    var toggle = document.getElementById("deploy-progress-toggle");
    if (box) box.hidden = false;
    if (panel) panel.hidden = false;
    if (toggle) toggle.setAttribute("aria-expanded", "true");
    renderProgress({
      status: "running",
      stages: [
        { key: "github_api", status: "done" },
        { key: "ci", status: "running" },
        { key: "deploy", status: "pending" },
        { key: "refresh", status: "pending" },
      ],
    });
    // 先取线上当前的部署 sha 作为基线：之后的 CI / 部署判定都相对它，避免误用旧部署
    window.BlogGh.liveDeploy().then(function (d) {
      writeProgress(PROGRESS_BASE_SHA_KEY, d.ok ? d.sha : "");
      pollProgress();
    }).catch(function () {
      writeProgress(PROGRESS_BASE_SHA_KEY, "");
      pollProgress();
    });
  }

  function initDeployProgress() {
    var toggle = document.getElementById("deploy-progress-toggle");
    var panel = document.getElementById("deploy-progress-panel");
    if (toggle && panel) {
      toggle.addEventListener("click", function () {
        panel.hidden = !panel.hidden;
        toggle.setAttribute("aria-expanded", String(!panel.hidden));
        toggle.setAttribute("aria-label", t(panel.hidden ? "progressExpand" : "progressCollapse"));
      });
    }
    var refreshBtn = document.getElementById("deploy-progress-refresh");
    if (refreshBtn) refreshBtn.addEventListener("click", function () { clearProgressStorage(); refreshPageWithHash(); });
    var since = "";
    try { since = sessionStorage.getItem(PROGRESS_SINCE_KEY) || ""; } catch (e) {}
    if (since) {
      var box = document.getElementById("deploy-progress");
      if (box) box.hidden = false;
      pollProgress(); // 刷新后自动接着轮询
    }
  }

  /* ---------- 个人页（优化①：每用户一个 json） ---------- */
  function renderMePage() {
    setTitle(t("meTitle"));
    setMeta("description", t("meSub"));
    var html = '<div class="me-page">';
    html += '<a class="back-link" href="/">';
    html += '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>';
    html += esc(t("back")) + "</a>";
    html += '<h1 class="me-page__title">' + esc(t("meTitle")) + "</h1>";
    html += '<p class="me-page__sub">' + esc(t("meSub")) + "</p>";
    // 被 @ 独立区块：读构建时生成的全局索引，按自己 login 取数组，不遍历全站
    html += '<section class="me-mentions" id="me-mentions">';
    html += '<h2 class="me-mentions__title">' + esc(t("mentionTitle")) + "</h2>";
    html += '<div class="me-mentions__list" id="me-mentions-list"><p class="me-page__empty">' + esc(t("loading")) + "</p></div>";
    html += "</section>";
    html += '<div class="me-page__list" id="me-list"><p class="me-page__empty">' + esc(t("loading")) + "</p></div>";
    html += "</div>";
    app.innerHTML = html;
    window.scrollTo(0, 0);

    var list = document.getElementById("me-list");
    fetch("/api/me", { credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.json() : { logged_in: false }; })
      .then(function (d) {
        if (!d.logged_in || !d.login) {
          list.innerHTML = '<p class="me-page__empty">' + esc(t("loginFirst")) + "</p>";
          var ml = document.getElementById("me-mentions-list");
          if (ml) ml.innerHTML = '<p class="me-page__empty">' + esc(t("loginFirst")) + "</p>";
          return null;
        }
        // 被 @ 区块与活动列表并行加载，互不阻断
        fetch("/mentions.json?t=" + Date.now())
          .then(function (r) { return r.ok ? r.json() : { users: {} }; })
          .then(function (data) {
            var el = document.getElementById("me-mentions-list");
            if (!el) return;
            var users = (data && data.users) || {};
            var arr = users[String(d.login).toLowerCase()] || users[d.login] || [];
            if (!Array.isArray(arr) || !arr.length) {
              el.innerHTML = '<p class="me-page__empty">' + esc(t("mentionEmpty")) + "</p>";
              return;
            }
            el.innerHTML = arr.slice().reverse().map(function (it) {
              var row = '<div class="me-mentions__item">';
              row += '<a class="me-page__link" href="' + postUrl(it.slug || "") + '">'
                + esc(it.title || it.slug || "") + "</a>";
              row += '<span class="me-mentions__by">' + esc(t("mentionBy")) + " "
                + esc(it.by || "?") + "</span>";
              if (it.at) row += '<time class="me-page__time">' + esc(String(it.at).slice(0, 10)) + "</time>";
              if (it.text) row += '<p class="me-page__text">' + linkMentions(esc(it.text)) + "</p>";
              return row + "</div>";
            }).join("");
          })
          .catch(function () {
            var el = document.getElementById("me-mentions-list");
            if (el) el.innerHTML = '<p class="me-page__empty">' + esc(t("mentionEmpty")) + "</p>";
          });
        return fetch("/interactions/users/" + encodeURIComponent(d.login) + ".json?t=" + Date.now())
          .then(function (r) { return r.ok ? r.json() : { items: [] }; })
          .then(function (data) {
            var items = (data && Array.isArray(data.items) ? data.items : []).slice().reverse();
            if (!items.length) {
              list.innerHTML = '<p class="me-page__empty">' + esc(t("meEmpty")) + "</p>";
              return;
            }
            list.innerHTML = items.map(function (it) {
              var kind = it.kind === "comment" ? t("meComment") : t("meLike");
              var row = '<div class="me-page__item">';
              row += '<span class="me-page__kind">' + esc(kind) + "</span>";
              row += '<a class="me-page__link" href="' + postUrl(it.slug || "") + '">' + esc(it.slug || "") + "</a>";
              if (it.at) row += '<time class="me-page__time">' + esc(String(it.at).slice(0, 10)) + "</time>";
              if (it.text) row += '<p class="me-page__text">' + esc(it.text) + "</p>";
              return row + "</div>";
            }).join("");
          });
      })
      .catch(function () {
        if (list) list.innerHTML = '<p class="me-page__empty">' + esc(t("meEmpty")) + "</p>";
      });
  }

  /* ---------- 搜索面板 ---------- */
  function updateSearchPanel() {
    var panel = document.getElementById("search-panel");
    if (!panel) return;
    var q = normalized(state.query.trim());
    if (!q) { panel.classList.remove("is-open"); panel.innerHTML = ""; return; }
    var hits = state.posts.filter(function (p) { return queryMatches(p, q); }).sort(byDateDesc).slice(0, 6);
    if (!hits.length) {
      panel.innerHTML = '<div class="search-panel__empty">' + esc(t("searchEmpty")) + "</div>";
      panel.classList.add("is-open");
      return;
    }
    var html = '<ul class="search-panel__list">';
    hits.forEach(function (p) {
      html += '<li><a href="' + postUrl(p.slug) + '">';
      html += '<span class="search-panel__title">' + esc(p.title) + "</span>";
      html += '<span class="search-panel__cat">' + esc(pathLabel(p.slug)) + "</span></a></li>";
    });
    html += "</ul>";
    panel.innerHTML = html;
    panel.classList.add("is-open");
  }

  /* ---------- 阅读进度 / 回到顶部 ---------- */
  function updateProgress() {
    var fill = document.getElementById("progress-fill");
    var main = document.querySelector(".article-body");
    var topBtn = document.getElementById("back-top");
    if (topBtn) topBtn.classList.toggle("is-visible", window.pageYOffset > 600);

    if (!fill) return;
    if (!main) { fill.style.width = "0%"; return; }
    var docTop = main.getBoundingClientRect().top + window.pageYOffset;
    var scrolled = window.pageYOffset - docTop;
    var total = Math.max(1, main.offsetHeight - window.innerHeight * 0.75);
    var p = Math.min(1, Math.max(0, scrolled / total));
    fill.style.width = (p * 100).toFixed(2) + "%";
  }

  /* ---------- 路由 ---------- */
  function router() {
    // 路由切换时让上一篇文章未完成的翻译任务不再写回旧节点
    if (window.BlogTranslate) window.BlogTranslate.cancel();
    var r = parseRoute();
    if (r.view === "post") {
      state.query = "";
      state.category = "";
      var si = document.getElementById("search-input");
      if (si) si.value = "";
      renderPost(r.slug);
    } else if (r.view === "new") {
      renderNewPage();
    } else if (r.view === "me") {
      renderMePage();
    } else {
      state.query = r.q || "";
      state.category = r.cat || "";
      var si2 = document.getElementById("search-input");
      if (si2 && si2.value !== state.query) si2.value = state.query;
      renderHome();
    }
    updateSearchPanel();
  }

  /* ---------- GitHub 登录态（需求②） ---------- */
  function initAuth() {
    var loginBtn = document.getElementById("login-btn");
    var userBox = document.getElementById("auth-user");
    var emailEl = document.getElementById("auth-email");
    var newPostEntry = document.getElementById("new-post-entry");
    if (!loginBtn || !userBox) return;
    fetch("/api/me", { credentials: "same-origin" })
      .then(function (r) { return r.ok ? r.json() : { logged_in: false }; })
      .then(function (d) {
        if (d.logged_in && d.email) {
          loginBtn.hidden = true;
          userBox.hidden = false;
          if (emailEl) emailEl.textContent = d.email;
          if (newPostEntry) newPostEntry.hidden = false;
        } else {
          loginBtn.hidden = false;
          userBox.hidden = true;
          if (newPostEntry) newPostEntry.hidden = true;
        }
      })
      .catch(function () { /* 未配置登录态时保持「登入」按钮可见 */ });
  }

  /* ---------- OAuth 回调：token 经 fragment 回传后由浏览器直连校验 ---------- */
  // Worker 的 /oauth 只用 client_secret 换 token（OAuth 协议必需，无法下放），
  // 随后 302 到 /#gh_login_token=...；这里立即清掉 hash、直连 GitHub 取 login/email，
  // 再走 /api/session 写 cookie。Worker 完全不访问 api.github.com。
  function consumeOAuthHash() {
    var m = /^#gh_login_token=(.+)$/.exec(location.hash || "");
    if (!m) return;
    var token = decodeURIComponent(m[1]);
    history.replaceState(null, "", location.pathname + location.search);
    var h = { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" };
    fetch("https://api.github.com/user", { headers: h })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error("授权令牌无效或已过期")); })
      .then(function (user) {
        return fetch("https://api.github.com/user/emails", { headers: h })
          .then(function (r) { return r.ok ? r.json() : []; })
          .then(function (list) {
            var picked = Array.isArray(list)
              ? (list.find(function (x) { return x.primary && x.verified; })
                 || list.find(function (x) { return x.verified; })) : null;
            return { user: user, email: (picked && picked.email) || user.email || "" };
          });
      })
      .then(function (x) {
        if (!x.user || !x.user.login || !x.email) throw new Error("无法读取已验证邮箱或用户名");
        return fetch("/api/session", {
          method: "POST", credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: token, email: x.email, login: x.user.login }),
        });
      })
      .then(function (r) { if (!r.ok) throw new Error("写入登录态失败"); window.location.reload(); })
      .catch(function (e) {
        var msg = document.getElementById("login-msg");
        var overlay = document.getElementById("login-overlay");
        if (overlay) overlay.hidden = false;
        if (msg) { msg.hidden = false; msg.textContent = e.message || "登录失败"; }
      });
  }

  /* ---------- 登录方式选择（OAuth / PAT） ---------- */
  function applyLoginI18n() {
    var set = function (id, key) {
      var el = document.getElementById(id);
      if (el) el.textContent = t(key);
    };
    set("login-title", "loginTitle");
    set("login-desc", "loginDesc");
    set("oauth-title", "loginOauth");
    set("pat-title", "loginPat");
    set("pat-hint", "loginPatHint");
    set("pat-label", "loginPatLabel");
    set("pat-scope-hint", "loginPatScopeHint");
    set("pat-submit", "loginPatSubmit");
    set("login-close", "loginCancel");
    var input = document.getElementById("pat-input");
    if (input) input.placeholder = t("loginPatPlaceholder");
  }

  function closeLoginModal() {
    var overlay = document.getElementById("login-overlay");
    if (!overlay) return;
    overlay.hidden = true;
    var form = document.getElementById("login-pat");
    if (form) form.hidden = true;
    var input = document.getElementById("pat-input");
    if (input) input.value = "";
    var msg = document.getElementById("login-msg");
    if (msg) msg.hidden = true;
    var patBtn = document.getElementById("pat-option");
    if (patBtn) patBtn.classList.remove("is-active");
  }

  function openLoginModal() {
    var overlay = document.getElementById("login-overlay");
    var oauthBtn = document.getElementById("oauth-option");
    var hint = document.getElementById("oauth-hint");
    if (!overlay || !oauthBtn || !hint) return;
    overlay.hidden = false;
    applyLoginI18n();
    // 打开时先验证 OAuth 配置，没配就保持灰色不可点击
    oauthBtn.disabled = true;
    hint.textContent = t("loginOauthChecking");
    fetch("/api/auth-config", { credentials: "same-origin" })
      .then(function (r) { if (!r.ok) throw new Error("config"); return r.json(); })
      .then(function (d) {
        var btn = document.getElementById("oauth-option");
        var h = document.getElementById("oauth-hint");
        if (!btn || !h) return;
        btn.disabled = !d.oauth_configured;
        h.textContent = d.oauth_configured ? t("loginOauthReady") : t("loginOauthDisabled");
      })
      .catch(function () {
        var h = document.getElementById("oauth-hint");
        if (h) h.textContent = t("loginOauthFailed");
      });
  }

  function initLoginModal() {
    var loginBtn = document.getElementById("login-btn");
    var overlay = document.getElementById("login-overlay");
    var oauthBtn = document.getElementById("oauth-option");
    var patBtn = document.getElementById("pat-option");
    var form = document.getElementById("login-pat");
    if (!loginBtn || !overlay || !oauthBtn || !patBtn || !form) return;

    loginBtn.addEventListener("click", openLoginModal);
    oauthBtn.addEventListener("click", function () {
      if (oauthBtn.disabled) return;
      window.location.href = "/auth";
    });
    patBtn.addEventListener("click", function () {
      form.hidden = false;
      patBtn.classList.add("is-active");
      var input = document.getElementById("pat-input");
      if (input) input.focus();
    });
    document.getElementById("login-close").addEventListener("click", closeLoginModal);
    overlay.addEventListener("click", function (e) {
      if (e.target === overlay) closeLoginModal();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !overlay.hidden) closeLoginModal();
    });

    // 浏览器直连 GitHub 校验 PAT，再交给 Worker 写 cookie。
    // 不走 Worker 出站子请求：Cloudflare 部分边缘节点到 api.github.com 的 TLS 握手
    // 稳定失败（525），而 workers.dev 的 zone 出站设置用户不可配置。
    // GitHub REST API 支持任意源 CORS 且预检允许 Authorization；不要加
    // X-GitHub-Api-Version 等头，它不在 Allow-Headers 白名单里会导致预检失败。
    function ghDirect(path, token) {
      return fetch("https://api.github.com" + path, {
        method: "GET",
        headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" },
      });
    }

    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      var input = document.getElementById("pat-input");
      var msg = document.getElementById("login-msg");
      var submit = document.getElementById("pat-submit");
      var token = (input.value || "").trim();
      if (!token) {
        msg.hidden = false;
        msg.textContent = t("loginPatRequired");
        return;
      }
      submit.disabled = true;
      submit.textContent = t("loginSubmitting");
      msg.hidden = true;
      try {
        var u = await ghDirect("/user", token);
        if (u.status === 401) throw new Error("PAT 无效或已过期");
        if (!u.ok) throw new Error("GitHub 校验失败（HTTP " + u.status + "），请稍后重试");
        var user = await u.json();
        if (!user || !user.login) throw new Error("GitHub 未返回用户名，PAT 可能权限不足");

        var em = await ghDirect("/user/emails", token);
        var list = em.ok ? await em.json() : [];
        var picked = Array.isArray(list)
          ? (list.find(function (x) { return x.primary && x.verified; })
             || list.find(function (x) { return x.verified; }))
          : null;
        var email = (picked && picked.email) || user.email || "";
        if (!email) throw new Error("无法读取已验证邮箱，PAT 需要 user:email 权限");

        // CORS expose 含 X-OAuth-Scopes；fine-grained PAT 不返回该头，不误报
        var scopes = (u.headers.get("x-oauth-scopes") || "").split(",")
          .map(function (s) { return s.trim(); }).filter(Boolean);
        var warning = scopes.length && !scopes.some(function (s) { return s === "repo" || s === "public_repo"; })
          ? "该 PAT 缺少 public_repo 权限，点赞 / 评论 / 请求新文章可能失败" : "";

        // 校验通过后才把 token 交给 Worker 写 HttpOnly cookie（Worker 不再出站 GitHub）
        var r = await fetch("/api/session", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: token, email: email, login: user.login }),
        });
        var d = await r.json().catch(function () { return {}; });
        if (!r.ok || !d.ok) throw new Error(d.error || t("loginFailed"));

        input.value = "";
        if (warning) {
          msg.hidden = false;
          msg.textContent = warning;
          setTimeout(function () { window.location.reload(); }, 1800);
        } else {
          window.location.reload();
        }
      } catch (err) {
        var text = (err && err.message) || t("loginFailed");
        // TypeError 一般是浏览器到 api.github.com 的网络/CORS 失败，不是本站 525
        if (err instanceof TypeError) {
          text = "浏览器直连 GitHub 失败，请检查网络后再试（" + text + "）";
        }
        msg.hidden = false;
        msg.textContent = text;
        submit.disabled = false;
        submit.textContent = t("loginPatSubmit");
      }
    });
  }

  /* ---------- 首次访问隐私确认（需求③） ---------- */
  var PRIVACY_ACK_KEY = "blog-privacy-ack-v1";
  function initPrivacy() {
    var overlay = document.getElementById("privacy-overlay");
    var ack = document.getElementById("privacy-ack");
    if (!overlay || !ack) return;
    var stored = "";
    try { stored = localStorage.getItem(PRIVACY_ACK_KEY) || ""; } catch (e) { /* 隐私模式下 localStorage 不可用 */ }
    if (stored) return;
    overlay.hidden = false;
    ack.focus();
    ack.addEventListener("click", function () {
      try { localStorage.setItem(PRIVACY_ACK_KEY, String(Date.now())); } catch (e) {}
      overlay.hidden = true;
    });
  }

  /* ---------- 启动 ---------- */
  function boot() {
    document.getElementById("year").textContent = new Date().getFullYear();
    applyTheme();
    applyLang();
    initAuth();
    consumeOAuthHash();
    initLoginModal();
    initPrivacy();
    initDeployProgress();
    restoreScrollFromHash();

    document.getElementById("theme-toggle").addEventListener("click", function () {
      state.theme = state.theme === "dark" ? "light" : "dark";
      applyTheme();
    });

    document.querySelectorAll(".lang-switch button").forEach(function (b) {
      b.addEventListener("click", function () {
        state.lang = b.getAttribute("data-lang");
        applyLang();
        router();
      });
    });

    // 搜索
    var input = document.getElementById("search-input");
    var searchBox = document.getElementById("search-box");
    if (input) {
      input.addEventListener("input", function () {
        state.query = input.value;
        syncUrl();
        updateSearchPanel();
        if (parseRoute().view === "home") {
          renderHome();
          var i2 = document.getElementById("search-input");
          if (i2) { i2.focus(); i2.setSelectionRange(i2.value.length, i2.value.length); }
        }
      });
      input.addEventListener("focus", updateSearchPanel);
    }
    var searchBtn = document.getElementById("search-toggle");
    if (searchBtn && searchBox) {
      searchBtn.addEventListener("click", function () {
        searchBox.classList.toggle("search--open");
        if (searchBox.classList.contains("search--open")) input && input.focus();
      });
    }
    document.addEventListener("click", function (e) {
      if (!e.target.closest || !e.target.closest("#search-box")) {
        var panel = document.getElementById("search-panel");
        if (panel) panel.classList.remove("is-open");
      }
    });

    // 站内链接：拦截同源链接，改用 History API（保留新标签页打开等原生行为）
    document.addEventListener("click", function (e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      var a = e.target.closest && e.target.closest("a[href]");
      if (!a) return;
      if (a.target === "_blank" || a.hasAttribute("download") || a.hasAttribute("data-no-spa")) return;
      var href = a.getAttribute("href");
      if (!href || href.charAt(0) === "#" || href.indexOf("//") === 0) return;
      var url;
      try { url = new URL(href, location.origin); } catch (err) { return; }
      if (url.origin !== location.origin) return;
      e.preventDefault();
      navigate(url.pathname + url.search + url.hash);
    });

    var backTop = document.getElementById("back-top");
    if (backTop) {
      backTop.addEventListener("click", function () {
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    }

    var ticking = false;
    window.addEventListener("scroll", function () {
      if (ticking) return;
      ticking = true;
      window.requestAnimationFrame(function () { updateProgress(); ticking = false; });
    }, { passive: true });

    window.addEventListener("resize", function () { syncTocOpen(); }, { passive: true });
    window.addEventListener("popstate", router);

    loadPosts().then(router).catch(function () { router(); });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else { boot(); }
})();
