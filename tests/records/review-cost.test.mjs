// レビュアーの一回の起動の費用を、レビュー結果の cost に残す（tools/lib/reviewer-launch.mjs の resultCost）。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { recordsDir } from '../helpers.mjs';
import { fakeClaude, qualityReview, review, workRepo } from './review-helpers.mjs';

// 偽のレビュアーの result 行の費用と、それから残るはずの cost。
const RESULT = { total_cost_usd: 0.42, duration_ms: 123456, num_turns: 15, usage: { input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 40 } };
const COST = { usd: 0.42, seconds: 123, turns: 15, tokens: { input: 10, cache_write: 20, cache_read: 30, output: 40 } };
const EMPTY = { usd: null, seconds: null, turns: null, tokens: { input: null, cache_write: null, cache_read: null, output: null } };

// その commit のレビュー結果のうち、セッションが session のものを読む。
const verdictOf = (dir, sha, session) => {
  const d = join(recordsDir(dir), 'verdicts', sha);
  const name = readdirSync(d).find((f) => f.endsWith(`-session-${session}.json`));
  return JSON.parse(readFileSync(join(d, name), 'utf8'));
};

test('review は、レビュアーの result 行の費用を、取り込んだレビュー結果の cost に残し、端末にも出す', () => {
  const r = workRepo();
  const res = review(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass', { result: RESULT }).bin });
  assert.equal(res.status, 0, res.out);
  assert.deepEqual(verdictOf(r.dir, r.head(), 'judge-fake').cost, COST);
  assert.match(res.out, /レビュアーの費用: 0\.42 ドル、123 秒、15 ターン、トークン（入力 10、キャッシュの書き込み 20、キャッシュの読み出し 30、出力 40）/);
});

test('quality-review も、品質のレビュー結果の cost に費用を残す', () => {
  const r = workRepo();
  const res = qualityReview(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass', { init: 'q-fake', kind: 'quality', result: RESULT }).bin });
  assert.equal(res.status, 0, res.out);
  const v = verdictOf(r.dir, r.head(), 'q-fake');
  assert.equal(v.kind, 'quality');
  assert.deepEqual(v.cost, COST);
});

test('result 行に費用の項目が無ければ、cost の項目は null で、合格の取り込みは変わらない', () => {
  const r = workRepo();
  const res = review(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass').bin });
  assert.equal(res.status, 0, res.out);
  assert.deepEqual(verdictOf(r.dir, r.head(), 'judge-fake').cost, EMPTY);
});

test('result 行が無くても、cost の項目は null で、合格の取り込みは変わらない', () => {
  const r = workRepo();
  const res = review(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass', { result: null }).bin });
  assert.equal(res.status, 0, res.out);
  assert.deepEqual(verdictOf(r.dir, r.head(), 'judge-fake').cost, EMPTY);
});

test('項目の一部が欠けるか数でなければ、その項目だけが null になる', () => {
  const r = workRepo();
  const res = review(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass', { result: { total_cost_usd: '0.42', num_turns: 3, usage: { output_tokens: 7 } } }).bin });
  assert.equal(res.status, 0, res.out);
  assert.deepEqual(verdictOf(r.dir, r.head(), 'judge-fake').cost, { usd: null, seconds: null, turns: 3, tokens: { input: null, cache_write: null, cache_read: null, output: 7 } });
});

test('レビュー結果が記録されず未レビューで終わった起動でも、端末に費用の一行が出る', () => {
  const r = workRepo();
  const res = review(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('silent', { result: RESULT }).bin });
  assert.equal(res.status, 3, res.out);
  assert.match(res.out, /レビュアーの費用: 0\.42 ドル、123 秒、15 ターン/);
});

test('レビュアーが自分のレビュー結果に書いた cost は使わず、result 行の費用を残す', () => {
  const r = workRepo();
  const res = review(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass', { raw: { cost: { usd: 999 } }, result: RESULT }).bin });
  assert.equal(res.status, 0, res.out);
  assert.deepEqual(verdictOf(r.dir, r.head(), 'judge-fake').cost, COST);
});
