import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { testGori } from '../helpers.mjs';
import { cleanEnv, LOG, ID, approve, passQuality, workRepo, reviewRaw, fakeClaude, poolItem } from './review-helpers.mjs';

// 受け入れ基準が、レビュアーのサンドボックスで動かせないもの（ブラウザ、実機、docker など）を名指すとき、
// レビューする commit について外で確かめた記録（「外の確認」の check 行）が無ければ、レビュアーを起動せずに止まる。
const logAdd = (cwd, type, ...args) => {
  const r = spawnSync(process.execPath, [LOG, 'add', '--task', ID, '--type', type, ...args], { cwd, encoding: 'utf8', env: cleanEnv() });
  assert.equal(r.status, 0, r.stderr);
  return Number(/:(\d+)\s*$/.exec(r.stdout)[1]);
};
const check = (cwd, criterion, evidence = 'コマンドを実行した') => logAdd(cwd, 'check', '--criterion', criterion, '--evidence', evidence);
const missing = (out) => [...out.matchAll(/^  - (.+)$/gm)].map((m) => m[1]);
// 受け入れ条件を足して承認を得て、「承認」の点検と品質の合格まで済ませた作業。
function named(what) {
  const r = workRepo();
  const line = logAdd(r.dir, 'accept', '--what', what);
  approve(r.dir);
  passQuality(r.dir);
  check(r.dir, '承認');
  return { ...r, line };
}

for (const what of ['iPad で毎秒 49 枚を下回らない', 'iPhone で決着まで遊べる', '実機で動く', 'シミュレータで起動する', 'Xcode に警告が出ない', 'ブラウザ二つをつないで遊べる', 'chrome で開ける', 'Safari で開ける', 'Docker の中で通る']) {
  test(`「${what}」は、外の確認が無ければ、レビュアーを起動せず 2 で止まり、当たった基準と書き方を示す`, () => {
    const r = named(what);
    const f = fakeClaude('pass');
    const res = reviewRaw(r.dir, [], { GORI_CLAUDE_BIN: f.bin });
    assert.equal(res.status, 2, res.out);
    assert.deepEqual(missing(res.out), ['外の確認']);
    assert.ok(res.out.includes(`行 ${r.line}: ${what}`), res.out);
    assert.ok(!res.out.includes('引数があれば Hello'), '語を含まない基準まで示している');
    assert.match(res.out, /--type check --criterion '<指し>'/);
    assert.match(res.out, /--e2e <相対パス>/);
    assert.ok(!existsSync(join(dirname(f.bin), 'note.json')), 'レビュアーが起動された');
  });
}

test('外の確認があれば通り、その evidence が担当の記録として依頼文に載る', () => {
  const r = named('iPad で動く');
  const line = check(r.dir, '外の確認', '人間の発言「iPad で動いた」');
  const f = fakeClaude('pass');
  const res = reviewRaw(r.dir, [], { GORI_CLAUDE_BIN: f.bin });
  assert.equal(res.status, 0, res.out);
  const { prompt } = f.note();
  assert.ok(prompt.includes('## 担当がサンドボックスの外で確かめた記録'), prompt);
  assert.ok(prompt.includes(`- 行 ${line}: 人間の発言「iPad で動いた」`), prompt);
});

test('前の commit で書いた外の確認では通らず、依頼文にも載らない', () => {
  const r = named('iPad で動く');
  check(r.dir, '外の確認', '古い版で確かめた');
  writeFileSync(join(r.dir, 'greet.sh'), 'echo hello\n');
  writeFileSync(join(r.dir, 'tests', 'greet.sh'), 'bash greet.sh hello\n');
  r.g('add', '-A');
  r.g('commit', '-q', '-m', '直す');
  passQuality(r.dir);
  check(r.dir, '承認');
  const res = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(res.status, 2, res.out);
  assert.deepEqual(missing(res.out), ['外の確認']);
  check(r.dir, '外の確認', '新しい版で確かめた');
  const again = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(again.status, 0, again.out);
  assert.ok(again.out.includes('新しい版で確かめた') && !again.out.includes('古い版で確かめた'), again.out);
});

test('--e2e があれば、外の確認は要らない', () => {
  const r = named('ブラウザで開ける');
  const res = reviewRaw(r.dir, ['--dry-run', '--e2e', 'tests/greet.sh']);
  assert.equal(res.status, 0, res.out);
  assert.ok(!res.out.includes('担当がサンドボックスの外で確かめた記録'), res.out);
});

test('語を含まない条件と、取り下げた条件では、外の確認は要らない', () => {
  const r = named('iPad で動く');
  logAdd(r.dir, 'fix', '--what', `行 ${r.line} を取り下げ: 実機では確かめない方針に変えた`);
  approve(r.dir);
  const res = reviewRaw(r.dir, ['--dry-run']);
  assert.equal(res.status, 0, res.out);
});

test('accept 行 pool:<ID> は、展開した条件の語を見る', () => {
  const r = workRepo({ accept: false });
  const gori = testGori();
  const item = poolItem(gori, r.dir, '- 挨拶する\n- iPhone で動く');
  const line = logAdd(r.dir, 'accept', '--what', `pool:${item.id}`);
  approve(r.dir);
  passQuality(r.dir, [], { GORI_ROOT: gori });
  const res = reviewRaw(r.dir, ['--dry-run'], { GORI_ROOT: gori });
  assert.equal(res.status, 2, res.out);
  assert.ok(missing(res.out).includes('外の確認'), res.out);
  assert.ok(res.out.includes(`行 ${line}#2: iPhone で動く`) && !res.out.includes(`行 ${line}#1`), res.out);
});
