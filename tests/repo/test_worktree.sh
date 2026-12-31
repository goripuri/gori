#!/usr/bin/env bash
# tools/repo/worktree が、作業 ID ごとの worktree を本体の .worktree/<リポジトリ名>/<作業ID> に正しい起点で作ること。
set -u
tool="$(cd "$(dirname "$0")/../.." && pwd)/tools/repo/worktree"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/gori-worktree.XXXXXX")" || exit 1
tmp="$(cd "$tmp" && pwd -P)"
trap 'rm -rf "$tmp"' EXIT
fails=0
fail() { echo "FAIL: $*"; fails=$((fails + 1)); }
gc() { git -c user.name=t -c user.email=t@example.invalid "$@"; }
last() { printf '%s\n' "$1" | tail -1; }

new_repo() {
  git -c init.defaultBranch=main init -q "$1" && gc -C "$1" commit -q --allow-empty -m init
}

# 使い方の誤り
out="$(cd "$tmp" && "$tool" bad-id 2>&1)"; code=$?
[ "$code" -eq 2 ] || fail "不正な作業 ID で終了コード 2 にならない: $code $out"
printf '%s\n' "$out" | grep -qF '<YYYYMMDD>-<hhmmss>-<slug>' || fail "案内文が新しい形を示さない: $out"
for bad in 20261108-1030-x 20261108-103015- 20261108-103015-X 2026-11-08-X ""; do
  out="$(cd "$tmp" && "$tool" "$bad" 2>&1)"; code=$?
  [ "$code" -eq 2 ] || fail "形でない作業 ID「$bad」で終了コード 2 にならない: $code $out"
done
# 形の正規表現は tools/lib/audit.mjs の一か所に置き、このスクリプトに書かない
! grep -qE '\[0-9\]\{' "$tool" || fail "worktree に作業 ID の正規表現が書かれている"

# リモートが無ければローカルの main を起点にし、exclude に .worktree を足す
new_repo "$tmp/local"
out="$(cd "$tmp/local" && "$tool" 2026-01-01-a)"; code=$?
want="$tmp/local/.worktree/local/2026-01-01-a"
[ "$code" -eq 0 ] || fail "リモート無しで失敗した: $code $out"
[ "$(last "$out")" = "WORKTREE_DIR=$want" ] || fail "最終行が違う: $out"
printf '%s\n' "$out" | grep -qx 'BASE=main' || fail "リモート無しで起点が main でない: $out"
[ "$(git -C "$want" branch --show-current)" = 2026-01-01-a ] || fail "ブランチが作業 ID でない"
grep -qx '.worktree' "$tmp/local/.git/info/exclude" || fail "exclude に .worktree が無い"
[ -z "$(git -C "$tmp/local" status --porcelain)" ] || fail "本体に .worktree が未追跡として出る"
[ "$(git -C "$tmp/local" branch --show-current)" = main ] || fail "本体のブランチが変わった"

# 再実行は同じ worktree を返し、exclude の行を増やさない
out="$(cd "$tmp/local" && "$tool" 2026-01-01-a)"; code=$?
[ "$code" -eq 0 ] && [ "$(last "$out")" = "WORKTREE_DIR=$want" ] || fail "再実行で同じ worktree を返さない: $code $out"
[ "$(grep -cx '.worktree' "$tmp/local/.git/info/exclude")" -eq 1 ] || fail "再実行で exclude の行が増えた"

# 新しい形の作業 ID でも作る
out="$(cd "$tmp/local" && "$tool" 20260101-103015-new)"; code=$?
[ "$code" -eq 0 ] && [ "$(last "$out")" = "WORKTREE_DIR=$tmp/local/.worktree/local/20260101-103015-new" ] || fail "新しい形の作業 ID で作らない: $code $out"
[ "$(git -C "$tmp/local/.worktree/local/20260101-103015-new" branch --show-current)" = 20260101-103015-new ] || fail "新しい形のブランチが作業 ID でない"

# 別の worktree の中から実行しても、本体の下に作る
out="$(cd "$want" && "$tool" 2026-01-01-b)"; code=$?
[ "$(last "$out")" = "WORKTREE_DIR=$tmp/local/.worktree/local/2026-01-01-b" ] || fail "worktree の中から実行すると本体の下に作らない: $code $out"

# ブランチだけ残っていれば、そのブランチで作り直す
gc -C "$want" commit -q --allow-empty -m work
sha="$(git -C "$want" rev-parse HEAD)"
git -C "$tmp/local" worktree remove "$want"
out="$(cd "$tmp/local" && "$tool" 2026-01-01-a)"; code=$?
[ "$code" -eq 0 ] && [ "$(git -C "$want" rev-parse HEAD)" = "$sha" ] || fail "残ったブランチで作り直さない: $code $out"

# origin があれば fetch して origin の既定ブランチを起点にし、追跡は付けない
new_repo "$tmp/upstream-src"
git clone -q --bare "$tmp/upstream-src" "$tmp/upstream.git"
git clone -q "$tmp/upstream.git" "$tmp/clone"
git clone -q "$tmp/upstream.git" "$tmp/other"
gc -C "$tmp/other" commit -q --allow-empty -m ahead && git -C "$tmp/other" push -q origin main
ahead="$(git -C "$tmp/other" rev-parse HEAD)"
out="$(cd "$tmp/clone" && "$tool" 2026-01-01-c)"; code=$?
wt="$tmp/clone/.worktree/clone/2026-01-01-c"
[ "$code" -eq 0 ] || fail "origin ありで失敗した: $code $out"
printf '%s\n' "$out" | grep -qx 'BASE=origin/main' || fail "起点が origin/main でない: $out"
[ "$(git -C "$wt" rev-parse HEAD)" = "$ahead" ] || fail "fetch した origin の先端を起点にしていない"
[ -z "$(git -C "$wt" config --get branch.2026-01-01-c.merge)" ] || fail "作業ブランチに追跡が付いた"

# origin に届かなければ、最後に取得した状態を起点にして続ける
git -C "$tmp/clone" remote set-url origin "$tmp/missing.git"
out="$(cd "$tmp/clone" && "$tool" 2026-01-01-d 2>&1)"; code=$?
[ "$code" -eq 0 ] && printf '%s\n' "$out" | grep -qx 'BASE=origin/main' || fail "fetch の失敗で止まるか起点が違う: $code $out"
printf '%s\n' "$out" | grep -q 'fetch に失敗した' || fail "fetch の失敗を知らせない: $out"

# ローカルの main が origin/main を含んで先行していれば、ローカルの main を起点にする（review がローカルの main の先端を求めるため）
git -C "$tmp/clone" remote set-url origin "$tmp/upstream.git"
gc -C "$tmp/clone" pull -q --ff-only origin main
gc -C "$tmp/clone" commit -q --allow-empty -m local-ahead
local_ahead="$(git -C "$tmp/clone" rev-parse HEAD)"
out="$(cd "$tmp/clone" && "$tool" 2026-01-01-f)"; code=$?
[ "$code" -eq 0 ] || fail "ローカルが先行していると失敗した: $code $out"
printf '%s\n' "$out" | grep -qx 'BASE=main' || fail "ローカルが先行しているのに起点が main でない: $out"
[ "$(git -C "$tmp/clone/.worktree/clone/2026-01-01-f" rev-parse HEAD)" = "$local_ahead" ] || fail "ローカルの main の先端を起点にしていない"

# ローカルの main と origin/main が分岐していれば、止まらずにローカルの main を起点にし、分かれていることを一行で知らせる
printf '%s\n' "$out" | grep -q UPSTREAM_DIVERGED && fail "ローカルが先行しているだけなのに分岐を知らせた: $out"
gc -C "$tmp/other" commit -q --allow-empty -m remote-diverge && git -C "$tmp/other" push -q origin main
remote_tip="$(git -C "$tmp/other" rev-parse HEAD)"
out="$(cd "$tmp/clone" && "$tool" 2026-01-01-g 2>&1)"; code=$?
[ "$code" -eq 0 ] || fail "分岐していると止まった: $code $out"
printf '%s\n' "$out" | grep -qx "UPSTREAM_DIVERGED=$local_ahead...$remote_tip" || fail "分かれていることを一行で知らせない: $out"
printf '%s\n' "$out" | grep -qx 'BASE=main' || fail "分岐のときに起点がローカルの main でない: $out"
[ "$(git -C "$tmp/clone/.worktree/clone/2026-01-01-g" rev-parse HEAD)" = "$local_ahead" ] || fail "分岐のときにローカルの main の先端を起点にしていない"

# git の設定 gori.ignoreUpstream が真なら、origin を見ずにローカルの main を起点にし、知らせも出さない
gc -C "$tmp/other" commit -q --allow-empty -m remote-more && git -C "$tmp/other" push -q origin main
git -C "$tmp/clone" config gori.ignoreUpstream true
out="$(cd "$tmp/clone" && "$tool" 2026-01-01-h 2>&1)"; code=$?
[ "$code" -eq 0 ] && printf '%s\n' "$out" | grep -qx 'BASE=main' || fail "gori.ignoreUpstream が真で起点がローカルの main でない: $code $out"
printf '%s\n' "$out" | grep -q 'UPSTREAM_DIVERGED\|fetch' && fail "gori.ignoreUpstream が真なのに origin を扱った: $out"
[ "$(git -C "$tmp/clone" rev-parse origin/main)" = "$remote_tip" ] || fail "gori.ignoreUpstream が真なのに fetch した"

# マシン全体の設定（--global）に書いた gori.ignoreUpstream も効く。置き場所は一時のファイルに差し替え、利用者の git の設定には触れない。
git -C "$tmp/clone" config --unset gori.ignoreUpstream
GIT_CONFIG_GLOBAL="$tmp/gitconfig-global" git config --global gori.ignoreUpstream true
out="$(cd "$tmp/clone" && GIT_CONFIG_GLOBAL="$tmp/gitconfig-global" "$tool" 2026-01-01-global 2>&1)"; code=$?
[ "$code" -eq 0 ] && printf '%s\n' "$out" | grep -qx 'BASE=main' || fail "--global の gori.ignoreUpstream で起点がローカルの main でない: $code $out"
printf '%s\n' "$out" | grep -q 'UPSTREAM_DIVERGED\|fetch' && fail "--global の gori.ignoreUpstream が真なのに origin を扱った: $out"
[ "$(git -C "$tmp/clone" rev-parse origin/main)" = "$remote_tip" ] || fail "--global の gori.ignoreUpstream が真なのに fetch した"
[ -z "$(git -C "$tmp/clone" config --local --get gori.ignoreUpstream)" ] || fail "--global の確かめなのに、リポジトリの設定に残っている"

# gori.ignoreUpstream を真偽として読めなければ、作らずに 2 で止まる
git -C "$tmp/clone" config gori.ignoreUpstream maybe
out="$(cd "$tmp/clone" && "$tool" 2026-01-01-i 2>&1)"; code=$?
[ "$code" -eq 2 ] || fail "値の誤りで 2 にならない: $code $out"
git -C "$tmp/clone" show-ref --verify -q refs/heads/2026-01-01-i && fail "値の誤りなのにブランチを作った"

# worktree でない同名のディレクトリがあれば止まる
mkdir -p "$tmp/local/.worktree/local/2026-01-01-e"
out="$(cd "$tmp/local" && "$tool" 2026-01-01-e 2>&1)"; code=$?
[ "$code" -eq 1 ] || fail "worktree でないディレクトリの上に作ろうとした: $code $out"

# 末尾に改行の無い exclude に足しても、既にある最後のパターンを壊さず、再実行で行を増やさない
new_repo "$tmp/nonl"
mkdir -p "$tmp/nonl/.git/info"
printf '*.log' > "$tmp/nonl/.git/info/exclude"
out="$(cd "$tmp/nonl" && "$tool" 2026-01-01-n 2>&1)" || fail "改行の無い exclude で失敗した: $out"
[ "$(cat "$tmp/nonl/.git/info/exclude")" = "$(printf '*.log\n.worktree')" ] || fail "改行の無い exclude の最後の行を壊した: $(cat "$tmp/nonl/.git/info/exclude")"
touch "$tmp/nonl/a.log"
[ -z "$(git -C "$tmp/nonl" status --porcelain)" ] || fail "既にあった除外が効かなくなった: $(git -C "$tmp/nonl" status --porcelain)"
out="$(cd "$tmp/nonl" && "$tool" 2026-01-01-n 2>&1)" || fail "改行の無い exclude の再実行で失敗した: $out"
[ "$(wc -l < "$tmp/nonl/.git/info/exclude" | tr -d ' ')" -eq 2 ] || fail "再実行で exclude の行が増えた: $(cat "$tmp/nonl/.git/info/exclude")"

# 末尾が改行で終わる exclude には、今までどおり一行だけ足す（空行を挟まない）
new_repo "$tmp/withnl"
mkdir -p "$tmp/withnl/.git/info"
printf '*.log\n' > "$tmp/withnl/.git/info/exclude"
out="$(cd "$tmp/withnl" && "$tool" 2026-01-01-w 2>&1)" || fail "改行で終わる exclude で失敗した: $out"
[ "$(wc -l < "$tmp/withnl/.git/info/exclude" | tr -d ' ')" -eq 2 ] || fail "改行で終わる exclude に一行だけ足していない: $(cat "$tmp/withnl/.git/info/exclude")"
[ "$(cat "$tmp/withnl/.git/info/exclude")" = "$(printf '*.log\n.worktree')" ] || fail "改行で終わる exclude の中身が違う: $(cat "$tmp/withnl/.git/info/exclude")"

if [ "$fails" -gt 0 ]; then exit 1; fi
echo "test_worktree: OK"
