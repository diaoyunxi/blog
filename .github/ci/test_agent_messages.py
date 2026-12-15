#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""run_agent() 落盘自检 / 退回重写路径的回归测试（仅标准库 + openai）。

起一个本地 OpenAI 兼容服务，按 Chat Completions 的真实约束校验 messages：
assistant(tool_calls) 之后的每条 role=tool 消息，其 tool_call_id 必须属于该
assistant 声明的 id 集合，且每个 id 恰好响应一次。

覆盖两处曾导致整个 workflow 失败的缺陷：
  A. 自检不合格时追加了伪造 tool_call_id 的 tool 消息 → 下一轮被 400 拒绝；
  B. 删除操作没有正文，被 review_article("") 判不合格并作废结果。

运行：python .github/ci/test_agent_messages.py   （退出码 0 表示通过）
"""
from __future__ import annotations

import http.server
import importlib
import json
import os
import pathlib
import shutil
import sys
import tempfile
import threading

CI_DIR = pathlib.Path(__file__).resolve().parent
WORK = tempfile.mkdtemp(prefix="blog_agent_test_")

_SECTIONS = [
    ("## 背景与对比", "对比 区别 定位 背景 为什么。"),
    ("## 安装与命令", "安装 命令 git curl 示例 用法 运行 ```。"),
    ("## 原理与流程", "原理 流程 结构 模块 链路 阶段 机制 架构 解析。"),
    ("## 配置与参数", "配置 参数 默认值 选项 文件 环境变量。"),
    ("## 局限与排查", "局限 坑 注意 报错 排查 风险 问题 失败。"),
    ("## 小结与选型", "小结 总结 选型 建议 什么时候 该用 适合。"),
    ("## 参考", "## 参考 https://example.com。"),
]
LONG_MD = "# 主题\n" + "\n".join(
    f"{h}\n{t}" + ("中文正文内容反复书写以满足篇幅下限要求。" * 60)
    for h, t in _SECTIONS
)
SHORT_MD = "# 太短\n只有一句话。"

state = {"calls": 0, "errors": [], "mode": "rewrite"}


def _validate(messages):
    last = None
    for m in messages:
        if m.get("role") == "assistant" and m.get("tool_calls"):
            last = m
    if not last:
        return None
    declared = [tc["id"] for tc in last["tool_calls"]]
    seen = []
    for m in messages[messages.index(last) + 1:]:
        if m.get("role") == "tool":
            seen.append(m.get("tool_call_id"))
        elif m.get("role") in ("user", "system", "assistant"):
            break
    unknown = [i for i in seen if i not in declared]
    missing = [i for i in declared if i not in seen]
    dup = [i for i in set(seen) if seen.count(i) > 1]
    if unknown:
        return f"unknown tool_call_id {unknown} (declared={declared})"
    if dup:
        return f"duplicate tool_call_id {dup}"
    if missing:
        return f"missing tool response for {missing}"
    return None


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        err = _validate(body.get("messages", []))
        state["calls"] += 1
        if err:
            state["errors"].append(err)
            return self._send(400, {"error": {"message": err, "type": "invalid_request_error"}})
        n = state["calls"]
        tc = None
        if state["mode"] == "rewrite":
            if n == 1:
                tc = {"id": "call_1", "type": "function", "function": {
                    "name": "save_article",
                    "arguments": json.dumps({"target_dir": "中文/测试主题", "cn_md": SHORT_MD},
                                            ensure_ascii=False)}}
            elif n == 2:
                tc = {"id": "call_2", "type": "function", "function": {
                    "name": "save_article",
                    "arguments": json.dumps({"target_dir": "中文/测试主题", "cn_md": LONG_MD},
                                            ensure_ascii=False)}}
        elif n == 1:
            tc = {"id": "call_del", "type": "function", "function": {
                "name": "delete_article",
                "arguments": json.dumps({"target_file": "中文/待删除文章/cn.md"},
                                        ensure_ascii=False)}}
        msg = {"role": "assistant", "content": None}
        if tc:
            msg["tool_calls"] = [tc]
        else:
            msg["content"] = "已完成。"
        return self._send(200, {
            "id": "chatcmpl-test", "object": "chat.completion", "created": 1,
            "model": "gpt-4o-mini",
            "choices": [{"index": 0, "message": msg,
                         "finish_reason": "tool_calls" if tc else "stop"}],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
        })

    def _send(self, code, payload):
        raw = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def _load_main(port):
    for k in list(os.environ):
        if k.startswith(("ISSUE_", "LLM_", "MAX_", "FORCE_", "BLOG_", "GITHUB_", "RUNNER_", "OWNED_")):
            os.environ.pop(k, None)
    os.environ.update({
        "GITHUB_WORKSPACE": WORK, "RUNNER_TEMP": WORK,
        "LLM_BASE_URL": f"http://127.0.0.1:{port}/v1", "LLM_API_KEY": "dummy",
        "LLM_MODEL": "gpt-4o-mini", "ISSUE_NUMBER": "42",
        "ISSUE_TITLE": "写一篇测试文章",
        "ISSUE_BODY": "请写一篇介绍测试主题的技术文章，覆盖背景、安装、原理、配置、局限、小结。",
        "ISSUE_URL": "https://github.com/example/repo/issues/42",
        "ISSUE_AUTHOR": "tester", "MAX_ROUNDS": "8", "MAX_REWRITE": "2",
    })
    target = pathlib.Path(WORK) / "blog" / "中文" / "待删除文章"
    target.mkdir(parents=True, exist_ok=True)
    (target / "cn.md").write_text("# 待删除\n旧文章。\n", encoding="utf-8")
    sys.path.insert(0, str(CI_DIR))
    sys.modules.pop("main", None)
    return importlib.import_module("main")


def run_case(mode):
    state.update(calls=0, errors=[], mode=mode)
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    m = _load_main(srv.server_address[1])
    m.RESULT.clear()
    outcome = "ok"
    try:
        m.run_agent()
    except SystemExit as e:
        outcome = f"SystemExit({e.code})"
    except Exception as e:  # noqa: BLE001
        outcome = f"{type(e).__name__}: {e}"
    finally:
        srv.shutdown()
        srv.server_close()
    return outcome, len(state["errors"]), dict(m.RESULT)


def main():
    failures = []
    try:
        outcome, errors, result = run_case("rewrite")
        print(f"[A] 退回重写: outcome={outcome}, API 400={errors}, operation={result.get('operation')}")
        if errors or outcome != "ok" or result.get("operation") not in ("add", "update"):
            failures.append("A: 自检退回重写路径不可用")

        outcome, errors, result = run_case("delete")
        print(f"[B] 删除文章: outcome={outcome}, API 400={errors}, operation={result.get('operation')}")
        if errors or outcome != "ok" or result.get("operation") != "remove":
            failures.append("B: 删除操作被文章自检作废")
    finally:
        shutil.rmtree(WORK, ignore_errors=True)

    if failures:
        for f in failures:
            print("FAIL:", f)
        return 1
    print("PASS: agent 消息结构与落盘自检路径全部正常")
    return 0


if __name__ == "__main__":
    sys.exit(main())
