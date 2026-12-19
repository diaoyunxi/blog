/* ============================================================
   translate.js — 单语文章的按需机器翻译
   借鉴 xnx3/translate（translate.js）的核心思路，但不引入其全局单例：
     - translate.element.findNode()：TreeWalker 扫描文本节点
     - translate.ignore：按 tag / class / id 忽略代码块、公式、按钮
     - translate.util.split()：按字符数 + 条数分批，避免单次请求过大
     - translate.service.use('client.edge')：微软 Edge 客户端翻译通道，无需 API Key
     - translate.storage：译文一级缓存（localStorage），重复阅读不重复请求
   只作用于调用方传入的根节点（文章正文 #prose 与目录 #article-side），
   不启用 translate.listener 全局监听、不渲染自带语言选择 UI、不碰页面其它区域。
   仅当文章只有 cn.md 或只有 en.md、且用户所选语言与源语言不同时由 app.js 调用；
   中英文件都有的文章直接读取对应 md，完全不走翻译。
   ============================================================ */
(function (global) {
  "use strict";

  // 博客语种 → translate.js 的 local 语种 id → client.edge 的 serviceId
  // （取自 xnx3/translate 的 translate.service.edge.language.json）
  var LANGS = {
    "zh-CN": { local: "chinese_simplified", edge: "zh-CHS" },
    en: { local: "english", edge: "en" },
  };

  // 取自 xnx3/translate 的 translate.service.edge.api.translate
  var EDGE_API =
    "https://edge.microsoft.com/translate/translatetext?from={from}&to={to}&isEnterpriseClient=false";
  var MAX_CHARS = 40000; // 与 translate.util.split(textArray, 40000, 900) 对齐
  var MAX_ITEMS = 900;
  var CACHE_PREFIX = "blog-tr-v1:";
  var CACHE_LIMIT = 2000;

  // 借鉴 translate.ignore.tag / translate.ignore.class
  var IGNORE_TAGS = {
    CODE: 1, PRE: 1, KBD: 1, SAMP: 1, SCRIPT: 1, STYLE: 1, NOSCRIPT: 1,
    TEXTAREA: 1, SVG: 1, MATH: 1, SELECT: 1, OPTION: 1, BUTTON: 1,
  };
  var IGNORE_CLASSES = [
    "ignore", "hljs", "code-wrap", "copy-btn", "katex", "katex-display",
    "katex-html", "katex-mathml", "base", "strut", "annotation",
    "post-nav", "guess-next", "interactions", "tag", "crumb",
    "toc__title", "translate-badge", "article-head__meta",
  ];

  var currentToken = 0;

  function isIgnored(node) {
    var ele = node && node.parentElement;
    if (!ele) return true;
    var parent = ele;
    var max = 100; // 与 translate.element.isIgnore 的向上回溯上限一致
    while (parent && max-- > 0) {
      if (IGNORE_TAGS[parent.tagName]) return true;
      if (parent.classList && parent.classList.length) {
        for (var i = 0; i < IGNORE_CLASSES.length; i++) {
          if (parent.classList.contains(IGNORE_CLASSES[i])) return true;
        }
      }
      if (parent.getAttribute && parent.getAttribute("translate") === "no") return true;
      parent = parent.parentElement;
    }
    return false;
  }

  // 纯标点 / 数字 / 空白不送翻译，避免无意义请求与符号被改写
  function hasLetters(s) {
    return /[\u3400-\u9fffA-Za-z]/.test(s);
  }

  // 借鉴 translate.element.findNode()：只收集要翻译的 #text 节点
  function scan(roots) {
    var nodes = [];
    for (var r = 0; r < roots.length; r++) {
      var root = roots[r];
      if (!root || !global.document.createTreeWalker) continue;
      var walker = global.document.createTreeWalker(root, global.NodeFilter.SHOW_TEXT, null, false);
      var n;
      while ((n = walker.nextNode())) {
        if (isIgnored(n)) continue;
        var s = n.nodeValue || "";
        if (!s.trim() || !hasLetters(s)) continue;
        nodes.push(n);
      }
    }
    return nodes;
  }

  // 借鉴 translate.util.split()：按总字符数与条数切批
  function split(texts) {
    var batches = [], cur = [], chars = 0;
    for (var i = 0; i < texts.length; i++) {
      var s = texts[i];
      if (cur.length >= MAX_ITEMS || (chars + s.length > MAX_CHARS && cur.length)) {
        batches.push(cur); cur = []; chars = 0;
      }
      cur.push(s); chars += s.length;
    }
    if (cur.length) batches.push(cur);
    return batches;
  }

  // 译文一级缓存的 key（借鉴 translate.storage 的思路，本地不存原文）
  function hash(s) {
    var h1 = 5381, h2 = 52711;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 = ((h1 << 5) + h1 + c) >>> 0;
      h2 = ((h2 << 5) + h2 + c) >>> 0;
    }
    return h1.toString(36) + "-" + h2.toString(36) + "-" + s.length;
  }

  function cacheKey(from, to, text) {
    return CACHE_PREFIX + from + ">" + to + ":" + hash(text);
  }

  function readCache(key) {
    try { return global.localStorage.getItem(key); } catch (e) { return null; }
  }

  function writeCache(key, value) {
    try {
      if (global.localStorage.length > CACHE_LIMIT) pruneCache();
      global.localStorage.setItem(key, value);
    } catch (e) { /* 隐私模式 / 配额满：不影响翻译 */ }
  }

  function pruneCache() {
    try {
      var keys = [];
      for (var i = 0; i < global.localStorage.length; i++) {
        var k = global.localStorage.key(i);
        if (k && k.indexOf(CACHE_PREFIX) === 0) keys.push(k);
      }
      keys.slice(0, Math.floor(keys.length / 2)).forEach(function (k) {
        global.localStorage.removeItem(k);
      });
    } catch (e) { /* 忽略 */ }
  }

  // 借鉴 translate.service.edge.translate()：POST 文本数组，解析 translations[0].text
  function edgeRequest(from, to, texts) {
    var url = EDGE_API.replace("{from}", LANGS[from].edge).replace("{to}", LANGS[to].edge);
    return global.fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(texts),
    }).then(function (r) {
      if (!r.ok) throw new Error("edge HTTP " + r.status);
      return r.json();
    }).then(function (arr) {
      if (!Array.isArray(arr) || arr.length !== texts.length) {
        throw new Error("edge 响应条数不符");
      }
      return arr.map(function (x) {
        return (x && x.translations && x.translations[0] && x.translations[0].text) || "";
      });
    });
  }

  /**
   * 翻译指定根区域内的文本节点。
   * @param {Element[]} roots 只翻译这些元素内的文本（文章正文 / 目录）
   * @param {string} from 源语种 "zh-CN" | "en"
   * @param {string} to 目标语种 "zh-CN" | "en"
   * @param {Function} onState 状态回调："running" | "done" | "failed"
   * @returns {boolean} 是否发起
   */
  function run(roots, from, to, onState) {
    roots = roots.filter(Boolean);
    if (!LANGS[from] || !LANGS[to] || from === to || !roots.length) return false;
    var token = ++currentToken;
    var nodes = scan(roots);
    if (!nodes.length) return false;

    var texts = nodes.map(function (n) { return n.nodeValue; });
    var keys = texts.map(function (s) { return cacheKey(from, to, s); });
    var result = keys.map(function (k) { return readCache(k) || ""; });
    var pendingIdx = [];
    var pendingTexts = [];
    result.forEach(function (v, i) {
      if (!v) { pendingIdx.push(i); pendingTexts.push(texts[i]); }
    });

    var state = onState || function () {};
    var batches = split(pendingTexts);
    var offset = 0;
    var chain = Promise.resolve();

    if (batches.length) state("running");
    batches.forEach(function (batch) {
      var start = offset;
      offset += batch.length;
      chain = chain.then(function () {
        if (token !== currentToken) return;
        return edgeRequest(from, to, batch).then(function (translated) {
          if (token !== currentToken) return;
          translated.forEach(function (v, j) {
            var idx = pendingIdx[start + j];
            result[idx] = v || "";
            if (v) writeCache(keys[idx], v);
          });
        });
      });
    });

    // 只改 nodeValue，不动 DOM 结构与标题锚点 id；切页后旧节点已脱离文档则不写回
    function commit() {
      var ok = 0;
      nodes.forEach(function (n, i) {
        var v = result[i];
        if (!v || !n.isConnected) return;
        n.nodeValue = v;
        ok++;
      });
      return ok;
    }
    chain.then(function () {
      if (token !== currentToken) return;
      var ok = commit();
      // 全部命中缓存时 batches 为空，也要把缓存译文写回
      state(ok ? "done" : (batches.length ? "failed" : "done"));
    }).catch(function () {
      if (token !== currentToken) return;
      // 翻译失败时保留原文，不破坏阅读；已缓存的批次仍可写回
      var ok = commit();
      state(ok ? "done" : "failed");
    });
    return true;
  }

  // 切到别的页面时调用：让进行中的翻译任务不再写回旧节点
  function cancel() { currentToken++; }

  global.BlogTranslate = {
    run: run,
    cancel: cancel,
    // 暴露纯逻辑便于回归测试
    _internal: { LANGS: LANGS, IGNORE_TAGS: IGNORE_TAGS, IGNORE_CLASSES: IGNORE_CLASSES,
      scan: scan, split: split, hash: hash, cacheKey: cacheKey, isIgnored: isIgnored,
      hasLetters: hasLetters, EDGE_API: EDGE_API },
  };
})(typeof window !== "undefined" ? window : globalThis);
