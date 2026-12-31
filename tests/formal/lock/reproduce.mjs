// 実物の tools/lib/lock.mjs を、二つ以上のプロセスから同時に呼び、持ち主が一つに決まらなかった回を数える。
// 使い方: node tests/formal/lock/reproduce.mjs [回数=2000] [プロセス数=2]
// 終了コード: 0 は毎回ちょうど一つが持ち主になる、1 は二つ以上か、一つも無い回がある。
import { fork, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLock } from '../../../tools/lib/lock.mjs';

if (process.send) {
  process.on('message', ({ at, file }) => {
    while (Date.now() < at);
    process.send(acquireLock(file));
  });
  process.send('ready');
} else {
  const [rounds = 2000, count = 2] = process.argv.slice(2).map(Number);
  const dir = mkdtempSync(join(tmpdir(), 'gori-lock-'));
  const kids = Array.from({ length: count }, () => fork(fileURLToPath(import.meta.url)));
  const answer = (kid) => new Promise((resolve) => kid.once('message', resolve));
  await Promise.all(kids.map(answer));
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  let broken = 0;
  for (const stale of [false, true]) {
    let doubled = 0;
    let none = 0;
    for (let r = 0; r < rounds; r++) {
      const file = join(dir, `${stale}-${r}`);
      if (stale) writeFileSync(file, `${gone}\n`);
      const answers = kids.map(answer);
      const at = Date.now() + 3;
      for (const kid of kids) kid.send({ at, file });
      // 誰も放さないので、真が二つ以上なら同時に持ち主である。
      const owners = (await Promise.all(answers)).filter(Boolean).length;
      if (owners > 1) doubled++;
      if (owners === 0) none++;
    }
    console.log(`${stale ? '古いロックがある状態' : 'ロックが無い状態'}から: ${rounds} 回のうち ${doubled} 回、同時に二つ以上が持ち主になり、${none} 回、誰も持ち主にならなかった`);
    broken += doubled + none;
  }
  for (const kid of kids) kid.kill();
  rmSync(dir, { recursive: true, force: true });
  process.exitCode = broken ? 1 : 0;
}
