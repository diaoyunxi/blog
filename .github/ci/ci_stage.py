#!/usr/bin/env python3
"""CI 阶段日志上报 —— 把构建、部署、Agent 的过程打印到 Actions 输出日志。

用法：
    python .github/ci/ci_stage.py <stage> <status> [detail]

stage 约定：ci | guard | build | deploy | agent | push
status 约定：start | done | failed | skipped

每次调用做三件事（都在 stdout，不写文件、不发网络请求）：
  1. 打印一行结构化日志 `[BLOG_CI_STAGE] {json}`，进入 GitHub Actions 步骤日志。
     前端进度条可用「登录态 key」轮询 Actions API 读日志，按固定前缀逐行解析。
  2. 打印一行人类可读的阶段提示，方便在 Actions 页面直接看。
  3. 追加一行到 $GITHUB_STEP_SUMMARY（CI_STAGE_SUMMARY=false 可关闭）。

约束：只用标准库，不依赖 .github/ci/requirements.txt，任何 step 都能直接跑。
"""

from __future__ import annotations

import datetime
import json
import os
import pathlib
import sys

PREFIX = "[BLOG_CI_STAGE]"
STAGES = {"ci", "guard", "build", "deploy", "agent", "push"}
STATUSES = {"start", "done", "failed", "skipped"}

STATUS_CN = {
    "start": "开始",
    "done": "完成",
    "failed": "失败",
    "skipped": "跳过",
}
STAGE_CN = {
    "ci": "运行 CI",
    "guard": "检查配置",
    "build": "构建站点",
    "deploy": "Cloudflare 部署",
    "agent": "生成文章 Agent",
    "push": "提交推送",
}


def env(name: str) -> str:
    return (os.environ.get(name) or "").strip()


def build_payload(stage: str, status: str, detail: str) -> dict:
    return {
        "v": 1,
        "stage": stage,
        "status": status,
        "ts": datetime.datetime.now(datetime.timezone.utc)
        .isoformat(timespec="seconds")
        .replace("+00:00", "Z"),
        "repo": env("GITHUB_REPOSITORY"),
        "workflow": env("GITHUB_WORKFLOW"),
        "job": env("GITHUB_JOB"),
        "run_id": env("GITHUB_RUN_ID"),
        "run_attempt": env("GITHUB_RUN_ATTEMPT"),
        "sha": env("GITHUB_SHA"),
        "ref": env("GITHUB_REF_NAME"),
        "actor": env("GITHUB_ACTOR"),
        "detail": detail,
    }


def append_summary(line: str) -> None:
    if env("CI_STAGE_SUMMARY").lower() == "false":
        return
    path = env("GITHUB_STEP_SUMMARY")
    if not path:
        return
    try:
        with open(pathlib.Path(path), "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError as exc:
        # 日志上报不能拖垮 CI
        print(f"{PREFIX} summary 写入失败：{exc}", flush=True)


def main() -> int:
    if len(sys.argv) < 3:
        print(f"用法: {sys.argv[0]} <stage> <status> [detail]", file=sys.stderr)
        return 2

    stage, status = sys.argv[1].strip(), sys.argv[2].strip()
    detail = " ".join(sys.argv[3:]).strip()
    if stage not in STAGES or status not in STATUSES:
        print(
            f"用法: {sys.argv[0]} <{'|'.join(sorted(STAGES))}> "
            f"<{'|'.join(sorted(STATUSES))}> [detail]",
            file=sys.stderr,
        )
        return 2

    payload = build_payload(stage, status, detail)
    print(PREFIX + " " + json.dumps(payload, ensure_ascii=False), flush=True)

    label = f"[{stage}/{status}] {STAGE_CN[stage]}{STATUS_CN[status]}"
    if detail:
        label += f" — {detail}"
    # 关键节点同时发一条 annotation，Actions 页面顶部一眼可见
    if status in {"done", "failed", "skipped"}:
        print(f"::notice title=CI 阶段::{label}", flush=True)
    else:
        print(label, flush=True)
    append_summary("- " + label)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
