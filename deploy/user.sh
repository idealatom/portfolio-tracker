#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

if [ "$#" -ne 2 ]; then
  echo 'Usage: deploy/user.sh create EMAIL | password USER_UUID | bootstrap USER_UUID' >&2
  exit 2
fi
case "$1" in
  bootstrap)
    exec docker compose exec -T api deno run --allow-env=SUPABASE_SERVICE_ROLE_KEY --allow-net=web:8081 deploy/user.ts "$@"
    ;;
  create|password)
    if [ ! -t 0 ]; then
      echo 'Run this command in an interactive terminal.' >&2
      exit 2
    fi
    state=$(stty -g)
    trap 'stty "$state"' EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    printf 'Password: ' >&2
    stty -echo
    IFS= read -r password
    stty "$state"
    trap - EXIT INT TERM
    printf '\n' >&2
    printf '%s' "$password" | docker compose exec -T api deno run --allow-env=SUPABASE_SERVICE_ROLE_KEY --allow-net=auth:9999 deploy/user.ts "$@"
    ;;
  *) exit 2 ;;
esac
