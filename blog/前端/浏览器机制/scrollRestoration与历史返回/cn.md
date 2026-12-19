---
title: 网页返回时滚动位置为何有的能恢复有的不行：scrollRestoration 与浏览器历史机制
date: 2026-12-19
lang: zh-CN
tags: [浏览器机制, scrollRestoration, 历史记录, 单页应用, 前端]
summary: 解释为什么有的网页点返回能回到上次阅读位置、有的不行（且与锚点 # 无关），讲清 history.scrollRestoration、HTML5 History API 与 SPA/MPA 在滚动恢复上的差异，并给出可落地的修复方案。
source_issue: https://github.com/diaoyunxi/blog/issues/32
---

# 网页返回时滚动位置为何有的能恢复、有的不行

## 背景：你观察到的现象

在浏览器里看长页面（文章、文档、论坛帖）读到一半，按「返回」回到上一个页面时，会发现两种情况：

- 有的网站**自动跳回你上次读到的那一行**，继续往下读很方便；
- 有的网站返回后**从头开始**，或者停在某个奇怪的中间位置，得重新翻回去。

更让人困惑的是：明明没人在 URL 里写 `#` 锚点，恢复行为却不一样。Issue 里那句"没有使用 `#`"正点中了要害——**滚动位置恢复（scroll restoration）和锚点跳转（fragment navigation）是两套完全独立的机制**。下面把它们拆开讲清楚。

## 定位与分层：谁负责"记住你读到哪里"

这件事横跨三层，先分清各自职责，否则容易把锅甩错地方：

1. **页面内的锚点（`#`）**：属于 URL fragment。点 `#某元素` 或 URL 末尾带 `#id`，浏览器把视口**立即**滚到那个元素。它是一次性的、由 URL 决定的跳转，**不是**"记住上次读到哪里"。所以"没用 `#` 也能恢复"是正常现象，二者不相干。
2. **浏览器的历史 + 滚动恢复**：这是主角。浏览器在每次真实导航（`load`）时会记录该文档的滚动位置到历史记录条目里；当你按「返回/前进」回到这条记录时，浏览器会**自动把视口滚回上次离开时的位置**。
3. **网页自身的 JavaScript**：网页可以用 `history.scrollRestoration` 和 `scroll`/`resize` 事件**干预**第 2 层，把"自动恢复"关掉，或自己实现一套恢复逻辑。

第 2 层是原生默认行为，第 3 层是网站主动覆盖的行为。"有时行、有时不行"的本质，就是**这两层在不同网站上的叠加结果不同**。

## 核心机制一：`history.scrollRestoration`

`History` 接口上有个属性 `history.scrollRestoration`，决定浏览器在历史导航（返回/前进）时**要不要自动恢复文档的滚动位置**：

- 默认值是 `"auto"`：浏览器自动恢复，回到你上次阅读的位置；
- 设成 `"manual"`：浏览器**不**自动恢复，页面回到顶部，需要你自己（或用 `scrollTo`）把位置算好再滚过去。

查证过的事实：该属性自 2020 年 1 月起在主流浏览器广泛可用，取值只有 `auto` 与 `manual` 两种，由 MDN 官方文档确认。

```js
// 看看当前页面用了哪种策略
console.log(history.scrollRestoration); // 通常是 "auto"

// 网站主动接管滚动恢复（例如 SPA 要自己控制路由切换的滚动）
history.scrollRestoration = "manual";
```

也就是说，**那些"返回回到顶部"的网站，多半是自己在脚本里写了 `history.scrollRestoration = "manual"`**，或者用了框架默认帮你设成了 `manual`。它们把原生自动恢复关掉了，转而交给前端框架/路由库自己来算"该滚回哪里"。算得准就体验好，算不准（比如路由切换时 DOM 还没渲染完就取值）就出现"停在奇怪位置"或"从头开始"。

## 核心机制二：HTML5 History API（`pushState` / `replaceState`）

`pushState`、`replaceState` 是 HTML5 提供的、**不刷新页面**就能改地址栏 URL 的 API。单页应用（SPA，如 React/Vue/Angular 的路由）几乎全靠它做"伪导航"：点一个路由，URL 变了，但整页并没有重新 `load`，而是 JS 替换了部分内容。

这就带来两个关键差异：

- **真实导航（MPA 多页应用 / 直接输 URL / 点普通链接）**：浏览器每次 `load`，原生 scroll restoration（`auto`）生效，返回基本都能回到上次阅读位置。
- **SPA 内部路由切换**：因为是 JS 把 DOM 换了，文档可能还是同一个，浏览器不会为"每个虚拟页面"各自记一份原生滚动位置。很多 SPA 框架会主动把 `scrollRestoration` 设成 `manual`，然后**自己**在路由切换时做滚动（常见做法是"切到某个路由就滚到顶"）。此时你按浏览器返回键触发的是 `popstate` 事件，页面由框架接管，**是否滚回原位置完全取决于该框架的实现**——实现好的会按你每个历史状态存/取 `scrollTop`，实现差的就一律回顶。

这就是"有的能、有的不能"的最大来源：**原生文档导航 vs SPA 虚拟导航，走的是两条路**。

## 影响"能不能回到原位置"的几个因素

把上面的机制落到具体网页上，下面这些都会改变结果：

| 因素 | 说明 |
| --- | --- |
| `scrollRestoration` 被设为 `manual` | 原生自动恢复被关闭，交给前端；实现不当就回不到原处 |
| SPA 路由切换 | URL 变但不重载，框架默认常"回顶"，除非它自己记录了每个状态的位置 |
| 文档高度变化 | 你离开时页面某处被收起/展开、懒加载图片还没来，回来时总高度变了，"同一个 `scrollTop` 数值"对应的位置就偏了 |
| 内容异步加载 | 回来时正文还是空的（还在请求中），浏览器恢复的位置落在一个空壳上，渲染完成后位置就"对不上"了 |
| 页面被缓存 / 重新渲染 | 从 bfcache 恢复或整页重渲染，滚动状态是否保留取决于实现 |
| 嵌了 iframe | 外层恢复的是外层视口，内层 iframe 的滚动位置不一定跟得上 |

一句话：**"能用"的是原生文档导航且 `scrollRestoration` 为 `auto` 的场景；"不能用"的多是 SPA 或主动关掉自动恢复、或文档高度/加载时序被搅动的场景。**

## 实操：如何验证 & 如何自己实现恢复

**验证当前页是不是被关掉了自动恢复：**

```js
console.log(history.scrollRestoration);
// "manual" 说明网站自己接管了；"auto" 说明走的是浏览器原生恢复
```

**SPA 里手动实现"按每个历史状态回到上次阅读位置"：**

思路：每次 `pushState` 时把 `window.scrollY` 存进 `state`；监听 `popstate` 时把对应 `scrollY` 恢复。

```js
const scrollPositions = {};      // 用历史指针或唯一 key 存每个状态的位置
let historyKey = 0;

function push(url, payload) {
  const key = ++historyKey;
  scrollPositions[key] = window.scrollY;
  history.pushState({ key }, "", url);
}

window.addEventListener("popstate", (e) => {
  const key = e.state?.key ?? 0;
  requestAnimationFrame(() => {
    window.scrollTo(0, scrollPositions[key] ?? 0);
  });
});

// 关键：必须让浏览器别自动干预
history.scrollRestoration = "manual";
```

要点是：恢复要用 `requestAnimationFrame`（等布局/渲染一帧后再滚），否则在内容还没渲染完时取值会不准。

**普通页面想"保持原生行为"：** 什么都不用做，默认就是 `auto`；想彻底关掉再手动接管，才设 `manual`。

## 常见坑与排查

- **现象：返回就回顶，明明没设 `manual`。** 排查：很多前端框架（尤其带"回到顶部"策略的路由）默认就是 `manual`。在控制台打 `history.scrollRestoration` 确认，若已是 `manual` 就不是你代码的问题，而是框架默认策略。
- **现象：偶尔位置偏了。** 多半是懒加载图片 / 异步内容回来时文档高度变了。解法是恢复前 `await` 到内容稳定，或在 `scroll` 监听里做"按元素锚点恢复"而非"按像素值恢复"。
- **现象：iframe 内位置丢。** 外层恢复的是外层视口；要恢复内层，得在 iframe 内部再套一层 `scrollRestoration` 处理（子文档自己的 `history` 与父文档是两套）。
- **排查命令**：DevTools → Console 跑 `history.scrollRestoration`；Network 面板确认返回时到底是真实 `document` 请求还是 bfcache（`bfcache` 命中时整页连同滚动一起被缓存回来）。

## 小结

- **"回到上次阅读位置"靠的是浏览器原生的 scroll restoration（`history.scrollRestoration` 默认 `auto`），跟 `#` 锚点是两回事。**
- 能恢复：原生文档导航、`auto` 模式、文档高度稳定。
- 不能恢复：SPA 虚拟导航（框架常设 `manual` 并默认回顶）、主动设了 `manual`、文档高度因懒加载/异步而变化。
- 想让 SPA 也"回到原处"：手动在 `pushState`/`popstate` 里存/取 `scrollY`，并配合 `requestAnimationFrame`，把 `scrollRestoration` 设为 `manual`。

## 参考

- MDN – `History.scrollRestoration`（取值 `auto`/`manual`、默认值、兼容性，自 2020-01 起广泛可用）：https://developer.mozilla.org/en-US/docs/Web/API/History/scrollRestoration
- MDN – HTML5 History API（`pushState`/`replaceState`/`popstate`）：https://developer.mozilla.org/en-US/docs/Web/API/History_API
