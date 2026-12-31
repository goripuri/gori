import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { repoRoot, tempTree } from '../helpers.mjs';

const config = (value) => `## 概観\n\n| 項目 | 値 |\n| --- | --- |\n| 止まっていると見る日数 | ${value} |\n| 既定の期間（日） | 7 |\n`;
// 日付をタイムゾーンで決めるので、テストはタイムゾーンを固定して走らせる。
function run(input, { now, configText = config('3'), args, tz = 'Asia/Tokyo' } = {}) {
  const dir = tempTree({ 'config.md': configText });
  const argv = args ?? [...(now ? ['--now', now] : []), '--config', join(dir, 'config.md')];
  const r = spawnSync(process.execPath, [join(repoRoot, 'tools', 'member-status', 'stalled'), ...argv], { input, encoding: 'utf8', cwd: dir, env: { ...process.env, TZ: tz } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, out: `${r.stdout}${r.stderr}`, dir };
}
const days = (last, now) => {
  const r = run(`X\t${last}\n`, { now, configText: config('1') });
  assert.equal(r.status, 0, r.out);
  return r.stdout === '' ? 0 : Number(r.stdout.trimEnd().split('\t')[1]);
};

test('日数は、最後に動いた日の翌日から今日までの、土曜と日曜を除いた日の数である', () => {
  // 2026-11-16 は月曜である。
  assert.equal(new Date(2026, 10, 16).getDay(), 1);
  assert.equal(days('2026-11-16', '2026-11-19'), 3, '月曜から同じ週の木曜');
  assert.equal(days('2026-11-12', '2026-11-17'), 3, '木曜から次の週の火曜（金、月、火）');
  assert.equal(days('2026-11-13', '2026-11-16'), 1, '金曜から次の週の月曜');
  assert.equal(days('2026-11-13', '2026-11-18'), 3, '金曜から次の週の水曜');
  assert.equal(days('2026-11-14', '2026-11-16'), 1, '土曜から次の週の月曜');
});

test('土曜と日曜は数えず、祝日は数える', () => {
  assert.equal(days('2026-11-13', '2026-11-15'), 0, '金曜から日曜');
  assert.equal(days('2026-11-13', '2026-11-27'), 10, '二週間');
  // 2026-11-23 は月曜で、日本の祝日（勤労感謝の日）である。
  assert.equal(days('2026-11-20', '2026-11-23'), 1);
});

test('時刻は見ず、日付で数える。同じ日と、今日より後は 0 日である', () => {
  assert.equal(days('2026-11-16T23:59:00+09:00', '2026-11-17T00:01:00+09:00'), 1);
  assert.equal(days('2026-11-17T00:01:00+09:00', '2026-11-17T23:59:00+09:00'), 0);
  assert.equal(days('2026-11-18', '2026-11-17'), 0);
});

test('日付は、動かしているマシンのタイムゾーンで決める', () => {
  // UTC の日曜 23:30 は、東京では月曜 08:30 である。
  const input = 'X\t2026-11-15T23:30:00Z\n';
  const tokyo = run(input, { now: '2026-11-18T12:00:00Z', configText: config('1') });
  assert.equal(tokyo.stdout, 'X\t2\n', tokyo.out);
  const utc = run(input, { now: '2026-11-18T12:00:00Z', configText: config('1'), tz: 'UTC' });
  assert.equal(utc.stdout, 'X\t3\n', utc.out);
});

test('設定の日数ちょうどのものは出し、一日少ないものは出さない', () => {
  const r = run('ちょうど\t2026-11-16\n一日少ない\t2026-11-17\n', { now: '2026-11-19' });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.stdout, 'ちょうど\t3\n');
});

test('日数の長い順に並べ、同じ日数なら最後に動いた日時が古いほうを先にする', () => {
  const input = ['B\t2026-11-13T15:00:00+09:00', 'A\t2026-11-16', 'D\t2026-11-10', 'C\t2026-11-13T09:00:00+09:00', '', 'E\t2026-11-19'].join('\n');
  const r = run(`${input}\n`, { now: '2026-11-20' });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.stdout, 'D\t8\nC\t5\nB\t5\nA\t4\n');
});

test('止まっているものが無ければ、何も出さずに成功する', () => {
  const r = run('A\t2026-11-19\n', { now: '2026-11-20' });
  assert.deepEqual([r.status, r.stdout], [0, '']);
});

test('出力は ID と日数だけで、入力をファイルに保存しない', () => {
  const r = run('PROJ-1\t2026-11-10T10:00:00+09:00\n', { now: '2026-11-20' });
  assert.equal(r.stdout, 'PROJ-1\t8\n');
  assert.equal(r.stderr, '');
  assert.deepEqual(readdirSync(r.dir), ['config.md']);
});

test('設定の日数が読めなければ、既定値で進めずに終了コード 1 で止まる', () => {
  const input = 'A\t2026-11-10\n';
  for (const configText of ['## 概観\n', config(''), config('0'), config('三'), config('2.5')]) {
    const r = run(input, { now: '2026-11-20', configText });
    assert.equal(r.status, 1, r.out);
    assert.equal(r.stdout, '');
  }
  const missing = run(input, { args: ['--now', '2026-11-20', '--config', '/nonexistent/config.md'] });
  assert.equal(missing.status, 1, missing.out);
});

test('--config を渡さなければ、リポジトリの設定の日数を読む', () => {
  const r = run('A\t2026-11-16\nB\t2026-11-17\n', { args: ['--now', '2026-11-19'] });
  assert.equal(r.status, 0, r.out);
  assert.equal(r.stdout, 'A\t3\n');
});

test('読めない行は、行の中身を出さずに、行の番号を伝えて終了コード 2 で止まる', () => {
  for (const bad of ['山田さんの件', 'A\t昨日', '\t2026-11-10', 'A\t2026-11-10\t余分', 'A\t2026-02-30']) {
    const r = run(`OK\t2026-11-10\n${bad}\n`, { now: '2026-11-20' });
    assert.equal(r.status, 2, r.out);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /2 行目/);
    assert.ok(!r.stderr.includes(bad.split('\t')[0] || '\t2026'), r.stderr);
  }
  assert.equal(run('A\t2026-11-10\n', { now: 'きょう' }).status, 2);
});
