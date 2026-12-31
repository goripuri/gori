// 作業のブランチの名前が作業 ID と違う作業（判断の記録の start 行に branch= がある）でも、記録、レビュー、verdict check、done が作業の worktree を指すこと。
// 前半は引く側だけを確かめるので、start 行の result を書き換えて作る。後半は、branch= を書く log start の引き取りを確かめる。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { recordsDir, repoRoot } from '../helpers.mjs';
import { startBase, startBranch, startField } from '../../tools/lib/audit.mjs';
import { ID, LOG, VERDICT, approve, cleanEnv, fakeClaude, review, verdictsIn } from './review-helpers.mjs';

const BRANCH = 'pwd-command-4decf6';
const file = (dir) => join(recordsDir(dir), 'audit', `${ID}.tsv`);
const run = (bin, cwd, args, env = {}) => {
  const r = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', env: cleanEnv(env) });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout };
};
const worker = { CLAUDE_CODE_SESSION_ID: 'worker-1' };
const headOf = (d) => spawnSync('git', ['-C', d, 'rev-parse', 'HEAD'], { encoding: 'utf8', env: cleanEnv() }).stdout.trim();

// 本体のチェックアウト（main）で作業を始め、名前 branch のブランチの worktree に、コードとテストを変える commit を一つ置く。
// mapped が真なら、start 行の result に branch=<branch> を足す。
function workIn(branch, { mapped = true } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gori-task-branch-')));
  const g = (d, ...a) => {
    const r = spawnSync('git', ['-C', d, ...a], { encoding: 'utf8', env: cleanEnv() });
    assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  spawnSync('git', ['init', '-q', '-b', 'main', dir], { env: cleanEnv() });
  g(dir, 'config', 'user.name', 'tester');
  g(dir, 'config', 'user.email', 't@t');
  g(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  assert.equal(run(LOG, dir, ['start', '--task', ID, '--what', '目的'], worker).status, 0);
  assert.equal(run(LOG, dir, ['add', '--task', ID, '--type', 'accept', '--what', '条件'], worker).status, 0);
  approve(dir);
  if (mapped) {
    const lines = readFileSync(file(dir), 'utf8').split('\n');
    lines[1] = `${lines[1]} branch=${branch}`;
    writeFileSync(file(dir), lines.join('\n'));
  }
  const wt = join(realpathSync(mkdtempSync(join(tmpdir(), 'gori-task-branch-wt-'))), 'wt');
  g(dir, 'worktree', 'add', '-q', '-b', branch, wt);
  writeFileSync(join(wt, 'greet.sh'), 'echo hi\n');
  mkdirSync(join(wt, 'tests'));
  writeFileSync(join(wt, 'tests', 'greet.sh'), 'bash greet.sh\n');
  g(wt, 'add', '-A');
  g(wt, 'commit', '-q', '-m', 'greet');
  return { dir, wt };
}
const lastEvidence = (dir) => readFileSync(file(dir), 'utf8').trimEnd().split('\n').at(-1).split('\t')[6];

test('start 行の result から、base= と branch= を名前で引く。branch= が無ければ作業 ID を返す', () => {
  const sha = 'a'.repeat(40);
  assert.equal(startBase({ result: `base=${sha} branch=x/y` }), sha);
  assert.equal(startBranch({ result: `base=${sha} branch=x/y` }, ID), 'x/y');
  assert.equal(startBranch({ result: `base=${sha}` }, ID), ID);
  assert.equal(startBase({ result: 'branch=x' }), null);
  assert.equal(startBranch({ result: 'branch=x' }, ID), 'x');
  assert.equal(startBranch({ result: '-' }, ID), ID);
  assert.equal(startBranch(undefined, ID), ID);
  assert.equal(startField({ result: 'base=abc' }, 'base'), 'abc');
  assert.equal(startBase({ result: 'base=abc' }), null);
});

test('branch= を持つ start 行は、記録の形式の検査を通る', () => {
  const { dir } = workIn(BRANCH);
  const r = run(LOG, dir, ['check', file(dir)]);
  assert.equal(r.status, 0, r.out);
});

test('cwd が本体のチェックアウトでも、追記と pause は branch= のブランチの worktree を指す', () => {
  const { dir, wt } = workIn(BRANCH);
  assert.notEqual(headOf(wt), headOf(dir));
  assert.equal(run(LOG, dir, ['add', '--task', ID, '--type', 'decision', '--what', '決めた'], worker).status, 0);
  const p = run(LOG, dir, ['add', '--task', ID, '--type', 'pause', '--what', '中断'], worker);
  assert.equal(p.status, 0, p.out);
  assert.match(lastEvidence(dir), new RegExp(`sha=${headOf(wt)} branch=${BRANCH} `));
  const s = JSON.parse(run(LOG, dir, ['state', '--task', ID, '--json'], worker).stdout);
  assert.deepEqual(s.head, { sha: headOf(wt), branch: BRANCH });
});

test('branch= が無い記録は、名前の違うブランチの worktree を作業の場所にしない', () => {
  const { dir, wt } = workIn(BRANCH, { mapped: false });
  assert.equal(run(LOG, dir, ['add', '--task', ID, '--type', 'pause', '--what', '中断'], worker).status, 0);
  assert.match(lastEvidence(dir), new RegExp(`sha=${headOf(dir)} branch=main `));
  assert.notEqual(headOf(wt), headOf(dir));
});

test('verdict check、レビューの依頼、done は、branch= のブランチの worktree の HEAD で決まる', () => {
  const { dir, wt } = workIn(BRANCH);
  const sha = headOf(wt);
  const before = run(VERDICT, dir, ['check', '--task', ID, '--json'], worker);
  assert.equal(JSON.parse(before.stdout).sha, sha, before.out);
  assert.notEqual(before.status, 0);
  const DONE = ['add', '--task', ID, '--type', 'done', '--what', '終わり', '--evidence', 'e'];
  const early = run(LOG, dir, DONE, worker);
  assert.equal(early.status, 1, early.out);
  assert.match(early.out, new RegExp(`done-unjudged: 作業ツリー \\S+ の HEAD ${sha.slice(0, 12)} `));

  const f = fakeClaude('pass');
  const res = review(dir, [], { GORI_CLAUDE_BIN: f.bin });
  assert.equal(res.status, 0, res.out);
  assert.equal(verdictsIn(dir, sha).length, 1, res.out);
  assert.equal(run(VERDICT, dir, ['check', '--task', ID], worker).status, 0);
  const done = run(LOG, dir, DONE, worker);
  assert.equal(done.status, 0, done.out);
});

// ここから下は、書く側（log start の引き取り）と、引き取った worktree を返す tools/repo/worktree を確かめる。
const WORKTREE = join(repoRoot, 'tools', 'repo', 'worktree');
const git = (d, ...a) => {
  const r = spawnSync('git', ['-C', d, ...a], { encoding: 'utf8', env: cleanEnv() });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
// main に commit が一つあるリポジトリと、Claude Code が用意したものを模した、名前 BRANCH のブランチの worktree。
function appWorktree() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gori-adopt-')));
  spawnSync('git', ['init', '-q', '-b', 'main', dir], { env: cleanEnv() });
  git(dir, 'config', 'user.name', 'tester');
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  const wt = join(dir, '.claude', 'worktrees', BRANCH);
  git(dir, 'worktree', 'add', '-q', '-b', BRANCH, wt);
  return { dir, wt };
}
const startIn = (cwd, task) => run(LOG, cwd, ['start', '--task', task, '--what', '目的'], worker);
const startRow = (dir, task) => readFileSync(join(recordsDir(dir), 'audit', `${task}.tsv`), 'utf8').split('\n')[1].split('\t');
const worktreeOf = (cwd, task) => {
  const r = spawnSync('bash', [WORKTREE, task], { cwd, encoding: 'utf8', env: cleanEnv() });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, dir: /^WORKTREE_DIR=(.+)$/m.exec(r.stdout)?.[1], branch: /^BRANCH=(.+)$/m.exec(r.stdout)?.[1] };
};
const worktrees = (dir) => git(dir, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;
const ID2 = '20261103-110000-next';
const done = (cwd, task) => run(LOG, cwd, ['add', '--task', task, '--type', 'done', '--what', '終わり'], worker);

test('本体のチェックアウトでない worktree の中で log start をすると、その worktree を引き取り、新しい worktree を作らない', () => {
  const { dir, wt } = appWorktree();
  const s = startIn(wt, ID);
  assert.equal(s.status, 0, s.out);
  assert.match(s.out, new RegExp(`引き取った: ${wt}（ブランチ ${BRANCH}）`));
  assert.equal(s.stdout.trimEnd().split('\n').at(-1), `TASK_ID=${ID}`);
  assert.equal(startRow(dir, ID)[7], `base=${headOf(wt)} branch=${BRANCH}`);
  assert.equal(run(LOG, dir, ['check', file(dir)]).status, 0);
  // 引き取った後の tools/repo/worktree は、本体から呼んでも worktree の中から呼んでも、引き取った worktree を返す。
  for (const cwd of [dir, wt]) {
    const w = worktreeOf(cwd, ID);
    assert.equal(w.status, 0, w.out);
    assert.equal(w.dir, wt);
    assert.equal(w.branch, BRANCH);
  }
  assert.equal(worktrees(dir), 2);
  // ブランチ名は変わらず、作業 ID の名前のブランチも作られない。
  assert.equal(git(wt, 'branch', '--show-current'), BRANCH);
  assert.equal(git(dir, 'branch', '--list', ID), '');
  assert.equal(run(LOG, dir, ['branch', '--task', ID]).stdout, `${BRANCH}\n`);
});

test('本体のチェックアウトで log start をしたときは、今までどおり branch= を書かず、tools/repo/worktree が作業 ID の worktree を作る', () => {
  const { dir } = appWorktree();
  const s = startIn(dir, ID);
  assert.equal(s.status, 0, s.out);
  assert.doesNotMatch(s.out, /引き取/);
  assert.equal(startRow(dir, ID)[7], `base=${headOf(dir)}`);
  const w = worktreeOf(dir, ID);
  assert.equal(w.status, 0, w.out);
  assert.equal(w.dir, join(dir, '.worktree', basename(dir), ID));
  assert.equal(w.branch, ID);
});

test('終わっていない別の作業が使っている worktree は引き取らず、tools/repo/worktree が新しい worktree を作る', () => {
  const { dir, wt } = appWorktree();
  assert.equal(startIn(wt, ID).status, 0);
  const s = startIn(wt, ID2);
  assert.equal(s.status, 0, s.out);
  assert.match(s.out, new RegExp(`引き取らない: 終わっていない作業 ${ID} が、ブランチ ${BRANCH} を使っている`));
  assert.equal(startRow(dir, ID2)[7], `base=${headOf(wt)}`);
  const w = worktreeOf(wt, ID2);
  assert.equal(w.status, 0, w.out);
  assert.equal(w.dir, join(dir, '.worktree', basename(dir), ID2));
  assert.equal(w.branch, ID2);
  // 作業 ID の worktree（tools/repo/worktree が作ったもの）の中で始めた別の作業も、同じく引き取らない。
  const third = '20261103-120000-third';
  const t = startIn(w.dir, third);
  assert.match(t.out, new RegExp(`引き取らない: 終わっていない作業 ${ID2} が、ブランチ ${ID2} を使っている`));
  assert.equal(startRow(dir, third)[7], `base=${headOf(w.dir)}`);
});

test('別の作業が終えたブランチは、main に入るまで引き取らず、入った後は引き取る', () => {
  const { dir, wt } = appWorktree();
  assert.equal(startIn(wt, ID).status, 0);
  git(wt, 'commit', '-q', '--allow-empty', '-m', 'work');
  const sha = headOf(wt);
  mkdirSync(join(recordsDir(dir), 'verdicts', sha), { recursive: true });
  writeFileSync(join(recordsDir(dir), 'verdicts', sha, 'v.json'), `${JSON.stringify({ task: ID, sha, judge: 'human:t', result: 'pass', evidence: ['e'], findings: [], time: '2026-11-05T09:00:00+09:00' })}\n`);
  const d = done(wt, ID);
  assert.equal(d.status, 0, d.out);
  const s = startIn(wt, ID2);
  assert.equal(s.status, 0, s.out);
  assert.match(s.out, new RegExp(`引き取らない: 作業 ${ID} が終えたブランチ ${BRANCH} が、まだ main に入っていない`));
  assert.equal(startRow(dir, ID2)[7], `base=${sha}`);
  git(dir, 'merge', '-q', '--ff-only', BRANCH);
  const third = '20261103-120000-third';
  const t = startIn(wt, third);
  assert.match(t.out, /引き取った: /);
  assert.equal(startRow(dir, third)[7], `base=${sha} branch=${BRANCH}`);
});

test('ブランチの上にいない worktree（detached HEAD）は引き取らない', () => {
  const { dir, wt } = appWorktree();
  git(wt, 'checkout', '-q', '--detach');
  const s = startIn(wt, ID);
  assert.equal(s.status, 0, s.out);
  assert.match(s.out, /引き取らない: ブランチの上にいない/);
  assert.equal(startRow(dir, ID)[7], `base=${headOf(wt)}`);
});

test('引き取った worktree が片付けられていれば、tools/repo/worktree は同じブランチで作業 ID の worktree を作り直す。ブランチも無ければ止まる', () => {
  const { dir, wt } = appWorktree();
  assert.equal(startIn(wt, ID).status, 0);
  git(dir, 'worktree', 'remove', '--force', wt);
  const w = worktreeOf(dir, ID);
  assert.equal(w.status, 0, w.out);
  assert.equal(w.dir, join(dir, '.worktree', basename(dir), ID));
  assert.equal(w.branch, BRANCH);
  assert.equal(git(w.dir, 'branch', '--show-current'), BRANCH);
  git(dir, 'worktree', 'remove', '--force', w.dir);
  git(dir, 'branch', '-D', BRANCH);
  const gone = worktreeOf(dir, ID);
  assert.equal(gone.status, 1, gone.out);
  assert.match(gone.out, new RegExp(`ブランチ ${BRANCH}（判断の記録の start 行の branch=）が無い`));
});
