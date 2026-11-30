#!/bin/sh
# Create the App-local Python 3.11 environment for the bundled ChemFlow CLI.
set -eu

plugin_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
python_bin=${QAP_CHEMFLOW_PYTHON:-python3.11}

if ! command -v "$python_bin" >/dev/null 2>&1; then
  echo "Python 3.11 is required by the bundled ChemFlow runtime: $python_bin" >&2
  exit 1
fi

"$python_bin" -m venv "$plugin_dir/.venv"
"$plugin_dir/.venv/bin/python" -m pip install --upgrade pip
# fastapi/uvicorn let the same App-local Python 3.11 environment run the
# compute-node worker, so PySCF and ChemFlow share one dependency boundary.
# qpu extra 提供 qiskit + lqcloud：即使当前主路径是 GPU 计算节点态矢量采样，
# 仍需 qiskit 支撑本地仿真与逻辑比特云真机提交；fastapi/uvicorn 让同一 py3.11
# 环境可运行计算节点 worker。
"$plugin_dir/.venv/bin/python" -m pip install -e "$plugin_dir/runtime[qpu]" fastapi uvicorn

echo "ChemFlow runtime ready: $plugin_dir/.venv/bin/chemflow"
