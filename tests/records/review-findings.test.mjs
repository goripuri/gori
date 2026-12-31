import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { cleanEnv, LOG, ID, passQuality, workRepo, review, reviewRaw, fakeClaude } from './review-helpers.mjs';

// 前回の受け入れのレビューが不合格か確認できずなら、指摘ごとに、どう応えたかの check 行（前回の指摘 N）が無い依頼を止める。
const check = (cwd, ...criteria) => {
  for (const c of criteria) {
    const r = spawnSync(process.execPath, [LOG, 'add', '--task', ID, '--type', 'check', '--criterion', c, '--evidence', '直して確かめた'], { cwd, encoding: 'utf8', env: cleanEnv() });
    assert.equal(r.status, 0, r.stderr);
  }
};
const missing = (out) => [...out.matchAll(/^  - (.+)$/gm)].map((m) => m[1]);
const judge = (result, findings) => fakeClaude('pass', { raw: { result, evidence: ['e'], findings } }).bin;
const commit = (r, text) => {
  writeFileSync(join(r.dir, 'greet.sh'), `echo ${text}\n`);
  writeFileSync(join(r.dir, 'tests', 'greet.sh'), `bash greet.sh ${text}\n`);
  r.g('commit', '-q', '-am', text);
  passQuality(r.dir);
};
// 指摘を受けて直し、commit して「承認」の点検まで済ませた作業。
function fixed(result, findings) {
  const r = workRepo();
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: judge(result, findings) }).status, result === 'fail' ? 1 : 4);
  commit(r, 'fix');
  check(r.dir, '承認');
  return r;
}

for (const result of ['fail', 'unverified']) {
  test(`前回が ${result} で指摘が三つ、記録が二つなら、欠けた一つを全文とともに示し、レビュアーを起動せず 2 で止まる。そろえば通る`, () => {
    const r = fixed(result, ['コードを直す', 'docs/design.md の\n一文も直す', 'テストを足す']);
    check(r.dir, '前回の指摘 1', '前回の指摘 3');
    const f = fakeClaude('pass');
    const res = reviewRaw(r.dir, [], { GORI_CLAUDE_BIN: f.bin });
    assert.equal(res.status, 2, res.out);
    assert.deepEqual(missing(res.out), ['前回の指摘 2']);
    assert.ok(res.out.includes('    docs/design.md の 一文も直す'), res.out);
    assert.ok(!res.out.includes('テストを足す'), '記録のある指摘まで示している');
    assert.ok(!existsSync(join(dirname(f.bin), 'note.json')), 'レビュアーが起動された');
    check(r.dir, '前回の指摘 2');
    const ok = reviewRaw(r.dir, [], { GORI_CLAUDE_BIN: f.bin });
    assert.equal(ok.status, 0, ok.out);
  });
}

test('記録の後に commit し直したら、前の commit の記録では通らない', () => {
  const r = fixed('fail', ['一', '二']);
  check(r.dir, '前回の指摘 1', '前回の指摘 2');
  assert.equal(reviewRaw(r.dir, ['--dry-run']).status, 0);
  commit(r, 'again');
  check(r.dir, '承認');
  const res = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(res.status, 2, res.out);
  assert.deepEqual(missing(res.out), ['前回の指摘 1', '前回の指摘 2']);
});

test('同じ commit で出し直してまた通らなければ、新しい指摘への記録が要る', () => {
  const r = fixed('fail', ['一']);
  check(r.dir, '前回の指摘 1');
  assert.equal(reviewRaw(r.dir, [], { GORI_CLAUDE_BIN: judge('unverified', ['材料が無い']) }).status, 4);
  const res = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(res.status, 2, res.out);
  assert.deepEqual(missing(res.out), ['前回の指摘 1']);
  assert.ok(res.out.includes('    材料が無い'), res.out);
});

test('前回が合格なら、指摘への記録は要らない', () => {
  const r = workRepo();
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass').bin }).status, 0);
  commit(r, 'more');
  check(r.dir, '承認');
  const res = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(res.status, 0, res.out);
});
