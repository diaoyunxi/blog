#!/usr/bin/env python3
"""回归：禁止「一个文件作为一个目录」。

一个目录要么是文章（含 cn.md/en.md），要么是纯分类；不允许一篇文章再挂子文章。
静态读源码，不 import main.py（避免触发其环境变量/客户端初始化）。
"""
import json
import pathlib
import re
import shutil
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
main_src = (ROOT / '.github/ci/main.py').read_text(encoding='utf-8')
build_src = (ROOT / 'build.mjs').read_text(encoding='utf-8')

# 1) 落盘校验函数：注入临时 BLOG_ROOT 后实测
m = re.search(r'def assert_no_file_as_dir\(rel_file: str\) -> None:(.*?)\n\ndef ', main_src, re.S)
assert m, 'main.py 未找到 assert_no_file_as_dir'
body = 'def assert_no_file_as_dir(rel_file: str) -> None:' + m.group(1)
tmp = pathlib.Path(tempfile.mkdtemp(prefix='blog-structure-'))
blog = tmp / 'blog'
blog.mkdir()
try:
    fn = (f'ARTICLE_FILES = {("cn.md", "en.md")!r}\n'
          f'BLOG_DIR_NAME = "blog"\n'
          f'BLOG_ROOT = pathlib.Path({str(blog)!r})\n'
          + body + '\nassert_no_file_as_dir')

    def check(rel, should_pass):
        ns = {'pathlib': pathlib}
        exec(compile(fn, '<assert_no_file_as_dir>', 'exec'), ns)
        target = ns['assert_no_file_as_dir']
        try:
            target(rel)
            ok = True
            err = ''
        except ValueError as e:
            ok = False
            err = str(e)
        assert ok is should_pass, f'{rel}: 期望 {"通过" if should_pass else "拒绝"}，实际 {"通过" if ok else "拒绝"}：{err}'
        return err

    # 纯分类链：通过
    (blog / '人工智能').mkdir()
    (blog / '人工智能' / '生成式模型').mkdir()
    assert not check('人工智能/生成式模型/扩散原理/cn.md', True)

    # 已有文章 A，往它下面挂新子文章：必须拒绝，且提示先下沉
    a = blog / '人工智能' / '生成式模型' / '扩散原理'
    a.mkdir()
    (a / 'cn.md').write_text('# A', encoding='utf-8')
    err = check('人工智能/生成式模型/扩散原理/文本扩散/cn.md', False)
    assert '禁止把一篇文章当作目录使用' in err and 'move_article' in err and '总览' in err, err

    # 修 A 自身（文件已存在）或写 en.md：祖先仍无文章，放行
    assert not check('人工智能/生成式模型/扩散原理/cn.md', True)
    assert not check('人工智能/生成式模型/扩散原理/en.md', True)

    # 下沉后（A 的 cn.md 被移走 → 原目录成为纯分类）：新子文章放行
    (a / '总览').mkdir()
    (a / 'cn.md').rename(a / '总览' / 'cn.md')
    assert not check('人工智能/生成式模型/扩散原理/文本扩散/cn.md', True)
    assert not check('人工智能/生成式模型/扩散原理/总览/cn.md', True)

    # 更深层的文章当目录也要拦
    deep = a / '文本扩散'
    deep.mkdir()
    (deep / 'cn.md').write_text('# B', encoding='utf-8')
    err = check('人工智能/生成式模型/扩散原理/文本扩散/采样器/cn.md', False)
    assert '文本扩散' in err, err
    print('PASS 落盘校验：纯分类放行、文章当目录拒绝、下沉后放行、深层嵌套也拦')
finally:
    shutil.rmtree(tmp, ignore_errors=True)

# 2) 系统提示词：旧「允许细分嵌套」规则必须被删除
pm = re.search(r'SYSTEM_PROMPT = f"""(.*?)"""', main_src, re.S)
assert pm, '未找到 SYSTEM_PROMPT'
prompt = pm.group(1)
for kw in ('禁止一个文件作为一个目录', '<原目录>/总览/cn.md', '不再区分「细分」与「并列」',
           '一个目录要么是文章', '必须先 move 再 save'):
    assert kw in prompt, f'SYSTEM_PROMPT 缺禁令 {kw}'
for banned in ('关系一：细分', '这是**允许的嵌套**', '父目录既保留自己的 cn.md'):
    assert banned not in prompt, f'SYSTEM_PROMPT 仍残留旧规则 {banned}'
print('PASS 系统提示词禁令生效，旧「允许细分嵌套」已移除')

# 3) 工具说明与第 14 条同步
assert '"description": "【移动文章】' in main_src
move_desc = re.search(r'"name": "move_article".*?"description": "([^"]+)"', main_src, re.S)
assert move_desc and '总览' in move_desc.group(1), 'move_article 工具说明未同步总览口径'
assert '必须 move + save 两步连做' in prompt and '总览' in prompt
print('PASS move_article 工具说明与第 14 条同步')

# 4) 构建侧：基线例外冻结 + 线上产物一致
assert 'KNOWN_STRUCTURE_EXCEPTIONS' in build_src and 'validateStructure()' in build_src
assert 'no-file-as-dir' in build_src
st = json.loads((ROOT / 'dist/structure.json').read_text(encoding='utf-8'))
assert st['rule'] == 'no-file-as-dir' and st['article_dirs'] > 0
assert st['violations'] == st['known_exceptions'], '线上 violations 必须与登记例外一致'
assert len(st['violations']) == 2 and all('生成式模型' in x for x in st['violations'])
print('PASS 构建基线：2 处存量例外冻结，线上 structure.json 与代码口径一致')

# 5) CI 验证部署有结构断言
vd = (ROOT / '.github/ci/verify_deploy.py').read_text(encoding='utf-8')
assert 'no-file-as-dir' in vd and '--structure-json' in vd
wf = (ROOT / '.github/workflows/deploy-worker.yml').read_text(encoding='utf-8')
assert '/structure.json' in wf and '--structure-json' in wf
print('PASS CI 验证部署与 workflow 已接入 structure.json 断言')

print('全部通过')
