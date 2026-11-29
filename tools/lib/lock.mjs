// pid を書いたファイルによる排他と、pid のプロセスの生死の判定。
import { readFileSync, rmSync, writeFileSync } from 'node:fs';

// pid のプロセスが生きているか。シグナルを送れないだけ（EPERM）なら、生きている。
export const alive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

// ロックを取れたら真を返す。持ち主が生きていれば取らずに偽を返し、生きていなければ古いロックとして取り除いて取り直す。
export function acquireLock(lockFile) {
  for (let i = 0; i < 3; i++) {
    try {
      writeFileSync(lockFile, `${process.pid}\n`, { flag: 'wx' });
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let held = NaN;
      try {
        held = Number(readFileSync(lockFile, 'utf8').trim());
      } catch {
        continue;
      }
      if (alive(held)) return false;
      rmSync(lockFile, { force: true });
    }
  }
  return false;
}

// 自分が持ち主のときだけ、ロックを放す。
export function releaseLock(lockFile) {
  try {
    if (Number(readFileSync(lockFile, 'utf8').trim()) === process.pid) rmSync(lockFile, { force: true });
  } catch {
    // 既に無い。
  }
}
