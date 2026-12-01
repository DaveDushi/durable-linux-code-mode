#!/usr/bin/env bash
set -euo pipefail
pass=0; fail=0
for t in tests/test_*.py; do
  if python3 "$t" > /dev/null 2>&1; then echo "PASS $t"; pass=$((pass+1)); else echo "FAIL $t"; fail=$((fail+1)); fi
done
echo "$pass passed, $fail failed"
[[ $fail -eq 0 ]]
