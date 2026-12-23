#!/bin/zsh

cd -- "$(dirname -- "$0")" || exit 1

NODE_BIN="/opt/homebrew/bin/node"
if [[ ! -x "$NODE_BIN" ]]; then
  NODE_BIN="$(command -v node)"
fi

echo "弈友象棋本地预览：http://localhost:${PORT:-4173}"
echo "关闭这个终端窗口即可停止预览。"

env PORT="${PORT:-4173}" HOST=0.0.0.0 "$NODE_BIN" server.js &
SERVER_PID=$!
trap 'kill "$SERVER_PID" 2>/dev/null' EXIT INT TERM

for attempt in {1..20}; do
  if /usr/bin/curl -fsS "http://localhost:${PORT:-4173}/api/health" >/dev/null 2>&1; then
    if ! /usr/bin/open "http://localhost:${PORT:-4173}"; then
      if [[ -d "/Applications/Microsoft Edge.app" ]]; then
        /usr/bin/open -a "/Applications/Microsoft Edge.app" "http://localhost:${PORT:-4173}"
      elif [[ -d "/Applications/Safari.app" ]]; then
        /usr/bin/open -a "/Applications/Safari.app" "http://localhost:${PORT:-4173}"
      fi
    fi
    break
  fi
  sleep 0.2
done

wait "$SERVER_PID"
