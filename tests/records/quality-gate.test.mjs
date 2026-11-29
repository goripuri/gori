// 品質のレビューを完了の条件にする（docs/design.md の「品質のレビュー」）。verdict check が品質と受け入れの両方を見ること、
// review が品質の合格を求めること、品質の再レビューの依頼文に前回の合格と人間の答えが入ることを、偽のレビュアーで見る。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { recordsDir } from '../helpers.mjs';
import { ID, LOG, VERDICT, cleanEnv, fakeClaude, passQuality, qualityReview, review, reviewRaw, attest, textApproval, workRepo } from './review-helpers.mjs';

const DOCS = { 'README.md': '# x\n', 'config.toml': 'a = 1\n' };
const check = (dir, args = []) => {
  const r = spawnSync(process.execPath, [VERDICT, 'check', '--task', ID, ...args], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
// 受け入れの合格だけを、レビュー結果の置き場所に直接置く。入れ替えの前に受け入れに合格していた作業と同じ状態を作る。
const acceptPass = (r) => {
  const d = join(recordsDir(r.dir), 'verdicts', r.head());
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, '20261112T000000000Z-session-judge-1.json'), JSON.stringify({ task: ID, sha: r.head(), judge: 'session:judge-1', result: 'pass', evidence: ['確かめた'], findings: [], time: '2026-11-12T00:00:00Z', model: null }));
};
const quality = (dir, mode, init, args = []) => qualityReview(dir, args, { GORI_CLAUDE_BIN: fakeClaude(mode, { init, kind: 'quality' }).bin });
const ran = (fake) => existsSync(join(dirname(fake.bin), 'note.json'));

test('コードを変えた commit で、受け入れが合格で品質の結果が無ければ、verdict check は 3 で品質のレビューの依頼の仕方を出し、品質も合格すれば 0 を返す', () => {
  const r = workRepo();
  acceptPass(r);
  const before = check(r.dir);
  assert.equal(before.status, 3, before.out);
  assert.match(before.out, /品質のレビュー結果が無い.*quality-review --task /);
  assert.equal(quality(r.dir, 'pass', 'q-1').status, 0);
  const after = check(r.dir);
  assert.equal(after.status, 0, after.out);
  assert.match(after.out, /品質のレビューで合格/);
});

test('品質が不合格で受け入れが合格なら、verdict check は 1 を返す', () => {
  const r = workRepo();
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass').bin }).status, 0);
  assert.equal(check(r.dir).status, 0);
  assert.equal(quality(r.dir, 'fail', 'q-2').status, 1);
  const res = check(r.dir);
  assert.equal(res.status, 1, res.out);
  assert.match(res.out, /品質のレビューで不合格/);
});

test('文書と設定だけを変えた commit は、品質の結果が無くても、受け入れの合格だけで verdict check が 0 を返す', () => {
  const r = workRepo({ files: DOCS });
  const fake = fakeClaude('pass');
  attest(r.dir);
  const res = reviewRaw(r.dir, [], { GORI_CLAUDE_BIN: fake.bin });
  assert.equal(res.status, 0, res.out);
  assert.ok(ran(fake), '文書だけの差分で、受け入れのレビュアーが起動されなかった');
  assert.equal(check(r.dir, ['--kind', 'quality']).status, 3);
  assert.equal(check(r.dir).status, 0);
});

test('--base main でレビューした文書だけの作業は、main の側にコードの変更があっても、受け入れの合格だけで 0 を返す', () => {
  const r = workRepo({ files: DOCS });
  const main = r.g('branch', '--show-current').stdout.trim();
  r.g('checkout', '-q', '-b', ID);
  r.g('checkout', '-q', main);
  r.g('reset', '-q', '--hard', 'HEAD~1');
  mkdirSync(join(r.dir, 'tests'));
  writeFileSync(join(r.dir, 'other.sh'), 'echo other\n');
  writeFileSync(join(r.dir, 'tests', 'other.sh'), 'bash other.sh\n');
  r.g('add', '-A');
  r.g('commit', '-q', '-m', 'main のコード');
  r.g('checkout', '-q', ID);
  // 作業の変更を足した merge commit にして、合格の引き継ぎに当たらないようにする。
  assert.equal(r.g('merge', '-q', '--no-edit', main).status, 0);
  writeFileSync(join(r.dir, 'README.md'), '# y\n');
  r.g('commit', '-qam', '文書を直す');
  const res = review(r.dir, ['--base', main], { GORI_CLAUDE_BIN: fakeClaude('pass').bin });
  assert.equal(res.status, 0, res.out);
  assert.equal(check(r.dir, ['--kind', 'quality']).status, 3, '品質のレビュー結果ができている');
  assert.equal(check(r.dir).status, 0, check(r.dir).out);
});

test('review は、コードかテストを変えた commit に品質の合格が無ければ、レビュアーを起動せず 2 で止まり、品質の合格があれば起動する', () => {
  const r = workRepo();
  attest(r.dir);
  const none = fakeClaude('pass');
  const stopped = reviewRaw(r.dir, [], { GORI_CLAUDE_BIN: none.bin });
  assert.equal(stopped.status, 2, stopped.out);
  assert.match(stopped.out, /品質のレビューの合格が無い.*レビュアーを起動しない[\s\S]*quality-review --task /);
  assert.ok(!ran(none), 'レビュアーが起動された');
  // 品質の不合格でも止まる。
  assert.equal(quality(r.dir, 'fail', 'q-3').status, 1);
  assert.equal(reviewRaw(r.dir, [], { GORI_CLAUDE_BIN: none.bin }).status, 2);
  assert.ok(!ran(none), '品質が不合格なのに、レビュアーが起動された');
  assert.equal(quality(r.dir, 'pass', 'q-4').status, 0);
  const res = reviewRaw(r.dir, [], { GORI_CLAUDE_BIN: none.bin });
  assert.equal(res.status, 0, res.out);
  assert.ok(ran(none));
});

test('品質の合格が無いコードの変更では、log add --type done が品質のレビューを理由に断り、品質に合格するとその理由では断らない', () => {
  const r = workRepo();
  acceptPass(r);
  const done = () => spawnSync(process.execPath, [LOG, 'add', '--task', ID, '--type', 'done', '--what', 'w', '--result', 'r'], { cwd: r.dir, encoding: 'utf8', env: cleanEnv({ CLAUDE_CODE_SESSION_ID: 'worker-1' }) });
  const refused = done();
  assert.notEqual(refused.status, 0, refused.stdout);
  assert.match(refused.stderr, /品質のレビュー結果が無い/);
  passQuality(r.dir);
  // この作業は手順を終えていないので done は別の理由で断られる。品質のレビューを理由にしないことだけを見る。
  assert.doesNotMatch(done().stderr, /レビュー結果が無い|done-unjudged/);
});

test('受け入れだけが合格した commit に main を取り込んだ merge は、品質を引き継げないので 0 を返さず、両方が合格していれば 0 を返す', () => {
  const merged = (both) => {
    const r = workRepo();
    const main = r.g('branch', '--show-current').stdout.trim();
    r.g('checkout', '-q', '-b', ID);
    acceptPass(r);
    if (both) passQuality(r.dir);
    r.g('checkout', '-q', main);
    r.g('reset', '-q', '--hard', 'HEAD~1');
    writeFileSync(join(r.dir, 'other.txt'), 'other\n');
    r.g('add', '-A');
    r.g('commit', '-q', '-m', 'main');
    r.g('checkout', '-q', ID);
    assert.equal(r.g('merge', '-q', '--no-edit', main).status, 0);
    return check(r.dir);
  };
  const only = merged(false);
  assert.equal(only.status, 3, only.out);
  assert.match(only.out, /品質のレビュー結果が無い/);
  const both = merged(true);
  assert.equal(both.status, 0, both.out);
  assert.match(both.out, /前の合格を引き継ぐ/);
});

test('前回の品質の結果が合格なら、次の依頼文に、その合格の commit と、不合格にできるのはそれより後の差分の違反だけであることが入る', () => {
  const r = workRepo();
  assert.equal(quality(r.dir, 'pass', 'q-5').status, 0);
  const passed = r.head();
  writeFileSync(join(r.dir, 'greet.sh'), 'echo hello\n');
  r.g('commit', '-qam', '直す');
  const next = qualityReview(r.dir, ['--dry-run']).out;
  assert.ok(next.includes('## 前回の品質のレビュー結果（合格）'), next);
  assert.ok(next.includes(`commit ${passed}`), next);
  assert.ok(next.includes('不合格の理由にするのは、前回のレビューより後の差分が持ち込んだ違反だけである。'), next);
  assert.ok(next.includes(`git diff ${passed}..${r.head()}`), next);
});

test('前回の品質の不合格より後に人間が新しく答えた quality-answer の行は、発言と直前の担当の説明が依頼文に入り、不合格より前の発言を引いた行と、承認の行は入らない', () => {
  const projects = mkdtempSync(join(tmpdir(), 'gori-gate-projects-'));
  mkdirSync(join(projects, '-demo'));
  const worker = (text) => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } });
  const said = (uuid, timestamp, content) => ({ type: 'user', uuid, timestamp, message: { role: 'user', content } });
  writeFileSync(join(projects, '-demo', 's-1.jsonl'), [
    worker('古い説明'),
    said('u-old', '2020-01-01T00:00:00.000Z', '直さなくてよい'),
    worker('指摘の一つ目は誤りだと考える'),
    said('u-new', '2099-01-01T00:00:00.000Z', '直さなくてよい'),
  ].map((o) => JSON.stringify(o)).join('\n') + '\n');
  const env = { GORI_PROJECTS_DIR: projects };
  const r = workRepo();
  assert.equal(quality(r.dir, 'fail', 'q-6').status, 1);
  const ANSWER = '人間が直さなくてよいとした指摘は、直っていなくても不合格の理由にしない。';
  const none = qualityReview(r.dir, ['--dry-run'], env).out;
  assert.ok(!none.includes(ANSWER), `答えの行が無いのに、人間の答えの節がある\n${none}`);
  textApproval(r.dir, '不合格の後の承認の行', 's-1', 'u-new', '直さなくてよい');
  const approved = qualityReview(r.dir, ['--dry-run'], env).out;
  assert.ok(!approved.includes(ANSWER) && !approved.includes('不合格の後の承認の行'), approved);
  textApproval(r.dir, '古い発言を引いた行', 's-1', 'u-old', '直さなくてよい', 'quality-answer');
  const old = qualityReview(r.dir, ['--dry-run'], env).out;
  assert.ok(!old.includes(ANSWER) && !old.includes('古い説明'), old);
  textApproval(r.dir, '指摘の一つ目は直さない', 's-1', 'u-new', '直さなくてよい', 'quality-answer');
  const fresh = qualityReview(r.dir, ['--dry-run'], env).out;
  assert.ok(fresh.includes(ANSWER), fresh);
  assert.ok(fresh.includes('指摘の一つ目は直さない') && fresh.includes('発言 u-new 「直さなくてよい」'), fresh);
  assert.ok(fresh.includes('指摘の一つ目は誤りだと考える'), fresh);
  assert.ok(!fresh.includes('古い発言を引いた行') && !fresh.includes('不合格の後の承認の行'), fresh);
  // 品質に合格した後は、前の不合格への答えを渡さない。
  assert.equal(quality(r.dir, 'pass', 'q-7').status, 0);
  assert.ok(!qualityReview(r.dir, ['--dry-run'], env).out.includes(ANSWER));
});

test('文書だけの作業の合格を引き継いだ merge は、取り込んだ main の側にコードがあっても、品質の合格を求めない', () => {
  const r = workRepo({ files: DOCS });
  const main = r.g('branch', '--show-current').stdout.trim();
  r.g('checkout', '-q', '-b', ID);
  acceptPass(r);
  r.g('checkout', '-q', main);
  r.g('reset', '-q', '--hard', 'HEAD~1');
  mkdirSync(join(r.dir, 'tests'));
  writeFileSync(join(r.dir, 'other.sh'), 'echo other\n');
  writeFileSync(join(r.dir, 'tests', 'other.sh'), 'bash other.sh\n');
  r.g('add', '-A');
  r.g('commit', '-q', '-m', 'main のコード');
  r.g('checkout', '-q', ID);
  assert.equal(r.g('merge', '-q', '--no-edit', main).status, 0);
  const res = check(r.dir);
  assert.equal(res.status, 0, res.out);
  assert.match(res.out, /前の合格を引き継ぐ/);
});

test('quality-answer の行は、受け入れのレビューの依頼文の「人間の承認」の節に入らない', () => {
  const r = workRepo();
  passQuality(r.dir);
  textApproval(r.dir, '品質の指摘は直さない', 's-1', 'u-1', '直さなくてよい', 'quality-answer');
  attest(r.dir);
  const res = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(res.status, 0, res.out);
  assert.ok(res.out.includes('受け入れ条件の承認'), res.out);
  assert.ok(!res.out.includes('品質の指摘は直さない') && !res.out.includes('直さなくてよい'), res.out);
});
