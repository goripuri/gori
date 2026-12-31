// レビュアーが起動して残したプロセスを見つけて止める。
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { alive } from './lock.mjs';

const run = (bin, args) => {
  const r = spawnSync(bin, args, { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } });
  if (r.error || !r.stdout) throw new Error(`${bin} を実行できない: ${r.error?.message ?? r.stderr.trim()}`);
  return r.stdout.trimEnd().split('\n');
};

// macOS では、レビュアーのコマンドは、そのレビューだけの受け取り口に書ける Seatbelt のサンドボックスの中で動く。
// 子孫は、親が終わっても、セッションや環境変数を変えても、同じサンドボックスから出られない。
// そこで、受け取り口に書けて、その親のディレクトリに書けないプロセスを選ぶ。
// 利用者の設定が一時ディレクトリの全体に書くことを許していると、レビュアーのものか、ほかのセッションのものかを見分けられない（sure が偽）。
// 受け取り口より前に起動したものは、どちらの場合も選ばない。sure が偽のものからは、一時ディレクトリに書けるサンドボックスで動く OS の常駐のプログラムも除く。
// OS に尋ねる関数 sandbox_check は、無いパスには書けないと答えるので、必ずあるパスを渡す。四つ目以降の引数は可変長で、arm64 ではスタックに置くため、間を埋める。
const CAN_WRITE = `
ObjC.bindFunction('sandbox_check', ['int', ['int', 'char *', 'int64', 'int64', 'int64', 'int64', 'int64', 'int64', 'char *']]);
function run([pids, ...paths]) {
  const can = (pid, path) => ($.sandbox_check(pid, 'file-write-data', 1, 0, 0, 0, 0, 0, path) === 0 ? 1 : 0);
  return pids.split(',').map((pid) => [pid, ...paths.map((path) => can(Number(pid), path))].join(' ')).join('\\n');
}`;
function macProcesses(outboxes) {
  const byPid = new Map(run('ps', ['-U', String(process.getuid()), '-o', 'pid=,lstart=,comm=']).map((l) => {
    const [, pid, started, command] = /^\s*(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(l);
    return [Number(pid), { started: Date.parse(started), command }];
  }));
  const paths = outboxes.map((o) => realpathSync(o));
  const rows = run('osascript', ['-l', 'JavaScript', '-e', CAN_WRITE, [...byPid.keys()].join(','), '/', dirname(paths[0]), ...paths]).map((l) => l.split(' ').map(Number));
  // サンドボックスの外の自分は、どこにも書けると答えるはずである。
  if (!rows.some(([pid, ...can]) => pid === process.pid && can.every(Boolean))) throw new Error('sandbox_check の答えが読めない');
  // ps の起動の時刻は秒までなので、切り捨てて比べる。
  const since = Math.floor(Math.min(...paths.map((p) => statSync(p).birthtimeMs)) / 1000) * 1000;
  return rows.filter(([, root, , ...own]) => !root && own.some(Boolean))
    .map(([pid, , parent]) => ({ pid, ...byPid.get(pid), sure: !parent }))
    .filter((p) => p.started >= since && (p.sure || !/^\/(System|usr\/libexec)\//.test(p.command)))
    .map(({ pid, command, sure }) => ({ pid, name: basename(command), sure }));
}

// Linux のサンドボックス（bubblewrap）は、コマンドが終わると中のプロセスも終わらせる。それでも残ったものは、受け継いだ環境変数で選ぶ。
function linuxProcesses(outboxes) {
  return readdirSync('/proc').filter((n) => /^\d+$/.test(n) && Number(n) !== process.pid).flatMap((pid) => {
    try {
      const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
      return outboxes.some((o) => env.includes(`GORI_VERDICT_OUTBOX=${o}`)) ? [{ pid: Number(pid), name: readFileSync(`/proc/${pid}/comm`, 'utf8').trim(), sure: true }] : [];
    } catch {
      return []; // 終わったか、ほかの利用者のもの。
    }
  });
}
const reviewerProcesses = process.platform === 'linux' ? linuxProcesses : macProcesses;

const GRACE_MS = 3000;
const signal = (list, name) => {
  for (const { pid } of list) {
    try {
      process.kill(pid, name);
    } catch {
      // 既に終わったか、止める権限が無い。残ったかは後で確かめる。
    }
  }
};
async function gone(list) {
  for (const end = Date.now() + GRACE_MS; list.some((p) => alive(p.pid)) && Date.now() < end;) await sleep(50);
}

// 受け取り口 outboxes のレビュアーが残したプロセスを止め、止めたものと、止められなかったものを出力に示す。受け取り口を消す前に呼ぶ。
// 引数には秘密の値がありうるので、示すのは pid と名前だけにする。
// 調べられなければ、レビューの結果は変えず、残ったかが分からないことを示す。
export async function stopLeftovers(outboxes) {
  try {
    const seen = new Map();
    let found;
    // 止める間に起動された子も拾うため、無くなるまで見直す。
    for (let i = 0; i < 3; i++) {
      found = reviewerProcesses(outboxes);
      const left = found.filter((p) => p.sure);
      if (left.length === 0) break;
      for (const p of left) seen.set(p.pid, p.name);
      signal(left, 'SIGTERM');
      await gone(left);
      signal(left.filter((p) => alive(p.pid)), 'SIGKILL');
      await gone(left);
    }
    for (const p of found) if (!p.sure) console.error(`レビュアーが残したかもしれないプロセスがある（見分けられないので止めない）: ${p.pid} ${p.name}`);
    for (const [pid, name] of seen) {
      if (alive(pid)) console.error(`レビュアーが残したプロセスを止められない: ${pid} ${name}`);
      else console.log(`レビュアーが残したプロセスを止めた: ${pid} ${name}`);
    }
  } catch (e) {
    console.error(`レビュアーが起動したプロセスが残ったかを調べられない: ${e.message}`);
  }
}
