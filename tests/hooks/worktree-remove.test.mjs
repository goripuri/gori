// WorktreeRemove のフック（tools/hooks/worktree-remove）が、Claude Code の手放した worktree を、片付けの基準を満たすときだけ消すこと。
// tools/repo/prune-worktrees --released が、commit も変更も無い worktree を片付けてよいとすること。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { repoRoot, testGori } from '../helpers.mjs';

const HOOK = join(repoRoot, 'tools', 'hooks', 'worktree-remove');
const CREATE = join(repoRoot, 'tools', 'hooks', 'worktree-create');
const PRUNE = join(repoRoot, 'tools', 'repo', 'prune-worktrees');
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
const NAME = 'konnichiha-d33564';
// main に commit が一つあるリポジトリと、作るフックが作った worktree。
function made() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gori-wt-remove-')));
  spawnSync('git', ['init', '-q', '-b', 'main', dir], { env: cleanEnv() });
  git(dir, 'config', 'user.name', 'tester');
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  const c = spawnSync(process.execPath, [CREATE], { input: JSON.stringify({ cwd: dir, name: NAME }), encoding: 'utf8', env: cleanEnv() });
  assert.equal(c.status, 0, c.stderr);
  return { dir, wt: c.stdout.trim() };
}
// Claude Code が渡す形の入力でフックを呼ぶ。フックは、片付ける worktree の中を cwd にして呼ばれることもある。
const hook = (w, { cwd = w.dir, input = JSON.stringify({ session_id: 's', transcript_path: '', cwd: w.dir, hook_event_name: 'WorktreeRemove', worktree_path: w.wt }) } = {}) => {
  const r = spawnSync(process.execPath, [HOOK], { cwd, input, encoding: 'utf8', env: cleanEnv() });
  return { status: r.status, out: r.stdout, err: r.stderr };
};
const branches = (dir) => git(dir, 'branch', '--format=%(refname:short)').split('\n');
const commit = (wt, file = 'work.txt') => {
  writeFileSync(join(wt, file), 'work\n');
  git(wt, 'add', file);
  git(wt, 'commit', '-q', '-m', 'work');
};

test('commit も未 commit の変更も無い worktree は、worktree とブランチを消す。標準出力には何も出さない', () => {
  const w = made();
  const r = hook(w);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.out, '');
  assert.match(r.err, new RegExp(`^REMOVED ${w.wt} ${NAME}$`, 'm'));
  assert.ok(!existsSync(w.wt));
  assert.deepEqual(branches(w.dir), ['main']);
});

test('main に入っている commit だけの worktree は消す。片付ける worktree の中を cwd にして呼ばれても消す', () => {
  const w = made();
  commit(w.wt);
  git(w.dir, 'merge', '-q', '--ff-only', NAME);
  const r = hook(w, { cwd: w.wt });
  assert.equal(r.status, 0, r.err);
  assert.ok(!existsSync(w.wt));
  assert.deepEqual(branches(w.dir), ['main']);
});

test('main に入っていない commit がある worktree は、消さずに残し、理由を標準エラーに出して 0 で終わる', () => {
  const w = made();
  commit(w.wt);
  const r = hook(w);
  assert.equal(r.status, 0, r.err);
  assert.equal(r.out, '');
  assert.match(r.err, new RegExp(`^KEEP ${w.wt} ${NAME} `, 'm'));
  assert.ok(existsSync(join(w.wt, 'work.txt')));
  assert.ok(branches(w.dir).includes(NAME));
});

test('未 commit の変更がある worktree と、作り直せない無視されたファイルがある worktree は残す', () => {
  const a = made();
  writeFileSync(join(a.wt, 'note.txt'), 'まだ commit していない\n');
  const ra = hook(a);
  assert.equal(ra.status, 0, ra.err);
  assert.match(ra.err, /^KEEP .* 未 commit の変更がある$/m);
  assert.ok(existsSync(join(a.wt, 'note.txt')));
  const b = made();
  writeFileSync(join(b.dir, '.git', 'info', 'exclude'), `${readFileSync(join(b.dir, '.git', 'info', 'exclude'), 'utf8')}secret.env\n`);
  writeFileSync(join(b.wt, 'secret.env'), 'x\n');
  const rb = hook(b);
  assert.equal(rb.status, 0, rb.err);
  assert.match(rb.err, /^KEEP .* 要判断: 無視されたファイルが残る: secret.env$/m);
  assert.ok(existsSync(join(b.wt, 'secret.env')));
});

test('worktree が既に無ければ、何もせず 0 で終わる。入力の誤りと、worktree でない場所は 0 以外で終わる', () => {
  const w = made();
  git(w.dir, 'worktree', 'remove', w.wt);
  const gone = hook(w);
  assert.equal(gone.status, 0, gone.err);
  assert.ok(branches(w.dir).includes(NAME), '既に無い worktree のブランチを消した');
  const plain = realpathSync(mkdtempSync(join(tmpdir(), 'gori-wt-remove-plain-')));
  for (const [what, input] of [
    ['JSON でない', 'not json'],
    ['worktree_path が無い', JSON.stringify({ cwd: w.dir })],
    ['worktree でない場所', JSON.stringify({ cwd: w.dir, worktree_path: plain })],
    ['本体のチェックアウト', JSON.stringify({ cwd: w.dir, worktree_path: w.dir })],
  ]) {
    const r = hook(w, { input });
    assert.notEqual(r.status, 0, what);
    assert.notEqual(r.err.trim(), '', what);
  }
  assert.ok(existsSync(join(w.dir, '.git')));
});

test('prune-worktrees は、--released を付けたときだけ、commit も変更も無い worktree を片付けてよいとする。--released は --path と一緒にだけ使える', () => {
  const w = made();
  const run = (...args) => {
    const r = spawnSync(PRUNE, args, { cwd: w.dir, encoding: 'utf8', env: cleanEnv() });
    return { status: r.status, out: r.stdout, err: r.stderr };
  };
  assert.equal(run().out, `KEEP ${w.wt} ${NAME} ブランチに commit が無い（作ったばかりの可能性がある）\n`);
  assert.equal(run('--path', w.wt).out, `KEEP ${w.wt} ${NAME} ブランチに commit が無い（作ったばかりの可能性がある）\n`);
  assert.equal(run('--path', w.wt, '--released').out, `REMOVABLE ${w.wt} ${NAME} 使い手が手放し、commit も未 commit の変更も無い\n`);
  assert.ok(existsSync(w.wt));
  const alone = run('--released');
  assert.equal(alone.status, 2, alone.out);
  assert.match(alone.err, /使い方/);
});

test('プラグインの hooks.json は WorktreeRemove を持たない。フックは設定ファイルの一か所だけに置く', () => {
  const hooks = JSON.parse(readFileSync(join(repoRoot, 'tools', 'hooks', 'hooks.json'), 'utf8')).hooks;
  assert.ok(!('WorktreeRemove' in hooks));
});
