#!/usr/bin/env bash
# tests/run.sh がテストを並べて走らせても、今までどおり、見出しの順に出力を出し、失敗したテストの名前と中身を出して 1 で終わり、全部通れば all passed で 0 で終わること。
# 引数なしの実行がすべて通ったときだけ、ファイルごとの CPU 秒を、始めに取った木のハッシュを鍵にして残すこと。
# 本物のテストの全体は重いので、tests/run.sh を写した小さなツリーで、小さなテストを走らせる。
set -u
unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE
root="$(cd "$(dirname "$0")/../.." && pwd)"
failures=0
fail() { echo "FAIL: $1"; failures=$((failures + 1)); }

tmp="${TMPDIR:-/tmp}"
base="$(mktemp -d "${tmp%/}/gori-report.XXXXXX")" || { echo "FAIL: 一時ディレクトリを作れない"; exit 1; }
trap 'chmod -R u+w "$base" 2>/dev/null; rm -rf "$base"' EXIT

tree="$base/tree"
mkdir -p "$tree/tests/lib" "$tree/tests/x" "$tree/tests/repo" "$tree/tools/knowledge"
cp "$root/tests/run.sh" "$tree/tests/run.sh"
cp "$root/tests/lib/clean-env.sh" "$tree/tests/lib/clean-env.sh"
cp "$root/tests/lib/timed.sh" "$tree/tests/lib/timed.sh"
# CPU 秒を記録の場所に残す入口（tests/lib/record-cost.mjs）は、決まった木のハッシュを出し、残すよう渡された中身を写すだけの代わりに差し替える。
# 残し方そのもの（tools/lib/test-cost.mjs）は、tests/lib/test-cost.test.mjs が確かめる。
cost="$base/cost"
cat >"$tree/tests/lib/record-cost.mjs" <<JS
import { copyFileSync, writeFileSync } from 'node:fs';
const [cmd, tree, file] = process.argv.slice(2);
if (cmd === 'tree') console.log('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
else if (cmd === 'record') { copyFileSync(file, '$cost'); writeFileSync('$cost.tree', tree); }
JS
printf '#!/bin/sh\nexit 0\n' >"$tree/tools/knowledge/lint"
printf '#!/bin/sh\nexit 0\n' >"$tree/tools/knowledge/build-index"
chmod +x "$tree/tools/knowledge/lint" "$tree/tools/knowledge/build-index"
cat >"$tree/tests/x/ok.test.mjs" <<'JS'
import { test } from 'node:test';
test('通る node のテスト', () => {});
JS

# 二本のシェルのテストは、相手の印が現れるまで待つ。逐次に走らせると、互いを待って通らない。
cat >"$tree/tests/repo/test_a.sh" <<'SH'
touch "$TMPDIR/a-started"
for _ in $(seq 1 100); do [ -e "$TMPDIR/b-started" ] && { echo "a: 相手と並んで走った"; exit 0; }; sleep 0.1; done
echo "a: 相手が始まらなかった"; exit 1
SH
cat >"$tree/tests/repo/test_b.sh" <<'SH'
touch "$TMPDIR/b-started"
for _ in $(seq 1 100); do [ -e "$TMPDIR/a-started" ] && { echo "b: 相手と並んで走った"; exit 0; }; sleep 0.1; done
echo "b: 相手が始まらなかった"; exit 1
SH

# 1. 全部通れば、見出しをファイル名の順に出し、all passed で 0 で終わる。
out="$(bash "$tree/tests/run.sh" 2>&1)"; code=$?
[ "$code" -eq 0 ] || fail "通るテストだけなのに、終了コードが $code: $out"
[ "$(tail -n 1 <<<"$out")" = "all passed" ] || fail "最終行が all passed でない: $out"
heads="$(grep '^== ' <<<"$out" | tr '\n' '|')"
want='== tests/repo/test_a.sh|== tests/repo/test_b.sh|== tests/x/ok.test.mjs|== tools/knowledge/lint|== tools/knowledge/build-index --check|'
[ "$heads" = "$want" ] || fail "見出しの順が違う: $heads"
grep -q 'a: 相手と並んで走った' <<<"$out" || fail "シェルのテスト a の出力が出ていない: $out"
grep -q 'b: 相手と並んで走った' <<<"$out" || fail "シェルのテスト b の出力が出ていない: $out"
grep -qx 'node のテストの合計: tests 1、pass 1、fail 0' <<<"$out" || fail "node のテストの本数の合計が出ていない: $out"
# 通った引数なしの実行は、走らせたファイルごとの CPU 秒を、始めに取った木のハッシュで残す。
[ "$(cat "$cost.tree" 2>/dev/null)" = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" ] || fail "通った実行が、木のハッシュを鍵に CPU 秒を残していない"
[ "$(cut -f 1 "$cost" 2>/dev/null | tr '\n' '|')" = 'tests/repo/test_a.sh|tests/repo/test_b.sh|tests/x/ok.test.mjs|' ] || fail "残した CPU 秒が、走らせたファイルの一覧でない: $(cat "$cost" 2>/dev/null)"
awk -F '\t' 'NF != 2 || $2 !~ /^[0-9]+\.[0-9][0-9]$/ { bad = 1 } END { exit !bad }' "$cost" && fail "残した CPU 秒の行が「<ファイル><TAB><秒>」の形でない: $(cat "$cost")"
rm -f "$cost" "$cost.tree"

# 2. 一本が失敗すれば、その見出しの下に出力が出て、FAILED にラベルが並び、1 で終わる。通ったテストは巻き込まない。
printf 'echo "b の失敗の中身"\nexit 1\n' >"$tree/tests/repo/test_b.sh"
printf 'echo a\nexit 0\n' >"$tree/tests/repo/test_a.sh"
out="$(bash "$tree/tests/run.sh" 2>&1)"; code=$?
[ "$code" -eq 1 ] || fail "失敗するテストがあるのに、終了コードが $code: $out"
grep -qx 'FAILED: tests/repo/test_b.sh' <<<"$out" || fail "FAILED に test_b.sh が並んでいない: $out"
grep -q 'FAILED: tests/repo/test_a.sh' <<<"$out" && fail "通った test_a.sh が FAILED に並んだ: $out"
body="$(awk '/^== tests\/repo\/test_b.sh$/{f=1;next} /^== /{f=0} f' <<<"$out")"
[ "$body" = "b の失敗の中身" ] || fail "失敗したテストの出力が、その見出しの下に出ていない: $body"
[ "$(tail -n 1 <<<"$out")" != "all passed" ] || fail "失敗したのに all passed が出た: $out"
[ ! -e "$cost" ] || fail "失敗した実行が CPU 秒を残した: $(cat "$cost")"

# 3. --changed で一部だけが選ばれたときも、選ばれたテストを並べて走らせ、見出しを順に出す。選ばれなかったテストは走らせない。
# 選び方（tests/lib/select.mjs）は別のテストが確かめるので、ここでは決まった一覧を返す代わりを置く。
cat >"$tree/tests/lib/select.mjs" <<'JS'
console.log(['tests/repo/test_a.sh', 'tests/repo/test_b.sh', 'tests/x/ok.test.mjs'].join('\n'));
JS
write_waiting_pair() {
  local me other
  for me in a b; do
    [ "$me" = a ] && other=b || other=a
    cat >"$tree/tests/repo/test_$me.sh" <<SH
touch "\$TMPDIR/$me-started"
for _ in \$(seq 1 100); do [ -e "\$TMPDIR/$other-started" ] && { echo "$me: 相手と並んで走った"; exit 0; }; sleep 0.1; done
echo "$me: 相手が始まらなかった"; exit 1
SH
  done
}
write_waiting_pair
printf 'echo "選ばれていない c が走った"\nexit 1\n' >"$tree/tests/repo/test_c.sh"
out="$(bash "$tree/tests/run.sh" --changed 2>&1)"; code=$?
[ "$code" -eq 0 ] || fail "--changed: 通るテストだけなのに、終了コードが $code: $out"
[ "$(tail -n 1 <<<"$out")" = "all passed" ] || fail "--changed: 最終行が all passed でない: $out"
heads="$(grep '^== ' <<<"$out" | tr '\n' '|')"
[ "$heads" = "$want" ] || fail "--changed: 見出しの順が違う: $heads"
grep -q 'a: 相手と並んで走った' <<<"$out" || fail "--changed: シェルのテスト a の出力が出ていない: $out"
grep -q 'b: 相手と並んで走った' <<<"$out" || fail "--changed: シェルのテスト b の出力が出ていない: $out"
grep -q '通る node のテスト' <<<"$out" || fail "--changed: 選ばれた node のテストが走っていない: $out"
[ ! -e "$cost" ] || fail "--changed の通った実行が CPU 秒を残した: $(cat "$cost")"
grep -q 'test_c.sh\|選ばれていない c' <<<"$out" && fail "--changed: 選ばれていない test_c.sh が走った: $out"

# 選び方が全体に倒した（ALL を返した）--changed の実行も、CPU 秒を残さない。
echo "console.log('ALL');" >"$tree/tests/lib/select.mjs"
rm -f "$tree/tests/repo/test_c.sh"
out="$(bash "$tree/tests/run.sh" --changed 2>&1)"; code=$?
[ "$code" -eq 0 ] || fail "--changed（全体）: 通るテストだけなのに、終了コードが $code: $out"
grep -q '通る node のテスト' <<<"$out" || fail "--changed（全体）: node のテストが走っていない: $out"
[ ! -e "$cost" ] || fail "全体に倒した --changed の実行が CPU 秒を残した: $(cat "$cost")"
cat >"$tree/tests/lib/select.mjs" <<'JS'
console.log(['tests/repo/test_a.sh', 'tests/repo/test_b.sh', 'tests/x/ok.test.mjs'].join('\n'));
JS

# 4. --changed でも、一本が失敗すれば、その見出しの下に出力が出て、FAILED にラベルが並び、1 で終わる。
printf 'echo "b の失敗の中身"\nexit 1\n' >"$tree/tests/repo/test_b.sh"
printf 'echo a\nexit 0\n' >"$tree/tests/repo/test_a.sh"
out="$(bash "$tree/tests/run.sh" --changed 2>&1)"; code=$?
[ "$code" -eq 1 ] || fail "--changed: 失敗するテストがあるのに、終了コードが $code: $out"
grep -qx 'FAILED: tests/repo/test_b.sh' <<<"$out" || fail "--changed: FAILED に test_b.sh が並んでいない: $out"
grep -q 'FAILED: tests/repo/test_a.sh' <<<"$out" && fail "--changed: 通った test_a.sh が FAILED に並んだ: $out"
body="$(awk '/^== tests\/repo\/test_b.sh$/{f=1;next} /^== /{f=0} f' <<<"$out")"
[ "$body" = "b の失敗の中身" ] || fail "--changed: 失敗したテストの出力が、その見出しの下に出ていない: $body"

# 5. 終了コードを書かずに消えたテスト（外から止められた）は、失敗として数える。
# テストは、自分を走らせている親（run.sh が起こした子のシェル）を止める。親は終了コードを書けない。
rm -f "$tree/tests/lib/select.mjs" "$tree/tests/repo/test_c.sh"
printf 'echo a\nexit 0\n' >"$tree/tests/repo/test_a.sh"
printf 'echo "b は親ごと止まる"\nkill -KILL "$PPID"\nexit 0\n' >"$tree/tests/repo/test_b.sh"
out="$(bash "$tree/tests/run.sh" 2>&1)"; code=$?
[ "$code" -eq 1 ] || fail "終了コードを書かずに消えたテストがあるのに、終了コードが $code: $out"
grep -qx 'FAILED: tests/repo/test_b.sh' <<<"$out" || fail "終了コードを書かずに消えた test_b.sh が FAILED に並んでいない: $out"
grep -q 'FAILED: tests/repo/test_a.sh' <<<"$out" && fail "通った test_a.sh が FAILED に並んだ: $out"

# 6. テストが全部終わった後の後片付けは、終わったテストの pid のプロセスを探さず、止めない。
# pid は一巡するので、終わったテストの番号は、無関係なプロセスのものになりうる。
# 子孫を探す pgrep と、シグナルを送る kill（シェルの組み込み）を、呼ばれたことを記録する代わりに差し替える。kill は、関数として run.sh のシェルに渡す。
printf 'echo b\nexit 0\n' >"$tree/tests/repo/test_b.sh"
mkdir -p "$base/bin"
printf '#!/bin/sh\necho "$@" >>"%s"\nexit 1\n' "$base/pgrep-called" >"$base/bin/pgrep"
chmod +x "$base/bin/pgrep"
out="$(
  export KILL_LOG="$base/kill-called"
  kill() { echo "$*" >>"$KILL_LOG"; builtin kill "$@"; }
  export -f kill
  PATH="$base/bin:$PATH" bash "$tree/tests/run.sh" 2>&1
)"; code=$?
[ "$code" -eq 0 ] || fail "通るテストだけなのに、終了コードが $code: $out"
[ ! -e "$base/pgrep-called" ] || fail "全部終わった後の後片付けが、終わったテストの pid の子孫を探した: $(cat "$base/pgrep-called")"
[ -s "$base/kill-called" ] || fail "kill の差し替えが効いておらず、送ったシグナルを記録できていない"
sent="$(grep -v '^-0 ' "$base/kill-called")"
[ -z "$sent" ] || fail "全部終わった後の後片付けが、終わったテストの pid にシグナルを送った: $sent"

# 7. テストの中の git は、取り次ぎでなく、git の実体（git --exec-path の下の git）に解決される。
# 実体の場所を求められない git（--exec-path に、git の無い場所を答える）の下では、PATH を変えずに走る。
printf 'echo "a の git: $(command -v git)"\nexit 0\n' >"$tree/tests/repo/test_a.sh"
real="$(git --exec-path)/git"
out="$(bash "$tree/tests/run.sh" 2>&1)"; code=$?
[ "$code" -eq 0 ] || fail "通るテストだけなのに、終了コードが $code: $out"
grep -qx "a の git: $real" <<<"$out" || fail "テストの中の git が、git の実体 $real でない: $(grep 'a の git' <<<"$out")"
printf '#!/bin/sh\n[ "$1" = --exec-path ] && { echo "%s"; exit 0; }\nexec "%s" "$@"\n' "$base/no-such-dir" "$real" >"$base/bin/git"
chmod +x "$base/bin/git"
out="$(PATH="$base/bin:$PATH" bash "$tree/tests/run.sh" 2>&1)"; code=$?
[ "$code" -eq 0 ] || fail "git の実体の場所を求められないとき、終了コードが $code: $out"
grep -qx "a の git: $base/bin/git" <<<"$out" || fail "git の実体の場所を求められないのに、PATH の先頭が変わった: $(grep 'a の git' <<<"$out")"

if [ "$failures" -gt 0 ]; then exit 1; fi
echo "test_run_report: OK"
