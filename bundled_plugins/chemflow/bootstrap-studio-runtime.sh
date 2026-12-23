#!/usr/bin/env bash
# Prepare an isolated, read-only QCL runtime for the web studio (Linux + bwrap).
# Copies the existing uv Python and Qchemflow editable environment into a
# world-traversable root so bubblewrap can mount it read-only as uid 65534.
set -euo pipefail

ROOT="${QAP_STUDIO_RUNTIME_ROOT:-/var/tmp/qap-studio-runtime}"
UV="${QAP_STUDIO_UV_PYTHON:-$HOME/.local/share/uv/python/cpython-3.11.18-linux-x86_64-gnu}"
QC="${QAP_STUDIO_QCHEMFLOW:-$HOME/Qchemflow}"

if [[ ! -d "$UV" || ! -d "$QC/.venv" || ! -d "$QC/qcl/python" ]]; then
  echo "ERROR: Qchemflow venv or uv Python not found; set QAP_STUDIO_UV_PYTHON / QAP_STUDIO_QCHEMFLOW" >&2
  exit 1
fi
if ! command -v bwrap >/dev/null 2>&1; then
  echo "ERROR: bwrap is required for the isolated QCL studio runtime" >&2
  exit 1
fi

mkdir -p "$ROOT"
cp -a "$UV" "$ROOT/uv-python"
cp -a "$QC/.venv" "$ROOT/venv"
cp -a "$QC/qcl/python" "$ROOT/qcl-python"
cp -a "$QC/src" "$ROOT/src"

ln -sfn ../../uv-python/bin/python3.11 "$ROOT/venv/bin/python"
ln -sfn python "$ROOT/venv/bin/python3"
ln -sfn python "$ROOT/venv/bin/python3.11"

cat > "$ROOT/venv/pyvenv.cfg" <<EOF
home = $ROOT/uv-python/bin
implementation = CPython
version_info = 3.11
include-system-site-packages = false
EOF
cat > "$ROOT/venv/lib/python3.11/site-packages/qcl_chemistry.pth" <<EOF
$ROOT/qcl-python
EOF
cat > "$ROOT/venv/lib/python3.11/site-packages/_editable_impl_chemflow.pth" <<EOF
$ROOT/src
EOF
chmod -R a+rX "$ROOT"

echo "QCL studio runtime ready: $ROOT"
