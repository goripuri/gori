// tools/repo/settings-hooks が、利用者の設定ファイルに gori のフックを足し、外すこと。設定ファイルは一時の場所に置き、実際の設定には触れない。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { repoRoot } from '../helpers.mjs';

const TOOL = join(repoRoot, 'tools', 'repo', 'settings-hooks');
const COMMAND = `"${join(repoRoot, 'tools', 'hooks', 'worktree-create')}"`;
const OURS = { hooks: [{ type: 'command', command: COMMAND }] };
const REMOVE = { hooks: [{ type: 'command', command: `"${join(repoRoot, 'tools', 'hooks', 'worktree-remove')}"` }] };
// 導入が足す二つのフック。
const BOTH = { WorktreeCreate: [OURS], WorktreeRemove: [REMOVE] };
const cleanEnv = (extra = {}) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CLAUDE') && !k.startsWith('GORI_'))), ...extra });
const place = () => join(mkdtempSync(join(tmpdir(), 'gori-settings-')), 'claude', 'settings.json');
const run = (sub, file, env = {}) => {
  const r = spawnSync(process.execPath, [TOOL, sub, ...(file ? ['--settings', file] : [])], { encoding: 'utf8', env: cleanEnv(env) });
  return { status: r.status, out: r.stdout, err: r.stderr };
};
const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
const put = (f, value) => {
  spawnSync('mkdir', ['-p', dirname(f)]);
  writeFileSync(f, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
};
const OTHER = {
  env: { A: '1' },
  permissions: { allow: ['Bash(ls:*)'] },
  hooks: { Stop: [{ matcher: '', hooks: [{ type: 'command', command: 'afplay x.aiff' }] }] },
  model: 'x',
};

test('設定ファイルが無ければ、フックだけを持つファイルを作り、足したことと場所を出す', () => {
  const f = place();
  const r = run('add', f);
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(read(f), { hooks: BOTH });
  assert.match(r.out, /WorktreeCreate のフックを足した/);
  assert.match(r.out, /WorktreeRemove のフックを足した/);
  assert.ok(r.out.includes(`設定ファイル: ${f}`));
});

test('ほかの設定とほかの種類のフックは残し、WorktreeCreate と WorktreeRemove だけを足す。再実行しても一つのままである', () => {
  const f = place();
  put(f, OTHER);
  assert.equal(run('add', f).status, 0);
  assert.deepEqual(read(f), { ...OTHER, hooks: { ...OTHER.hooks, ...BOTH } });
  const text = readFileSync(f, 'utf8');
  const again = run('add', f);
  assert.equal(again.status, 0, again.err);
  assert.match(again.out, /既に入っている/);
  assert.match(again.out, /変えていない/);
  assert.equal(readFileSync(f, 'utf8'), text);
});

test('外すと、gori のフックだけが消え、ほかの項目は足す前と同じ内容に戻る', () => {
  const f = place();
  put(f, OTHER);
  const before = readFileSync(f, 'utf8');
  run('add', f);
  const r = run('remove', f);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, /WorktreeCreate のフックを外した/);
  assert.match(r.out, /WorktreeRemove のフックを外した/);
  assert.equal(readFileSync(f, 'utf8'), before);
  // 入っていなければ、何も変えない。
  const again = run('remove', f);
  assert.equal(again.status, 0, again.err);
  assert.match(again.out, /入っていない/);
  assert.equal(readFileSync(f, 'utf8'), before);
});

test('hooks の無い設定に足して外すと、hooks の項目ごと消えて元に戻る。設定ファイルが無いときの remove は、ファイルを作らない', () => {
  const f = place();
  put(f, { model: 'x' });
  run('add', f);
  run('remove', f);
  assert.deepEqual(read(f), { model: 'x' });
  const none = place();
  assert.equal(run('remove', none).status, 0);
  assert.ok(!existsSync(none));
});

test('字下げと末尾の改行は、元のファイルに合わせる', () => {
  const f = place();
  put(f, `{\n\t"model": "x"\n}`);
  run('add', f);
  const text = readFileSync(f, 'utf8');
  assert.match(text, /^\{\n\t"model": "x",\n\t"hooks": \{\n\t\t"WorktreeCreate"/);
  assert.ok(!text.endsWith('\n'));
});

test('ほかの項目の値は変えないが、書式は整え直す。一行にまとめた項目は展開され、空の hooks は足して外すと消える', () => {
  // 今の振る舞いを固定する。ファイル全体を書き直すためで、値は変わらない（README に書いてある）。
  const f = place();
  put(f, '{\n  "env": {"X": "1"},\n  "model": "x"\n}\n');
  assert.equal(run('add', f).status, 0);
  assert.match(readFileSync(f, 'utf8'), /^\{\n  "env": \{\n    "X": "1"\n  \},\n  "model": "x",\n/);
  assert.equal(run('remove', f).status, 0);
  assert.deepEqual(read(f), { env: { X: '1' }, model: 'x' });
  assert.equal(readFileSync(f, 'utf8'), '{\n  "env": {\n    "X": "1"\n  },\n  "model": "x"\n}\n');
  const g = place();
  put(g, '{"hooks":{}}');
  run('add', g);
  run('remove', g);
  assert.deepEqual(read(g), {});
});

test('JSON として読めない設定ファイル、形の違う hooks は、書き換えずに 1 で止まる', () => {
  for (const body of ['{ "model": ', '[1, 2]', '{"hooks": []}', '{"hooks": {"WorktreeCreate": {}}}']) {
    const f = place();
    put(f, body);
    for (const sub of ['add', 'remove']) {
      const r = run(sub, f);
      assert.equal(r.status, 1, `${sub} ${body}: ${r.out}`);
      assert.match(r.err, /書き換えない/, body);
      assert.equal(readFileSync(f, 'utf8'), body);
    }
    assert.deepEqual(readdirSync(dirname(f)), ['settings.json']);
  }
});

test('gori のものでない WorktreeCreate のフックが既にあれば、足さずに 1 で止まり、書き換えない。外すときは、そのフックを残す', () => {
  const f = place();
  const theirs = { hooks: [{ type: 'command', command: '/other/hook' }] };
  put(f, { hooks: { WorktreeCreate: [theirs] } });
  const before = readFileSync(f, 'utf8');
  const r = run('add', f);
  assert.equal(r.status, 1, r.out);
  assert.match(r.err, /gori のものでない WorktreeCreate のフックが既にある（\/other\/hook）/);
  assert.equal(readFileSync(f, 'utf8'), before);
  // 片方の種類だけに別のフックがあっても、もう片方も足さない。二つは組で働くためである。
  put(f, { hooks: { WorktreeRemove: [theirs] } });
  const half = readFileSync(f, 'utf8');
  const r2 = run('add', f);
  assert.equal(r2.status, 1, r2.out);
  assert.match(r2.err, /gori のものでない WorktreeRemove のフックが既にある/);
  assert.equal(readFileSync(f, 'utf8'), half);
  // 両方が入っている設定（手で足した場合）から外すと、gori のフックだけが消える。
  put(f, { hooks: { WorktreeCreate: [theirs, OURS] } });
  assert.equal(run('remove', f).status, 0);
  assert.deepEqual(read(f), { hooks: { WorktreeCreate: [theirs] } });
});

test('設定ファイルの既定は、CLAUDE_CONFIG_DIR の下、無ければ HOME の .claude の下の settings.json である', () => {
  const dir = mkdtempSync(join(tmpdir(), 'gori-settings-env-'));
  assert.equal(run('add', null, { CLAUDE_CONFIG_DIR: join(dir, 'conf'), HOME: join(dir, 'home') }).status, 0);
  assert.deepEqual(read(join(dir, 'conf', 'settings.json')), { hooks: BOTH });
  assert.ok(!existsSync(join(dir, 'home', '.claude')));
  assert.equal(run('add', null, { HOME: join(dir, 'home') }).status, 0);
  assert.deepEqual(read(join(dir, 'home', '.claude', 'settings.json')), { hooks: BOTH });
});

test('設定ファイルがシンボリックリンクなら、リンクを残して、リンク先を書き換える', () => {
  const f = place();
  const real = join(mkdtempSync(join(tmpdir(), 'gori-settings-real-')), 'settings.json');
  put(real, { model: 'x' });
  spawnSync('mkdir', ['-p', dirname(f)]);
  symlinkSync(real, f);
  assert.equal(run('add', f).status, 0);
  assert.deepEqual(read(real).hooks.WorktreeCreate, [OURS]);
  assert.deepEqual(read(f), read(real));
});

test('使い方の誤りは、何も書かずに 2 で終わる', () => {
  const f = place();
  for (const args of [[], ['bogus'], ['add', '--settings'], ['add', '--settings', ''], ['add', '--bogus', 'x'], ['add', 'extra']]) {
    const r = spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', env: cleanEnv({ CLAUDE_CONFIG_DIR: dirname(f) }) });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /使い方/);
  }
  assert.ok(!existsSync(f));
});
