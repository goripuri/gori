import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { repoRoot } from '../helpers.mjs';

// 一時リポジトリの操作と道具の判断に、pre-commit や会話の環境変数を漏らさない（tests/records/pool.test.mjs と同じ）。
const cleanEnv = (extra = {}) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('CLAUDE') && !k.startsWith('GORI_'))),
  ...extra,
});
const PLAN = join(repoRoot, 'tools', 'records', 'plan');
const g = (dir, ...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', env: cleanEnv() });
const TASK = '20261120-100000-app-plan';

// gori の偽チェックアウトと、main に commit が一つある作業リポジトリ。
function setup({ approved = true } = {}) {
  const gori = realpathSync(mkdtempSync(join(tmpdir(), 'gori-plan-gori-')));
  g(gori, 'init', '-q');
  mkdirSync(join(gori, '.claude-plugin'));
  writeFileSync(join(gori, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'gori' }));
  const work = join(realpathSync(mkdtempSync(join(tmpdir(), 'gori-plan-work-'))), 'app');
  mkdirSync(work);
  g(work, 'init', '-q', '-b', 'main');
  g(work, 'commit', '-q', '--allow-empty', '-m', 'init');
  const dir = join(gori, '.git', 'gori', 'repos', basename(work));
  mkdirSync(join(dir, 'audit'), { recursive: true });
  const rows = ['time\tsession\ttype\tstep\twhat\twhy\tevidence\tresult', `2026-11-20T10:00:00+09:00\ts\tstart\t-\t計画\t-\t-\t-`];
  if (approved) rows.push('2026-11-20T10:05:00+09:00\ts\tapproval\t-\t計画の全体\t-\t発言 abc\t-');
  writeFileSync(join(dir, 'audit', `${TASK}.tsv`), `${rows.join('\n')}\n`);
  return { gori, work, file: join(dir, 'plans', `${TASK}.md`) };
}
const plan = (s, args, input = '', env = {}) => {
  const r = spawnSync(process.execPath, [PLAN, ...args], { cwd: s.work, input, encoding: 'utf8', env: cleanEnv({ GORI_ROOT: s.gori, ...env }) });
  return { status: r.status, stdout: r.stdout, out: `${r.stdout}${r.stderr}` };
};
const work = (id, { state = 'todo', deps = 'なし', criteria = ['通る'] } = {}) =>
  `## ${id} ${id} の題\n- 状態: ${state}\n- 依存: ${deps}\n### 受け入れ条件\n${criteria.map((c) => `- ${c}`).join('\n')}\n`;
const BODY = `## 目的\n挨拶する。\n${work('W1')}${work('W2', { deps: 'W1', criteria: ['一つ目', '二つ目'] })}${work('W3', { deps: 'W1' })}`;
const added = (s, body = BODY) => {
  const r = plan(s, ['add', '--task', TASK, '--title', '挨拶の計画'], body);
  assert.equal(r.status, 0, r.out);
  return r;
};

test('add は承認のある計画の作業の ID で計画を open で置き、list、show、next が読める', () => {
  const s = setup();
  assert.equal(added(s).stdout.trim(), TASK);
  const text = readFileSync(s.file, 'utf8');
  assert.match(text, /^status: open$/m);
  assert.match(text, new RegExp(`^approved_by: ${TASK}$`, 'm'));
  assert.equal(plan(s, ['list']).stdout, `${TASK}\topen\t0/3\t挨拶の計画\n`);
  const w2 = plan(s, ['show', TASK, 'W2']);
  assert.equal(w2.status, 0, w2.out);
  assert.equal(w2.stdout, '## W2 W2 の題\n- 状態: todo\n- 依存: W1\n### 受け入れ条件\n- 一つ目\n- 二つ目\n');
  assert.equal(plan(s, ['next', TASK]).stdout, 'W1\tW1 の題\n');
});

test('add は、記録に承認の行が無い作業、目的の無い本文、形の崩れた作業を断り、何も置かない', () => {
  const none = setup({ approved: false });
  const r = plan(none, ['add', '--task', TASK, '--title', 't'], BODY);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /承認の行が無い/);
  const s = setup();
  const bad = {
    目的が無い: work('W1'),
    状態が無い: `## 目的\nx\n## W1 題\n- 依存: なし\n### 受け入れ条件\n- 通る\n`,
    知らない状態: `## 目的\nx\n${work('W1', { state: 'doing' })}`,
    無い依存: `## 目的\nx\n${work('W1', { deps: 'W9' })}`,
    条件が無い: `## 目的\nx\n${work('W1', { criteria: [] })}`,
    作業が無い: '## 目的\nx\n',
  };
  for (const [name, body] of Object.entries(bad)) {
    const x = plan(s, ['add', '--task', TASK, '--title', 't'], body);
    assert.equal(x.status, 2, `${name}: ${x.out}`);
  }
  assert.equal(plan(s, ['list']).stdout, '');
});

test('done は main に入った commit で作業を done にし、依存の済んだ作業が next に出て、最後の作業で計画を closed にする', () => {
  const s = setup();
  added(s);
  const sha = g(s.work, 'rev-parse', 'HEAD').stdout.trim();
  const d1 = plan(s, ['done', TASK, 'W1', '--commit', sha]);
  assert.equal(d1.status, 0, d1.out);
  assert.match(readFileSync(s.file, 'utf8'), new RegExp(`^- 状態: done ${sha.slice(0, 12)}$`, 'm'));
  assert.equal(plan(s, ['next', TASK]).stdout, 'W2\tW2 の題\n');
  assert.equal(plan(s, ['done', TASK, 'W1', '--commit', sha]).status, 2, '二度目の done は断る');
  plan(s, ['done', TASK, 'W2', '--commit', sha]);
  const last = plan(s, ['done', TASK, 'W3', '--commit', sha]);
  assert.match(last.out, /closed にした/);
  assert.match(readFileSync(s.file, 'utf8'), /^status: closed$/m);
  assert.equal(plan(s, ['list']).stdout, '');
  assert.equal(plan(s, ['list', '--status', 'closed']).stdout, `${TASK}\tclosed\t3/3\t挨拶の計画\n`);
  const n = plan(s, ['next', TASK]);
  assert.equal(n.status, 1);
  assert.match(n.out, /すべて done/);
});

// 状態の行を字下げした計画。add と show が読める形は、done も書き換えられる。
const indented = (indent) => `## 目的\nx\n## W1 一つ目\n${indent}- 状態: todo\n${indent}- 依存: なし\n### 受け入れ条件\n- 通る\n## W2 二つ目\n${indent}- 状態: todo\n${indent}- 依存: W1\n### 受け入れ条件\n- 通る\n`;

test('done は、字下げした状態の行を、字下げを保ったまま done に書き換える', () => {
  for (const indent of ['  ', '\t']) {
    const s = setup();
    added(s, indented(indent));
    const sha = g(s.work, 'rev-parse', 'HEAD').stdout.trim();
    const d = plan(s, ['done', TASK, 'W1', '--commit', sha]);
    assert.equal(d.status, 0, d.out);
    const lines = readFileSync(s.file, 'utf8').split('\n');
    assert.ok(lines.includes(`${indent}- 状態: done ${sha.slice(0, 12)}`), `W1 の状態の行が字下げを保って done になる: ${JSON.stringify(lines)}`);
    assert.equal(lines.filter((l) => l === `${indent}- 状態: todo`).length, 1, 'W2 の状態の行は todo のまま');
  }
});

test('字下げした状態の行の計画で done が 0 で終わったら、show、list、next がその作業を done として扱う', () => {
  const s = setup();
  added(s, indented('  '));
  const sha = g(s.work, 'rev-parse', 'HEAD').stdout.trim();
  const d1 = plan(s, ['done', TASK, 'W1', '--commit', sha]);
  assert.equal(d1.status, 0, d1.out);
  assert.doesNotMatch(d1.out, /closed にした/);
  assert.equal(plan(s, ['show', TASK, 'W1']).stdout, `## W1 一つ目\n  - 状態: done ${sha.slice(0, 12)}\n  - 依存: なし\n### 受け入れ条件\n- 通る\n`);
  assert.equal(plan(s, ['list']).stdout, `${TASK}\topen\t1/2\t挨拶の計画\n`);
  assert.equal(plan(s, ['next', TASK]).stdout, 'W2\t二つ目\n');
  assert.equal(plan(s, ['done', TASK, 'W1', '--commit', sha]).status, 2, '二度目の done は断る');
  const d2 = plan(s, ['done', TASK, 'W2', '--commit', sha]);
  assert.equal(d2.status, 0, d2.out);
  assert.match(d2.out, /closed にした/);
  assert.equal(plan(s, ['show', TASK, 'W2']).stdout, `## W2 二つ目\n  - 状態: done ${sha.slice(0, 12)}\n  - 依存: W1\n### 受け入れ条件\n- 通る\n`);
  assert.equal(plan(s, ['list', '--status', 'closed']).stdout, `${TASK}\tclosed\t2/2\t挨拶の計画\n`);
});

test('字下げの無い状態の行の計画で done が 0 で終わったら、show がその作業を done と出す', () => {
  const s = setup();
  added(s);
  const sha = g(s.work, 'rev-parse', 'HEAD').stdout.trim();
  const d = plan(s, ['done', TASK, 'W1', '--commit', sha]);
  assert.equal(d.status, 0, d.out);
  assert.equal(plan(s, ['show', TASK, 'W1']).stdout, `## W1 W1 の題\n- 状態: done ${sha.slice(0, 12)}\n- 依存: なし\n### 受け入れ条件\n- 通る\n`);
  assert.equal(plan(s, ['show', TASK, 'W2']).stdout, '## W2 W2 の題\n- 状態: todo\n- 依存: W1\n### 受け入れ条件\n- 一つ目\n- 二つ目\n');
  assert.equal(plan(s, ['list']).stdout, `${TASK}\topen\t1/3\t挨拶の計画\n`);
});

test('done は main に無い commit を断り、next は依存の済まない作業しか無ければ 1 で止まる', () => {
  const s = setup();
  added(s, `## 目的\nx\n${work('W1', { deps: 'W2' })}${work('W2', { deps: 'W1' })}`);
  const n = plan(s, ['next', TASK]);
  assert.equal(n.status, 1, n.out);
  assert.match(n.out, /依存が済んでいない/);
  g(s.work, 'checkout', '-q', '-b', 'topic');
  g(s.work, 'commit', '-q', '--allow-empty', '-m', 'topic');
  const sha = g(s.work, 'rev-parse', 'HEAD').stdout.trim();
  const d = plan(s, ['done', TASK, 'W1', '--commit', sha]);
  assert.equal(d.status, 2, d.out);
  assert.match(d.out, /含まれない/);
});

test('無人の作業（GORI_AUTO）には add と done をさせない', () => {
  const s = setup();
  const r = spawnSync(process.execPath, [PLAN, 'add', '--task', TASK, '--title', 't'], { cwd: s.work, input: BODY, encoding: 'utf8', env: cleanEnv({ GORI_ROOT: s.gori, GORI_AUTO: '1' }) });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /auto-fence/);
});

test('add は、## W<番号> で始まるのに作業として読めない見出しを、その見出しを名指して断り、何も置かない', () => {
  for (const heading of ['## W2: 二つ目の作業', '## W2']) {
    const s = setup();
    const body = `## 目的\n挨拶する。\n${work('W1')}${heading}\n- 状態: todo\n- 依存: なし\n### 受け入れ条件\n- 通る\n${work('W3')}`;
    const r = plan(s, ['add', '--task', TASK, '--title', '挨拶の計画'], body);
    assert.notEqual(r.status, 0, `${heading} が通った: ${r.out}`);
    assert.ok(r.out.includes(heading), `${heading} を名指ししない: ${r.out}`);
    assert.equal(plan(s, ['list']).stdout, '', heading);
  }
});

test('W<番号> で始まらない見出しと、W<番号> の直後に英数字が続く見出しは、今までどおり作業でない節として読む', () => {
  const s = setup();
  added(s, `## 目的\n挨拶する。\n${work('W1')}## W3C の話\n規格の話。\n## Wiki\n覚え書き。\n## 補足\n後で読む。\n${work('W2')}`);
  assert.equal(plan(s, ['list']).stdout, `${TASK}\topen\t0/2\t挨拶の計画\n`);
});

test('withdraw は open の計画を理由とともに取り下げ、list の既定と next に出さず、done を断る。理由は show で読める', () => {
  const s = setup();
  added(s);
  const sha = g(s.work, 'rev-parse', 'HEAD').stdout.trim();
  assert.equal(plan(s, ['done', TASK, 'W1', '--commit', sha]).status, 0);
  const r = plan(s, ['withdraw', TASK, '--why', '別の計画に吸収した: 重複']);
  assert.equal(r.status, 0, r.out);
  assert.equal(plan(s, ['list']).stdout, '');
  assert.equal(plan(s, ['list', '--status', 'withdrawn']).stdout, `${TASK}\twithdrawn\t1/3\t挨拶の計画\n`);
  const text = plan(s, ['show', TASK]).stdout;
  assert.match(text, /^status: withdrawn$/m);
  assert.match(text, /^reason: "別の計画に吸収した: 重複"$/m);
  assert.match(text, /^withdrawn_by: "?端末の人間"?$/m);
  assert.ok(text.endsWith(BODY.replace('- 状態: todo', `- 状態: done ${sha.slice(0, 12)}`)), '本文は変えない');
  const n = plan(s, ['next', TASK]);
  assert.equal(n.status, 1, n.out);
  assert.match(n.out, /取り下げた計画（別の計画に吸収した: 重複）/);
  const d = plan(s, ['done', TASK, 'W2', '--commit', sha]);
  assert.equal(d.status, 2, d.out);
  assert.match(d.out, /取り下げた計画/);
  assert.equal(plan(s, ['withdraw', TASK, '--why', 'x']).status, 2, '取り下げた計画は取り下げ直せない');
  assert.equal(readFileSync(s.file, 'utf8'), text, '断った操作は書き換えない');
});

test('withdraw は、理由が無いか空、秘密情報らしい理由、closed の計画、無人の作業を断り、計画を書き換えない', () => {
  const s = setup();
  added(s, `## 目的\nx\n${work('W1')}`);
  const before = readFileSync(s.file, 'utf8');
  const refused = (args, status, message, env) => {
    const r = plan(s, ['withdraw', TASK, ...args], '', env);
    assert.equal(r.status, status, r.out);
    assert.match(r.out, message);
    assert.equal(readFileSync(s.file, 'utf8'), before);
  };
  refused([], 2, /--why に理由を渡す/);
  refused(['--why', '  '], 2, /--why に理由を渡す/);
  refused(['--why', ['postgres://user', 'pass@host/db'].join(':')], 2, /secret-like: --why/); // 検査のための偽の値
  refused(['--why', 'やめる'], 1, /auto-fence: .*plan withdraw/, { GORI_AUTO: '1' });
  assert.equal(plan(s, ['done', TASK, 'W1', '--commit', g(s.work, 'rev-parse', 'HEAD').stdout.trim()]).status, 0);
  const closed = plan(s, ['withdraw', TASK, '--why', 'やめる']);
  assert.equal(closed.status, 2, closed.out);
  assert.match(closed.out, /open の計画だけ/);
  assert.match(readFileSync(s.file, 'utf8'), /^status: closed$/m);
});

test('withdraw は Claude Code の中なら、最後の人間の発言に含まれる --quote があるときだけ取り下げ、発言を残す', () => {
  const s = setup();
  added(s);
  const before = readFileSync(s.file, 'utf8');
  const projects = mkdtempSync(join(tmpdir(), 'gori-plan-projects-'));
  mkdirSync(join(projects, '-demo'));
  writeFileSync(join(projects, '-demo', 's-w.jsonl'), `${JSON.stringify({ type: 'user', uuid: 'u-1', message: { role: 'user', content: 'その計画は取り下げて' } })}\n`);
  const env = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's-w', GORI_PROJECTS_DIR: projects };
  const none = plan(s, ['withdraw', TASK, '--why', 'やめる'], '', env);
  assert.equal(none.status, 2, none.out);
  assert.match(none.out, /withdraw: .*取り下げを頼んだ発言を --quote/);
  const other = plan(s, ['withdraw', TASK, '--why', 'やめる', '--quote', 'やめてよい'], '', env);
  assert.equal(other.status, 2, other.out);
  assert.match(other.out, /withdraw-unverified/);
  assert.equal(readFileSync(s.file, 'utf8'), before);
  const ok = plan(s, ['withdraw', TASK, '--why', 'やめる', '--quote', 'その計画は取り下げて'], '', env);
  assert.equal(ok.status, 0, ok.out);
  assert.match(readFileSync(s.file, 'utf8'), /^withdrawn_by: "発言 u-1 「その計画は取り下げて」"$/m);
});
