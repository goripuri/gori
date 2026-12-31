import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { approve, textApproval, workRepo, review, qualityReview, fakeClaude } from './review-helpers.mjs';

// 前回のレビュー結果の節。偽のレビュアーが受け取り口に置いた不合格を review が取り込み、次の依頼文に指摘が載るかを見る。
const PRIOR = '## 前回のレビュー結果（不合格）';
const failWith = (findings) => fakeClaude('pass', { raw: { result: 'fail', evidence: ['e'], findings } }).bin;

test('前回のレビュー結果が無い作業の依頼文に、前回の節は入らない', () => {
  const r = workRepo();
  assert.ok(!review(r.dir, ['--dry-run']).out.includes(PRIOR));
});

test('前回のレビュー結果が不合格なら、次の依頼文に指摘の全部と前回からの差分の読み方が載る（commit が変わっても、同じ commit でも）', () => {
  const r = workRepo();
  const first = r.head();
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: failWith(['指摘その一', '指摘その\n二']) }).status, 1);
  const same = review(r.dir, ['--dry-run']).out;
  assert.ok(same.includes(PRIOR), same);
  assert.ok(same.includes('- 指摘その一') && same.includes('- 指摘その 二'), same);
  writeFileSync(join(r.dir, 'greet.sh'), 'echo "Hello, $1"\n');
  r.g('commit', '-q', '-am', 'fix');
  const next = review(r.dir, ['--dry-run']).out;
  assert.ok(next.includes(PRIOR), next);
  assert.ok(next.includes(`commit ${first}`), next);
  assert.ok(next.includes(`git diff ${first}..${r.head()}`), next);
  assert.ok(next.indexOf(PRIOR) < next.indexOf('## 検証方法'), next);
});

const unverifiedWith = (findings) => fakeClaude('pass', { raw: { result: 'unverified', evidence: ['bash tests/e2e/x.sh: operation not permitted'], findings } }).bin;

test('レビュアーが確認できずを記録すると review は 4 で終わり、次の依頼文に足りなかった材料を確かめる節が載る', () => {
  const r = workRepo();
  const res = review(r.dir, [], { GORI_CLAUDE_BIN: unverifiedWith(['E2E が渡っていない']) });
  assert.equal(res.status, 4, res.out);
  assert.match(res.out, /確認できず/);
  const next = review(r.dir, ['--dry-run']).out;
  assert.ok(next.includes('## 前回のレビュー結果（確認できず）'), next);
  assert.ok(!next.includes(PRIOR), next);
  assert.ok(next.includes('- E2E が渡っていない'), next);
  assert.match(next, /足りなかった材料が今回あるか/);
  assert.match(next, /--result unverified --finding/);
});

test('確認できずが二回続けば、review は三回目のレビュアーを起動せず 4 で止まり、人間に報告するよう示す', () => {
  const r = workRepo();
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: unverifiedWith(['一回目']) }).status, 4);
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: failWith(['間に不合格']) }).status, 1);
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: unverifiedWith(['二回目']) }).status, 4);
  assert.equal(review(r.dir, ['--dry-run']).status, 0, '間に別の結果があれば続けてとは数えない');
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: unverifiedWith(['三回目']) }).status, 4);
  const f = fakeClaude('pass');
  const res = review(r.dir, [], { GORI_CLAUDE_BIN: f.bin });
  assert.equal(res.status, 4, res.out);
  assert.match(res.out, /2 回続けて確認できず.*次のレビュアーを起動しない.*人間に報告/);
  assert.ok(!existsSync(join(dirname(f.bin), 'note.json')), 'レビュアーが起動された');
});

test('確認できずが二回続いて止まった後、承認の行が足されると review はレビュアーを起動し、その後にまた二回続くと再び止まる', () => {
  const r = workRepo();
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: unverifiedWith(['一回目']) }).status, 4);
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: unverifiedWith(['二回目']) }).status, 4);
  const stopped = fakeClaude('pass');
  const res = review(r.dir, [], { GORI_CLAUDE_BIN: stopped.bin });
  assert.equal(res.status, 4, res.out);
  assert.match(res.out, /log add --task \S+ --type approval --quote .*もう一度依頼できる/);
  assert.ok(!existsSync(join(dirname(stopped.bin), 'note.json')), 'レビュアーが起動された');
  approve(r.dir);
  const again = fakeClaude('pass', { raw: { result: 'unverified', evidence: ['e'], findings: ['三回目'] } });
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: again.bin }).status, 4);
  assert.ok(existsSync(join(dirname(again.bin), 'note.json')), '承認の行の後なのに、レビュアーが起動されなかった');
  assert.ok(again.note().prompt.includes('## 前回のレビュー結果（確認できず）'));
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: unverifiedWith(['四回目']) }).status, 4);
  const last = fakeClaude('pass');
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: last.bin }).status, 4);
  assert.ok(!existsSync(join(dirname(last.bin), 'note.json')), '承認の行の後に二回続いたのに、レビュアーが起動された');
});

test('不合格が三回続けば、review は四回目のレビュアーを起動せず 4 で止まり、人間に報告するよう示す。二回までは起動する', () => {
  const r = workRepo();
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: failWith(['一回目']) }).status, 1);
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: failWith(['二回目']) }).status, 1);
  assert.equal(review(r.dir, ['--dry-run']).status, 0, '二回では止まらない');
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: failWith(['三回目']) }).status, 1);
  const f = fakeClaude('pass');
  const res = review(r.dir, [], { GORI_CLAUDE_BIN: f.bin });
  assert.equal(res.status, 4, res.out);
  assert.match(res.out, /3 回続けて不合格.*次のレビュアーを起動しない.*人間に報告.*三回目/);
  assert.match(res.out, /log add --task \S+ --type approval --quote .*もう一度依頼できる/);
  assert.ok(!existsSync(join(dirname(f.bin), 'note.json')), 'レビュアーが起動された');
});

test('不合格の間に確認できずか合格が挟まれば、続けて三回とは数えない', () => {
  for (const between of [unverifiedWith(['間に確認できず']), fakeClaude('pass').bin]) {
    const r = workRepo();
    assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: failWith(['一回目']) }).status, 1);
    assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: failWith(['二回目']) }).status, 1);
    review(r.dir, [], { GORI_CLAUDE_BIN: between });
    assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: failWith(['三回目']) }).status, 1);
    const f = fakeClaude('fail');
    assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: f.bin }).status, 1);
    assert.ok(existsSync(join(dirname(f.bin), 'note.json')), '続けて三回でないのに、レビュアーが起動されなかった');
  }
});

test('不合格が三回続いて止まった後、承認の行が足されると review はレビュアーを起動し、その後から数え直す', () => {
  const r = workRepo();
  for (const n of ['一回目', '二回目', '三回目']) assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: failWith([n]) }).status, 1);
  assert.equal(review(r.dir, ['--dry-run']).status, 4);
  approve(r.dir);
  const again = fakeClaude('pass', { raw: { result: 'fail', evidence: ['e'], findings: ['四回目'] } });
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: again.bin }).status, 1);
  assert.ok(existsSync(join(dirname(again.bin), 'note.json')), '承認の行の後なのに、レビュアーが起動されなかった');
  assert.equal(review(r.dir, ['--dry-run']).status, 0, '承認の後の不合格は一回だけである');
});

test('確認できずの間に品質のレビュー結果が挟まっても、続けて二回と数えて止まる', () => {
  const r = workRepo();
  const qualityPass = () => qualityReview(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass', { init: `q-${Math.random()}`, kind: 'quality' }).bin }).status;
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: unverifiedWith(['一回目']) }).status, 4);
  assert.equal(qualityPass(), 0);
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: unverifiedWith(['二回目']) }).status, 4);
  assert.equal(qualityPass(), 0);
  const f = fakeClaude('pass');
  const res = review(r.dir, [], { GORI_CLAUDE_BIN: f.bin });
  assert.equal(res.status, 4, res.out);
  assert.ok(!existsSync(join(dirname(f.bin), 'note.json')), 'レビュアーが起動された');
});

test('止まった後の承認の行が、レビューより前の発言か、会話の記録に無い発言を指すなら、review は止まったままで、レビューより後の発言を指すなら起動する', () => {
  const r = workRepo();
  const projects = mkdtempSync(join(tmpdir(), 'gori-review-projects-'));
  mkdirSync(join(projects, '-demo'));
  const said = (uuid, timestamp) => ({ type: 'user', uuid, timestamp, message: { role: 'user', content: 'よい' } });
  writeFileSync(join(projects, '-demo', 's-1.jsonl'), [said('u-old', '2020-01-01T00:00:00.000Z'), said('u-new', '2099-01-01T00:00:00.000Z')].map((o) => JSON.stringify(o)).join('\n') + '\n');
  const env = { GORI_PROJECTS_DIR: projects };
  assert.equal(review(r.dir, [], { ...env, GORI_CLAUDE_BIN: unverifiedWith(['一回目']) }).status, 4);
  assert.equal(review(r.dir, [], { ...env, GORI_CLAUDE_BIN: unverifiedWith(['二回目']) }).status, 4);
  const launched = (uuid) => {
    textApproval(r.dir, '出し直しの承認', 's-1', uuid, 'よい');
    const f = fakeClaude('pass');
    const res = review(r.dir, [], { ...env, GORI_CLAUDE_BIN: f.bin });
    return { status: res.status, ran: existsSync(join(dirname(f.bin), 'note.json')) };
  };
  assert.deepEqual(launched('u-old'), { status: 4, ran: false }, 'レビューより前の発言を引き直した承認で、止まりが外れた');
  assert.deepEqual(launched('u-missing'), { status: 4, ran: false }, '会話の記録に無い発言の承認で、止まりが外れた');
  // 品質の指摘への答えの行は、新しい発言を引いていても、受け入れ条件の承認ではないので、止まりを外さない。
  textApproval(r.dir, '品質の指摘は直さない', 's-1', 'u-new', 'よい', 'quality-answer');
  const answered = fakeClaude('pass');
  assert.equal(review(r.dir, [], { ...env, GORI_CLAUDE_BIN: answered.bin }).status, 4);
  assert.ok(!existsSync(join(dirname(answered.bin), 'note.json')), 'quality-answer の行で、止まりが外れた');
  assert.deepEqual(launched('u-new'), { status: 0, ran: true });
});

test('受け取り口の unverified に evidence が無ければ取り込まず、未レビューの 3 にする', () => {
  const r = workRepo();
  const res = review(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass', { raw: { result: 'unverified', evidence: [], findings: ['x'] } }).bin });
  assert.equal(res.status, 3, res.out);
  assert.match(res.out, /unverified に findings か evidence が無い/);
});

test('いちばん新しいレビュー結果が合格なら、それより前の不合格は依頼文に載らない', () => {
  const r = workRepo();
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: failWith(['古い指摘']) }).status, 1);
  writeFileSync(join(r.dir, 'greet.sh'), 'echo "Hello, $1"\n');
  r.g('commit', '-q', '-am', 'fix');
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass').bin }).status, 0);
  const out = review(r.dir, ['--dry-run']).out;
  assert.ok(!out.includes(PRIOR) && !out.includes('古い指摘'), out);
});
