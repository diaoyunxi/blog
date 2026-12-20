#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""api 模式「最旧创建提交」翻页的回归测试（仅标准库）。

运行：python .github/ci/test_check_changes.py   （退出码 0 表示通过）
"""
from __future__ import annotations

import importlib.util
import pathlib
import re
import sys

CI_DIR = pathlib.Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("check_changes", CI_DIR / "check_changes.py")
mod = importlib.util.module_from_spec(_spec)
assert _spec.loader is not None
_spec.loader.exec_module(mod)


def _commit(sha: str) -> dict:
    return {
        "sha": sha,
        "author": {"login": "human"},
        "commit": {"author": {"name": "human"}, "message": "add file"},
    }


def _fake_api(pages: dict):
    def fake(path: str):
        m = re.search(r"[?&]page=(\d+)", path)
        page = int(m.group(1)) if m else 1
        assert "per_page=100" in path
        return pages.get(page, [])
    return fake


def run_test(name, fn):
    fn()
    print(f"PASS {name}")


def test_reads_pages_past_the_fifth():
    """历史超过 500 条时必须继续翻到真正的最后一页。"""
    pages = {p: [_commit(f"c{p}-{i:03d}") for i in range(100)] for p in range(1, 6)}
    pages[6] = [_commit("real-oldest")]
    orig = mod.api
    mod.api = _fake_api(pages)
    try:
        got = mod.api_oldest_commit("blog/a.md")
    finally:
        mod.api = orig
    assert got is not None
    assert got["sha"] == "real-oldest", f"取到 {got['sha']}，应是真正的创建提交"


def test_stops_at_short_page():
    """不足一整页即为历史尽头，不应再请求下一页。"""
    pages = {1: [_commit("p1-a"), _commit("oldest")]}
    calls = []
    orig = mod.api
    fake = _fake_api(pages)
    mod.api = lambda path: (calls.append(path), fake(path))[1]
    try:
        got = mod.api_oldest_commit("blog/b.md")
    finally:
        mod.api = orig
    assert got is not None and got["sha"] == "oldest"
    assert len(calls) == 1, f"历史已尽却仍请求了 {len(calls)} 页"


def test_api_failure_is_reported():
    """查询失败返回 None（拒绝），不能拿上一页当创建提交。"""
    def boom(_path):
        raise RuntimeError("api down")
    orig = mod.api
    mod.api = boom
    try:
        got = mod.api_oldest_commit("blog/c.md")
    finally:
        mod.api = orig
    assert got is None


if __name__ == "__main__":
    try:
        run_test("超过 5 页的历史翻到真正的最后一页", test_reads_pages_past_the_fifth)
        run_test("不足一整页即停止翻页", test_stops_at_short_page)
        run_test("查询失败不误用上一页", test_api_failure_is_reported)
    except AssertionError as exc:
        print(f"FAIL {exc}")
        sys.exit(1)
    print("全部通过")
