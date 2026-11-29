// tools/repo/land が、レビューに合格して done になった作業を本体の main に fast-forward で取り込み、その作業の worktree とブランチを片付けること。
// tools/repo/prune-worktrees --path が、名指しした worktree だけを同じ基準で判定すること。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { recordsDir, repoRoot, testGori } from '../helpers.mjs';
import { recordCost } from '../../tools/lib/test-cost.mjs';

const LAND = join(repoRoot, 'tools', 'repo', 'land');
const PRUNE = join(repoRoot, 'tools', 'repo', 'prune-worktrees');
const LOG = join(repoRoot, 'tools', 'records', 'log');
const ID = '20261103-100000-demo';
const APP = 'konnichiha-d33564';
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
const exec = (bin, cwd, args) => {
  const r = spawnSync(bin, args, { cwd, encoding: 'utf8', env: cleanEnv({ CLAUDE_CODE_SESSION_ID: 'worker-1' }) });
  return { status: r.status, out: r.stdout, err: r.stderr };
};
const land = (cwd, args = ['--task', ID]) => exec(LAND, cwd, args);
const log = (cwd, ...args) => {
  const r = exec(LOG, cwd, args);
  assert.equal(r.status, 0, `log ${args.join(' ')}: ${r.out}${r.err}`);
};
const head = (d, ref = 'HEAD') => git(d, 'rev-parse', ref);
const passed = (dir, sha) => {
  const d = join(recordsDir(dir), 'verdicts', sha);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, '20261105T000000000Z-pass.json'), `${JSON.stringify({ task: ID, sha, judge: 'human:t', result: 'pass', evidence: ['e'], findings: [], time: '2026-11-05T09:00:00+09:00' })}\n`);
};
const branches = (dir) => git(dir, 'branch', '--format=%(refname:short)').split('\n');

// 本体のチェックアウト（main）と、作業のブランチの worktree に commit を一つ持つ作業を用意する。
// branch が作業 ID なら .worktree/<リポジトリ名>/<作業ID> に、違えば Claude Code が作る場所（.claude/worktrees/<名前>）に置き、log start をその中で行って引き取らせる。
// review が真なら先端に合格のレビュー結果を置き、done が真なら done の行を書く。
function work({ branch = ID, review = true, done = true } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gori-land-')));
  spawnSync('git', ['init', '-q', '-b', 'main', dir], { env: cleanEnv() });
  git(dir, 'config', 'user.name', 'tester');
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
  const wt = branch === ID ? join(dir, '.worktree', basename(dir), ID) : join(dir, '.claude', 'worktrees', branch);
  git(dir, 'worktree', 'add', '-q', '-b', branch, wt);
  log(branch === ID ? dir : wt, 'start', '--task', ID, '--what', '目的');
  writeFileSync(join(wt, 'work.txt'), 'work\n');
  git(wt, 'add', 'work.txt');
  git(wt, 'commit', '-q', '-m', 'work');
  const sha = head(wt);
  if (review) passed(dir, sha);
  if (done) log(dir, 'add', '--task', ID, '--type', 'done', '--what', '終わり');
  return { dir, wt, sha, base: head(dir, 'main') };
}

test('合格して done になった作業を、main に fast-forward で取り込み、worktree とブランチを片付ける。実行し直しても何も変えない', () => {
  const w = work();
  const r = land(w.dir);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, new RegExp(`^MERGED=${w.sha}$`, 'm'));
  assert.equal(head(w.dir, 'main'), w.sha);
  assert.equal(head(w.dir), w.sha);
  assert.ok(existsSync(join(w.dir, 'work.txt')));
  assert.match(r.out, new RegExp(`^REMOVED ${w.wt} ${ID}$`, 'm'));
  assert.ok(!existsSync(w.wt));
  assert.deepEqual(branches(w.dir), ['main']);
  const again = land(w.dir);
  assert.equal(again.status, 0, again.err);
  assert.equal(again.out, 'ALREADY_REMOVED\n');
  assert.equal(head(w.dir, 'main'), w.sha);
});

test('ブランチ名が作業 ID と違う作業（引き取った worktree）も、記録からブランチを引いて取り込み、片付ける', () => {
  const w = work({ branch: APP });
  assert.match(readFileSync(join(recordsDir(w.dir), 'audit', `${ID}.tsv`), 'utf8'), new RegExp(`branch=${APP}`));
  const r = land(w.dir);
  assert.equal(r.status, 0, r.err);
  assert.equal(head(w.dir, 'main'), w.sha);
  assert.match(r.out, new RegExp(`^REMOVED ${w.wt} ${APP}$`, 'm'));
  assert.ok(!existsSync(w.wt));
  assert.deepEqual(branches(w.dir), ['main']);
});

test('レビューに合格していない先端、done の無い記録、fast-forward で入らない main では、main を変えずに 1 で終わり、理由を示す', () => {
  // 合格の後に commit を足した。先端は合格していない。
  const a = work();
  git(a.wt, 'commit', '-q', '--allow-empty', '-m', 'unreviewed');
  const ra = land(a.dir);
  assert.equal(ra.status, 1, ra.out);
  assert.match(ra.err, /レビューに合格していない/);
  assert.equal(head(a.dir, 'main'), a.base);
  // done が無い。
  const b = work({ done: false });
  const rb = land(b.dir);
  assert.equal(rb.status, 1, rb.out);
  assert.match(rb.err, /記録に done が無い/);
  assert.equal(head(b.dir, 'main'), b.base);
  // done の後に main が進んだ。
  const c = work();
  git(c.dir, 'commit', '-q', '--allow-empty', '-m', 'main-moved');
  const moved = head(c.dir, 'main');
  const rc = land(c.dir);
  assert.equal(rc.status, 1, rc.out);
  assert.match(rc.err, /fast-forward で入らない/);
  assert.equal(head(c.dir, 'main'), moved);
  for (const w of [a, b, c]) assert.ok(existsSync(w.wt), '取り込まなかったのに worktree を片付けた');
});

test('作業の worktree の中から呼んでも main を進める。中にいる worktree は基準により残し、理由を示して 0 で終わる。外から実行し直すと片付ける', () => {
  const w = work();
  const r = land(w.wt);
  assert.equal(r.status, 0, r.err);
  assert.equal(head(w.dir, 'main'), w.sha);
  assert.match(r.out, new RegExp(`^KEEP ${w.wt} ${ID} このシェルが中にいる$`, 'm'));
  assert.match(r.err, /は残した。.*取り込みは済んでいる/);
  assert.ok(existsSync(w.wt));
  const again = land(w.dir);
  assert.equal(again.status, 0, again.err);
  assert.match(again.out, new RegExp(`^ALREADY_MERGED=${w.sha}$`, 'm'));
  assert.match(again.out, /^REMOVED /m);
  assert.ok(!existsSync(w.wt));
  assert.deepEqual(branches(w.dir), ['main']);
});

test('片付けの基準を満たさない worktree（未 commit の変更がある）は、取り込みだけを済ませて残す', () => {
  const w = work();
  writeFileSync(join(w.wt, 'note.txt'), 'まだ commit していない\n');
  const r = land(w.dir);
  assert.equal(r.status, 0, r.err);
  assert.equal(head(w.dir, 'main'), w.sha);
  assert.match(r.out, /^KEEP .* 未 commit の変更がある$/m);
  assert.ok(existsSync(join(w.wt, 'note.txt')));
  assert.ok(branches(w.dir).includes(ID));
});

test('worktree が既に無く、取り込み済みのブランチだけが残っていれば、ブランチを消す', () => {
  const w = work();
  git(w.dir, 'merge', '-q', '--ff-only', ID);
  git(w.dir, 'worktree', 'remove', w.wt);
  const r = land(w.dir);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, new RegExp(`^ALREADY_MERGED=${w.sha}\\nREMOVED - ${ID}$`, 'm'));
  assert.deepEqual(branches(w.dir), ['main']);
});

test('使い方の誤りと、記録の無い作業 ID は、何も変えずに 2 で終わる', () => {
  const w = work();
  for (const args of [[], ['--task', 'bad'], ['--task', ID, 'extra'], ['--bogus', 'x'], ['--task', '20261103-100000-none']]) {
    const r = land(w.dir, args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.out}${r.err}`);
  }
  assert.equal(head(w.dir, 'main'), w.base);
  assert.ok(existsSync(w.wt));
});

test('prune-worktrees --path は、名指しした worktree だけを判定して片付ける。.worktree の外の worktree も名指しできる', () => {
  const w = work({ branch: APP });
  // .worktree の下に、取り込み済みの別の worktree を置く。--path を付ければ触れない。
  const other = join(w.dir, '.worktree', basename(w.dir), 'other');
  git(w.dir, 'worktree', 'add', '-q', '-b', 'other', other);
  git(other, 'commit', '-q', '--allow-empty', '-m', 'other');
  git(w.dir, 'merge', '-q', '--ff-only', 'other');
  git(w.wt, 'rebase', '-q', 'main');
  git(w.dir, 'merge', '-q', '--ff-only', APP);
  // 名指し無しでは、.worktree の外の worktree は見ない。
  const all = exec(PRUNE, w.dir, []);
  assert.equal(all.out, `REMOVABLE ${other} other main に含まれる\n`);
  const dry = exec(PRUNE, w.dir, ['--path', w.wt]);
  assert.equal(dry.status, 0, dry.err);
  assert.equal(dry.out, `REMOVABLE ${w.wt} ${APP} main に含まれる\n`);
  assert.ok(existsSync(w.wt));
  const applied = exec(PRUNE, w.dir, ['--path', w.wt, '--apply']);
  assert.equal(applied.status, 0, applied.err);
  assert.match(applied.out, new RegExp(`^REMOVED ${w.wt} ${APP}$`, 'm'));
  assert.ok(!existsSync(w.wt));
  assert.ok(existsSync(other), '名指ししていない worktree を片付けた');
  // 本体のチェックアウトと、worktree でない場所は名指しできない。
  for (const bad of [w.dir, join(w.dir, 'nowhere')]) {
    const r = exec(PRUNE, w.dir, ['--path', bad]);
    assert.equal(r.status, 2, r.out);
    assert.match(r.err, /worktree（本体のチェックアウトを除く）でない/);
  }
});

test('コードを変えた先端は、受け入れの合格だけでは取り込まず、同じ commit に品質の合格もあれば取り込む', () => {
  const a = work();
  writeFileSync(join(a.wt, 'tool.sh'), 'echo x\n');
  git(a.wt, 'add', 'tool.sh');
  git(a.wt, 'commit', '-q', '-m', 'code');
  const sha = head(a.wt);
  passed(a.dir, sha);
  const refused = land(a.dir);
  assert.equal(refused.status, 1, refused.out);
  assert.match(refused.err, /品質のレビュー結果が無い/);
  assert.equal(head(a.dir, 'main'), a.base);
  writeFileSync(join(recordsDir(a.dir), 'verdicts', sha, '20261105T000100000Z-quality.json'), `${JSON.stringify({ task: ID, sha, judge: 'session:q-1', kind: 'quality', result: 'pass', evidence: ['e'], findings: [], time: '2026-11-05T09:01:00+09:00' })}\n`);
  const ok = land(a.dir);
  assert.equal(ok.status, 0, `${ok.out}${ok.err}`);
  assert.equal(head(a.dir, 'main'), sha);
});

test('取り込んだ変更がテストか道具に触れていれば、テストの CPU 秒の前後を一行で出す。触れていなければ出さない', () => {
  // 作業の commit は work.txt だけを変える。テストの費用を測っているリポジトリでも、一行は出ない。
  const plain = work();
  recordCost(recordsDir(plain.dir), git(plain.dir, 'rev-parse', `${plain.base}^{tree}`), 'tests/a.test.mjs\t1.00\n');
  const quiet = land(plain.dir);
  assert.equal(quiet.status, 0, quiet.err);
  assert.doesNotMatch(quiet.out, /テストの CPU 秒/);

  // 作業の commit に tests/ のファイルを足し、前後の木に値を残す。
  // テストのファイルを変えた先端は、品質の合格も要る。
  const w = work();
  mkdirSync(join(w.wt, 'tests'));
  writeFileSync(join(w.wt, 'tests', 'a.test.mjs'), 'x\n');
  git(w.wt, 'add', '-A');
  git(w.wt, 'commit', '-q', '-m', 'test');
  const sha = head(w.wt);
  recordCost(recordsDir(w.dir), git(w.dir, 'rev-parse', `${w.base}^{tree}`), 'tests/a.test.mjs\t1.00\n');
  recordCost(recordsDir(w.dir), git(w.dir, 'rev-parse', `${sha}^{tree}`), 'tests/a.test.mjs\t1.50\n');
  passed(w.dir, sha);
  writeFileSync(join(recordsDir(w.dir), 'verdicts', sha, '20261105T000100000Z-quality.json'), `${JSON.stringify({ task: ID, sha, judge: 'session:q-1', kind: 'quality', result: 'pass', evidence: ['e'], findings: [], time: '2026-11-05T09:01:00+09:00' })}\n`);
  const r = land(w.dir);
  assert.equal(r.status, 0, r.err);
  assert.match(r.out, new RegExp(`^MERGED=${sha}\nテストの CPU 秒: 前 1\\.00（${w.base.slice(0, 7)}）→ 後 1\\.50、差 \\+0\\.50、上限 未設定。増えた上位: tests/a\\.test\\.mjs \\+0\\.50$`, 'm'));
});
