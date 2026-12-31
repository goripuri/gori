#!/usr/bin/env bash
# mmdc がブラウザを起動するので tests/run.sh には入れない。review が --e2e としてサンドボックスの外で走らせる。
# 確かめること: tools/material/figure が、本物の rsvg-convert と mmdc で、.svg と .mmd の元の記述から PNG を作り、
# 最終行に IMAGE=<画像のパス> を出し、check が終了コード 0 を返す。
# 使い方: tests/e2e/material-figure.sh
set -u
gori="$(cd "$(dirname "$0")/../.." && pwd)"
out="$(mktemp -d "${TMPDIR:-/tmp}/gori-e2e-material-figure.XXXXXX")"
trap 'rm -rf "$out"' EXIT
out="$(cd "$out" && pwd -P)"
fail=0
for c in rsvg-convert mmdc; do
  command -v "$c" >/dev/null || { echo "FAIL: $c が入っていない。この E2E は本物の命令で確かめる"; exit 1; }
done

printf '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#2563eb"/></svg>\n' > "$out/a.svg"
printf 'flowchart LR\n  A[受け付ける] --> B[答える]\n' > "$out/b.mmd"

for n in a.svg b.mmd; do
  png="$out/${n%.*}.png"
  last="$("$gori/tools/material/figure" "$out/$n" | tail -1)"
  if [ "$last" = "IMAGE=$png" ] && [ "$(head -c 8 "$png" | xxd -p)" = "89504e470d0a1a0a" ]; then
    echo "ok   $n から PNG ができ、最終行が IMAGE=$png"
  else
    echo "FAIL $n: 最終行「$last」、PNG の先頭「$(head -c 8 "$png" 2>/dev/null | xxd -p)」"
    fail=1
  fi
done

if "$gori/tools/material/figure" check "$out"; then
  echo "ok   check が 0 を返す"
else
  echo "FAIL check が 0 を返さない"
  fail=1
fi
if [ "$(ls -A "$out" | sort | tr '\n' ' ')" = "a.png a.svg b.mmd b.png " ]; then
  echo "ok   ほかのファイルが増えていない"
else
  echo "FAIL 余分なファイルがある: $(ls -A "$out" | tr '\n' ' ')"
  fail=1
fi
exit $fail
