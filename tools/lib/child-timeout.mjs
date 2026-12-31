// 起動した claude（プロセスグループの先頭）を、時間の上限で止める。
// 上限に達すると SIGTERM を送り、5 秒たっても残っていれば SIGKILL を送る。
// 返す timer は、子が終わったときに clearTimeout で止める。timedOut() は、時間切れで止めにかかったかを返す。
export function stopOnTimeout(child, timeoutMs) {
  let timedOut = false;
  const kill = (sig) => {
    try {
      process.kill(-child.pid, sig);
    } catch {
      // 既に終わっている。
    }
  };
  const timer = setTimeout(() => {
    timedOut = true;
    kill('SIGTERM');
    setTimeout(() => kill('SIGKILL'), 5000).unref();
  }, timeoutMs);
  return { timer, timedOut: () => timedOut };
}
