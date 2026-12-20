#!/usr/bin/env python3
"""回归：@blog.bot 修订模板的规则必须内聚且加强在 SYSTEM_PROMPT 内。

防止规则被挪回 user prompt 动态注入、或被删弱成「只改几句补丁」。
仅静态读源码，不 import main.py（避免触发其环境变量/客户端初始化）。
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
src = (ROOT / '.github/ci/main.py').read_text(encoding='utf-8')

m = re.search(r'SYSTEM_PROMPT = f"""(.*?)"""', src, re.S)
assert m, '未找到 SYSTEM_PROMPT'
prompt = m.group(1)

# 1) 加强版模板规则整体在系统提示词内
assert '评论区修订模板（加强）' in prompt, '模板规则不在 SYSTEM_PROMPT 内'
for kw in ('整篇重写', '逐节重新撰写', '打补丁', '诉求必须全局落实', '逐节复核全文每一个任务',
           '全部同步一致', '隐去修订痕迹', '提交摘要如实', '落盘前自查',
           'edit_article', 'save_article', 'source_issue', '目标文章：blog/<路径>/cn.md'):
    assert kw in prompt, f'SYSTEM_PROMPT 缺加强规则：{kw}'
print('PASS 修订模板加强规则全部位于 SYSTEM_PROMPT')

# 2) 明确「禁止局部补丁、禁止反向引入」的约束
assert '禁止只在原句末尾追加一两句' in prompt
assert '严禁只在「核心结论」补一句表态而正文其余照旧' in prompt
assert '不得声称做了实际没做的改动' in prompt
print('PASS 禁止局部补丁 / 反向引入 / 虚高摘要')

# 3) 规则不再靠 user prompt 动态注入
ub = re.search(r'def build_user_prompt\(\) -> str:(.*?)\n\n\n', src, re.S)
assert ub, '未找到 build_user_prompt'
assert 'bot_revision_hint' not in ub.group(1), 'user prompt 仍在注入模板提示'
assert 'def bot_revision_hint' not in src, 'bot_revision_hint 函数应已移除'
print('PASS user prompt 不再注入模板提示，规则内聚于系统提示词')

# 4) 目标路径识别仍驱动意图锁定与强制落盘（非提示词逻辑，不能删）
assert 'def bot_revision_target()' in src
assert src.count('if bot_revision_target():') >= 2
assert 'force_tool = "edit_article"' in src
print('PASS 目标路径识别仍锁定 edit_article')

# 5) workflow 守卫三仍在（落盘文件与首行路径一致）
wf = (ROOT / '.github/workflows/issue-blog-agent.yml').read_text(encoding='utf-8')
for kw in ('BOT_TARGET', '修订模板目标', '^blog/.+/cn\\.md$'):
    assert kw in wf, f'workflow 守卫三缺 {kw}'
print('PASS workflow 修订目标校验仍生效')

print('全部通过')
