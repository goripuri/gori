#!/usr/bin/env bash
# 一時ディレクトリを作れない環境（TMPDIR が書けない場所）で、tests/run.sh が個々のテストを走らせずに失敗し、
# 作業ツリーのファイルを消さないこと。
# 本物の作業ツリーでなく、tests/run.sh を写した小さなツリーで確かめる。本物の作業ツリーには、並んで走るほかのテストのファイルが現れる。
# macOS の bash 3.2 は、/tmp に書けないとき（レビュアーのサンドボックス）、ヒアドキュメントの中身を、カレントディレクトリの sh-thd-<番号> に一瞬置く。
set -u
unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE
root="$(cd "$(dirname "$0")/../.." && pwd)"
failures=0
fail() { echo "FAIL: $1"; failures=$((failures + 1)); }

base="$(mktemp -d "${TMPDIR:-/tmp}/gori-guard.XXXXXX")" || { echo "FAIL: 一時ディレクトリを作れない"; exit 1; }
trap 'chmod -R u+w "$base"; rm -rf "$base"' EXIT
mkdir "$base/closed"
chmod 500 "$base/closed"

tree="$base/tree"
mkdir -p "$tree/tests/lib" "$tree/tests/x" "$tree/tests/repo"
cp "$root/tests/run.sh" "$tree/tests/run.sh"
cp "$root/tests/lib/clean-env.sh" "$root/tests/lib/timed.sh" "$tree/tests/lib/"
: >"$tree/tests/lib/record-cost.mjs"
: >"$tree/tests/x/none.test.mjs"
# 走ってしまえば、作業ツリーのファイルを消すテスト。
echo 'rm -f precious' >"$tree/tests/repo/test_destroy.sh"
touch "$tree/precious"

files() { (cd "$tree" && find . -type f | LC_ALL=C sort); }
files >"$base/before"
out="$(TMPDIR="$base/closed/no-such-dir" bash "$tree/tests/run.sh" 2>&1)"; code=$?
files >"$base/after"
[ "$code" -ne 0 ] || fail "TMPDIR を書けない場所に向けても tests/run.sh が成功した"
grep -q '一時ディレクトリを作って消せない' <<<"$out" || fail "理由が出ていない: $out"
if grep -q '^== ' <<<"$out"; then fail "個々のテストが走った: $out"; fi
changed="$(diff "$base/before" "$base/after" | grep '^[<>]')"
[ -z "$changed" ] || fail "作業ツリーのファイルが変わった（< は消えた、> は増えた）: $changed"

if [ "$failures" -gt 0 ]; then exit 1; fi
echo "test_tmpdir_guard: OK"
