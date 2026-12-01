#!/usr/bin/env bash
set -euo pipefail
umask 077

APP="${QAP_APP_DIR:-$HOME/quantumagentAPP}"
# 用户数据根目录：默认 $HOME/qap-private-data（应用目录之外，0700），可用 QAP_DATA_DIR 覆盖。
# SQLite 库 / 积分账本 / ChemFlow 记录 / 租户渠道与节点配置都落在这里，不进代码目录。
DATA="${QAP_DATA_DIR:-$HOME/qap-private-data}"
LOGS="${QAP_LOG_DIR:-$HOME/qap-logs}"
SECRETS="${QAP_SECRETS_DIR:-$HOME/secrets}"
BACKEND="$APP/backend"
CHEMFLOW_BIN="$APP/bundled_plugins/chemflow/.venv/bin"

mkdir -p "$LOGS"
if [[ ! -d "$SECRETS" ]]; then
  echo "ERROR: secrets directory not found: $SECRETS" >&2
  exit 1
fi
if [[ ! -x "$CHEMFLOW_BIN/python" || ! -x "$CHEMFLOW_BIN/chemflow" ]]; then
  echo "ERROR: bundled ChemFlow runtime missing; run bundled_plugins/chemflow/bootstrap-runtime.sh" >&2
  exit 1
fi

# Never inherit credentials from an interactive shell or an old launcher.
# Both the API and worker load QAP_SECRETS_DIR/*.env themselves.
unset GLM_API_KEY ANTHROPIC_API_KEY OPENAI_API_KEY LQCLOUD_API_KEY \
  LQCLOUD_API_KEY_SECONDARY QAP_DEMO_API_KEY QAP_ADMIN_API_KEY \
  QAP_NODE_AUTH_TOKEN QAP_NODE_AUTH_USER

mkdir -p "$DATA" && chmod 700 "$DATA"

export QAP_DATA_DIR="$DATA"
export QAP_SECRETS_DIR="$SECRETS"
export QAP_CONFIG="$APP/config.toml"
export QAP_FRONTEND_DIR="$APP/frontend/dist"
export QAP_CHEMFLOW_COMMAND="$CHEMFLOW_BIN/chemflow"

for name in backend worker; do
  pidfile="$LOGS/$name.pid"
  if [[ -f "$pidfile" ]]; then
    oldpid="$(cat "$pidfile" || true)"
    if [[ -n "$oldpid" ]] && kill -0 "$oldpid" 2>/dev/null; then
      kill "$oldpid" || true
    fi
    rm -f "$pidfile"
  fi
done
sleep 1

cd "$BACKEND"
nohup .venv/bin/python -m uvicorn qap.main:app --host 0.0.0.0 --port 9000 \
  >"$LOGS/backend.log" 2>&1 &
echo $! >"$LOGS/backend.pid"

PYTHONPATH="$BACKEND/src" nohup "$CHEMFLOW_BIN/python" \
  -m uvicorn qap.compute.node_worker:app --host 0.0.0.0 --port 9002 \
  >"$LOGS/worker.log" 2>&1 &
echo $! >"$LOGS/worker.pid"

for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:9000/ >/dev/null && curl -fsS http://127.0.0.1:9002/health >/dev/null; then
    echo "QAP_STARTED backend=9000 worker=9002"
    exit 0
  fi
  sleep 1
done
echo "QAP_START_TIMEOUT" >&2
tail -n 80 "$LOGS/backend.log" >&2 || true
tail -n 80 "$LOGS/worker.log" >&2 || true
exit 1
