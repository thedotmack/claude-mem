#!/bin/bash
# run.sh <name> <package> <quiet|refresh|sleep>   one automatic-style update from 18.1.0, in a home of its own
name=$1 pkg=$2 kind=$3; export HOME="$RUNNER_TEMP/homes/$name-$kind"; mkdir -p "$HOME/run"; cd "$HOME/run"
export CLAUDE_MEM_WORKER_PORT=$((38000 + RANDOM % 900)) CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
K="$HOME/.claude/plugins/known_marketplaces.json" P="$HOME/.claude/plugins/installed_plugins.json"
npx --yes claude-mem@18.1.0 install --ide claude-code --provider claude --no-auto-start < /dev/null > install.log 2>&1; echo "[$name $kind] 18.1.0 install exit $?"
claude plugin marketplace add anthropics/claude-plugins-official > add.log 2>&1; echo "[$name $kind] other marketplace exit $?"
before=$(shasum "$K" | cut -c1-8); own=$(node -p "JSON.stringify(require('$K').thedotmack)")
export BUN_INSTALL_CACHE_DIR="$HOME/bun-cache" CLAUDE_MEM_INSTALL_RUN_BY_AUTO_UPDATE=1; rm -rf "$BUN_INSTALL_CACHE_DIR"
[ $kind = sleep ] && export CLAUDE_MEM_INSTALL_TIMEOUT_MS=30000
npx --yes --no-workspaces --package="$pkg" claude-mem update < /dev/null > update.log 2>&1 & pid=$!
tree() { local p; for p in $(pgrep -P $1); do tree $p; done; echo $1; }
n=0
if [ $kind = refresh ]; then
  while kill -0 $pid 2>/dev/null; do grep -q "Preparing plugin" update.log && claude plugin marketplace update claude-plugins-official >> refresh.log 2>&1 && n=$((n+1)); sleep .2; done
elif [ $kind = sleep ]; then
  for i in $(seq 1 3000); do b=$(pgrep -f "install --frozen-lockfile" | head -1); [ -n "$b" ] && break; kill -0 $pid 2>/dev/null || break; sleep .02; done
  all=$(tree $pid); kill -STOP $all; echo "[$name $kind] paused during bun install ($b): $(echo $all | wc -w) processes"; sleep 50; kill -CONT $all; n=1
fi
wait $pid; code=$?
v=$(node -p "require('$P').plugins['claude-mem@thedotmack'].map(e=>e.version).join()"); other=$(node -p "!!require('$K')['claude-plugins-official']")
echo "[$name $kind] RESULT exit $code, registered $v, times refreshed or paused $n, other marketplace kept $other, file $before -> $(shasum "$K" | cut -c1-8)"
[ $code = 0 ] || grep -iE "fail|changed|timed|error" update.log | head -5
ls -a "$HOME/.claude/plugins/marketplaces" "$HOME/.claude/plugins/cache/thedotmack/claude-mem" | grep '^\.cm' && echo "[$name $kind] LEFTOVERS"
true
