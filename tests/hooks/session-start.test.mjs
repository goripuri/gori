import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gitTree, repoRoot, tempTree } from '../helpers.mjs';

const HOOK = join(repoRoot, 'tools', 'hooks', 'session-start');
const PARTS = ['routing', 'criteria-1', 'criteria-2', 'procedures'];
const fm = (id) => `---\nid: ${id}\nkind: config\nrefs: []\n---\n\n`;
const tree = (extra = {}) =>
  tempTree({
    'knowledge/config/routing.md': `${fm('routing')}ROUTING \${CLAUDE_PLUGIN_ROOT}/knowledge/index.md\n`,
    'knowledge/config/triggers.md': `${fm('triggers')}TRIGGERS\n`,
    'knowledge/index.md': '# 索引\n\ncriteria/c\twhen\trule\t${CLAUDE_PLUGIN_ROOT}/knowledge/criteria/c.md\nprocedures/a\twhen\n',
    ...extra,
  });

// 抽出のログの置き場所（GORI_HOME）は、既定で空の一時ディレクトリにし、手元の本物のログを読まない。
// part は hooks.json が渡す部分の名前。知らせを確かめるテストが多いので、既定は routing にする。
function hook(root, { part = 'routing', env = true, systemReport, home = mkdtempSync(join(tmpdir(), 'gori-home-')), extra = {} } = {}) {
  const e = { ...process.env };
  for (const k of ['CLAUDE_PLUGIN_ROOT', 'GORI_SYSTEM_REPORT', 'GORI_EXTRACTING', 'GORI_REVIEWING', 'GORI_AUTO', 'GORI_ROOT']) delete e[k];
  e.GORI_HOME = home;
  Object.assign(e, extra);
  if (env) e.CLAUDE_PLUGIN_ROOT = root;
  if (systemReport !== undefined) e.GORI_SYSTEM_REPORT = systemReport;
  const r = spawnSync(process.execPath, part === null ? [HOOK] : [HOOK, part], { encoding: 'utf8', env: e });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

test('routing の部分は、routing と triggers を frontmatter を除いて出し、索引は出さない。終了コードは 0', () => {
  const dir = tree();
  const r = hook(dir);
  assert.equal(r.status, 0);
  assert.equal(r.out, `ROUTING ${dir}/knowledge/index.md\n\nTRIGGERS\n\nGORI_SYSTEM_REPORT=1\n`);
  assert.equal(r.err, '');
});

test('索引は、判断基準の行の前半と後半、残りの行に分かれ、それぞれ見出しを付けて別の部分に出る。判断基準が奇数なら前半が一行多い', () => {
  const row = (id) => `criteria/${id}\twhen\trule`;
  const dir = tree({ 'knowledge/index.md': `# 索引\n\n${row('a')}\n${row('b')}\n${row('c')}\nprocedures/a\twhen\n` });
  const c = hook(dir, { part: 'criteria-1' });
  assert.equal(c.status, 0);
  assert.equal(c.out, `# 索引（判断基準の前半）\n\n${row('a')}\n${row('b')}\n`);
  const c2 = hook(dir, { part: 'criteria-2' });
  assert.equal(c2.status, 0);
  assert.equal(c2.out, `# 索引（判断基準の後半）\n\n${row('c')}\n`);
  const p = hook(dir, { part: 'procedures' });
  assert.equal(p.status, 0);
  assert.equal(p.out, '# 索引（手順書）\n\nprocedures/a\twhen\n');
  assert.equal(c.err + c2.err + p.err, '');
});

test('すべての部分を合わせると、routing、triggers、索引のすべての行が欠けずに出る', () => {
  const rows = ['criteria/c\tw\tr\tp', 'procedures/a\tw\tp', 'unknown/x\tw\tp', 'criteria/d\tw\tr\tp'];
  const dir = tree({ 'knowledge/index.md': `# 索引\n\n${rows.join('\n')}\n` });
  const all = PARTS.map((part) => hook(dir, { part }).out).join('');
  for (const line of ['ROUTING ', 'TRIGGERS', 'GORI_SYSTEM_REPORT=1', ...rows]) assert.equal(all.split(line).length, 2, line);
});

// Claude Code は、フック一つの出力が上限を超えると、先頭の抜粋だけを文脈に入れる（tools/hooks/session-start の冒頭）。
// 索引の行は gori の置き場所のパスを含むので、置き場所が深いマシンでも収まるよう、ルートを ROOT_BUDGET 字として数える。
// routing の部分は、知らせの行（多くて六行）の分として NOTICE_BUDGET 字を空けておく。
// 余白を足して数えるので、このテストは実際の出力が CAP 字に届くより手前で落ちる。失敗の文面に、実際の字数と余白込みの字数を並べて出す。
const CAP = 10000;
const ROOT_BUDGET = 120;
const NOTICE_BUDGET = 2000;
function overCap(root) {
  return PARTS.map((part) => {
    const out = hook(root, { part, extra: { GORI_EXTRACTING: '1' } }).out;
    const paths = out.split(root).length - 1;
    const counted = out.length + paths * Math.max(0, ROOT_BUDGET - root.length) + (part === 'routing' ? NOTICE_BUDGET : 0);
    return { part, actual: out.length, counted };
  }).filter((p) => p.counted > CAP);
}

test('実物の knowledge/ で、どの部分も一つのフックの出力の上限に収まる。超えたら部分の分け方を見直す', () => {
  const over = overCap(repoRoot).map((p) => `${p.part}（実際 ${p.actual} 字、余白込み ${p.counted} 字）`);
  assert.deepEqual(over, [], `余白（パス ${ROOT_BUDGET} 字、知らせ ${NOTICE_BUDGET} 字）を足すと ${CAP} 字を超える部分: ${over.join('、')}`);
});

test('上限を超える部分は、上限の検査で名指しされる', () => {
  const row = (kind, i) => `${kind}/x${i}\t${'あ'.repeat(180)}\t\${CLAUDE_PLUGIN_ROOT}/knowledge/${kind}/x${i}.md`;
  const rows = (kind, n) => Array.from({ length: n }, (_, i) => row(kind, i)).join('\n');
  const parts = (root) => overCap(root).map((p) => p.part);
  assert.deepEqual(parts(tree({ 'knowledge/index.md': `# 索引\n\n${rows('criteria', 80)}\n${rows('procedures', 3)}\n` })), ['criteria-1', 'criteria-2']);
  assert.deepEqual(parts(tree({ 'knowledge/config/routing.md': `${fm('routing')}${'あ'.repeat(9000)}\n` })), ['routing']);
});

test('index.md が無くても routing と triggers を出し、索引の部分は何も出さず、失敗は stderr に書く', () => {
  const dir = tempTree({ 'knowledge/config/routing.md': `${fm('routing')}ROUTING\n`, 'knowledge/config/triggers.md': `${fm('triggers')}TRIGGERS\n` });
  const r = hook(dir);
  assert.equal(r.status, 0);
  assert.equal(r.out, 'ROUTING\n\nTRIGGERS\n\nGORI_SYSTEM_REPORT=1\n');
  for (const part of PARTS.slice(1)) {
    const i = hook(dir, { part });
    assert.equal(i.status, 0);
    assert.equal(i.out, '');
    assert.match(i.err, /knowledge\/index\.md/);
  }
});

test('frontmatter が壊れていても、読めたものは出す', () => {
  const dir = tree({ 'knowledge/index.md': '---\nid: [\n# 索引\n', 'knowledge/config/triggers.md': '---\nid: triggers\nTRIGGERS 本文\n' });
  const r = hook(dir);
  assert.equal(r.status, 0);
  assert.match(r.out, /^ROUTING /);
  assert.match(r.out, /TRIGGERS 本文/);
  assert.match(hook(dir, { part: 'procedures' }).out, /id: \[/);
});

test('部分の名前が無いか知らない名前なら、埋め込みの指示を出して stderr に書く', () => {
  for (const part of [null, 'all', 'criteria']) {
    const r = hook(tree(), { part });
    assert.equal(r.status, 0);
    assert.match(r.out, /^依頼を受けたら、gori の knowledge\/index\.md を読み、当てはまる手順書に従う。/);
    assert.match(r.err, /部分の名前が要る/);
  }
});

test('routing.md が無ければ埋め込みの指示を出し、ほかは出す', () => {
  const dir = tempTree({ 'knowledge/config/triggers.md': `${fm('triggers')}TRIGGERS\n`, 'knowledge/index.md': '# 索引\n' });
  const r = hook(dir);
  assert.equal(r.status, 0);
  assert.match(r.out, /^依頼を受けたら、gori の knowledge\/index\.md を読み、当てはまる手順書に従う。/);
  assert.match(r.out, /TRIGGERS/);
  assert.match(r.err, /routing\.md/);
});

test('何も読めなくても埋め込みの指示を出して終了コード 0', () => {
  const r = hook(tempTree({ 'x': '' }));
  assert.equal(r.status, 0);
  assert.match(r.out, /knowledge\/index\.md/);
});

test('環境変数が無ければ、スクリプトの位置から求めたルートで置き換える', () => {
  const r = hook(null, { env: false });
  assert.equal(r.status, 0);
  assert.ok(r.out.includes(`${repoRoot}/knowledge/index.md`), r.out);
  assert.ok(!r.out.includes('${CLAUDE_PLUGIN_ROOT}'));
});

test('GORI_SYSTEM_REPORT は 0 のときだけ 0 を出し、未設定や他の値は既定の 1 を出す', () => {
  const dir = tree();
  for (const [value, want] of [[undefined, '1'], ['0', '0'], [' 0 ', '0'], ['1', '1'], ['off', '1'], ['', '1']]) {
    const r = hook(dir, { systemReport: value });
    assert.equal(r.status, 0);
    assert.ok(r.out.endsWith(`\n\nGORI_SYSTEM_REPORT=${want}\n`), `${JSON.stringify(value)}: ${r.out}`);
    for (const part of PARTS.slice(1)) assert.doesNotMatch(hook(dir, { part, systemReport: value }).out, /GORI_SYSTEM_REPORT/);
  }
});

// プールの一件。status だけを変えて並べる。
const item = (id, status) => `---\nid: ${id}\ntitle: "t"\nkind: learning\nstatus: ${status}\ncreated: 2026-11-10T21:00:00+09:00\nupdated: 2026-11-10T21:00:00+09:00\nfiles: []\n---\n## 現状\nx\n`;
function goriWithPool(byRepo) {
  const dir = gitTree({
    'knowledge/config/routing.md': `${fm('routing')}ROUTING\n`,
    'knowledge/config/triggers.md': `${fm('triggers')}TRIGGERS\n`,
    'knowledge/index.md': '# 索引\n',
  });
  for (const [name, statuses] of Object.entries(byRepo)) {
    const pool = join(dir, '.git', 'gori', 'repos', name, 'pool');
    mkdirSync(pool, { recursive: true });
    statuses.forEach((st, i) => {
      const id = `20261110-21000${i}-${name}-c${i}`;
      writeFileSync(join(pool, `${id}.md`), item(id, st));
    });
  }
  return dir;
}
const logs = (entries) => {
  const home = mkdtempSync(join(tmpdir(), 'gori-home-'));
  mkdirSync(join(home, 'logs'));
  for (const [name, text] of Object.entries(entries)) writeFileSync(join(home, 'logs', name), text);
  return home;
};
const PENDING = /^承認待ち: 改善候補のプールに proposed の候補が (\d+) 件ある/m;
const FAILED = /^抽出の失敗: /m;

test('全リポジトリのプールの proposed を数えて一行足し、0 でも伝えるよう書く。todo と done は数えない', () => {
  const dir = goriWithPool({ a: ['proposed', 'todo'], b: ['proposed', 'done', 'rejected'] });
  const r = hook(dir, { systemReport: '0' });
  assert.equal(r.status, 0, r.err);
  assert.equal(PENDING.exec(r.out)?.[1], '2', r.out);
  assert.match(r.out, /list --all --status proposed/);
  assert.match(r.out, /GORI_SYSTEM_REPORT が 0 でも、最初の返答の終わりに件数を一行で人間に伝える/);
  assert.ok(r.out.indexOf('GORI_SYSTEM_REPORT=0') < r.out.search(PENDING), r.out);
  assert.equal(r.err, '');
});

test('proposed が無ければ件数の行を足さない', () => {
  const r = hook(goriWithPool({ a: ['todo', 'done'] }));
  assert.equal(r.status, 0);
  assert.equal(r.out, 'ROUTING\n\nTRIGGERS\n\nGORI_SYSTEM_REPORT=1\n');
});

test('実際に走った最新の抽出が 0 以外なら知らせる。その後の skipped の記録は読み飛ばす', () => {
  const home = logs({
    'extract-2026-11-09T13-21-03-125Z.log': 'exit=0\nprocedure-scout-exit=0\nseconds=1\nfiled=0\n',
    'extract-2026-11-10T12-27-01-202Z.log': 'exit=1\nprocedure-scout-exit=0\nseconds=1\nfiled=0\n',
    'extract-2026-11-10T13-00-00-000Z.log': 'skipped=not-gori\n',
  });
  const r = hook(tree(), { home });
  assert.equal(r.status, 0);
  assert.match(r.out, /^抽出の失敗: 直近の抽出（2026-11-10 \d\d:27）が exit=1 で終わった。/m);
  assert.ok(r.out.includes(join(home, 'logs', 'extract-2026-11-10T12-27-01-202Z.log')), r.out);
  assert.doesNotMatch(r.out, PENDING);
});

test('手順書の候補の起動だけが失敗しても知らせる。見送った（-）は失敗にしない', () => {
  const scout = hook(tree(), { home: logs({ 'extract-2026-11-10T12-27-01-202Z.log': 'exit=0\nprocedure-scout-exit=124\n' }) });
  assert.match(scout.out, /が procedure-scout-exit=124 で終わった/);
  const skipped = hook(tree(), { home: logs({ 'extract-2026-11-10T12-27-01-202Z.log': 'exit=0\nprocedure-scout-exit=-\nprocedure-scout-skipped=x\n' }) });
  assert.doesNotMatch(skipped.out, FAILED);
});

test('最新の抽出が成功していれば、前の失敗は知らせない。ログが skipped だけでも足さない', () => {
  const ok = hook(tree(), { home: logs({ 'extract-2026-11-09T13-21-03-125Z.log': 'exit=1\n', 'extract-2026-11-10T12-27-01-202Z.log': 'exit=0\nprocedure-scout-exit=0\n' }) });
  assert.doesNotMatch(ok.out, FAILED);
  const onlySkip = hook(tree(), { home: logs({ 'extract-2026-11-10T12-27-01-202Z.log': 'skipped=x\n' }) });
  assert.equal(onlySkip.out.trimEnd().split('\n').at(-1), 'GORI_SYSTEM_REPORT=1');
});

test('抽出とレビューのセッションでは、承認待ちも抽出の失敗も足さない', () => {
  const dir = goriWithPool({ a: ['proposed'] });
  const home = logs({ 'extract-2026-11-10T12-27-01-202Z.log': 'exit=1\n' });
  for (const k of ['GORI_EXTRACTING', 'GORI_REVIEWING']) {
    const r = hook(dir, { home, extra: { [k]: '1' } });
    assert.equal(r.status, 0);
    assert.doesNotMatch(r.out, PENDING, k);
    assert.doesNotMatch(r.out, FAILED, k);
  }
  const both = hook(dir, { home });
  assert.match(both.out, PENDING);
  assert.match(both.out, FAILED);
});

test('形の崩れた一件があっても終了コード 0 で、読めたリポジトリの件数を出し、失敗は stderr に書く', () => {
  const dir = goriWithPool({ a: ['proposed'], b: ['proposed'] });
  writeFileSync(join(dir, '.git', 'gori', 'repos', 'b', 'pool', '20261110-210009-b-bad.md'), '---\nid: [\n');
  const r = hook(dir);
  assert.equal(r.status, 0);
  assert.equal(PENDING.exec(r.out)?.[1], '1', r.out);
  assert.match(r.err, /b のプールを読めない/);
});

// 無人の作業の知らせ。一時の gori と偽の claude で tools/auto/run を動かして状態を作る。
const MERGE = /^取り込み待ち: 無人の作業でレビューに合格し、人間の取り込みを待つ作業が (\d+) 件ある/m;
const STOPPED = /^止まった作業: 無人の作業で、人間を待って止まった作業が (\d+) 件ある/m;
const AUTO_FAILED = /^無人の作業の失敗: 直近の実行（.+）が失敗で終わった: /m;

test('無人の作業の取り込み待ち、止まった作業、直近の失敗を、当てはまるときだけ一行ずつ足す', async () => {
  const auto = await import('../auto/helpers.mjs');
  const none = auto.setup('idle');
  const quiet = hook(none.gori, { extra: { GORI_ROOT: none.gori } });
  assert.equal(quiet.status, 0);
  for (const re of [MERGE, STOPPED, AUTO_FAILED]) assert.doesNotMatch(quiet.out, re);

  const p = auto.setup('pass');
  assert.equal(auto.run(p.gori, p.fake).result, 'pass');
  const merged = hook(p.gori, { systemReport: '0', extra: { GORI_ROOT: p.gori } });
  assert.equal(MERGE.exec(merged.out)?.[1], '1', merged.out + merged.err);
  assert.ok(merged.out.includes(`\`${join(p.gori, 'tools', 'auto', 'status')}\` で一覧できる`), merged.out);
  assert.match(merged.out, /GORI_SYSTEM_REPORT が 0 でも、最初の返答の終わりに一行で人間に伝える/);
  for (const re of [STOPPED, AUTO_FAILED]) assert.doesNotMatch(merged.out, re);

  const s = auto.setup('stop');
  assert.equal(auto.run(s.gori, s.fake).result, 'stopped');
  const stopped = hook(s.gori, { extra: { GORI_ROOT: s.gori } });
  assert.equal(STOPPED.exec(stopped.out)?.[1], '1', stopped.out + stopped.err);
  for (const re of [MERGE, AUTO_FAILED]) assert.doesNotMatch(stopped.out, re);

  const f = auto.setup('exit3');
  assert.equal(auto.run(f.gori, f.fake).result, 'failed');
  const failed = hook(f.gori, { extra: { GORI_ROOT: f.gori } });
  assert.match(failed.out, /^無人の作業の失敗: 直近の実行（.+app\/.+）が失敗で終わった: claude が終了コード 3 で終わった/m);
  for (const re of [MERGE, STOPPED]) assert.doesNotMatch(failed.out, re);
});

test('無人の作業、抽出、レビューのセッションでは、無人の作業の知らせも承認待ちも足さない', async () => {
  const auto = await import('../auto/helpers.mjs');
  const p = auto.setup('pass');
  auto.item(p.gori, 'app', '20261109-090000-waiting', 'proposed');
  assert.equal(auto.run(p.gori, p.fake).result, 'pass');
  // GORI_AUTO は値を見ない。空でも無人として扱う。
  for (const extra of [{ GORI_AUTO: '1' }, { GORI_AUTO: '' }, { GORI_EXTRACTING: '1' }, { GORI_REVIEWING: '1' }]) {
    const r = hook(p.gori, { extra: { GORI_ROOT: p.gori, ...extra } });
    assert.equal(r.status, 0);
    assert.doesNotMatch(r.out, MERGE, JSON.stringify(extra));
    assert.doesNotMatch(r.out, PENDING, JSON.stringify(extra));
  }
  const human = hook(p.gori, { extra: { GORI_ROOT: p.gori } });
  assert.match(human.out, MERGE);
  assert.match(human.out, PENDING);
});

const AUTO_LEFT = /^取り込みの後始末: 無人で main に取り込んだ後、記録か片付けが残っている作業が (\d+) 件ある/m;

test('後始末に失敗した無人の取り込みがあると一行足し、無人の作業、抽出、レビューのセッションには足さない', async () => {
  const auto = await import('../auto/helpers.mjs');
  const gori = auto.selfRepo(auto.fakeGori());
  auto.item(gori, 'gori', '20261108-090000-lesson', 'todo', 'learning');
  const pool = join(gori, '.git', 'gori', 'repos', 'gori', 'pool');
  const run = auto.run(gori, auto.fakeClaude('pass-steps-lock-pool', { name: 'gori' }));
  chmodSync(pool, 0o755);
  assert.equal(run.result, 'merged', run.out);
  const human = hook(gori, { systemReport: '0', extra: { GORI_ROOT: gori } });
  assert.equal(AUTO_LEFT.exec(human.out)?.[1], '1', human.out + human.err);
  assert.ok(human.out.includes(`\`${join(gori, 'tools', 'auto', 'status')}\` で一覧できる`), human.out);
  for (const re of [MERGE, STOPPED, AUTO_FAILED]) assert.doesNotMatch(human.out, re);
  for (const extra of [{ GORI_AUTO: '1' }, { GORI_EXTRACTING: '1' }, { GORI_REVIEWING: '1' }]) {
    assert.doesNotMatch(hook(gori, { extra: { GORI_ROOT: gori, ...extra } }).out, AUTO_LEFT, JSON.stringify(extra));
  }
});

test('無人の作業が学びの適用を main に取り込んでも、知らせの行を足さない', async () => {
  const auto = await import('../auto/helpers.mjs');
  const gori = auto.selfRepo(auto.fakeGori());
  auto.item(gori, 'gori', '20261108-090000-lesson', 'todo', 'learning');
  assert.equal(auto.run(gori, auto.fakeClaude('pass-steps', { name: 'gori' })).result, 'merged');
  const r = hook(gori, { extra: { GORI_ROOT: gori } });
  assert.equal(r.status, 0, r.err);
  assert.doesNotMatch(r.out, /取り込んだ/);
  for (const re of [MERGE, STOPPED, AUTO_FAILED, AUTO_LEFT]) assert.doesNotMatch(r.out, re);
});
