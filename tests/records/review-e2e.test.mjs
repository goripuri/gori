import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { recordsDir, testGori } from '../helpers.mjs';
import { cleanEnv, LOG, ID, approve, workRepo, review, reviewRaw, fakeClaude, poolItem } from './review-helpers.mjs';

// --e2e: review がサンドボックスの外で E2E を走らせ、結果をレビュアーに渡す。
function withE2E(script) {
  const r = workRepo();
  mkdirSync(join(r.dir, 'tests', 'e2e'), { recursive: true });
  writeFileSync(join(r.dir, 'tests', 'e2e', 'probe.sh'), script);
  r.g('add', '-A');
  r.g('commit', '-q', '-m', 'e2e');
  return r;
}
const PROBE = `echo "pwd=$(pwd -P)"
echo "tree-dirty=$(test -e dirty.txt && echo yes || echo no)"
echo "env GIT_DIR=\${GIT_DIR-unset} SID=\${CLAUDE_CODE_SESSION_ID-unset} SID2=\${CLAUDE_SESSION_ID-unset} CHILD=\${CLAUDE_CODE_CHILD_SESSION-unset} WORK=\${GORI_WORK_REPO-unset} OUTBOX=\${GORI_VERDICT_OUTBOX-unset}"
echo "to-stderr" >&2
exit 3
`;

test('--e2e: レビューする commit の別の worktree で、環境を掃除して実行し、依頼文に節が入り、全出力がレビュアーの worktree にある', () => {
  const r = withE2E(PROBE);
  // 作業者の作業ツリーにだけあるファイル（verdict record の dirty 検査に掛からないよう exclude に入れる）
  writeFileSync(join(r.dir, '.git', 'info', 'exclude'), 'dirty.txt\n');
  writeFileSync(join(r.dir, 'dirty.txt'), 'x');
  const f = fakeClaude('pass');
  const res = review(r.dir, ['--e2e', 'tests/e2e/probe.sh'], {
    GORI_CLAUDE_BIN: f.bin, CLAUDE_CODE_SESSION_ID: 'worker-1', CLAUDE_SESSION_ID: 'w2', CLAUDE_CODE_CHILD_SESSION: '1',
    GIT_AUTHOR_NAME: 'x', GORI_VERDICT_OUTBOX: '/nonexistent',
  });
  assert.equal(res.status, 0, res.out);
  const n = f.note();
  assert.ok(n.prompt.includes('## review がサンドボックスの外で実行した E2E'));
  assert.ok(n.prompt.includes('tests/e2e/probe.sh'));
  assert.ok(n.prompt.includes('終了コード: 3'), n.prompt);
  assert.ok(n.prompt.includes(`git diff ${r.g('rev-list', '--max-parents=0', 'HEAD').stdout.trim()}..${r.head()} -- tests/e2e/probe.sh`));
  const logPath = /全出力（標準出力と標準エラー）のファイル: (\S+)/.exec(n.prompt)[1];
  assert.ok(logPath.endsWith('/.gori-e2e/tests__e2e__probe.sh.log'), logPath);
  assert.equal(n.e2eLogs.length, 1, 'レビュアーの起動時に、その worktree の .gori-e2e/ に全出力のファイルがある');
  assert.ok(n.e2eLogs[0][1].includes('to-stderr') && n.e2eLogs[0][1].includes('tree-dirty=no'));
  const copies = readdirSync(join(recordsDir(r.dir), 'reviews')).filter((x) => x.endsWith('.log'));
  assert.equal(copies.length, 1);
  const log = readFileSync(join(recordsDir(r.dir), 'reviews', copies[0]), 'utf8');
  assert.ok(log.includes('tree-dirty=no'), log);
  assert.ok(log.includes('to-stderr'), log);
  assert.ok(log.includes('env GIT_DIR=unset SID=unset SID2=unset CHILD=unset WORK=unset OUTBOX=unset'), log);
  const pwd = /pwd=(\S+)/.exec(log)[1]; // check-public: allow-secret（検査のための偽の値）
  assert.notEqual(pwd, realpathSync(r.dir));
  assert.ok(!n.cwd.includes(pwd) && !pwd.includes(n.cwd.split('/').pop()));
  assert.ok(!existsSync(pwd), 'E2E 用の worktree が残っている');
  assert.equal(r.g('worktree', 'list').stdout.trim().split('\n').length, 1);
});

test('--e2e: zsh の shebang と zsh 専用の構文のスクリプトは zsh で走り、依頼文の節に終了コード 0 で載る', { skip: spawnSync('zsh', ['-c', 'true']).status !== 0 && 'zsh が無い' }, () => {
  const r = withE2E('#!/usr/bin/env zsh\nx=abc\necho "up=${(U)x}"\n');
  const f = fakeClaude('pass');
  const res = review(r.dir, ['--e2e', 'tests/e2e/probe.sh'], { GORI_CLAUDE_BIN: f.bin });
  assert.equal(res.status, 0, res.out);
  assert.ok(f.note().prompt.includes('終了コード: 0'), f.note().prompt);
  assert.ok(f.note().e2eLogs[0][1].includes('up=ABC'));
});

test('--e2e: shebang の解釈器の引数（#!/bin/bash -e の -e）も渡り、失敗したコマンドで止まる', () => {
  const r = withE2E('#!/bin/bash -e\necho before\nfalse\necho after\n');
  const f = fakeClaude('pass');
  const res = review(r.dir, ['--e2e', 'tests/e2e/probe.sh'], { GORI_CLAUDE_BIN: f.bin });
  assert.equal(res.status, 0, res.out);
  assert.ok(f.note().prompt.includes('終了コード: 1'), f.note().prompt);
  const log = f.note().e2eLogs[0][1];
  assert.ok(log.includes('before') && !log.includes('after'), log);
});

test('--e2e: env -S の後ろの引数（#!/usr/bin/env -S zsh -f の -f）も解釈器に渡る', { skip: spawnSync('zsh', ['-c', 'true']).status !== 0 && 'zsh が無い' }, () => {
  const r = withE2E('#!/usr/bin/env -S zsh -f\n[[ -o rcs ]] && echo rcs=on || echo rcs=off\n');
  const f = fakeClaude('pass');
  const res = review(r.dir, ['--e2e', 'tests/e2e/probe.sh'], { GORI_CLAUDE_BIN: f.bin });
  assert.equal(res.status, 0, res.out);
  assert.ok(f.note().e2eLogs[0][1].includes('rcs=off'), f.note().e2eLogs[0][1]);
});

test('--e2e: 知らない解釈器の shebang は、レビュアーを起動せず 0 以外で止まる', () => {
  const r = withE2E('#!/usr/bin/env python3\nprint(1)\n');
  const f = fakeClaude('pass');
  const res = review(r.dir, ['--e2e', 'tests/e2e/probe.sh'], { GORI_CLAUDE_BIN: f.bin });
  assert.notEqual(res.status, 0, res.out);
  assert.ok(res.out.includes('python3'), res.out);
  assert.ok(!existsSync(join(dirname(f.bin), 'note.json')), 'レビュアーが起動された');
});

test('--e2e: スクリプトがレビューする commit に無ければ、レビュアーを起動せず 2', () => {
  const r = withE2E('exit 0\n');
  const f = fakeClaude('pass');
  const res = review(r.dir, ['--e2e', 'tests/e2e/none.sh'], { GORI_CLAUDE_BIN: f.bin });
  assert.equal(res.status, 2, res.out);
  assert.ok(res.out.includes('tests/e2e/none.sh'));
  assert.ok(!existsSync(join(dirname(f.bin), 'note.json')), 'レビュアーが起動された');
});

test('--e2e: 時間の上限を超えたら止めて、その事実を結果に書く', () => {
  // スクリプトは 600 秒眠る。経過時間は、スクリプトが自分で終わるのを待たなかったことだけを見る。負荷で review の準備が延びても落ちない幅にする。
  const r = withE2E('sleep 600\n');
  const f = fakeClaude('pass');
  const t0 = Date.now();
  const res = review(r.dir, ['--e2e', 'tests/e2e/probe.sh'], { GORI_CLAUDE_BIN: f.bin, GORI_E2E_TIMEOUT_SEC: '1' });
  assert.ok(Date.now() - t0 < 600_000);
  assert.equal(res.status, 0, res.out);
  assert.ok(f.note().prompt.includes('時間の上限 1 秒を超えたため止めた'));
  assert.equal(r.g('worktree', 'list').stdout.trim().split('\n').length, 1);
});

test('--e2e: --dry-run は実行する E2E の一覧を出し、実行しない', () => {
  const r = withE2E('touch ran.txt\n');
  const res = review(r.dir, ['--dry-run', '--e2e', 'tests/e2e/probe.sh']);
  assert.equal(res.status, 0, res.out);
  assert.ok(res.out.includes('# 実行する E2E'));
  assert.ok(res.out.includes('- tests/e2e/probe.sh'));
  assert.ok(res.out.includes('## review がサンドボックスの外で実行した E2E'));
  assert.ok(!existsSync(join(recordsDir(r.dir), 'reviews')));
});

// 受け入れ基準が E2E を名指しているのに --e2e が無い依頼は、no-e2e 行が無ければ、レビュアーを起動せずに止まる。
// レビュアーのサンドボックスの中では E2E を走らせられず、確認できずになって往復が一回増えるためである。
const E2E_STOP = /受け入れ基準が E2E を名指しているが、--e2e が渡されていない/;
const logAdd = (cwd, type, ...args) => spawnSync(process.execPath, [LOG, 'add', '--task', ID, '--type', type, ...args], { cwd, encoding: 'utf8', env: cleanEnv() });
// tests/e2e/run.sh のある作業に、受け入れ条件を足して承認を得る。足した accept 行の行番号を返す。
function namesE2E(what, r = withRun()) {
  const a = logAdd(r.dir, 'accept', '--what', what);
  assert.equal(a.status, 0, a.stderr);
  approve(r.dir);
  return { ...r, line: Number(/:(\d+)\s*$/.exec(a.stdout)[1]) };
}
function withRun() {
  const r = workRepo();
  mkdirSync(join(r.dir, 'tests', 'e2e'), { recursive: true });
  writeFileSync(join(r.dir, 'tests', 'e2e', 'run.sh'), 'echo ran\n');
  r.g('add', '-A');
  r.g('commit', '-q', '-m', 'e2e');
  return r;
}

for (const dry of [true, false]) {
  test(`受け入れ条件が「tests/e2e/run.sh が通る」で --e2e の無い依頼は、レビュアーを起動せず 2 で止まり、当たった行と直し方を示す（dry-run ${dry}）`, () => {
    const r = namesE2E('tests/e2e/run.sh が通る');
    const f = fakeClaude('pass');
    const res = reviewRaw(r.dir, dry ? ['--dry-run'] : [], { GORI_CLAUDE_BIN: f.bin });
    assert.equal(res.status, 2, res.out);
    assert.match(res.out, E2E_STOP);
    assert.ok(res.out.includes(`  - 行 ${r.line}: tests/e2e/run.sh が通る`), res.out);
    assert.ok(!res.out.includes('引数があれば Hello'), 'e2e を含まない条件まで示している');
    assert.match(res.out, /review --task \S+ --e2e <相対パス>/);
    assert.match(res.out, /log add --task \S+ --type no-e2e --why '<E2E を走らせない理由>'/);
    assert.ok(!res.out.includes('自己点検の行'), '自己点検の行の検査より後に止まった');
    assert.ok(!existsSync(join(dirname(f.bin), 'note.json')), 'レビュアーが起動された');
    assert.equal(r.g('worktree', 'list').stdout.trim().split('\n').length, 1);
  });
}

test('同じ依頼に --e2e を付けると、この検査では止まらず、レビュアーが起動する', () => {
  const r = namesE2E('tests/e2e/run.sh が通る');
  const f = fakeClaude('pass');
  const res = review(r.dir, ['--e2e', 'tests/e2e/run.sh'], { GORI_CLAUDE_BIN: f.bin });
  assert.equal(res.status, 0, res.out);
  assert.doesNotMatch(res.out, E2E_STOP);
  assert.ok(f.note().prompt.includes('tests/e2e/run.sh が通る'));
  assert.ok(f.note().prompt.includes('終了コード: 0'), f.note().prompt);
});

test('no-e2e 行があれば、--e2e が無くても止まらない。no-e2e は --why を要する', () => {
  const r = namesE2E('文書の E2E の節から古い手順を消す');
  assert.match(reviewRaw(r.dir, ['--dry-run']).out, E2E_STOP);
  const bare = logAdd(r.dir, 'no-e2e');
  assert.equal(bare.status, 2, bare.stderr);
  assert.match(reviewRaw(r.dir, ['--dry-run']).out, E2E_STOP);
  const a = logAdd(r.dir, 'no-e2e', '--why', '文書で E2E に触れるだけで、走らせる E2E が無い');
  assert.equal(a.status, 0, a.stderr);
  const res = review(r.dir, ['--dry-run']);
  assert.equal(res.status, 0, res.out);
  assert.doesNotMatch(res.out, E2E_STOP);
});

test('e2e の語は大文字と小文字を区別せずに当たり、語を含まない条件と、取り下げた条件では止まらない', () => {
  for (const what of ['E2E が通る', 'ブラウザの e2e で確かめる']) {
    const res = reviewRaw(namesE2E(what).dir, ['--dry-run']);
    assert.equal(res.status, 2, res.out);
    assert.match(res.out, E2E_STOP);
  }
  const plain = review(withRun().dir, ['--dry-run']);
  assert.equal(plain.status, 0, plain.out);
  const r = namesE2E('tests/e2e/run.sh が通る');
  assert.equal(logAdd(r.dir, 'fix', '--what', `行 ${r.line} を取り下げ: E2E を要らない方針に変えた`).status, 0);
  approve(r.dir);
  const res = review(r.dir, ['--dry-run']);
  assert.equal(res.status, 0, res.out);
  assert.doesNotMatch(res.out, E2E_STOP);
});

test('accept 行 pool:<ID> の受け入れ条件が e2e を含めば、--e2e の無い依頼は止まり、当たった条件を「行 N#k」で示す', () => {
  const r = workRepo({ accept: false });
  const gori = testGori();
  // 一件の ID が e2e を含んでも、見るのは展開した条件の文である。
  const item = poolItem(gori, r.dir, '- 引数があれば Hello, <引数> を出す\n- tests/e2e/run.sh が通る', { id: '20261108-090000-e2e-greet' });
  const a = logAdd(r.dir, 'accept', '--what', `pool:${item.id}`);
  assert.equal(a.status, 0, a.stderr);
  approve(r.dir);
  const line = Number(/:(\d+)\s*$/.exec(a.stdout)[1]);
  const res = reviewRaw(r.dir, ['--dry-run'], { GORI_ROOT: gori });
  assert.equal(res.status, 2, res.out);
  assert.match(res.out, E2E_STOP);
  assert.ok(res.out.includes(`  - 行 ${line}#2: tests/e2e/run.sh が通る`), res.out);
  assert.ok(!res.out.includes(`行 ${line}#1`), res.out);
  item.put('- 引数があれば Hello, <引数> を出す');
  const plain = review(r.dir, ['--dry-run'], { GORI_ROOT: gori });
  assert.equal(plain.status, 0, plain.out);
});

test('--e2e が無ければ依頼文に E2E の節は入らない', () => {
  const r = workRepo();
  assert.ok(!review(r.dir, ['--dry-run']).out.includes('サンドボックスの外で実行した E2E'));
});
