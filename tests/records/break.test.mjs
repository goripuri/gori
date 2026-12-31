// 壊し役の起動（tools/records/break）と、完了の条件への効き方。偽の壊し役で、起動、結果のまとめ、証拠の保存、片付けを見る。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { recordsDir, repoRoot } from '../helpers.mjs';
import { ID, LOG, VERDICT, attest, cleanEnv, fakeClaude, passQuality, reviewRaw, verdictsIn, workRepo } from './review-helpers.mjs';

const BREAK = join(repoRoot, 'tools', 'records', 'break');
const FILES = { 'app/greet.sh': 'echo hi\n', 'tests/greet.sh': 'bash app/greet.sh\n', 'DRIVE.md': '# 使い方\n' };
const node = (tool, dir, args, env) => {
  const r = spawnSync(process.execPath, [tool, ...args], { cwd: dir, encoding: 'utf8', env: cleanEnv(env) });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const runBreak = (r, args = [], bin = null) => node(BREAK, r.dir, ['--task', ID, ...args], bin ? { GORI_CLAUDE_BIN: bin } : {});
const check = (r, args = []) => node(VERDICT, r.dir, ['check', '--task', ID, ...args]);

// 壊し役の設定を置く。組み立て、起動、片付けは、走った順と名前と場所を log に書く。
function configure(r, extra = '', up = '') {
  const log = join(mkdtempSync(join(tmpdir(), 'gori-break-log-')), 'log');
  const say = (what) => `echo ${what} $GORI_BREAK_NAME >> ${log}`;
  appendFileSync(join(recordsDir(r.dir), 'repo.yml'), `break_paths: [app/]\nbreak_guide: DRIVE.md\nbreak_build: "test -f app/greet.sh && ${say('build')}"\nbreak_up: "${say('up')}${up}"\nbreak_down: "${say('down')}"\n${extra}`);
  return () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => l.trim()) : []);
}

// 偽の壊し役。名前ごとに results の結果を記録し、証拠を置き、受け取った依頼文を残す。結果が無い名前は、何も記録しない。
function fakeBreakers(results) {
  const dir = mkdtempSync(join(tmpdir(), 'gori-fake-'));
  const bin = join(dir, 'claude');
  writeFileSync(bin, `#!${process.execPath}
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const prompt = readFileSync(0, 'utf8');
const name = /あなたは壊し役 (\\S+) /.exec(prompt)[1];
const result = ${JSON.stringify(results)}[name];
const outbox = process.env.GORI_VERDICT_OUTBOX;
writeFileSync(join(${JSON.stringify(dir)}, name + '.prompt'), prompt);
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's-' + name }));
mkdirSync(join(outbox, 'evidence'));
writeFileSync(join(outbox, 'evidence', 'steps.log'), name);
if (result) writeFileSync(join(outbox, '1.json'), JSON.stringify({ task: ${JSON.stringify(ID)}, sha: /--sha ([0-9a-f]{40})/.exec(prompt)[1], judge: 'session:s-' + name, kind: 'break', result, evidence: ['試した', ...(result === 'fail' ? ['手順: ' + join(outbox, 'evidence', 'steps.log')] : [])], findings: result === 'fail' ? ['二重に登録される'] : [], time: '2026-12-30T00:00:00Z' }));
console.log(JSON.stringify({ type: 'result', result: '終わり', total_cost_usd: 0.5, duration_ms: 2000, num_turns: 3 }));
`);
  chmodSync(bin, 0o755);
  return { bin, prompt: (name) => readFileSync(join(dir, `${name}.prompt`), 'utf8') };
}
const PASS = { 'breaker-1': 'pass', 'breaker-2': 'pass', 'breaker-3': 'pass' };
const stored = (r) => verdictsIn(r.dir, r.head()).map((f) => JSON.parse(readFileSync(join(recordsDir(r.dir), 'verdicts', r.head(), f), 'utf8'))).filter((v) => v.kind === 'break');

test('設定が無いリポジトリと、製品のコードを変えていない差分では、壊し役を起動せず、要らないと伝える', () => {
  const plain = runBreak(workRepo({ files: FILES }));
  assert.equal(plain.status, 0, plain.out);
  assert.match(plain.out, /^不要: .*break_paths/m);
  const r = workRepo({ files: { 'tests/greet.sh': 'true\n', 'README.md': '# x\n' } });
  const ran = configure(r);
  const res = runBreak(r);
  assert.equal(res.status, 0, res.out);
  assert.match(res.out, /^不要: .*製品のコード（app\/）を変えていない/m);
  assert.deepEqual(ran(), []);
});

test('既定で三体を、別々のアプリと違う狙いで起動し、全員が合格なら一つの合格にまとめ、起動したものをすべて片付ける', () => {
  const r = workRepo({ files: FILES });
  const ran = configure(r);
  const fake = fakeBreakers(PASS);
  const res = runBreak(r, [], fake.bin);
  assert.equal(res.status, 0, res.out);
  assert.deepEqual(ran(), ['build', 'up breaker-1', 'up breaker-2', 'up breaker-3', 'down breaker-1', 'down breaker-2', 'down breaker-3']);
  const aims = [1, 2, 3].map((i) => /## 狙い\n(.+)\n/.exec(fake.prompt(`breaker-${i}`))[1]);
  assert.equal(new Set(aims).size, 3, aims.join('\n'));
  assert.match(fake.prompt('breaker-1'), /DRIVE\.md/);
  const [v, ...rest] = stored(r);
  assert.deepEqual(rest, []);
  assert.equal(v.result, 'pass');
  assert.deepEqual(v.evidence, ['breaker-1: 試した', 'breaker-2: 試した', 'breaker-3: 試した']);
  assert.deepEqual([v.cost.usd, v.cost.seconds, v.cost.turns], [1.5, 2, 9]);
  assert.ok(!existsSync(join(recordsDir(r.dir), 'evidence')), '合格の証拠を残した');
});

test('一体でも不合格なら全体が不合格になり、壊れ方と、その壊し役の証拠を残す。次の依頼文に、前回の壊れ方が入る', () => {
  const r = workRepo({ files: FILES });
  configure(r);
  const res = runBreak(r, [], fakeBreakers({ ...PASS, 'breaker-2': 'fail' }).bin);
  assert.equal(res.status, 1, res.out);
  assert.match(res.out, /壊し役の確認で不合格とした: breaker-2: 二重に登録される/);
  const dir = join(recordsDir(r.dir), 'evidence', r.head());
  const kept = readdirSync(dir);
  assert.equal(kept.length, 1);
  assert.equal(readFileSync(join(dir, kept[0], 'steps.log'), 'utf8'), 'breaker-2');
  const evidence = readdirSync(join(recordsDir(r.dir), 'verdicts', r.head())).flatMap((f) => JSON.parse(readFileSync(join(recordsDir(r.dir), 'verdicts', r.head(), f), 'utf8')).evidence);
  assert.ok(evidence.some((e) => e.startsWith('breaker-2: 手順: ') && e.endsWith(join(dir, kept[0], 'steps.log'))), `消えた受け取り口のパスが残っている: ${evidence.join('\n')}`);
  const again = fakeBreakers(PASS);
  assert.equal(runBreak(r, [], again.bin).status, 0);
  assert.match(again.prompt('breaker-1'), /## 前回見つかった壊れ方[\s\S]*- breaker-2: 二重に登録される/);
});

test('一体でも結果を残さずに終わったら、どれも取り込まず未レビューにする', () => {
  const r = workRepo({ files: FILES });
  const ran = configure(r);
  const res = runBreak(r, [], fakeBreakers({ 'breaker-1': 'pass', 'breaker-3': 'pass' }).bin);
  assert.equal(res.status, 3, res.out);
  assert.match(res.out, /未レビュー: breaker-2の/);
  assert.deepEqual(stored(r), []);
  assert.equal(ran().filter((l) => l.startsWith('down')).length, 3);
});

test('アプリを起動できなければ、壊し役を起動せずに出力を示して 2 で止まり、片付ける。break_count で数を変えられる', () => {
  const r = workRepo({ files: FILES });
  const ran = configure(r, 'break_count: 1\n', '; echo ポートが塞がっている; exit 7');
  const res = runBreak(r, [], fakeBreakers(PASS).bin);
  assert.equal(res.status, 2, res.out);
  assert.match(res.out, /アプリを起動できない.*終了コード 7[\s\S]*ポートが塞がっている/);
  assert.deepEqual(ran(), ['build', 'up breaker-1', 'down breaker-1']);
});

test('設定が欠けていれば、掛からないことにせず、足りないキーを示して 2 で止まる', () => {
  const r = workRepo({ files: FILES });
  appendFileSync(join(recordsDir(r.dir), 'repo.yml'), 'break_paths: [app/]\n');
  const res = runBreak(r);
  assert.equal(res.status, 2, res.out);
  assert.match(res.out, /break_guide、break_build、break_up、break_down が無い/);
});

test('製品のコードを変えた commit は、壊し役の合格が無ければ、受け入れのレビューも完了の判定も通らない', () => {
  const r = workRepo({ files: FILES });
  configure(r);
  passQuality(r.dir);
  attest(r.dir);
  const reviewer = fakeClaude('pass').bin;
  const blocked = reviewRaw(r.dir, [], { GORI_CLAUDE_BIN: reviewer });
  assert.equal(blocked.status, 2, blocked.out);
  assert.match(blocked.out, /壊し役の確認の合格が無い[\s\S]*tools\/records\/break --task /);
  assert.equal(runBreak(r, [], fakeBreakers(PASS).bin).status, 0);
  const passed = reviewRaw(r.dir, [], { GORI_CLAUDE_BIN: reviewer });
  assert.equal(passed.status, 0, passed.out);
  assert.match(check(r).out, /壊し役の確認で合格/);
  assert.equal(runBreak(r, [], fakeBreakers({ ...PASS, 'breaker-1': 'fail' }).bin).status, 1);
  const after = check(r);
  assert.equal(after.status, 1, after.out);
});

test('受け入れの合格の後に設定を読めなくなれば、完了の判定は不合格とせず、理由を示して 2 で止まり、done も書けない', () => {
  const r = workRepo({ files: FILES });
  passQuality(r.dir);
  attest(r.dir);
  assert.equal(reviewRaw(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass').bin }).status, 0);
  appendFileSync(join(recordsDir(r.dir), 'repo.yml'), 'break_paths: [app/]\n');
  const state = check(r);
  assert.equal(state.status, 2, state.out);
  assert.match(state.out, /^不明: .*break_guide、break_build、break_up、break_down が無い/);
  const done = node(LOG, r.dir, ['add', '--task', ID, '--type', 'done', '--what', 'w', '--result', 'ok']);
  assert.notEqual(done.status, 0);
  assert.match(done.out, /不明: .*break_guide/);
});

test('不合格の後に人間が直さなくてよいと答えた発言を、次の依頼文に渡す', () => {
  const r = workRepo({ files: FILES });
  configure(r);
  runBreak(r, [], fakeBreakers({ ...PASS, 'breaker-1': 'fail' }).bin);
  const a = node(LOG, r.dir, ['add', '--task', ID, '--type', 'break-answer', '--what', '二重の登録は直さない', '--quote', 'そのままでよい']);
  assert.equal(a.status, 0, a.out);
  const again = fakeBreakers(PASS);
  runBreak(r, [], again.bin);
  assert.match(again.prompt('breaker-2'), /人間が次のように答えた[\s\S]*そのままでよい/);
});
