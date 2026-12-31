// WorktreeCreate のフック（tools/hooks/worktree-create）が、渡された名前で、tools/repo/worktree と同じ置き場所と起点に worktree を作ること。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { recordsDir, repoRoot, testGori } from '../helpers.mjs';

const HOOK = join(repoRoot, 'tools', 'hooks', 'worktree-create');
const WORKTREE = join(repoRoot, 'tools', 'repo', 'worktree');
const LOG = join(repoRoot, 'tools', 'records', 'log');
const cleanEnv = (extra = {}) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('CLAUDE') && !k.startsWith('GORI_'))),
  GORI_ROOT: testGori(),
  ...extra,
});
const git = (d, ...a) => {
  const r = spawnSync('git', ['-C', d, ...a], { encoding: 'utf8', env: cleanEnv() });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
function repo() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gori-wt-hook-')));
  spawnSync('git', ['init', '-q', '-b', 'main', dir], { env: cleanEnv() });
  git(dir, 'config', 'user.name', 'tester');
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}
// Claude Code が渡す形の入力でフックを呼ぶ。input を文字列で渡せば、そのまま標準入力にする。
const hook = (cwd, name, input = JSON.stringify({ session_id: 's', transcript_path: '', cwd, hook_event_name: 'WorktreeCreate', name })) => {
  const r = spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', env: cleanEnv() });
  return { status: r.status, out: r.stdout, err: r.stderr };
};
const worktrees = (dir) => git(dir, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length));
const NAME = 'konnichiha-d33564';
const ID = '20261103-100000-demo';

test('名前と場所を読み、.worktree/<リポジトリ名>/<名前> にブランチ <名前> で作り、標準出力にはそのパスだけを出す', () => {
  const dir = repo();
  const r = hook(dir, NAME);
  assert.equal(r.status, 0, r.err);
  const wt = join(dir, '.worktree', basename(dir), NAME);
  assert.equal(r.out, `${wt}\n`);
  assert.equal(git(wt, 'branch', '--show-current'), NAME);
  assert.equal(git(wt, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', 'main'));
  assert.equal(git(dir, 'status', '--porcelain'), '');
});

test('置き場所と起点は、tools/repo/worktree に作業 ID を渡したときと同じである', () => {
  const dir = repo();
  const viaHook = hook(dir, NAME);
  assert.equal(viaHook.status, 0, viaHook.err);
  const t = spawnSync('bash', [WORKTREE, ID], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
  assert.equal(t.status, 0, t.stderr);
  const viaTool = /^WORKTREE_DIR=(.+)$/m.exec(t.stdout)[1];
  assert.equal(join(viaHook.out.trim(), '..'), join(viaTool, '..'));
  assert.equal(git(viaHook.out.trim(), 'rev-parse', 'HEAD'), git(viaTool, 'rev-parse', 'HEAD'));
  // worktree を作るコードはフックに無く、tools/repo/worktree の一か所にある。
  assert.doesNotMatch(readFileSync(HOOK, 'utf8'), /worktree['", ]+add|\.worktree\//);
});

test('worktree の中から呼ばれても、本体のチェックアウトの下の同じ置き場所に作る', () => {
  const dir = repo();
  const first = hook(dir, NAME).out.trim();
  const r = hook(first, 'second-1');
  assert.equal(r.status, 0, r.err);
  assert.equal(r.out.trim(), join(dir, '.worktree', basename(dir), 'second-1'));
});

test('同じ名前で呼び直すと、既にある worktree のパスを返し、二つ目を作らない', () => {
  const dir = repo();
  const a = hook(dir, NAME);
  const before = worktrees(dir);
  const b = hook(dir, NAME);
  assert.equal(b.status, 0, b.err);
  assert.equal(b.out, a.out);
  assert.deepEqual(worktrees(dir), before);
});

test('作業 ID の形の名前は、作業 ID を渡したときと同じ worktree になる。引き取り済みの作業なら、引き取った worktree を返す', () => {
  const dir = repo();
  const r = hook(dir, ID);
  assert.equal(r.status, 0, r.err);
  const t = spawnSync('bash', [WORKTREE, ID], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
  assert.equal(/^WORKTREE_DIR=(.+)$/m.exec(t.stdout)[1], r.out.trim());
  // 別の作業を、アプリが付けた名前の worktree の中で始めて引き取る。その作業 ID でフックを呼ぶと、引き取った worktree が返る。
  const app = hook(dir, NAME).out.trim();
  const other = '20261103-110000-next';
  const s = spawnSync(process.execPath, [LOG, 'start', '--task', other, '--what', '目的'], { cwd: app, encoding: 'utf8', env: cleanEnv() });
  assert.equal(s.status, 0, s.stderr);
  assert.ok(existsSync(join(recordsDir(dir), 'audit', `${other}.tsv`)));
  const adopted = hook(dir, other);
  assert.equal(adopted.status, 0, adopted.err);
  assert.equal(adopted.out.trim(), app);
});

test('渡された名前と同じ名前のブランチが既にあれば、新しく作らず、そのブランチの先端で worktree を作る', () => {
  // worktree だけが先に消えてブランチが残った作業に、同じ名前で入り直す場面。main に無い commit を持つブランチの続きから始まる。
  const dir = repo();
  const first = hook(dir, NAME).out.trim();
  git(first, 'commit', '-q', '--allow-empty', '-m', 'work');
  const tip = git(first, 'rev-parse', 'HEAD');
  git(dir, 'worktree', 'remove', first);
  assert.notEqual(tip, git(dir, 'rev-parse', 'main'));
  const again = hook(dir, NAME);
  assert.equal(again.status, 0, again.err);
  assert.equal(again.out.trim(), first);
  assert.equal(git(first, 'branch', '--show-current'), NAME);
  assert.equal(git(first, 'rev-parse', 'HEAD'), tip);
});

test('置き場所の外を指す名前や、ブランチ名にならない名前では作らず、理由を標準エラーに出して 0 以外で終わる', () => {
  const dir = repo();
  const before = worktrees(dir);
  for (const bad of ['../escape', 'a/b', '-x', '.hidden', 'a b', 'a..b', 'x.lock', '名前']) {
    const r = hook(dir, bad);
    assert.notEqual(r.status, 0, `${bad}: ${r.out}`);
    assert.equal(r.out, '', bad);
    assert.match(r.err, /では作れない/, bad);
  }
  assert.deepEqual(worktrees(dir), before);
  assert.ok(!existsSync(join(dir, '.worktree')));
});

test('入力が JSON でない、name か cwd が無い、git のリポジトリの外、のときは 0 以外で終わり、標準出力に何も出さない', () => {
  const dir = repo();
  const plain = realpathSync(mkdtempSync(join(tmpdir(), 'gori-wt-hook-plain-')));
  for (const [what, r] of [
    ['JSON でない', hook(dir, NAME, 'not json')],
    ['name が無い', hook(dir, NAME, JSON.stringify({ cwd: dir }))],
    ['cwd が無い', hook(dir, NAME, JSON.stringify({ name: NAME }))],
    ['リポジトリの外', hook(plain, NAME)],
  ]) {
    assert.notEqual(r.status, 0, what);
    assert.equal(r.out, '', what);
    assert.notEqual(r.err.trim(), '', what);
  }
});

test('プラグインの hooks.json は WorktreeCreate を持たない。フックは設定ファイルの一か所だけに置く', () => {
  const hooks = JSON.parse(readFileSync(join(repoRoot, 'tools', 'hooks', 'hooks.json'), 'utf8')).hooks;
  assert.ok(!('WorktreeCreate' in hooks));
});
