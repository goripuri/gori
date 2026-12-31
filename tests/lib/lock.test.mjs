import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { acquireLock, holder, releaseLock } from '../../tools/lib/lock.mjs';
import { repoRoot } from '../helpers.mjs';

const lockPath = () => join(mkdtempSync(join(tmpdir(), 'gori-lock-')), 'run.lock');

test('同時に取りに来ても、古いロックの有無に関わらず、毎回ちょうど一つが持ち主になる', () => {
  const r = spawnSync(process.execPath, [join(repoRoot, 'tests/formal/lock/reproduce.mjs'), '100', '3'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('取ったロックには持ち主の pid があり、放すまで取れず、放せば消えてまた取れる', () => {
  const f = lockPath();
  assert.equal(acquireLock(f), true);
  assert.equal(holder(f), process.pid);
  assert.equal(acquireLock(f), false);
  releaseLock(f);
  assert.equal(existsSync(f), false);
  assert.equal(acquireLock(f), true);
});

test('空や壊れた中身のロックは、持ち主のいない古いロックとして取り直す', () => {
  for (const text of ['', 'xyz\n']) {
    const f = lockPath();
    writeFileSync(f, text);
    assert.equal(acquireLock(f), true);
    assert.equal(holder(f), process.pid);
  }
});

test('ほかのプロセスのロックは、放さない', () => {
  const f = lockPath();
  writeFileSync(f, `${process.ppid}\n`);
  assert.equal(acquireLock(f), false);
  releaseLock(f);
  assert.equal(holder(f), process.ppid);
});
