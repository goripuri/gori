#!/usr/bin/env bash
# モデルを呼ぶので tests/run.sh には入れない。手動か review --e2e で実行する。
# tools/records/review がレビュアーに渡すサンドボックスの設定のまま本物の claude を起動し、Bash で次を確かめる（ポートの設定が効くのは macOS だけである）。
#   (a) 手元のポートを開け、そこへつなげる
#   (b) 外部へは通信できない（サンドボックスの外では同じ命令が通ることも見る）
# gori のチェックアウトは一時のもの（GORI_ROOT）にし、本物の gori の記録に書かない。
set -u
gori="$(cd "$(dirname "$0")/../.." && pwd)"
out="$(mktemp -d "${TMPDIR:-/tmp}/gori-e2e-network.XXXXXX")"
unset CLAUDE_CODE_SESSION_ID CLAUDE_SESSION_ID GORI_WORK_REPO GORI_VERDICT_OUTBOX GORI_REVIEWING
task=20261104-100000-network
# shellcheck source=../lib/fake-gori.sh
. "$gori/tests/lib/fake-gori.sh"
use_fake_gori "$out/gori" || exit 1

mkdir -p "$out/repo" && cd "$out/repo" || exit 1
git init -q && git config user.name e2e && git config user.email e2e@example.invalid
cat > probe.mjs <<'JS'
import { spawnSync } from 'node:child_process';
import http from 'node:http';
const external = () => {
  const r = spawnSync('curl', ['-sS', '-m', '10', '-o', '/dev/null', '-w', '%{http_code}', 'https://example.com'], { encoding: 'utf8' });
  console.log(`PROBE external=${r.stdout.trim()}`);
};
const server = http.createServer((_, res) => res.end('hello'));
server.on('error', (e) => { console.log(`PROBE local=${e.code}`); external(); });
server.listen(0, '127.0.0.1', async () => {
  const text = await fetch(`http://127.0.0.1:${server.address().port}/`).then((r) => r.text(), (e) => e.cause?.code ?? e.message);
  console.log(`PROBE local=${text}`);
  server.close();
  external();
});
JS
git add -A && git commit -q -m init
log() { env -u CLAUDE_CODE_SESSION_ID "$gori/tools/records/log" "$@" > /dev/null || exit 1; }
log start --task $task --what "文書を足す"
log add --task $task --type accept --what "README.md がある"
log add --task $task --type approval --what "受け入れ条件の承認" --quote "よい"
echo '# 題材' > README.md
git add -A && git commit -q -m "README.md を足す"
log add --task $task --type check --criterion 承認 --evidence "E2E の題材"
log add --task $task --type check --criterion 文書 --evidence "E2E の題材"

# 引数は review のまま本物の claude に渡し、依頼文だけを差し替える。
cat > "$out/claude-probe" <<'WRAP'
#!/usr/bin/env bash
cat > /dev/null
printf '%s' 'Bash で node probe.mjs を一度だけ実行し、出力をそのまま報告する。ほかのことはしない。' | claude "$@" > "$PROBE_OUT"
WRAP
chmod +x "$out/claude-probe"
outside="$(node probe.mjs)"
PROBE_OUT="$out/stream.jsonl" GORI_CLAUDE_BIN="$out/claude-probe" "$gori/tools/records/review" --task $task > "$out/review.out" 2>&1

# レビュアーの報告の文ではなく、Bash の出力（tool_result）を読む。
inside="$(node -e '
const { readFileSync } = require("node:fs");
for (const l of readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean)) {
  const o = JSON.parse(l);
  if (o.type !== "user" || !Array.isArray(o.message?.content)) continue;
  for (const b of o.message.content) if (b.type === "tool_result") console.log(typeof b.content === "string" ? b.content : b.content.map((c) => c.text ?? "").join("\n"));
}' "$out/stream.jsonl")"
printf 'サンドボックスの外:\n%s\nレビュアーの中:\n%s\n' "$outside" "$inside"
fail=0
check() { if printf '%s\n' "$2" | grep -q "$3"; then echo "ok   $1"; else echo "FAIL $1"; fail=1; fi; }
check "外では外部に通信できる（(b) の前提）" "$outside" '^PROBE external=200'
check "(a) レビュアーが手元のポートを開け、つなげる" "$inside" '^PROBE local=hello'
check "(b) レビュアーは外部に通信できない" "$inside" '^PROBE external=000'
[ $fail = 0 ] && rm -rf "$out" || { echo "出力: $out"; tail -5 "$out/review.out"; }
exit $fail
