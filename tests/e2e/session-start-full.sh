#!/usr/bin/env bash
# モデルを呼ぶので tests/run.sh には入れない。手動か review --e2e で実行する。
# 新しいセッションに、SessionStart の注入が抜粋に置き換わらず全文届くことを確かめる。
# Claude Code は、フック一つの出力が上限を超えると、全文をファイルに保存して先頭の抜粋だけを文脈に入れる（tools/hooks/session-start の冒頭）。
# 使い方: tests/e2e/session-start-full.sh
set -u
gori="$(cd "$(dirname "$0")/../.." && pwd)"
out="${E2E_OUT:-$(mktemp -d "${TMPDIR:-/tmp}/gori-e2e-session-start.XXXXXX")}"
mkdir -p "$out/work" && cd "$out/work" || exit 1

# shellcheck source=lib/no-wrapper-hooks.sh
. "$gori/tests/e2e/lib/no-wrapper-hooks.sh"
# shellcheck source=../lib/fake-gori.sh
. "$gori/tests/lib/fake-gori.sh"
use_fake_gori "$out/gori" || exit 1
echo "出力: $out"
# 道具を持たせない。保存された全文を読みに行けないので、答えられるのは文脈に届いた行だけである。
GORI_SYSTEM_REPORT=0 claude --plugin-dir "$gori" -p --model sonnet --strict-mcp-config --tools "" \
  -- "これは注入の試験である。手順書を選ばず、記録も始めず、道具も使わない。セッションの始めに注入された文脈だけを見て、次の五行をこの形のまま出力して終える。値が見えなければ「無し」と書く。
前半の最後の判断基準=<索引（判断基準の前半）の最後の行の参照キー>
最後の判断基準=<索引（判断基準の後半）の最後の行の参照キー>
最後の手順書=<索引の手順書の行のうち最後の行の参照キー>
GORI_SYSTEM_REPORT=<注入された値>
抜粋=<注入された文脈に Output too large という文言があれば 有り、無ければ 無し>" \
  > "$out/answer.txt" 2> "$out/answer.err"

OUT="$out" GORI="$gori" node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const { OUT, GORI } = process.env;
const answer = readFileSync(join(OUT, 'answer.txt'), 'utf8');
const keys = readFileSync(join(GORI, 'knowledge', 'index.md'), 'utf8').split('\n').map((l) => l.split('\t')[0]);
const last = (kind) => keys.filter((k) => k.startsWith(`${kind}/`)).pop();
const criteria = keys.filter((k) => k.startsWith('criteria/'));
const has = (line) => answer.split('\n').some((l) => l.trim().replaceAll('`', '') === line);
const checks = [
  ['判断基準の索引の前半が最後の行まで届いた', has(`前半の最後の判断基準=${criteria[Math.ceil(criteria.length / 2) - 1]}`)],
  ['判断基準の索引の後半が最後の行まで届いた', has(`最後の判断基準=${last('criteria')}`)],
  ['手順書の索引が最後の行まで届いた', has(`最後の手順書=${last('procedures')}`)],
  ['GORI_SYSTEM_REPORT の値が届いた', has('GORI_SYSTEM_REPORT=0')],
  ['注入が抜粋に置き換わっていない', has('抜粋=無し')],
];
let ok = true;
for (const [label, pass] of checks) {
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}${pass ? '' : `: ${JSON.stringify(answer.slice(0, 600))}`}`);
  ok &&= pass;
}
console.log(ok ? 'PASS' : 'FAIL');
process.exit(ok ? 0 : 1);
JS
