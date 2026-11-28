#!/usr/bin/env bash
# PaddleOCR Bench launcher for Linux and macOS (Intel and Apple Silicon).
# Requires Docker with the compose plugin.
#
#   ./run.sh up [--public] [--port 8000] [--label "AWS c7i.2xlarge"] [--cpus 4] [--memory 8g]
#   ./run.sh down | logs | status | rebuild | token
set -euo pipefail
cd "$(dirname "$0")"

ENV_FILE=.env
touch "$ENV_FILE"

die() { echo "error: $*" >&2; exit 1; }

compose() {
  if docker compose version >/dev/null 2>&1; then docker compose "$@";
  elif command -v docker-compose >/dev/null 2>&1; then docker-compose "$@";
  else die "Docker Compose not found. Install Docker Desktop or the docker compose plugin."; fi
}

set_env() { # key value -> write/replace in .env
  local k="$1" v="$2" tmp
  tmp="$(mktemp)"
  grep -v "^${k}=" "$ENV_FILE" > "$tmp" || true
  printf '%s=%s\n' "$k" "$v" >> "$tmp"
  mv "$tmp" "$ENV_FILE"
}
get_env() { grep "^$1=" "$ENV_FILE" 2>/dev/null | tail -1 | cut -d= -f2- || true; }

host_facts() {
  local os cpu
  case "$(uname -s)" in
    Darwin)
      os="macOS $(sw_vers -productVersion 2>/dev/null) $(uname -m)"
      cpu="$(sysctl -n machdep.cpu.brand_string 2>/dev/null || echo unknown)"
      local ncpu mem
      ncpu="$(sysctl -n hw.ncpu 2>/dev/null || echo '?')"
      mem="$(( $(sysctl -n hw.memsize 2>/dev/null || echo 0) / 1024 / 1024 / 1024 ))"
      cpu="$cpu, $ncpu CPUs, ${mem} GB (host; Docker Desktop's VM may get less)"
      ;;
    Linux)
      os="$(. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME") $(uname -m)"
      cpu="$(grep -m1 'model name' /proc/cpuinfo 2>/dev/null | cut -d: -f2- | sed 's/^ *//')"
      [ -z "$cpu" ] && cpu="$(lscpu 2>/dev/null | awk -F: '/Model name/ {gsub(/^ +/,"",$2); print $2; exit}')"
      ;;
    *) os="$(uname -s) $(uname -m)"; cpu="unknown" ;;
  esac
  set_env HOST_OS "\"$os\""
  set_env HOST_CPU "\"${cpu:-unknown}\""
}

gen_token() {
  if command -v openssl >/dev/null 2>&1; then openssl rand -hex 16;
  else head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n'; fi
}

cmd="${1:-up}"; shift || true
case "$cmd" in
  up)
    public=0
    while [ $# -gt 0 ]; do
      case "$1" in
        --public) public=1 ;;
        --port) set_env PORT "$2"; shift ;;
        --label) set_env HOST_LABEL "\"$2\""; shift ;;
        --cpus) set_env CPU_LIMIT "$2"; shift ;;
        --memory) set_env MEM_LIMIT "$2"; shift ;;
        *) die "unknown option $1" ;;
      esac
      shift
    done
    if [ "$public" = 1 ]; then
      set_env BIND_ADDR 0.0.0.0
      if [ -z "$(get_env ACCESS_TOKEN)" ]; then set_env ACCESS_TOKEN "$(gen_token)"; fi
    elif [ -z "$(get_env BIND_ADDR)" ]; then
      set_env BIND_ADDR 127.0.0.1
    fi
    host_facts
    mkdir -p import
    compose up -d --build
    port="$(get_env PORT)"; port="${port:-8000}"
    echo
    echo "PaddleOCR Bench is starting on port $port."
    if [ "$(get_env BIND_ADDR)" = "0.0.0.0" ]; then
      echo "  Reachable from other machines: http://<this-server-ip>:$port"
      echo "  Access token: $(get_env ACCESS_TOKEN)   (also in .env; open firewall port $port if needed)"
    else
      echo "  Open http://localhost:$port"
    fi
    echo "  Logs: ./run.sh logs     Stop: ./run.sh down"
    ;;
  down) compose down ;;
  logs) compose logs -f --tail 200 ;;
  status) compose ps ;;
  rebuild) host_facts; compose build --no-cache && compose up -d ;;
  token) echo "$(get_env ACCESS_TOKEN)" ;;
  *) die "usage: ./run.sh up|down|logs|status|rebuild|token" ;;
esac
