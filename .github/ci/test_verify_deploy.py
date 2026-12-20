#!/usr/bin/env python3
"""回归：build.mjs 部署版本注入 + CI 验证部署脚本。"""
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
VERIFY = ROOT / '.github/ci/verify_deploy.py'
SHA = 'A1b2C3d4E5f60718293a4b5c6d7e8f90123456789'
SHORT = SHA[:7]


def run(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, text=True, **kw)


def main():
    with tempfile.TemporaryDirectory() as tmp:
        work = pathlib.Path(tmp) / 'blog'
        skip = {'.git', 'node_modules', 'dist', '.ci-diag', '__pycache__'}
        for src in ROOT.rglob('*'):
            rel = src.relative_to(ROOT)
            if any(part in skip for part in rel.parts):
                continue
            dst = work / rel
            if src.is_dir():
                dst.mkdir(parents=True, exist_ok=True)
            else:
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(src, dst)
        # 临时工作区建一个最小 git 仓库，让 buildHistory() 能读到真实版本历史
        # （否则 git 读取失败会写 warnings，CI 验证部署会据此判定「历史不全」）
        run(['git', 'init', '-q'], cwd=work)
        run(['git', '-c', 'user.name=T', '-c', 'user.email=t@t', 'add', '-A'], cwd=work)
        r0 = run(['git', '-c', 'user.name=T', '-c', 'user.email=t@t',
                  'commit', '-q', '-m', 'init'], cwd=work)
        assert r0.returncode == 0, r0.stdout + r0.stderr
        env = dict(os.environ, GITHUB_SHA=SHA, GITHUB_REPOSITORY='diaoyunxi/blog',
                   GITHUB_RUN_ID='991', GITHUB_RUN_NUMBER='77',
                   GITHUB_WORKFLOW='Deploy to Cloudflare Workers')
        r = run(['node', 'build.mjs'], cwd=work, env=env)
        assert r.returncode == 0, r.stderr
        assert SHORT in r.stdout, '构建日志应打印部署短哈希'

        d = json.loads((work / 'dist/deploy.json').read_text(encoding='utf-8'))
        assert d['sha'] == SHA and d['short'] == SHORT
        assert d['deployed_at'] and d['run_id'] == '991' and d['run_number'] == '77'
        assert d['workflow'] == 'Deploy to Cloudflare Workers'
        print('PASS build.mjs 生成 deploy.json（sha / short / run 元信息）')

        # workflow 显式传 DEPLOY_*，且优先于冲突的 GITHUB_* 默认值
        env2 = dict(os.environ, DEPLOY_SHA=SHA, DEPLOY_REPOSITORY='diaoyunxi/blog',
                    DEPLOY_RUN_ID='991', DEPLOY_RUN_NUMBER='77',
                    DEPLOY_WORKFLOW='Deploy to Cloudflare Workers',
                    GITHUB_SHA='0' * 40, GITHUB_RUN_ID='wrong', GITHUB_REPOSITORY='wrong/repo')
        r = run(['node', 'build.mjs'], cwd=work, env=env2)
        assert r.returncode == 0, r.stderr
        d = json.loads((work / 'dist/deploy.json').read_text(encoding='utf-8'))
        assert d['sha'] == SHA and d['run_id'] == '991' and d['repository'] == 'diaoyunxi/blog'
        print('PASS DEPLOY_* 显式上下文优先于 GITHUB_*')

        html = (work / 'dist/index.html').read_text(encoding='utf-8')
        assert 'site-footer__deploy' in html
        assert f'>{SHORT}</span>' in html, '页脚应写入短哈希'
        assert f'title="{SHA}"' in html, '页脚应带完整 sha 的 title'
        assert 'UTC</span>' in html, '页脚应写入部署时间'
        # 本站 CSS/JS 引用必须带本次部署版本号，避免 immutable 缓存钉死旧 app.js
        assert f'/assets/js/app.js?v={SHORT}' in html
        assert f'/assets/js/translate.js?v={SHORT}' in html
        assert f'/assets/js/gh-api.js?v={SHORT}' in html
        assert f'/assets/css/base.css?v={SHORT}' in html
        assert '"/assets/js/app.js"' not in html, '不能残留无版本号的 app.js 引用'
        assert f'/assets/css/base.css?v={SHORT}' in (work / 'dist/404.html').read_text(encoding='utf-8')
        # 快照源 index.html 不应被改写（占位还在）
        assert '>dev</span>' in (ROOT / 'index.html').read_text(encoding='utf-8')
        print('PASS build.mjs 注入页脚哈希、时间与静态资源版本号（源码保持占位）')

        auth = work / 'auth-config.json'
        auth.write_text(json.dumps({'v': 1, 'oauth_configured': False,
                                    'client_id': '', 'pat_enabled': True}), encoding='utf-8')
        app_js = str(work / 'dist/assets/js/app.js')
        gh_api_js = str(work / 'dist/assets/js/gh-api.js')
        base = [sys.executable, str(VERIFY), '--sha', SHA,
                '--deploy-json', str(work / 'dist/deploy.json'),
                '--index-html', str(work / 'dist/index.html'),
                '--auth-config', str(auth),
                '--app-js', app_js,
                '--gh-api-js', gh_api_js,
                '--mentions-json', str(work / 'dist/mentions.json'),
                '--history-json', str(work / 'dist/history.json'),
                '--structure-json', str(work / 'dist/structure.json')]
        r = run(base)
        assert r.returncode == 0, r.stdout + r.stderr
        assert 'CI 验证部署' in r.stdout
        print('PASS verify_deploy.py 正常用例')

        # sha 不匹配
        r = run([x if x != SHA else '0' * 40 for x in base])
        assert r.returncode == 1 and 'sha=' in r.stdout
        print('PASS 线上版本与本次提交不符 → 验证失败')

        # 页面缺部署行
        bad_html = work / 'bad.html'
        bad_html.write_text('<html><body>no footer</body></html>', encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(str(work / 'dist/index.html'))] = str(bad_html)
        r = run(cmd)
        assert r.returncode == 1 and '部署提交行' in r.stdout
        print('PASS 页面未写哈希 → 验证失败')

        # pat 登录不可用
        auth.write_text(json.dumps({'pat_enabled': False}), encoding='utf-8')
        r = run(base)
        assert r.returncode == 1 and '静态配置' in r.stdout
        print('PASS 登录方式静态配置无效 → 验证失败')

        # 旧版前端被缓存：index.html 引用无版本号的 app.js
        auth.write_text(json.dumps({'v': 1, 'oauth_configured': False,
                                    'client_id': '', 'pat_enabled': True}), encoding='utf-8')
        stale_html = work / 'stale.html'
        stale_html.write_text(html.replace(f'?v={SHORT}', ''), encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(str(work / 'dist/index.html'))] = str(stale_html)
        r = run(cmd)
        assert r.returncode == 1 and '未引用带' in r.stdout
        print('PASS 静态资源未版本化 → 验证失败（防旧 app.js 缓存）')

        # 线上 app.js 是旧版（没有 PAT 登录逻辑）
        stale_js = work / 'stale-app.js'
        stale_js.write_text('var old = true;', encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(app_js)] = str(stale_js)
        r = run(cmd)
        assert r.returncode == 1 and '缺少 PAT 登录逻辑' in r.stdout
        print('PASS 线上 app.js 缺 PAT 逻辑 → 验证失败')

        # 旧版前端（Worker 出站校验）必须被挡下，否则部分边缘节点稳定 525
        old_js = work / 'old-app.js'
        old_js.write_text('BlogSession.set; login-pat; sessionInfo; /auth-config.json; beginOAuth', encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(app_js)] = str(old_js)
        r = run(cmd)
        assert r.returncode == 1 and '出站校验版' in r.stdout
        print('PASS 旧版 Worker 出站校验前端 → 验证失败')

        # 缺单波浪线修复的旧前端必须被挡下
        old_tilde = work / 'old-tilde-app.js'
        old_tilde.write_text('BlogSession.set; login-pat; sessionInfo; /auth-config.json; beginOAuth; https://api.github.com; ghDirect; '
                             'BlogGh.interact; BlogGh.newPost; BlogGh.ciStatus; '
                             'PROGRESS_BASE_SHA_KEY; PROGRESS_EXPECT_KEY; BlogGh.liveDeploy; '
                             'BlogGh.liveInteraction; BlogGh.progressDecision; ci: "unknown"', encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(app_js)] = str(old_tilde)
        r = run(cmd)
        assert r.returncode == 1 and '单波浪线' in r.stdout
        print('PASS 线上 app.js 缺单波浪线修复 → 验证失败')

        # 线上 app.js 是旧版进度条（无基线 sha / 线上产物核对）必须被挡下
        old_prog = work / 'old-progress-app.js'
        old_prog.write_text('BlogSession.set; login-pat; sessionInfo; /auth-config.json; beginOAuth; https://api.github.com; ghDirect; '
                            'BlogGh.interact; BlogGh.newPost; BlogGh.ciStatus; '
                            'ensureStrictTilde; strictTilde', encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(app_js)] = str(old_prog)
        r = run(cmd)
        assert r.returncode == 1 and '旧版进度条' in r.stdout
        print('PASS 线上 app.js 旧版进度条 → 验证失败')

        # 线上 gh-api.js 是旧版（缺浏览器端 GitHub API 层）必须被挡下
        old_gh = work / 'old-gh-api.js'
        old_gh.write_text('var old = true;', encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(gh_api_js)] = str(old_gh)
        r = run(cmd)
        assert r.returncode == 1 and '不是浏览器端 GitHub API 层' in r.stdout
        print('PASS 线上 gh-api.js 缺浏览器端实现 → 验证失败')

        # 被 @ 全局索引必须在线上产物里
        bad_mentions = work / 'bad-mentions.json'
        bad_mentions.write_text(json.dumps({'v': 0, 'users': []}), encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(str(work / 'dist/mentions.json'))] = str(bad_mentions)
        r = run(cmd)
        assert r.returncode == 1 and '被 @ 全局索引' in r.stdout
        print('PASS 线上缺被 @ 全局索引 → 验证失败')

        # 线上 app.js 缺 @ 逻辑必须被挡下
        old_at = work / 'old-mentions-app.js'
        old_at.write_text('BlogSession.set; login-pat; sessionInfo; /auth-config.json; beginOAuth; https://api.github.com; ghDirect; '
                          'BlogGh.interact; BlogGh.newPost; BlogGh.ciStatus; '
                          'ensureStrictTilde; strictTilde; '
                          'PROGRESS_BASE_SHA_KEY; PROGRESS_EXPECT_KEY; BlogGh.liveDeploy; '
                          'BlogGh.liveInteraction; BlogGh.progressDecision; ci: "unknown"', encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(app_js)] = str(old_at)
        r = run(cmd)
        assert r.returncode == 1 and '评论区 @ 逻辑' in r.stdout
        print('PASS 线上 app.js 缺评论区 @ 逻辑 → 验证失败')

        # 线上 gh-api.js 缺「上游作者本人直写」修复必须被挡下
        old_owner_gh = work / 'old-owner-gh-api.js'
        old_owner_gh.write_text('https://api.github.com; BlogGh; BlogSession.token; interact; newPost; ciStatus; '
                                'ensureFork; writeInteractions; botFeedback; parseMentions', encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(gh_api_js)] = str(old_owner_gh)
        r = run(cmd)
        assert r.returncode == 1 and '本人直写修复' in r.stdout
        print('PASS 线上 gh-api.js 缺上游作者本人直写修复 → 验证失败')

        # 线上 app.js 缺本人直写文案必须被挡下
        old_owner_js = work / 'old-owner-app.js'
        old_owner_js.write_text('BlogSession.set; login-pat; sessionInfo; /auth-config.json; beginOAuth; https://api.github.com; ghDirect; '
                                'BlogGh.interact; BlogGh.newPost; BlogGh.ciStatus; '
                                'ensureStrictTilde; strictTilde; '
                                'PROGRESS_BASE_SHA_KEY; PROGRESS_EXPECT_KEY; BlogGh.liveDeploy; '
                                'BlogGh.liveInteraction; BlogGh.progressDecision; ci: "unknown"; '
                                'BlogGh.botFeedback; mentionTitle; linkMentions', encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(app_js)] = str(old_owner_js)
        r = run(cmd)
        assert r.returncode == 1 and '本人直写文案' in r.stdout
        print('PASS 线上 app.js 缺上游作者本人直写文案 → 验证失败')

        # 线上缺版本历史索引必须被挡下
        bad_history = work / 'bad-history.json'
        bad_history.write_text(json.dumps({'v': 0, 'files': []}), encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(str(work / 'dist/history.json'))] = str(bad_history)
        r = run(cmd)
        assert r.returncode == 1 and '版本历史索引' in r.stdout
        print('PASS 线上缺版本历史索引 → 验证失败')

        # 版本历史索引有告警（git 读取失败/截断）必须被挡下
        hpath = work / 'dist/history.json'
        hdata = json.loads(hpath.read_text(encoding='utf-8'))
        warn_hist = work / 'warn-history.json'
        warn_hist.write_text(json.dumps(dict(hdata, warnings=['浅克隆：读不到 git 历史'])), encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(str(hpath))] = str(warn_hist)
        r = run(cmd)
        assert r.returncode == 1 and '告警' in r.stdout
        print('PASS 线上版本历史索引有告警 → 验证失败（防静默变空）')

        # 版本数不足同样被挡下
        empty_hist = work / 'empty-history.json'
        empty_hist.write_text(json.dumps(dict(hdata, files_count=0, versions_total=0)), encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(str(hpath))] = str(empty_hist)
        r = run(cmd)
        assert r.returncode == 1 and '历史查看不全' in r.stdout
        print('PASS 线上版本历史索引为空 → 验证失败')

        # 弹窗版历史视图必须被挡下（要求直接显示在原界面）
        old_hist_js = work / 'old-history-app.js'
        old_hist_js.write_text('BlogSession.set; login-pat; sessionInfo; /auth-config.json; beginOAuth; https://api.github.com; ghDirect; '
                               'BlogGh.interact; BlogGh.newPost; BlogGh.ciStatus; '
                               'ensureStrictTilde; strictTilde; '
                               'PROGRESS_BASE_SHA_KEY; PROGRESS_EXPECT_KEY; BlogGh.liveDeploy; '
                               'BlogGh.liveInteraction; BlogGh.progressDecision; ci: "unknown"; '
                               'BlogGh.botFeedback; mentionTitle; linkMentions; interactionDirect; '
                               'initHistory; diffRows; history-compare; openHistoryModal', encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(app_js)] = str(old_hist_js)
        r = run(cmd)
        assert r.returncode == 1 and '弹窗版' in r.stdout
        print('PASS 线上仍是弹窗版历史视图 → 验证失败')

        # 缺 +/- 标记与统计的旧前端必须被挡下（对比无红绿色）
        old_diff_js = work / 'old-diff-app.js'
        old_diff_js.write_text('BlogSession.set; login-pat; sessionInfo; /auth-config.json; beginOAuth; https://api.github.com; ghDirect; '
                               'BlogGh.interact; BlogGh.newPost; BlogGh.ciStatus; '
                               'ensureStrictTilde; strictTilde; '
                               'PROGRESS_BASE_SHA_KEY; PROGRESS_EXPECT_KEY; BlogGh.liveDeploy; '
                               'BlogGh.liveInteraction; BlogGh.progressDecision; ci: "unknown"; '
                               'BlogGh.botFeedback; mentionTitle; linkMentions; interactionDirect; '
                               'initHistory; diffRows; history-compare; showHistoryView; '
                               'restoreCurrentView; history-view; prevHidden', encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(app_js)] = str(old_diff_js)
        r = run(cmd)
        assert r.returncode == 1 and '高亮可能未生效' in r.stdout
        print('PASS 线上缺对比 +/- 标记与变更统计 → 验证失败')

        # 缺横向滑动联动的旧前端必须被挡下
        no_scroll_js = work / 'no-scroll-app.js'
        no_scroll_js.write_text('BlogSession.set; login-pat; sessionInfo; /auth-config.json; beginOAuth; https://api.github.com; ghDirect; '
                                'BlogGh.interact; BlogGh.newPost; BlogGh.ciStatus; '
                                'ensureStrictTilde; strictTilde; '
                                'PROGRESS_BASE_SHA_KEY; PROGRESS_EXPECT_KEY; BlogGh.liveDeploy; '
                                'BlogGh.liveInteraction; BlogGh.progressDecision; ci: "unknown"; '
                                'BlogGh.botFeedback; mentionTitle; linkMentions; interactionDirect; '
                                'initHistory; diffRows; history-compare; showHistoryView; '
                                'restoreCurrentView; history-view; prevHidden; '
                                'history-diff__sign; history-diff__stat', encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(app_js)] = str(no_scroll_js)
        r = run(cmd)
        assert r.returncode == 1 and '横向滑动联动' in r.stdout
        print('PASS 线上缺双栏横向滑动联动 → 验证失败')

        # 旧版互绑联动（会抖）必须被挡下
        jitter_js = work / 'jitter-app.js'
        jitter_js.write_text('BlogSession.set; login-pat; sessionInfo; /auth-config.json; beginOAuth; https://api.github.com; ghDirect; '
                             'BlogGh.interact; BlogGh.newPost; BlogGh.ciStatus; '
                             'ensureStrictTilde; strictTilde; '
                             'PROGRESS_BASE_SHA_KEY; PROGRESS_EXPECT_KEY; BlogGh.liveDeploy; '
                             'BlogGh.liveInteraction; BlogGh.progressDecision; ci: "unknown"; '
                             'BlogGh.botFeedback; mentionTitle; linkMentions; interactionDirect; '
                             'initHistory; diffRows; history-compare; showHistoryView; '
                             'restoreCurrentView; history-view; prevHidden; '
                             'history-diff__sign; history-diff__stat; bindDiffScrollSync', encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(app_js)] = str(jitter_js)
        r = run(cmd)
        assert r.returncode == 1 and '惯性会左右抖动' in r.stdout
        print('PASS 线上仍是互绑 scroll 的旧版联动 → 验证失败')

        # 线上结构校验产物缺失 / 出现新违规必须被挡下
        bad_struct = work / 'bad-structure.json'
        bad_struct.write_text(json.dumps({'v': 0, 'rule': 'none', 'violations': [],
                                         'known_exceptions': [], 'article_dirs': 0}), encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(str(work / 'dist/structure.json'))] = str(bad_struct)
        r = run(cmd)
        assert r.returncode == 1 and '目录结构校验产物' in r.stdout
        print('PASS 线上 structure.json 不是结构校验产物 → 验证失败')

        cur_struct = json.loads((work / 'dist/structure.json').read_text(encoding='utf-8'))
        extra_struct = work / 'extra-structure.json'
        extra_struct.write_text(json.dumps(dict(cur_struct,
            violations=cur_struct['violations'] + ['人工智能/新违规目录'])), encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(str(work / 'dist/structure.json'))] = str(extra_struct)
        r = run(cmd)
        assert r.returncode == 1 and '禁止一个文件作为一个目录' in r.stdout
        print('PASS 线上出现未登记的「文章当目录」→ 验证失败')

        # 带 --repo-root 时逐文件比对线上 sha 列表与真实 git 历史
        r = run(base + ['--repo-root', str(work)])
        assert r.returncode == 0, r.stdout + r.stderr
        print('PASS --repo-root 逐文件比对线上版本列表与真实 git 历史')

        # run_id 等附加信息为空（npm 子进程未继承 runner 变量）不应阻断验证
        auth.write_text(json.dumps({'v': 1, 'pat_enabled': True, 'oauth_configured': False}), encoding='utf-8')
        d2 = work / 'dist/deploy2.json'
        d2.write_text(json.dumps({'sha': SHA, 'short': SHORT, 'deployed_at': 'x', 'run_id': ''}), encoding='utf-8')
        cmd = base.copy()
        cmd[cmd.index(str(work / 'dist/deploy.json'))] = str(d2)
        r = run(cmd)
        assert r.returncode == 0 and '(未记录)' in r.stdout
        print('PASS run_id 等附加信息为空仍可验证通过')

    print('全部通过')


if __name__ == '__main__':
    main()
