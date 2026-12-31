import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasCodeOrTest, isCodeFile, isTestFile, untestedCode } from '../../tools/lib/test-files.mjs';

const shebang = () => '#!/usr/bin/env node';
const plain = () => 'hello';

test('プログラムの言語の拡張子のファイルはコードのファイルである', () => {
  for (const f of ['main.go', 'a/b.js', 'x.mjs', 'x.cjs', 'x.ts', 'x.tsx', 'x.jsx', 'x.py', 'x.rb', 'x.rs', 'X.java', 'x.kt', 'x.swift', 'x.sh', 'x.bash', 'x.zsh', 'x.c', 'x.h', 'x.cc', 'x.cpp', 'x.hpp', 'x.cs', 'x.php', 'x.scala', 'x.lua', 'contest.go', 'latest/x.go']) {
    assert.equal(isCodeFile(f), true, f);
  }
});

test('拡張子の無いファイルは、先頭行が #! のときだけコードのファイルである', () => {
  assert.equal(isCodeFile('tools/records/review', shebang), true);
  assert.equal(isCodeFile('tools/records/review', plain), false);
  assert.equal(isCodeFile('Makefile'), false);
  assert.equal(isCodeFile('.bashrc', shebang), true);
});

test('文書、設定、画像はコードのファイルでない', () => {
  for (const f of ['README.md', 'docs/a.md', 'package.json', 'a.yaml', 'a.yml', 'a.toml', 'go.sum', 'package-lock.json', 'Cargo.lock', 'logo.png', 'a.svg', 'a.txt']) {
    assert.equal(isCodeFile(f, shebang), false, f);
  }
});

test('テストのディレクトリの中のファイルとテストの名前の形のファイルはテストのファイルで、コードのファイルに数えない', () => {
  for (const f of ['tests/run.sh', 'test/a.js', 'src/__tests__/a.js', 'spec/a_helper.rb', 'e2e/flow.ts', 'pkg/tests/fixtures/data.json', 'a/b/tests/c/d.go', 'memo_test.go', 'test_memo.py', 'memo_test.py', 'a.test.mjs', 'a.test.ts', 'a.spec.js', 'memo_spec.rb']) {
    assert.equal(isTestFile(f), true, f);
    assert.equal(isCodeFile(f, shebang), false, f);
  }
});

test('test を名前に含むだけのものはテストのファイルでない', () => {
  for (const f of ['latest/x.go', 'contest.go', 'testing/x.go', 'mytests/x.go', 'tests.go', 'attest.mjs', 'test.go', 'spec.js', 'e2e.sh', 'testdata.py']) {
    assert.equal(isTestFile(f), false, f);
  }
});

test('untestedCode は、テストのファイルが一つも無いときだけ、変えたコードのファイルを返す', () => {
  assert.deepEqual(untestedCode(['main.go', 'README.md', 'tools/x'], shebang), ['main.go', 'tools/x']);
  assert.deepEqual(untestedCode(['main.go', 'main_test.go'], shebang), []);
  assert.deepEqual(untestedCode(['README.md', 'config.toml'], shebang), []);
  assert.deepEqual(untestedCode(['tools/x'], plain), []);
  assert.deepEqual(untestedCode([], shebang), []);
});

test('hasCodeOrTest は、コードのファイルかテストのファイルが一つでもあれば真を返す', () => {
  assert.equal(hasCodeOrTest(['README.md', 'main.go'], plain), true);
  assert.equal(hasCodeOrTest(['README.md', 'tests/x.txt'], plain), true);
  assert.equal(hasCodeOrTest(['README.md', 'tools/x'], shebang), true);
  assert.equal(hasCodeOrTest(['README.md', 'tools/x', 'config.toml'], plain), false);
  assert.equal(hasCodeOrTest([], shebang), false);
});
