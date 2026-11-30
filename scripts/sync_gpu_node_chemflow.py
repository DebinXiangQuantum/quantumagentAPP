#!/usr/bin/env python3
"""把 ChemFlow 计算栈（chemflow 源码 + skill_driver + scipy/pyscf）同步到 GPU 计算节点。

背景：VQE 变分优化 / PES 扫描 / 成本扫描下放到在线 GPU 节点执行（见
``chemflow_native._node_driver_call``）。节点需预置：
  - 依赖：scipy + pyscf（pip 安装到节点 venv）
  - 源码：~/qap-chemflow/{chemflow,plugin/skill_driver.py}

本脚本在**后端服务器**上运行（能访问 worker 的 exec 端点，如
``http://127.0.0.1:9011``），打包当前仓库里的 chemflow 源码，经 /execute
投放并解压到节点 ~/qap-chemflow。热更 skill_driver / chemflow 后跑一次即可。

用法：
    python scripts/sync_gpu_node_chemflow.py \
        --worker-url http://127.0.0.1:9011 \
        --repo /home/<user>/quantumagentAPP
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import sys
import tarfile
import urllib.request
from pathlib import Path


def build_pack(repo: Path) -> bytes:
    src = repo / "bundled_plugins/chemflow/runtime/src/chemflow"
    driver = repo / "bundled_plugins/chemflow/chemflow_plugin/skill_driver.py"
    if not src.is_dir() or not driver.is_file():
        raise SystemExit(f"missing chemflow sources under {repo}")
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        def _skip(ti):
            return "__pycache__" in ti.name or ti.name.endswith(".pyc")
        for p in src.rglob("*"):
            if _skip(p.relative_to(src)):
                continue
            tar.add(p, arcname="chemflow/" + str(p.relative_to(src)), recursive=False)
        tar.add(driver, arcname="plugin/skill_driver.py")
    return buf.getvalue()


def post(worker_url: str, code: str, timeout_s: int = 300, packages=None) -> dict:
    body = json.dumps({"code": code, "timeout_s": timeout_s, "packages": packages or []}).encode()
    req = urllib.request.Request(worker_url.rstrip("/") + "/execute", data=body,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout_s + 60) as resp:
        return json.load(resp)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--worker-url", default="http://127.0.0.1:9011")
    ap.add_argument("--repo", default=str(Path.home() / "quantumagentAPP"))
    ap.add_argument("--no-deps", action="store_true", help="跳过 scipy/pyscf 安装")
    args = ap.parse_args(argv)

    pack = build_pack(Path(args.repo))
    b64 = base64.b64encode(pack).decode("ascii")
    print(f"pack {len(pack)} bytes -> {args.worker_url}", flush=True)

    install = None if args.no_deps else ["scipy", "pyscf", "qiskit"]
    code = (
        "import base64, os, tarfile, shutil\n"
        "dest = os.path.expanduser('~/qap-chemflow')\n"
        "if os.path.isdir(dest):\n    shutil.rmtree(dest)\n"
        "os.makedirs(dest, exist_ok=True)\n"
        f"raw = base64.b64decode({b64!r})\n"
        "p = '/tmp/qap_chempack.tar.gz'\n"
        "open(p, 'wb').write(raw)\n"
        "with tarfile.open(p, 'r:gz') as t:\n    t.extractall(dest)\n"
        "import scipy, pyscf, qiskit\n"
        "print('OK', dest, 'scipy', scipy.__version__, 'pyscf', pyscf.__version__, 'qiskit', qiskit.__version__)\n"
    )
    res = post(args.worker_url, code, timeout_s=600, packages=install)
    print("exit", res.get("exit_code"))
    sys.stdout.write(res.get("stdout") or "")
    if res.get("stderr"):
        sys.stderr.write(res["stderr"])
    return 0 if res.get("exit_code") == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
