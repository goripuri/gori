// pid を書いたファイルによる排他と、pid のプロセスの生死の判定。
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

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

// ロックに書かれた持ち主の pid。ロックが無いか、中身が pid でなければ NaN。
export const holder = (lockFile) => {
  try {
    return Number(readFileSync(lockFile, 'utf8').trim() || NaN);
  } catch (e) {
    if (e.code === 'ENOENT') return NaN;
    throw e;
  }
};

// ロックを取れたら真を返す。持ち主が生きていれば偽を返し、生きていなければ古いロックを自分のものに置き換える。
// 読んで、確かめて、書き換える間は、SQLite の排他で他のプロセスを待たせる。間に割り込まれると、二つが持ち主になる。
// OS が、プロセスが終わればこの排他を外すので、途中で終わっても残らない。
export function acquireLock(lockFile) {
  const db = new DatabaseSync(`${lockFile}.db`);
  try {
    db.exec('PRAGMA busy_timeout = 10000; BEGIN EXCLUSIVE');
    if (alive(holder(lockFile))) return false;
    // ロックだけを読む者に、書きかけの中身を見せない。
    writeFileSync(`${lockFile}.new`, `${process.pid}\n`);
    renameSync(`${lockFile}.new`, lockFile);
    return true;
  } finally {
    db.close();
  }
}

// 自分が持ち主のときだけ、ロックを放す。
export function releaseLock(lockFile) {
  if (holder(lockFile) === process.pid) rmSync(lockFile, { force: true });
}
