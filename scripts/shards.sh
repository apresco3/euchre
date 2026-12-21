#!/bin/sh
# Runs an arena script in parallel shards and adds up their RESULT lines.
#   SHARDS=9 SEEDS=100 RUN=duel A=expert B=strong sh scripts/shards.sh
# Each shard gets SEEDS seeds starting at FIRST_SEED + i*SEEDS.
SHARDS=${SHARDS:-8}
SEEDS=${SEEDS:-100}
BASE=${FIRST_SEED:-1}
OUT=$(mktemp -d)
i=0
while [ "$i" -lt "$SHARDS" ]; do
  FIRST_SEED=$((BASE + i * SEEDS)) SEEDS=$SEEDS npx vitest run --config vitest.arena.config.ts --silent=false >"$OUT/$i.log" 2>&1 &
  i=$((i + 1))
done
wait
grep -h "^RESULT\|RESULT {" "$OUT"/*.log | sed 's/^.*RESULT //' | node scripts/sum.mjs
grep -h "FAIL\|Error" "$OUT"/*.log | head -5
rm -rf "$OUT"
