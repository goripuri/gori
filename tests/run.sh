#!/usr/bin/env bash
set -u
root="$(cd "$(dirname "$0")/.." && pwd)"
# テストの前に、GIT_ と GORI_ で始まる環境変数を消す（理由は tests/lib/clean-env.sh）。
# shellcheck source=lib/clean-env.sh
. "$root/tests/lib/clean-env.sh"
cd "$root" || exit 1

# テストと、テストが起動する道具は、git を数千回呼ぶ。PATH の git が取り次ぎ（macOS の /usr/bin/git は、呼ばれるたびに実体を探す）だと、
# その分の CPU 時間が全体の 2 割を占める。git の実体のあるディレクトリを PATH の先頭に置き、取り次ぎを通さない。
# 実体の場所を求められなければ、PATH を変えない。
git_exec="$(git --exec-path 2>/dev/null)"
[ -n "$git_exec" ] && [ -x "$git_exec/git" ] && PATH="$git_exec:$PATH"

# テストは一時ディレクトリに一時リポジトリを作る。作れないまま進むと、空の変数を使うスクリプトが作業ツリーを壊すので、
# 作って消せることを確かめ、できなければ個々のテストを走らせずに失敗する。mktemp -d は TMPDIR を見ない環境があるので、置き場所を明示する。
if ! probe="$(mktemp -d "${TMPDIR:-/tmp}/gori-tmpcheck.XXXXXX" 2>&1)" || [ ! -d "$probe" ] || ! rmdir "$probe" 2>/dev/null; then
  echo "FAILED: 一時ディレクトリを作って消せない（TMPDIR=${TMPDIR:-<未設定>}）。テストは走らせない: $probe" >&2
  exit 1
fi

# テストとテストが起動する道具が作る一時ディレクトリは、この実行だけの一時ディレクトリの下に作らせ、終わりにまとめて消す。
# 個々のテストに後始末を書かせると書き忘れが残り、失敗で途中で止まったテストの分も残る。
# node の tmpdir() は TMPDIR を見る。mktemp は TMPDIR を見ない環境があるので、テストは "${TMPDIR:-/tmp}/<名前>.XXXXXX" のようにテンプレートで置き場所を渡す。
# 書き込みを外したディレクトリを作るテストがあるので、消す前に書き込みを戻す。
tmp="${TMPDIR:-/tmp}"
if ! work="$(mktemp -d "${tmp%/}/gori-tests.XXXXXX")"; then
  echo "FAILED: テストの一時ディレクトリを作れない" >&2
  exit 1
fi
pids=()
# プロセスと、その子孫のプロセスの番号を、子孫から先に並べる。
tree() {
  local c
  for c in $(pgrep -P "$1" 2>/dev/null); do tree "$c"; done
  echo "$1"
}
stop_all() {
  [ "${#pids[@]}" -gt 0 ] || return 0
  local p
  for p in "${pids[@]}"; do [ -n "$p" ] && kill -TERM $(tree "$p") 2>/dev/null; done
  wait 2>/dev/null
}
# 走らせているテストが残っていれば、先に止める。止める前に消すと、テストの書き込みと競合する。
cleanup() {
  stop_all
  chmod -R u+w "$work" 2>/dev/null
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
export TMPDIR="$work"

# 引数なしは全体を走らせる。--changed は、main との分岐点から作業ツリーまでに変えたファイルに関わるテストだけを走らせる（選び方は tests/lib/select.mjs）。
# lint と索引の検査は、どちらでも走らせる。
case "${1-}" in
  "") selected=ALL ;;
  --changed) selected="$(node tests/lib/select.mjs)" || { echo "FAILED: テストを選べなかった" >&2; exit 1; } ;;
  *) echo "使い方: tests/run.sh [--changed]" >&2; exit 2 ;;
esac

# テストは、ファイルを一本ずつ、並べて走らせる（逐次だと、テストの合計だけ全体が延びる）。出力は一本ずつファイルに受け、
# 下の report が、選んだ順（シェルのテスト、node のテスト）で、見出しを付けて出す。
# 一本ずつ起動するのは、ファイルごとの CPU 秒を取るためである（tests/lib/timed.sh。docs/design.md の「テストの費用の上限」）。
# 一つの node --test にまとめると、どのファイルが CPU を使ったかを分けられない。
out="$work/out"
mkdir "$out" || exit 1
labels=()
failed=()
# 見出しを出し、そのテストの出力を、終わるまで読み進めながら出す。終わったら、失敗したものを覚える。
# 終わったかは、終了コードのファイルができたかで見る。結果は wait で受け取らない。
# テストの全体は大量のプロセスを作るので、pid が一巡し、bash が古い子の終了コードを新しい子のもので置き換えるためである。
# 終了コードを書く前に止められたテストは、tests/lib/timed.sh が失敗として残す。テストを起動する側（下の xargs）ごと消えたテストも、失敗として数える。
report() {
  local i=$1 off=0 size
  echo "== ${labels[$i]}"
  while [ ! -e "$out/$i.rc" ] && kill -0 "${pids[0]}" 2>/dev/null; do
    if [ -e "$out/$i" ]; then
      size="$(wc -c <"$out/$i")"
      size=$((size))
      if [ "$size" -gt "$off" ]; then
        tail -c +$((off + 1)) "$out/$i" | head -c $((size - off))
        off=$size
      fi
    fi
    sleep 0.2
  done
  [ "$(cat "$out/$i.rc" 2>/dev/null)" = 0 ] || failed+=("${labels[$i]}")
  [ -e "$out/$i" ] && tail -c +$((off + 1)) "$out/$i"
}
run() {
  local label=$1; shift
  echo "== $label"
  "$@" || failed+=("$label")
}

# 引数なしの実行では、走らせる中身の木のハッシュを、テストの前に取る。通ったら、ファイルごとの CPU 秒をこの木を鍵にして残す。
# --changed の実行は、選び方が全体に倒したときも残さない。commit の前の検査が、担当の測った値を置き換えないためである。
tree_hash=""
[ $# -eq 0 ] && tree_hash="$(node tests/lib/record-cost.mjs tree)"

# node のテストのファイルは、一つの中でテストが順に走り、子プロセスの終わりを待つ時間が長い。コア数では、コアが余る。
conc=$(($(getconf _NPROCESSORS_ONLN) * 3 / 2))
# コアが一つのマシンでも、二本は並べる。互いの開始を待つテスト（tests/repo/test_run_report.sh）が、逐次では通らない。
[ "$conc" -ge 2 ] || conc=2
if [ "$selected" = ALL ]; then
  selected="$(ls tests/repo/test_*.sh tests/*/*.test.mjs)"
fi
while IFS= read -r t; do
  [ -n "$t" ] && labels+=("$t")
done <<EOF_SELECTED
$selected
EOF_SELECTED
# 並べて走らせたテストは、止めるとき（Ctrl-C や TERM）に stop_all が、xargs の子孫まで止める。
if [ "${#labels[@]}" -gt 0 ]; then
  for ((i = 0; i < ${#labels[@]}; i++)); do echo "$i ${labels[$i]}"; done |
    xargs -P "$conc" -L 1 bash tests/lib/timed.sh "$out" &
  pids+=("$!")
  for ((i = 0; i < ${#labels[@]}; i++)); do report "$i"; done
  pids=()
fi
# node のテストの本数は、ファイルごとの集計の行を足して出す。
cat "$out"/* 2>/dev/null | awk '$1 == "ℹ" && ($2 == "tests" || $2 == "pass" || $2 == "fail") { n[$2] += $3 } END { printf "node のテストの合計: tests %d、pass %d、fail %d\n", n["tests"], n["pass"], n["fail"] }'
run "tools/knowledge/lint" tools/knowledge/lint
run "tools/knowledge/build-index --check" tools/knowledge/build-index --check

if [ "${#failed[@]}" -gt 0 ]; then
  printf 'FAILED: %s\n' "${failed[@]}"
  exit 1
fi
# 引数なしの実行がすべて通ったときだけ、ファイルごとの CPU 秒（user と sys の和）を残す。
# 失敗した実行は途中で止まったテストを含み、--changed の実行は全体でないので、どちらも全体の値にならない。
if [ -n "$tree_hash" ]; then
  for ((i = 0; i < ${#labels[@]}; i++)); do
    awk -v f="${labels[$i]}" '$1 == "user" || $1 == "sys" { s += $2 } END { printf "%s\t%.2f\n", f, s }' "$out/$i.time"
  done >"$work/cost.tsv"
  node tests/lib/record-cost.mjs record "$tree_hash" "$work/cost.tsv"
fi
echo "all passed"
