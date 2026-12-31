import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { testGori } from '../helpers.mjs';
import { cleanEnv, LOG, ID, approve, workRepo, review } from './review-helpers.mjs';

const PLAN_ID = '20261108-090000-greet-plan';

// 計画を一つ置く。W1 は todo か、渡した状態にする。計画の status も渡せる。
function planFile(gori, repoDir, { state = 'todo', status = 'open', criteria = '- 引数があれば Hello, <引数> を出す\n- 引数が無ければ Hello, world を出す' } = {}) {
  const dir = join(gori, '.git', 'gori', 'repos', basename(realpathSync(repoDir)), 'plans');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${PLAN_ID}.md`), `---\nid: ${PLAN_ID}\ntitle: 挨拶の計画\nstatus: ${status}\napproved_by: ${PLAN_ID}\ncreated: 2026-11-08T09:00:00+09:00\nupdated: 2026-11-08T09:00:00+09:00\n---\n## 目的\n挨拶する。\n## W1 挨拶する\n- 状態: ${state}\n- 依存: なし\n### 受け入れ条件\n${criteria}\n## W2 次\n- 状態: todo\n- 依存: W1\n### 受け入れ条件\n- 別の条件\n`);
}
function planOnly(opts) {
  const r = workRepo({ accept: false });
  const gori = testGori();
  planFile(gori, r.dir, opts);
  const add = (type, what) => {
    const x = spawnSync(process.execPath, [LOG, 'add', '--task', ID, '--type', type, '--what', what], { cwd: r.dir, encoding: 'utf8', env: cleanEnv() });
    assert.equal(x.status, 0, x.stderr);
    return Number(/:(\d+)\s*$/.exec(x.stdout)[1]);
  };
  const line = add('accept', `plan:${PLAN_ID}#W1`);
  return { ...r, gori, add, line };
}

test('accept 行 plan:<計画ID>#W<n> は、その作業の受け入れ条件に展開され、計画が open で作業が todo なら承認の行が無くてもレビュアーを起動する', () => {
  const r = planOnly();
  const res = review(r.dir, ['--dry-run'], { GORI_ROOT: r.gori });
  assert.equal(res.status, 0, res.out);
  const accept = /## 受け入れ基準\n([\s\S]*?)\n## /.exec(res.out)[1];
  assert.match(accept, new RegExp(`^- 行 ${r.line}（${PLAN_ID}#W1 の受け入れ条件 1）: 引数があれば Hello, <引数> を出す$`, 'm'));
  assert.match(accept, new RegExp(`^- 行 ${r.line}（${PLAN_ID}#W1 の受け入れ条件 2）: 引数が無ければ Hello, world を出す$`, 'm'));
  assert.ok(!accept.includes('別の条件'), '他の作業の条件を混ぜない');
  assert.match(res.out, new RegExp(`受け入れ条件の行は計画の作業（${PLAN_ID}#W1）を指す行だけで`));
  assert.doesNotMatch(res.out, /--max-budget-usd/);
});

test('計画の作業でも、条件を足すか訂正した作業、作業が done の計画、closed か withdrawn の計画は、承認の行が無ければ止まる', () => {
  const added = planOnly();
  added.add('accept', '担当が足した条件');
  const corrected = planOnly();
  corrected.add('fix', `行 ${corrected.line} を訂正: 別の条件`);
  const done = planOnly({ state: 'done abc1234' });
  const closed = planOnly({ status: 'closed' });
  const withdrawn = planOnly({ status: 'withdrawn' });
  for (const [name, r] of Object.entries({ added, corrected, done, closed, withdrawn })) {
    const res = review(r.dir, ['--dry-run'], { GORI_ROOT: r.gori });
    assert.equal(res.status, 2, `${name}: ${res.out}`);
    assert.match(res.out, /より後に承認の行が無い/, name);
    approve(r.dir);
    assert.equal(review(r.dir, ['--dry-run'], { GORI_ROOT: r.gori }).status, 0, `${name}: 承認の後は通る`);
  }
});

test('accept 行 plan: の計画か作業が無ければ、レビュアーを起動せず 2 で止まる', () => {
  const r = workRepo({ accept: false });
  const gori = testGori();
  spawnSync(process.execPath, [LOG, 'add', '--task', ID, '--type', 'accept', '--what', `plan:${PLAN_ID}#W1`], { cwd: r.dir, encoding: 'utf8', env: cleanEnv() });
  approve(r.dir);
  const missing = review(r.dir, ['--dry-run'], { GORI_ROOT: gori });
  assert.equal(missing.status, 2, missing.out);
  assert.match(missing.out, /計画が無い/);
  planFile(gori, r.dir);
  const other = workRepo({ accept: false });
  spawnSync(process.execPath, [LOG, 'add', '--task', ID, '--type', 'accept', '--what', `plan:${PLAN_ID}#W9`], { cwd: other.dir, encoding: 'utf8', env: cleanEnv() });
  approve(other.dir);
  planFile(gori, other.dir);
  const noWork = review(other.dir, ['--dry-run'], { GORI_ROOT: gori });
  assert.equal(noWork.status, 2, noWork.out);
  assert.match(noWork.out, /W9 が無い/);
});
