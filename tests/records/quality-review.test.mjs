// 品質のレビューの依頼（tools/records/quality-review）と、レビュー結果の種類。偽のレビュアーで、起動、取り込み、受け入れのレビューへの影響の無さを見る。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { modelFor } from '../../tools/lib/models.mjs';
import { recordsDir, repoRoot } from '../helpers.mjs';
import { ID, LOG, QUALITY_REVIEW, VERDICT, attest, cleanEnv, fakeClaude, qualityReview, review, reviewRaw, verdictsIn, workRepo } from './review-helpers.mjs';

const CRITERIA = ['reduce-reader-load', 'smallest-change', 'model-in-structure', 'validate-at-boundary', 'secure-inputs-secrets-access', 'batch-and-bound-reads', 'no-bad-examples'];
const PRIOR = '## 前回の品質のレビュー結果（不合格）';
const check = (dir, args = []) => {
  const r = spawnSync(process.execPath, [VERDICT, 'check', '--task', ID, ...args], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const stored = (dir, sha) => verdictsIn(dir, sha).map((f) => JSON.parse(readFileSync(join(recordsDir(dir), 'verdicts', sha, f), 'utf8')));
const qualityFail = (findings) => fakeClaude('pass', { raw: { kind: 'quality', result: 'fail', evidence: ['e'], findings } }).bin;

test('依頼文に、差分の範囲、七つの判断基準のパス、--kind quality の記録の命令が入り、quality-reviewer の行のモデルで品質のレビュアーを起動する', () => {
  const r = workRepo();
  const res = qualityReview(r.dir, ['--dry-run']);
  assert.equal(res.status, 0, res.out);
  assert.ok(res.out.includes('"--agent" "gori:quality-reviewer"'), res.out);
  assert.ok(res.out.includes(`"--model" ${JSON.stringify(modelFor(repoRoot, 'quality-reviewer'))}`), res.out);
  assert.match(res.out, new RegExp(`git diff [0-9a-f]{40}\\.\\.${r.head()}`));
  for (const k of CRITERIA) {
    const path = join(repoRoot, 'knowledge', 'criteria', `${k}.md`);
    assert.ok(existsSync(path), path);
    assert.ok(res.out.includes(`- criteria/${k}: ${path}`), `${k}\n${res.out}`);
  }
  assert.ok(res.out.includes(`record --task ${ID} --sha ${r.head()} --model ${modelFor(repoRoot, 'quality-reviewer')} --kind quality --result pass`), res.out);
  assert.match(res.out, /--kind quality --result fail --finding ".*" --evidence "/);
  // 依頼文にはチェックアウトのパスが入り、その名前が unverified を含みうるので、パスを除いて見る。
  assert.ok(!res.out.replaceAll(repoRoot, '').includes('unverified'), res.out);
});

test('差分にコードもテストも無ければ、レビュアーを起動せず、要らないと伝える', () => {
  const r = workRepo({ files: { 'README.md': '# x\n', 'config.toml': 'a = 1\n' } });
  const fake = fakeClaude('pass', { kind: 'quality' });
  const res = qualityReview(r.dir, [], { GORI_CLAUDE_BIN: fake.bin });
  assert.equal(res.status, 0, res.out);
  assert.match(res.out, /^不要: .*品質のレビューは要らない/m);
  assert.throws(() => fake.note(), 'レビュアーが起動された');
  assert.deepEqual(verdictsIn(r.dir, r.head()), []);
});

test('テストだけの差分では、レビュアーを起動する', () => {
  const res = qualityReview(workRepo({ files: { 'tests/greet.sh': 'true\n' } }).dir, ['--dry-run']);
  assert.ok(res.out.includes('# 依頼文'), res.out);
});

// 受け入れのレビューの依頼と同じ検査（tests/records/review-no-test.test.mjs、tests/records/review-stale.test.mjs）を、品質のレビューの依頼も掛ける。
test('コードだけを変えた差分は、no-test 行が無ければレビュアーを起動せず 2 で止まり、no-test 行があれば起動する', () => {
  const r = workRepo({ files: { 'greet.sh': 'echo hi\n', 'README.md': '# greet\n' } });
  const fake = fakeClaude('pass', { kind: 'quality' });
  const res = qualityReview(r.dir, [], { GORI_CLAUDE_BIN: fake.bin });
  assert.equal(res.status, 2, res.out);
  assert.match(res.out, /コードのファイルを変えたが、テストのファイルを一つも変えていない/);
  assert.match(res.out, /^ {2}greet\.sh$/m);
  assert.match(res.out, new RegExp(`quality-review --task ${ID} で依頼し直す`));
  assert.throws(() => fake.note(), 'レビュアーが起動された');
  assert.deepEqual(verdictsIn(r.dir, r.head()), []);
  const a = spawnSync(process.execPath, [LOG, 'add', '--task', ID, '--type', 'no-test', '--why', '振る舞いを変えないリファクタリングである'], { cwd: r.dir, encoding: 'utf8', env: cleanEnv() });
  assert.equal(a.status, 0, a.stderr);
  const ok = qualityReview(r.dir, [], { GORI_CLAUDE_BIN: fake.bin });
  assert.equal(ok.status, 0, ok.out);
  assert.equal(verdictsIn(r.dir, r.head()).length, 1);
});

test('範囲で消したファイルの名前が残っていれば、レビュアーを起動せず 2 で場所を示す。印 keep-name の行は数えない', () => {
  const r = workRepo({ files: {
    'tools/setup-improvement-loop': '#!/bin/sh\n',
    'tools/stale_threshold.sh': '# setup-improvement-loop も使う\n',
    'tests/stale_threshold.sh': 'bash tools/stale_threshold.sh\n',
  } });
  const base = r.head();
  r.g('rm', '-q', 'tools/setup-improvement-loop');
  writeFileSync(join(r.dir, 'tests/stale_threshold.sh'), 'bash tools/stale_threshold.sh x\n');
  r.g('commit', '-q', '-am', 'rm');
  const fake = fakeClaude('pass', { kind: 'quality' });
  const res = qualityReview(r.dir, ['--base', base], { GORI_CLAUDE_BIN: fake.bin });
  assert.equal(res.status, 2, res.out);
  assert.match(res.out, /tools\/stale_threshold\.sh:1: setup-improvement-loop（tools\/setup-improvement-loop）: /);
  assert.match(res.out, new RegExp(`quality-review --task ${ID} で依頼し直す`));
  assert.throws(() => fake.note(), 'レビュアーが起動された');
  writeFileSync(join(r.dir, 'tools/stale_threshold.sh'), '# 11-05 に setup-improvement-loop を消した（keep-name）\n');
  writeFileSync(join(r.dir, 'tests/stale_threshold.sh'), 'bash tools/stale_threshold.sh y\n');
  r.g('commit', '-q', '-am', 'keep');
  const ok = qualityReview(r.dir, ['--base', base], { GORI_CLAUDE_BIN: fake.bin });
  assert.equal(ok.status, 0, ok.out);
  assert.equal(verdictsIn(r.dir, r.head()).length, 1);
});

test('repo.yml の stale_names_exempt に挙げたパスの行は、消した名前が残っていても数えず、件数を知らせて進む。挙げていないパスは止まる', () => {
  const r = workRepo({ files: {
    'tools/setup-improvement-loop': '#!/bin/sh\n',
    'data/ledger.csv': 'date,source\n2026-11-05,setup-improvement-loop\n2026-11-06,setup-improvement-loop\n',
    'tests/stale_threshold.sh': 'bash x\n',
  } });
  const base = r.head();
  r.g('rm', '-q', 'tools/setup-improvement-loop');
  writeFileSync(join(r.dir, 'tests/stale_threshold.sh'), 'bash y\n');
  r.g('commit', '-q', '-am', 'rm');
  const fake = fakeClaude('pass', { kind: 'quality' });
  const blocked = qualityReview(r.dir, ['--base', base], { GORI_CLAUDE_BIN: fake.bin });
  assert.equal(blocked.status, 2, blocked.out);
  assert.match(blocked.out, /2 か所残っている/);
  assert.match(blocked.out, /data\/ledger\.csv:2: setup-improvement-loop/);
  const yml = join(recordsDir(r.dir), 'repo.yml');
  writeFileSync(yml, `${readFileSync(yml, 'utf8')}stale_names_exempt: [docs/]\n`);
  const other = qualityReview(r.dir, ['--base', base], { GORI_CLAUDE_BIN: fake.bin });
  assert.equal(other.status, 2, '挙げていないパスは止まる: ' + other.out);
  assert.throws(() => fake.note(), 'レビュアーが起動された');
  writeFileSync(yml, readFileSync(yml, 'utf8').replace('[docs/]', '[docs/, data/]'));
  const ok = qualityReview(r.dir, ['--base', base], { GORI_CLAUDE_BIN: fake.bin });
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /stale_names_exempt（docs\/、data\/）の下に 2 か所残っている。数えない。/);
  assert.equal(verdictsIn(r.dir, r.head()).length, 1);
});

test('作業ツリーに未コミットの変更があるか、commit が main の先端を含まなければ、レビュアーを起動せず 2 で止まる', () => {
  const r = workRepo();
  const fake = fakeClaude('pass', { kind: 'quality' });
  const old = qualityReview(r.dir, ['--sha', 'HEAD~1'], { GORI_CLAUDE_BIN: fake.bin });
  assert.equal(old.status, 2, old.out);
  assert.match(old.out, /の先端 [0-9a-f]{40} を含まない.*quality-review --task \S+ --base/);
  writeFileSync(join(r.dir, 'untracked.txt'), 'x\n');
  const dirty = qualityReview(r.dir, [], { GORI_CLAUDE_BIN: fake.bin });
  assert.equal(dirty.status, 2, dirty.out);
  assert.match(dirty.out, /未コミットの変更か未追跡のファイルがある.*quality-review --task/);
  assert.throws(() => fake.note(), 'レビュアーが起動された');
  assert.deepEqual(verdictsIn(r.dir, r.head()), []);
});

test('無人の作業（GORI_AUTO）から起動する品質のレビュアーには、金額の上限を付ける', () => {
  const r = workRepo();
  assert.doesNotMatch(qualityReview(r.dir, ['--dry-run']).out, /--max-budget-usd/);
  const fake = fakeClaude('pass', { kind: 'quality' });
  assert.equal(qualityReview(r.dir, [], { GORI_AUTO: '1', GORI_CLAUDE_BIN: fake.bin }).status, 0);
  const args = fake.note().args;
  assert.ok(args.includes('--max-budget-usd'), args.join(' '));
  assert.match(args[args.indexOf('--max-budget-usd') + 1], /^\d+(\.\d+)?$/);
});

test('品質のレビュアーの合格は、種類が品質のレビュー結果として保存され、quality-review は 0 で終わる', () => {
  const r = workRepo();
  const fake = fakeClaude('pass', { kind: 'quality' });
  const res = qualityReview(r.dir, [], { GORI_CLAUDE_BIN: fake.bin });
  assert.equal(res.status, 0, res.out);
  assert.match(res.out, /合格: .*品質のレビューで合格とした/);
  const [v] = stored(r.dir, r.head());
  assert.equal(v.kind, 'quality');
  assert.equal(v.result, 'pass');
  assert.ok(fake.note().args.includes('gori:quality-reviewer'));
});

test('品質のレビュアーの不合格で quality-review は 1 で終わり、指摘を表示する', () => {
  const r = workRepo();
  const res = qualityReview(r.dir, [], { GORI_CLAUDE_BIN: qualityFail(['criteria/smallest-change greet.sh:1 包みが要らない。直に呼ぶ']) });
  assert.equal(res.status, 1, res.out);
  assert.match(res.out, /不合格: .*品質のレビューで不合格とした: criteria\/smallest-change greet\.sh:1/);
});

test('種類が品質でないレビュー結果と、確認できずのレビュー結果を、quality-review は取り込まない', () => {
  for (const bin of [
    fakeClaude('pass').bin,
    fakeClaude('pass', { raw: { kind: 'quality', result: 'unverified', evidence: ['e'], findings: ['f'] } }).bin,
  ]) {
    const r = workRepo();
    const res = qualityReview(r.dir, [], { GORI_CLAUDE_BIN: bin });
    assert.equal(res.status, 3, res.out);
    assert.match(res.out, /取り込まないレビュー結果: /);
    assert.deepEqual(verdictsIn(r.dir, r.head()), []);
  }
});

test('受け入れのレビューは、種類が品質のレビュー結果を取り込まない', () => {
  const r = workRepo();
  const res = review(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass', { kind: 'quality' }).bin });
  assert.equal(res.status, 3, res.out);
  assert.match(res.out, /取り込まないレビュー結果: .*kind が quality/);
  assert.deepEqual(verdictsIn(r.dir, r.head()), []);
});

test('前回の品質の結果が不合格なら、その指摘が次の品質の依頼文に入り、受け入れの結果の指摘は入らない', () => {
  const r = workRepo();
  assert.ok(!qualityReview(r.dir, ['--dry-run']).out.includes(PRIOR));
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass', { raw: { result: 'fail', evidence: ['e'], findings: ['受け入れの指摘'] } }).bin }).status, 1);
  assert.ok(!qualityReview(r.dir, ['--dry-run']).out.includes(PRIOR));
  assert.equal(qualityReview(r.dir, [], { GORI_CLAUDE_BIN: qualityFail(['品質の指摘その一', '品質の指摘その\n二']) }).status, 1);
  const next = qualityReview(r.dir, ['--dry-run']).out;
  assert.ok(next.includes(PRIOR), next);
  assert.ok(next.includes('- 品質の指摘その一') && next.includes('- 品質の指摘その 二'), next);
  assert.ok(next.includes(`git diff ${r.head()}..${r.head()}`), next);
  assert.ok(!next.includes('受け入れの指摘'), next);
});

test('受け入れのレビュー結果が無い間、品質の結果が変わっても verdict check は未レビューのままで、品質の合格が別の合格に替わっても受け入れのレビューの依頼文は変わらない', () => {
  const r = workRepo();
  const pass = (init) => qualityReview(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass', { init, kind: 'quality' }).bin }).status;
  assert.equal(pass('judge-1'), 0);
  attest(r.dir);
  const before = { check: check(r.dir), prompt: reviewRaw(r.dir, ['--dry-run']).out };
  assert.equal(before.check.status, 3, before.check.out);
  assert.ok(before.prompt.includes('# 依頼文'), before.prompt);
  assert.equal(qualityReview(r.dir, [], { GORI_CLAUDE_BIN: qualityFail(['品質の指摘']) }).status, 1);
  assert.deepEqual(check(r.dir), before.check);
  assert.equal(check(r.dir, ['--kind', 'quality']).status, 1);
  assert.equal(pass('judge-2'), 0);
  assert.deepEqual(check(r.dir), before.check);
  assert.equal(reviewRaw(r.dir, ['--dry-run']).out, before.prompt);
  assert.equal(check(r.dir, ['--kind', 'quality']).status, 0);
});

test('受け入れの合格があっても、品質の verdict check は未レビューのままである', () => {
  const r = workRepo({ files: { 'README.md': '# x\n' } });
  assert.equal(review(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass').bin }).status, 0);
  assert.equal(check(r.dir).status, 0);
  const q = check(r.dir, ['--kind', 'quality']);
  assert.equal(q.status, 3, q.out);
  assert.match(q.out, /品質のレビュー結果が無い/);
});

test('--base で依頼文の範囲の起点が変わり、解決できない --base は 2 で断る', () => {
  const r = workRepo();
  writeFileSync(join(r.dir, 'greet.sh'), 'echo "Hello, $1"\n');
  writeFileSync(join(r.dir, 'tests/greet.sh'), 'bash greet.sh x\n');
  r.g('commit', '-q', '-am', 'second');
  const prev = r.g('rev-parse', 'HEAD~1').stdout.trim();
  const res = qualityReview(r.dir, ['--base', 'HEAD~1', '--dry-run']);
  assert.ok(res.out.includes(`git diff ${prev}..${r.head()}`), res.out);
  assert.ok(res.out.includes('--base の指定'), res.out);
  assert.ok(!qualityReview(r.dir, ['--dry-run']).out.includes(`git diff ${prev}..`));
  const bad = qualityReview(r.dir, ['--base', 'no-such-rev', '--dry-run']);
  assert.equal(bad.status, 2, bad.out);
  assert.match(bad.out, /--base no-such-rev を commit に解決できない/);
});

test('--model で、起動の引数と記録の命令のモデルが変わる', () => {
  const r = workRepo();
  const res = qualityReview(r.dir, ['--model', 'some-model', '--dry-run']);
  assert.ok(res.out.includes('"--model" "some-model"'), res.out);
  assert.ok(res.out.includes('--model some-model --kind quality --result pass'), res.out);
});

test('前回の品質の結果が合格なら、それより前の不合格の指摘を次の依頼文に入れない', () => {
  const r = workRepo();
  assert.equal(qualityReview(r.dir, [], { GORI_CLAUDE_BIN: qualityFail(['古い指摘']) }).status, 1);
  assert.equal(qualityReview(r.dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass', { init: 'judge-2', kind: 'quality' }).bin }).status, 0);
  const next = qualityReview(r.dir, ['--dry-run']).out;
  assert.ok(!next.includes(PRIOR) && !next.includes('古い指摘'), next);
});

test('拡張子の無いコードのファイルを消しただけの差分でも、起点の commit の先頭行でコードと見て、レビュアーを起動する', () => {
  const r = workRepo({ files: { run: '#!/bin/sh\necho hi\n' } });
  r.g('rm', '-q', 'run');
  r.g('commit', '-q', '-m', 'remove');
  // コードだけの差分なので、テストを書かない理由の行を置いてから依頼する。
  const a = spawnSync(process.execPath, [LOG, 'add', '--task', ID, '--type', 'no-test', '--why', '使われていない道具を消すだけである'], { cwd: r.dir, encoding: 'utf8', env: cleanEnv() });
  assert.equal(a.status, 0, a.stderr);
  const res = qualityReview(r.dir, ['--base', 'HEAD~1', '--dry-run']);
  assert.equal(res.status, 0, res.out);
  assert.ok(res.out.includes('# 依頼文') && !res.out.includes('不要:'), res.out);
});

test('作業 ID の形でない、判断の記録が無い、start 行が無い、commit を解決できない、読めない引数があるときは、2 で理由を示して止まる', () => {
  const r = workRepo();
  const call = (args) => {
    const p = spawnSync(process.execPath, [QUALITY_REVIEW, ...args], { cwd: r.dir, encoding: 'utf8', env: cleanEnv() });
    return { status: p.status, out: `${p.stdout}${p.stderr}` };
  };
  const cases = [
    [['--task', 'Bad_ID'], /--task には .*作業 ID を渡す/],
    [['--task', '20261103-100001-other', '--dry-run'], /判断の記録が無い/],
    [['--task', ID, '--sha', 'no-such-rev'], /no-such-rev を commit に解決できない/],
    [['--task', ID, 'stray'], /引数 stray を読めない/],
  ];
  for (const [args, re] of cases) {
    const res = call(args);
    assert.equal(res.status, 2, `${args.join(' ')}\n${res.out}`);
    assert.match(res.out, re);
  }
  const audit = join(recordsDir(r.dir), 'audit', `${ID}.tsv`);
  writeFileSync(audit, readFileSync(audit, 'utf8').split('\n').filter((l) => l.split('\t')[2] !== 'start').join('\n'));
  const noStart = call(['--task', ID, '--dry-run']);
  assert.equal(noStart.status, 2, noStart.out);
  assert.match(noStart.out, /start 行が無い/);
});

test('--repo で、作業リポジトリの外から依頼でき、依頼文の範囲にその HEAD が入る', () => {
  const r = workRepo();
  const outside = mkdtempSync(join(tmpdir(), 'gori-quality-outside-'));
  const p = spawnSync(process.execPath, [QUALITY_REVIEW, '--task', ID, '--repo', r.dir, '--dry-run'], { cwd: outside, encoding: 'utf8', env: cleanEnv() });
  assert.equal(p.status, 0, `${p.stdout}${p.stderr}`);
  assert.match(p.stdout, new RegExp(`git diff [0-9a-f]{40}\\.\\.${r.head()}`));
});
