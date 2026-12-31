#!/usr/bin/env bash
# ポートを開くので tests/run.sh には入れない。review が --e2e としてサンドボックスの外で走らせる。
# 確かめること: tools/records/pool-view が 127.0.0.1 だけで待ち受け、起動すると URL を出力し、その URL でページとデータを返し、
# 一件のラベルをデータに含め、ページにラベルの絞り込みの行を持ち、
# 書き込みは Origin がそのページの todo への遷移だけを受け付け、ほかの書き込みを 405 で断る。
# gori のチェックアウトは一時のもの（GORI_ROOT）にし、本物のプールを読まない。
# 使い方: tests/e2e/pool-view.sh
set -u
gori="$(cd "$(dirname "$0")/../.." && pwd)"
out="$(mktemp -d "${TMPDIR:-/tmp}/gori-e2e-pool-view.XXXXXX")"
# shellcheck source=../lib/fake-gori.sh
. "$gori/tests/lib/fake-gori.sh"
use_fake_gori "$out/gori" || exit 1

pid=
cleanup() { [ -n "$pid" ] && kill "$pid" 2>/dev/null; rm -rf "$out"; }
trap cleanup EXIT
fail() { echo "FAILED: $*" >&2; exit 1; }

id=20261101-100000-e2e-item
item="$(gori_records "$GORI_ROOT" app)/pool/$id.md"
mkdir -p "$(dirname "$item")"
printf -- '---\nid: %s\ntitle: "E2E の一件"\nkind: improvement\nstatus: done\ncreated: 2026-11-01T10:00:00+09:00\nupdated: 2026-11-01T10:00:00+09:00\nlabels: [ui, "後回し"]\n---\n## 現状\n本文。\n' "$id" > "$item"
before="$(cat "$item")"

"$gori/tools/records/pool-view" --port 0 > "$out/stdout" 2> "$out/stderr" &
pid=$!
url=
for _ in $(seq 50); do
  url="$(head -n 1 "$out/stdout" 2>/dev/null)"
  [ -n "$url" ] && break
  kill -0 "$pid" 2>/dev/null || fail "起動せずに終わった: $(cat "$out/stderr")"
  sleep 0.1
done
echo "出力: $url"
[[ "$url" =~ ^http://127\.0\.0\.1:([0-9]+)/$ ]] || fail "出力の一行目が http://127.0.0.1:<番号>/ の形でない: $url"
port="${BASH_REMATCH[1]}"

# 待ち受けているアドレス。127.0.0.1 の一つだけで、すべてのアドレス（*）や他のアドレスで待ち受けていないこと。
listen="$(lsof -a -p "$pid" -iTCP -sTCP:LISTEN -n -P 2>/dev/null | awk 'NR > 1 { print $9 }')"
echo "待ち受け: $listen"
[ "$listen" = "127.0.0.1:$port" ] || fail "待ち受けが 127.0.0.1:$port だけでない: $listen"

page="$(curl -sS -f "$url")" || fail "ページを取れない"
printf '%s' "$page" | grep -q 'data-view="kanban"' || fail "ページにカンバンの切り替えが無い"
printf '%s' "$page" | grep -q 'data-view="backlog"' || fail "ページにバックログの切り替えが無い"
printf '%s' "$page" | grep -q 'id="labels"' || fail "ページにラベルの絞り込みの行が無い"
curl -sS -f "${url}model.mjs" | grep -q 'export function kanban' || fail "model.mjs を取れない"
curl -sS -f "${url}model.mjs" | grep -q 'export function labelCounts' || fail "model.mjs にラベルの絞り込みの決まりが無い"
data="$(curl -sS -f "${url}api/pool")" || fail "データを取れない"
echo "データ: $data"
printf '%s' "$data" | node -e '
  const d = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const [it] = d.items;
  const ok = d.items.length === 1 && d.errors.length === 0 && it.repo === "app" && it.id === process.argv[1] && it.fields.status === "done" && it.fields.title === "E2E の一件" && JSON.stringify(it.fields.labels) === JSON.stringify(["ui", "後回し"]) && it.body.includes("本文。");
  process.exit(ok ? 0 : 1);
' "$id" || fail "データが、置いた一件（リポジトリの名前、項目、ラベル、本文）を含まない"

# Origin の無い要求も、このページの Origin を付けた要求も、同じく断る。
for method in POST PUT DELETE; do
  for path in api/pool "api/pool/app/$id/labels"; do
    code="$(curl -sS -o /dev/null -w '%{http_code}' -X "$method" "${url}$path")"
    [ "$code" = 405 ] || fail "Origin の無い $method $path が 405 でなく $code を返した"
    code="$(curl -sS -o /dev/null -w '%{http_code}' -X "$method" -H "Origin: ${url%/}" "${url}$path")"
    [ "$code" = 405 ] || fail "このページの Origin の $method $path が 405 でなく $code を返した"
  done
done
code="$(curl -sS -o /dev/null -w '%{http_code}' -H 'Host: evil.example' "${url}api/pool")"
[ "$code" = 403 ] || fail "Host が別の名前の要求が 403 でなく $code を返した"
[ "$(cat "$item")" = "$before" ] || fail "プールの一件が書き換わった"

# todo への遷移。Origin の無い要求と別のサイトの Origin は 403 で一件を変えず、このページの Origin は一件を todo にする。
pid2=20261102-100000-e2e-proposed
proposed="$(dirname "$item")/$pid2.md"
printf -- '---\nid: %s\ntitle: "E2E の候補"\nkind: improvement\nstatus: proposed\ncreated: 2026-11-02T10:00:00+09:00\nupdated: 2026-11-02T10:00:00+09:00\n---\n## 現状\n本文。\n' "$pid2" > "$proposed"
proposed_before="$(cat "$proposed")"
todo_url="${url}api/pool/app/$pid2/todo"
code="$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$todo_url")"
[ "$code" = 403 ] || fail "Origin の無い todo が 403 でなく $code を返した"
code="$(curl -sS -o /dev/null -w '%{http_code}' -X POST -H 'Origin: http://evil.example' "$todo_url")"
[ "$code" = 403 ] || fail "別のサイトの Origin の todo が 403 でなく $code を返した"
[ "$(cat "$proposed")" = "$proposed_before" ] || fail "断った todo で一件が書き換わった"
code="$(curl -sS -o /dev/null -w '%{http_code}' -X POST -H "Origin: ${url%/}" "$todo_url")"
[ "$code" = 200 ] || fail "このページの Origin の todo が 200 でなく $code を返した"
grep -qx 'status: todo' "$proposed" || fail "一件が todo になっていない"
code="$(curl -sS -o /dev/null -w '%{http_code}' -X POST -H "Origin: ${url%/}" "$todo_url")"
[ "$code" = 409 ] || fail "todo の一件への todo が 409 でなく $code を返した"
code="$(curl -sS -o /dev/null -w '%{http_code}' -X POST -H "Origin: ${url%/}" "${url}api/pool/app/$id/todo")"
[ "$code" = 409 ] || fail "done の一件への todo が 409 でなく $code を返した"
[ "$(cat "$item")" = "$before" ] || fail "done の一件が書き換わった"
echo "todo: $pid2 を todo にした"

# 無人の作業（GORI_AUTO）からは起動できない。
auto="$(GORI_AUTO=1 "$gori/tools/records/pool-view" --port 0 2>&1)"
[ $? -eq 1 ] || fail "GORI_AUTO があっても起動できた"
printf '%s' "$auto" | grep -q 'auto-fence' || fail "無人の作業を断る理由を出さない"

# 同じポートでは二つ目を起動できず、理由を出して終わる。
second="$("$gori/tools/records/pool-view" --port "$port" 2>&1)"
[ $? -eq 2 ] || fail "使われているポートで起動できた"
echo "二つ目: $second"
printf '%s' "$second" | grep -q "ポート $port は使われている" || fail "使われているポートの理由を出さない"

echo "PASSED: pool-view は 127.0.0.1:$port だけで待ち受け、ページとデータを返し、書き込みは自分のページからの todo だけを受け付ける"
