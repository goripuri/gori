import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { testGori } from '../helpers.mjs';
import { cleanEnv, LOG, ID, approve, attest, passQuality, workRepo, reviewRaw, fakeClaude, auditRows, poolItem } from './review-helpers.mjs';

// 自己点検の行（check 行）。担当が点検せずに出す事例の形を、レビュアーを起動する前に止める。
const checkRow = (cwd, criterion, env = {}) => spawnSync(process.execPath, [LOG, 'add', '--task', ID, '--type', 'check', '--criterion', criterion, '--evidence', 'コマンドを実行した'], { cwd, encoding: 'utf8', env: cleanEnv(env) });
const lines = (out) => [...out.matchAll(/^  - (.+)$/gm)].map((m) => m[1]);

for (const dry of [true, false]) {
  test(`点検の行が無い記録は、レビュアーを起動せず worktree も作らず 2 で止まり、欠けた指しと書き方を示す（dry-run ${dry}）`, () => {
    const r = workRepo();
    const f = fakeClaude('pass');
    const res = reviewRaw(r.dir, dry ? ['--dry-run'] : [], { GORI_CLAUDE_BIN: f.bin });
    assert.equal(res.status, 2, res.out);
    assert.deepEqual(lines(res.out), ['承認']);
    assert.match(res.out, /log add --task \S+ --type check --criterion '<指し>' --evidence '<コマンドと出力の要点>'/);
    assert.ok(!existsSync(f.bin.replace(/claude$/, 'note.json')), 'レビュアーが起動した');
    assert.equal(r.g('worktree', 'list').stdout.trim().split('\n').length, 1);
  });
}

test('受け入れ基準ごとの点検の行は要らない。承認を点検すれば、条件が幾つあっても進む', () => {
  const r = workRepo();
  spawnSync(process.execPath, [LOG, 'add', '--task', ID, '--type', 'accept', '--what', '引数が無ければ Hello, world を出す'], { cwd: r.dir, encoding: 'utf8', env: cleanEnv() });
  approve(r.dir);
  passQuality(r.dir);
  assert.equal(checkRow(r.dir, '承認').status, 0);
  const res = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(res.status, 0, res.out);
});

test('pool:<ID> の accept 行も、条件ごとの点検の行は要らない', () => {
  const r = workRepo({ accept: false });
  const gori = testGori();
  const item = poolItem(gori, r.dir, '- 条件一\n- 条件二\n- 条件三');
  const env = { GORI_ROOT: gori };
  assert.equal(spawnSync(process.execPath, [LOG, 'add', '--task', ID, '--type', 'accept', '--what', `pool:${item.id}`], { cwd: r.dir, encoding: 'utf8', env: cleanEnv(env) }).status, 0);
  approve(r.dir);
  passQuality(r.dir, [], env);
  assert.equal(checkRow(r.dir, '承認', env).status, 0);
  const res = reviewRaw(r.dir, ['--dry-run'], env);
  assert.equal(res.status, 0, res.out);
});

test('承認の行を点検していない記録は、承認を示して止まる', () => {
  const r = workRepo();
  const res = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(res.status, 2, res.out);
  assert.deepEqual(lines(res.out), ['承認']);
});

test('ASCII でない名前の .md だけを変えた差分も、文書の点検が要り、軽いレビューになる', () => {
  const r = workRepo({ files: { 'docs/手引き.md': '# 手引き\n' } });
  assert.equal(checkRow(r.dir, '承認').status, 0);
  const res = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(res.status, 2, res.out);
  assert.deepEqual(lines(res.out), ['文書']);
  assert.equal(checkRow(r.dir, '文書').status, 0);
  const ok = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /レビューの重さ: light（振る舞いに効かない文書だけを変えた: docs\/手引き\.md/);
});

test('名前に二重引用符とタブを含む .md だけを変えた差分も、文書の点検が要り、軽いレビューになる', () => {
  const r = workRepo({ files: { 'docs/a"b\tc.md': '# 手引き\n' } });
  assert.equal(checkRow(r.dir, '承認').status, 0);
  const res = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(res.status, 2, res.out);
  assert.deepEqual(lines(res.out), ['文書']);
  assert.equal(checkRow(r.dir, '文書').status, 0);
  const ok = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(ok.status, 0, ok.out);
  assert.ok(ok.out.includes('レビューの重さ: light（振る舞いに効かない文書だけを変えた: docs/a"b\tc.md'), ok.out);
});

test('差分が .md を変えるときは文書の点検が要り、変えないときは要らない', () => {
  const r = workRepo({ files: { 'greet.sh': 'echo hi\n', 'tests/greet.sh': 'bash greet.sh\n', 'README.md': '# greet\n\n引数は 1 個。\n' } });
  passQuality(r.dir);
  assert.equal(checkRow(r.dir, '承認').status, 0);
  const res = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(res.status, 2, res.out);
  assert.deepEqual(lines(res.out), ['文書']);
  assert.equal(checkRow(r.dir, '文書').status, 0);
  assert.equal(reviewRaw(r.dir, ['--dry-run']).status, 0);
  const plain = workRepo();
  attest(plain.dir);
  assert.ok(!auditRows(plain.dir).some((c) => c[2] === 'check' && c[4] === '文書'));
});

test('点検の後に commit したら、点検し直しを求める（check 行の result は点検した HEAD の SHA）', () => {
  const r = workRepo();
  passQuality(r.dir);
  attest(r.dir);
  const rows = auditRows(r.dir).filter((c) => c[2] === 'check');
  assert.equal(rows.length, 1);
  for (const c of rows) assert.equal(c[7], r.head());
  assert.equal(reviewRaw(r.dir, ['--dry-run']).status, 0);
  r.g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'more');
  const res = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(res.status, 2, res.out);
  assert.deepEqual(lines(res.out), ['承認']);
});

test('GORI_AUTO の承認（承認の行が無い）では、差分が .md を変えなければ点検の行は要らない', () => {
  const r = workRepo({ accept: false });
  const gori = testGori();
  const item = poolItem(gori, r.dir, '- 条件一');
  const env = { GORI_ROOT: gori, GORI_AUTO: '1' };
  assert.equal(spawnSync(process.execPath, [LOG, 'add', '--task', ID, '--type', 'accept', '--what', `pool:${item.id}`], { cwd: r.dir, encoding: 'utf8', env: cleanEnv(env) }).status, 0);
  passQuality(r.dir, [], env);
  const res = reviewRaw(r.dir, ['--dry-run'], env);
  assert.equal(res.status, 0, res.out);
});

test('依頼文の不合格の条件に、変えた振る舞いを確かめるテストが差分に無いことが入る（agents/reviewer と同じ）', () => {
  const r = workRepo();
  passQuality(r.dir);
  assert.equal(checkRow(r.dir, '承認').status, 0);
  const res = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(res.status, 0, res.out);
  assert.match(res.out, /不合格にするのは、[^\n]*振る舞いを変えたのに、その振る舞いを確かめるテストが差分に無いとき（判断の記録の no-test 行に、テストを書かない理由がある場合を除く）/);
  const role = readFileSync(join(import.meta.dirname, '..', '..', 'knowledge', 'agents', 'reviewer.md'), 'utf8');
  assert.ok(role.includes('振る舞いを変えたのに、その振る舞いを確かめるテストが差分に無い'), 'agents/reviewer に同じ条件が無い');
});
