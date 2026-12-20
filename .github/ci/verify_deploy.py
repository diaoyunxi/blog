#!/usr/bin/env python3
"""CI 验证部署：确认线上产物就是本次提交构建出的版本。

deploy-worker.yml 在 wrangler deploy 之后用浏览器 UA 拉取线上文件，
再调用本脚本比对 GITHUB_SHA、/deploy.json、页脚哈希与登录方式配置。
"""
import argparse
import json
import pathlib
import sys


def load_json(path):
    with pathlib.Path(path).open(encoding="utf-8") as f:
        return json.load(f)


def verify(sha, deploy_json, index_html, auth_config, app_js, gh_api_js,
           mentions_json, history_json, structure_json, repo_root=""):
    short = sha[:7]
    d = load_json(deploy_json)
    assert d.get("sha") == sha, f"线上 deploy.json sha={d.get('sha')}，期望 {sha}"
    assert d.get("short") == short, f"线上 short={d.get('short')}，期望 {short}"
    assert d.get("deployed_at"), "deploy.json 缺少 deployed_at"
    # run_id 等为附加信息：npm 子进程未必继承 runner 的 GITHUB_* / DEPLOY_* 变量，
    # 空值不阻断验证；核心是 sha / 页脚哈希 / 登录端点三项与本次提交一致。

    html = pathlib.Path(index_html).read_text(encoding="utf-8")
    assert "site-footer__deploy" in html, "页面缺少部署提交行"
    assert ">" + short + "</span>" in html, f"页面底部未写入部署提交哈希 {short}"

    # 前端资源必须带本次部署的版本号，且线上 app.js 确实包含 PAT 登录逻辑。
    # 否则 /assets/* 的 immutable 缓存会让老用户停留在旧版前端：
    # 点「登入」直接跳 /auth → 503，看不到 PAT 选项（没配 OAuth 时无法用 PAT）。
    assert f'/assets/js/app.js?v={short}' in html, f"index.html 未引用带 v={short} 的 app.js"
    assert f'/assets/js/translate.js?v={short}' in html, f"index.html 未引用带 v={short} 的 translate.js"
    assert f'/assets/js/gh-api.js?v={short}' in html, f"index.html 未引用带 v={short} 的 gh-api.js"
    assert f'/assets/js/session.js?v={short}' in html, f"index.html 未引用带 v={short} 的 session.js"
    js = pathlib.Path(app_js).read_text(encoding="utf-8")
    assert "BlogSession.set" in js and "login-pat" in js, "线上 app.js 缺少 PAT 登录逻辑"
    # 登录态已全部下放浏览器：旧 Worker 端点不得残留在前端（否则等于没省）
    for dead in ("/api/session", "/api/token", "/api/me", "/api/progress", "/api/auth-config",
                 'fetch("/auth")', "/logout"):
        assert dead not in js, "线上 app.js 仍残留已下放的 Worker 端点：" + dead
    assert "sessionInfo" in js and "/auth-config.json" in js and "beginOAuth" in js, \
        "线上 app.js 未接入本地会话 / 静态登录配置"
    # 必须是「浏览器直连 GitHub 校验」的新前端，避免旧版走 Worker 出站被 525 钉死
    assert "https://api.github.com" in js and "ghDirect" in js, \
        "线上 app.js 仍是 Worker 出站校验版（部分边缘节点会稳定 525）"
    assert "BlogGh.interact" in js and "BlogGh.newPost" in js and "BlogGh.ciStatus" in js, \
        "线上 app.js 未接入浏览器端 GitHub API 层"
    # 进度条必须按「线上产物生效」判定，旧版按时间窗判定会出现「刚提交就显示完成」
    assert "ensureStrictTilde" in js and "strictTilde" in js, \
        "线上 app.js 缺单波浪线删除线修复（AI 文章的 ~ 约数会被划掉）"
    for name in ("PROGRESS_BASE_SHA_KEY", "PROGRESS_EXPECT_KEY",
                 "BlogGh.liveDeploy", "BlogGh.liveInteraction", "BlogGh.progressDecision",
                 'ci: "unknown"'):
        assert name in js, "线上 app.js 仍是旧版进度条（缺 " + name + "）"
    g = pathlib.Path(gh_api_js).read_text(encoding="utf-8")
    assert "https://api.github.com" in g and "BlogGh" in g, "线上 gh-api.js 不是浏览器端 GitHub API 层"
    assert "BlogSession.token" in g and "/api/token" not in g, \
        "线上 gh-api.js 仍走 Worker 取 key（登录态未下放）"
    for name in ("interact", "newPost", "ciStatus", "ensureFork", "writeInteractions"):
        assert name in g, f"线上 gh-api.js 缺少 {name}"

    # 评论区 @ 必须已上线：前端有解析/修订链路，构建产物有全局索引
    assert "BlogGh.botFeedback" in js and "mentionTitle" in js and "linkMentions" in js, \
        "线上 app.js 缺评论区 @ 逻辑"
    assert "botFeedback" in g and "parseMentions" in g, \
        "线上 gh-api.js 缺 @ 解析或修订 Issue 逻辑"
    m = load_json(mentions_json)
    assert m.get("v") == 1 and isinstance(m.get("users"), dict), \
        "线上 mentions.json 不是构建时生成的被 @ 全局索引"
    # 上游作者本人登录时不能走 fork 判定（会被误报 409），必须直写 main
    assert "isUpstreamOwner" in g, \
        "线上 gh-api.js 缺上游作者本人直写修复"
    assert "interactionDirect" in js, \
        "线上 app.js 缺上游作者本人直写文案"
    # 标题右侧版本历史下拉 + A/B 并排对比必须已上线，且不能是弹窗版
    assert "initHistory" in js and "diffRows" in js and "history-compare" in js, \
        "线上 app.js 缺文章版本历史下拉与对比逻辑"
    assert "showHistoryView" in js and "restoreCurrentView" in js and "history-view" in js, \
        "线上 app.js 仍是弹窗版历史视图（应直接显示在文章界面内）"
    assert "openHistoryModal" not in js, "线上 app.js 残留历史弹窗逻辑"
    assert "history-diff__sign" in js and "history-diff__stat" in js, \
        "线上 app.js 缺对比 +/- 标记与变更统计（高亮可能未生效）"
    assert "bindDiffScrollSync" in js, \
        "线上 app.js 缺双栏横向滑动联动"
    # 目录结构：禁止一个文件作为一个目录，存量例外冻结不得新增
    st = load_json(structure_json)
    assert st.get("v") == 1 and st.get("rule") == "no-file-as-dir", \
        "线上 structure.json 不是目录结构校验产物"
    known = set(st.get("known_exceptions") or [])
    viol = st.get("violations") or []
    assert set(viol) <= known and len(viol) == len(set(viol)), \
        "线上存在未登记的「文章当目录」结构（禁止一个文件作为一个目录）：" + str(viol)[:300]
    assert st.get("article_dirs", 0) > 0, "线上结构校验的文章目录数为 0"
    assert "keepLeader" in js and "alignWidths" in js, \
        "线上 app.js 仍是互绑 scroll 的旧版联动（惯性会左右抖动）"
    h = load_json(history_json)
    assert h.get("v") == 1 and isinstance(h.get("files"), dict), \
        "线上 history.json 不是构建时生成的版本历史索引"
    # 完整性：构建时任何 git 读取失败都必须告警，不能静默给出不全的下拉
    assert not h.get("warnings"), "线上版本历史索引存在告警：" + str(h.get("warnings"))[:300]
    assert h.get("files_count", 0) > 0 and h.get("versions_total", 0) >= h["files_count"], \
        "线上版本历史索引为空或版本数不足（历史查看不全）"
    # 直接在 CI checkout 里比对：线上每个文件的 sha 列表 == git log --follow 的真实历史
    if repo_root:
        import subprocess
        # 与 build.mjs 的 PATH_RENAMES 一致：「总览」下沉后新路径在旧 sha 上不存在，
        # 比对时也要回退到旧路径取内容，否则 want 会漏掉整篇历史、误判为不一致。
        renames = {
            "人工智能/生成式模型/文生图扩散原理/总览/cn.md":
                "人工智能/生成式模型/文生图扩散原理/cn.md",
            "人工智能/生成式模型/文生图扩散原理/总览/en.md":
                "人工智能/生成式模型/文生图扩散原理/en.md",
            "人工智能/生成式模型/本地小模型各任务能力评估/总览/cn.md":
                "人工智能/生成式模型/本地小模型各任务能力评估/cn.md",
        }
        for file, url in h["files"].items():
            snap = pathlib.Path(repo_root) / "dist" / url.lstrip("/")
            assert snap.exists(), f"缺版本快照 {url}"
            got = [v["sha"] for v in load_json(snap).get("versions", [])]
            out = subprocess.check_output(
                ["git", "-c", "safe.directory=*", "log", "--follow", "--full-history",
                 "--format=%H", "--", "blog/" + file],
                cwd=repo_root, text=True)
            want = [x for x in out.strip().split("\n") if x]
            def has_content(sha, rel):
                return subprocess.run(
                    ["git", "-c", "safe.directory=*", "show", sha + ":blog/" + rel],
                    cwd=repo_root, stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL).returncode == 0
            want = [x for x in want
                    if has_content(x, file) or has_content(x, renames.get(file, file))]
            assert got == want[:1000], f"{file}: 线上版本列表与真实 git 历史不符（历史查看不全）"

    a = load_json(auth_config)
    assert a.get("v") == 1 and a.get("pat_enabled") is True, "线上登录方式静态配置无效"
    assert isinstance(a.get("oauth_configured"), bool), "线上登录方式静态配置缺 oauth_configured"

    print(
        "CI 验证部署：deploy.json sha=%s，页脚哈希=%s，pat_enabled=%s，run_id=%s"
        % (d["sha"], short, a["pat_enabled"], d.get("run_id") or "(未记录)")
    )
    return 0


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--sha", required=True)
    p.add_argument("--deploy-json", required=True)
    p.add_argument("--index-html", required=True)
    p.add_argument("--auth-config", required=True)
    p.add_argument("--app-js", required=True)
    p.add_argument("--gh-api-js", required=True)
    p.add_argument("--mentions-json", required=True)
    p.add_argument("--history-json", required=True)
    p.add_argument("--structure-json", required=True)
    p.add_argument("--repo-root", default="")
    a = p.parse_args()
    try:
        return verify(a.sha, a.deploy_json, a.index_html, a.auth_config, a.app_js,
                      a.gh_api_js, a.mentions_json, a.history_json, a.structure_json, a.repo_root)
    except (AssertionError, OSError, ValueError, KeyError) as e:
        # 由 workflow 在重试耗尽后统一发 ::error::，避免传播延迟期间的多次误报
        print(f"CI 验证部署未通过：{e}")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
