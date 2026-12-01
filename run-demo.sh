#!/usr/bin/env bash
# Durable Linux code mode, start to finish: run the agent, kill -9 it after charge #2,
# start it again, and count the charges.
#
#   ./run-demo.sh              # model from the environment (ANTHROPIC_API_KEY, OPENROUTER_API_KEY, ...)
#   DEMO_MODEL=faux ./run-demo.sh   # scripted agent: no key, same take every time
#   KILL_AFTER=4 ./run-demo.sh      # kill after another charge
#   CARDS=0 ./run-demo.sh           # skip the title cards
set -euo pipefail
cd "$(dirname "$0")"

KILL_AFTER="${KILL_AFTER:-2}"
CARDS="${CARDS:-1}"
CHARGER=charger/target/aarch64-unknown-linux-musl/release/charger

dim() { printf '\033[2m%s\033[0m\n' "$*"; }
card() {
  [ "$CARDS" = 1 ] || return 0
  clear
  printf '\n\n\n'
  for line in "$@"; do printf '    \033[1m%s\033[0m\n' "$line"; done
  printf '\n\n'
  sleep 3
  clear
}
lines() { if [ -f charges.log ]; then wc -l < charges.log | tr -d ' '; else echo 0; fi; }

# One-time setup; each step is skipped once done.
[ -d node_modules ] || npm ci
[ -f "$CHARGER" ] || (cd charger && cargo build --release)
[ -f image/base.img ] || node scripts/build-image.mjs
setup=$(node scripts/make-fixtures.mjs)
rm -f session.sqlite session.sqlite-wal session.sqlite-shm charges.log

card "Pi Durable code mode runs JS in QuickJS." "What if the sandbox were a whole Linux machine?"

node src/demo.mjs &
pid=$!
disown "$pid" # no "Killed" job notice from bash on camera
alive() { local _out; _out=$(kill -0 "$pid" 2>&1); }
while alive && [ "$(lines)" -lt "$KILL_AFTER" ]; do sleep 0.05; done
if alive; then
  kill -9 "$pid"
  while alive; do sleep 0.05; done
  printf '\n\033[1;31m  ☠  kill -9 %s   (after charge #%s of 5)\033[0m\n\n' "$pid" "$(lines)"
  sleep 1.5
else
  dim "  (the run finished before the kill)"
fi

node src/demo.mjs

printf '\n$ wc -l charges.log\n'
wc -l charges.log
sleep 2

card "Same durability. Whole Unix toolbox." \
  "Crash it anywhere; every side effect happens once." \
  "" \
  "Built on Pi Durable + unkernel (@_pi0_), inspired by computerplease.dev."
