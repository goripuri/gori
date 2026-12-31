// レビューの終わりに、レビュアーが残したプロセスだけを止めることを、偽のレビュアーで確かめる。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { alive } from '../../tools/lib/lock.mjs';
import { fakeClaude, review, workRepo } from './review-helpers.mjs';

// レビュアーのサンドボックスの中では、ps を実行できない。
const skip = spawnSync('ps', ['-p', String(process.pid)]).status === 0 ? false : 'ps を実行できない';

const pids = [];
after(() => pids.filter(alive).forEach((p) => process.kill(p, 'SIGKILL')));

const idle = 'setInterval(() => {}, 1000)';
const sleeper = (out) => ['/usr/bin/perl', ['-e', `use POSIX; if ($p = fork) { open F, ">", "${out}"; print F $p; exit } setsid(); exec "/bin/sleep", "600"`]];

// 偽のレビュアーの前に、サンドボックスの中のコマンドが、バックグラウンドのプロセスを残す。
// macOS は、本物と同じく、受け取り口 outbox にだけ書ける Seatbelt の中で起動する。Linux は、環境変数を受け継がせる。
// writable は、利用者の設定が書くことを許しているディレクトリである。
// leave は、起動するものの [コマンド, 引数] である。
function leaving(leave, { outbox = 'process.env.GORI_VERDICT_OUTBOX', writable = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'gori-leaving-'));
  const bin = join(dir, 'claude');
  const out = join(dir, 'pids.json');
  writeFileSync(bin, `#!${process.execPath}
import { spawn, spawnSync } from 'node:child_process';
import { realpathSync, writeFileSync } from 'node:fs';
const outbox = ${outbox};
const profile = \`(version 1)(allow default)(deny file-write*)(allow file-write* (subpath "\${realpathSync(outbox)}") (subpath "${writable || realpathSync(dir)}"))\`;
const pids = ${JSON.stringify(leave(dir))}.map(([bin, args]) => {
  const c = spawn(...(process.platform === 'darwin' ? ['sandbox-exec', ['-p', profile, bin, ...args]] : [bin, args]), { cwd: '/', detached: true, stdio: 'ignore', env: { ...process.env, GORI_VERDICT_OUTBOX: outbox } });
  c.unref();
  return c.pid;
});
writeFileSync(${JSON.stringify(out)}, JSON.stringify(pids));
process.exit(spawnSync(${JSON.stringify(fakeClaude('pass').bin)}, process.argv.slice(2), { stdio: 'inherit' }).status);
`);
  chmodSync(bin, 0o755);
  const left = () => {
    const p = JSON.parse(readFileSync(out, 'utf8'));
    pids.push(...p);
    return p;
  };
  return { bin, dir, left };
}

test('OS に付属のプログラムも、親が終わって別のセッションに移ったものも、終わりの合図を無視するものも止め、合否は変えない', { skip }, () => {
  const f = leaving((dir) => [
    ['/bin/sleep', ['600']],
    [process.execPath, ['-e', `process.on('SIGTERM', () => {}); ${idle}`]],
    sleeper(join(dir, 'orphan')),
  ]);
  const res = review(workRepo().dir, [], { GORI_CLAUDE_BIN: f.bin });
  assert.equal(res.status, 0, res.out);
  const orphan = Number(readFileSync(join(f.dir, 'orphan'), 'utf8'));
  pids.push(orphan);
  // perl は、孤児を残して自分で終わる。
  const left = [...f.left().slice(0, 2), orphan];
  assert.deepEqual(left.filter(alive), []);
  for (const p of left) assert.match(res.out, new RegExp(`レビュアーが残したプロセスを止めた: ${p} `));
});

test('サンドボックスの外のものと、ほかのレビューのレビュアーのものは止めない', { skip }, () => {
  const mine = spawn('/bin/sleep', ['600'], { stdio: 'ignore' });
  pids.push(mine.pid);
  const other = mkdtempSync(join(tmpdir(), 'gori-outbox-'));
  const f = leaving(() => [['/bin/sleep', ['600']]], { outbox: JSON.stringify(other) });
  const res = review(workRepo().dir, [], { GORI_CLAUDE_BIN: f.bin });
  assert.equal(res.status, 0, res.out);
  assert.deepEqual([mine.pid, ...f.left()].filter((p) => !alive(p)), []);
  assert.doesNotMatch(res.out, /残したプロセス|残ったか/);
});

test('利用者の設定で一時ディレクトリの全体に書けて見分けられなければ、止めずに、残したかもしれないと示す', { skip: skip || (process.platform !== 'darwin' && 'macOS の見分け方の限界である') }, () => {
  const f = leaving(() => [['/bin/sleep', ['600']]], { writable: realpathSync(tmpdir()) });
  const res = review(workRepo().dir, [], { GORI_CLAUDE_BIN: f.bin });
  assert.equal(res.status, 0, res.out);
  const [pid] = f.left();
  assert.ok(alive(pid));
  assert.match(res.out, new RegExp(`残したかもしれないプロセスがある.*: ${pid} sleep`));
});

test('プロセスの一覧を読めなければ、残ったかを調べられないと示し、合否は変えない', () => {
  const bin = mkdtempSync(join(tmpdir(), 'gori-no-ps-'));
  for (const name of ['ps', 'osascript']) {
    writeFileSync(join(bin, name), '#!/bin/sh\necho denied >&2\nexit 1\n');
    chmodSync(join(bin, name), 0o755);
  }
  const res = review(workRepo().dir, [], { GORI_CLAUDE_BIN: fakeClaude('pass').bin, PATH: `${bin}:${process.env.PATH}` });
  assert.equal(res.status, 0, res.out);
  if (process.platform !== 'linux') assert.match(res.out, /残ったかを調べられない: .*denied/);
});
