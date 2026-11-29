import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { cleanEnv, LOG, ID, workRepo, review, reviewRaw, fakeClaude } from './review-helpers.mjs';

// コードを変えてテストのファイルを一つも変えていない差分は、no-test 行が無ければ、レビュアーを起動せずに止まる。
const STOP = /コードのファイルを変えたが、テストのファイルを一つも変えていない/;
const noTest = (cwd, why) => spawnSync(process.execPath, [LOG, 'add', '--task', ID, '--type', 'no-test', ...(why === undefined ? [] : ['--why', why])], { cwd, encoding: 'utf8', env: cleanEnv() });

for (const dry of [true, false]) {
  test(`コードだけを変えた差分は、レビュアーを起動せず 2 で止まり、変えたコードのファイルと no-test の書き方を示す（dry-run ${dry}）`, () => {
    const r = workRepo({ files: { 'greet.sh': 'echo hi\n', 'README.md': '# greet\n' } });
    const f = fakeClaude('pass');
    const res = reviewRaw(r.dir, dry ? ['--dry-run'] : [], { GORI_CLAUDE_BIN: f.bin });
    assert.equal(res.status, 2, res.out);
    assert.match(res.out, STOP);
    assert.match(res.out, /^ {2}greet\.sh$/m);
    assert.doesNotMatch(res.out, /^ {2}README\.md$/m);
    assert.match(res.out, /log add --task \S+ --type no-test --why '<テストを書かない理由>'/);
    assert.ok(!existsSync(f.bin.replace(/claude$/, 'note.json')), 'レビュアーが起動した');
    assert.equal(r.g('worktree', 'list').stdout.trim().split('\n').length, 1);
  });
}

test('ASCII でない名前のコードのファイルだけを変えた差分も、テストの無い差分として止まる', () => {
  const res = reviewRaw(workRepo({ files: { '挨拶.sh': 'echo hi\n' } }).dir, ['--dry-run']);
  assert.equal(res.status, 2, res.out);
  assert.match(res.out, STOP);
  assert.match(res.out, /^ {2}挨拶\.sh$/m);
});

test('名前に二重引用符とタブを含むコードのファイルだけを変えた差分も、テストの無い差分として止まる', () => {
  const res = reviewRaw(workRepo({ files: { 'a"b\tc.sh': 'echo hi\n' } }).dir, ['--dry-run']);
  assert.equal(res.status, 2, res.out);
  assert.match(res.out, STOP);
  assert.match(res.out, /^ {2}a"b\tc\.sh$/m);
});

test('拡張子が無く先頭行が #! のファイルはコードとして数え、先頭行が #! でなければ数えない', () => {
  const tool = workRepo({ files: { 'tools/greet': '#!/usr/bin/env bash\necho hi\n' } });
  const res = reviewRaw(tool.dir, ['--dry-run']);
  assert.equal(res.status, 2, res.out);
  assert.match(res.out, /^ {2}tools\/greet$/m);
  const data = workRepo({ files: { 'NOTICE': 'hello\n' } });
  assert.equal(review(data.dir, ['--dry-run']).status, 0);
});

test('多くのコードのファイルを変えたときは、最初の数件と残りの件数を示す', () => {
  const files = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`src/m${i}.go`, 'package m\n']));
  const res = reviewRaw(workRepo({ files }).dir, ['--dry-run']);
  assert.equal(res.status, 2, res.out);
  assert.match(res.out, /ほか 2 件/);
});

test('コードとテストを変えた差分は止まらない', () => {
  const r = workRepo({ files: { 'greet.sh': 'echo hi\n', 'tests/greet.sh': 'bash greet.sh\n' } });
  const res = review(r.dir, ['--dry-run']);
  assert.equal(res.status, 0, res.out);
  assert.doesNotMatch(res.out, STOP);
});

test('テストのファイルを消しても、テストのファイルを変えたと数える', () => {
  const r = workRepo({ files: { 'greet.go': 'package g\n', 'greet_test.go': 'package g\n' } });
  const commit = (msg) => assert.equal(r.g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-am', msg).status, 0);
  writeFileSync(join(r.dir, 'greet.go'), 'package g\n\nfunc A() {}\n');
  commit('code only');
  const only = review(r.dir, ['--dry-run', '--base', 'HEAD~1']);
  assert.equal(only.status, 2, only.out);
  assert.match(only.out, STOP);
  writeFileSync(join(r.dir, 'greet.go'), 'package g\n\nfunc B() {}\n');
  r.g('rm', '-q', 'greet_test.go');
  commit('code and drop test');
  const res = review(r.dir, ['--dry-run', '--base', 'HEAD~1']);
  assert.equal(res.status, 0, res.out);
});

test('文書と設定だけを変えた差分は止まらない', () => {
  const r = workRepo({ files: { 'README.md': '# greet\n', 'config.toml': 'a = 1\n' } });
  const res = review(r.dir, ['--dry-run']);
  assert.equal(res.status, 0, res.out);
});

test('no-test 行があれば、コードだけを変えた差分も止まらない', () => {
  const r = workRepo();
  assert.equal(reviewRaw(r.dir, ['--dry-run']).status, 2);
  const a = noTest(r.dir, '振る舞いを変えないリファクタリングである');
  assert.equal(a.status, 0, a.stderr);
  const res = review(r.dir, ['--dry-run']);
  assert.equal(res.status, 0, res.out);
  assert.doesNotMatch(res.out, STOP);
});
