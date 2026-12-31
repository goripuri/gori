#!/usr/bin/env bash
# tests/run.sh が、テストのファイルを一本走らせるのに使う。使い方: timed.sh <出力のディレクトリ> <番号> <テストのファイル>
# 出力を <番号> に、使った CPU 時間（/usr/bin/time -p の real、user、sys の三行）を <番号>.time に、終了コードを <番号>.rc に書く。
# <番号>.rc は最後に、名前の付け替えで置く。tests/run.sh は、このファイルができたことで、そのテストが終わったと見る。
set -u
out=$1 n=$2 t=$3
case "$t" in
  *.sh) set -- bash "$t" ;;
  *) set -- node "$t" ;;
esac
/usr/bin/time -p sh -c '"$@" >"$0" 2>&1; echo $? >"$0.rc.tmp"' "$out/$n" "$@" 2>"$out/$n.time"
# 終了コードを書く前に止められたテスト（外から止められた）は、失敗として残す。
[ -e "$out/$n.rc.tmp" ] || echo killed >"$out/$n.rc.tmp"
mv "$out/$n.rc.tmp" "$out/$n.rc"
