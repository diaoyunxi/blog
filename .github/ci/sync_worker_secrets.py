#!/usr/bin/env python3
"""部署后把「进度条轮询」所需凭据同步为 Worker secrets（长期步骤，非临时诊断）。

进度条的 /api/progress 会在 Worker 内代查 Cloudflare deployments，
需要 CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID 作为 Worker secrets。
这里用 Actions secrets 里的同一个受限 API Token 调 Cloudflare API 写入，
保证 Worker 改名 / 重建后凭据自动跟着走。

只打印状态码，绝不打印凭据值。
"""
import datetime
import json
import os
import urllib.error
import urllib.request

ROOT = "https://api.cloudflare.com/client/v4"
TOKEN = os.environ.get("CF_TOKEN", "")
ACCOUNT = os.environ.get("CF_ACCOUNT", "")
SCRIPT = os.environ.get("CF_SCRIPT", "blog")


def put(name, value):
    req = urllib.request.Request(
        f"{ROOT}/accounts/{ACCOUNT}/workers/scripts/{SCRIPT}/secrets",
        method="PUT",
        data=json.dumps({"name": name, "text": value, "type": "secret_text"}).encode(),
        headers={
            "Authorization": "Bearer " + TOKEN,
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": "blog-ci-sync",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.load(e)
        except Exception:
            return e.code, {}
    except Exception as e:
        return 0, {"exc": type(e).__name__, "msg": str(e)[:200]}


def main():
    if not TOKEN or not ACCOUNT:
        print("::notice::未配置 CF_TOKEN / CF_ACCOUNT，跳过 Worker secrets 同步")
        return 0
    pairs = [
        ("CLOUDFLARE_API_TOKEN", TOKEN),
        ("CLOUDFLARE_ACCOUNT_ID", ACCOUNT),
    ]
    for name, value in pairs:
        status, data = put(name, value)
        ok = status in (200, 201) or (status == 200 and data.get("success"))
        errs = data.get("errors") or []
        msg = errs[0].get("message") if errs and isinstance(errs[0], dict) else ""
        print(f"[sync_worker_secrets] {name}: HTTP {status} success={data.get('success')} {msg}")
        if not ok:
            print(f"::warning::同步 {name} 失败（HTTP {status}）")
    # 列出当前 Worker secret 名称，便于核对（不输出值）
    req = urllib.request.Request(
        f"{ROOT}/accounts/{ACCOUNT}/workers/scripts/{SCRIPT}/secrets",
        headers={"Authorization": "Bearer " + TOKEN, "Accept": "application/json",
                 "User-Agent": "blog-ci-sync"},
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            d = json.load(r)
        names = sorted(x.get("name", "") for x in (d.get("result") or []) if isinstance(x, dict))
        print("[sync_worker_secrets] 当前 Worker secrets：" + ", ".join(names))
    except Exception as e:
        print(f"::warning::列 Worker secrets 失败：{type(e).__name__}: {str(e)[:150]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
