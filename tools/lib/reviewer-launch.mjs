// レビュアーの起動と、レビュー結果の受け取り。
// 依頼の前の検査と依頼文の組み立ては、呼ぶ側が持つ。ここは、役割の名前、モデル、依頼文を受け取って起動し、結果を確かめて取り込む。
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { answeredAfter, approvalText } from './approvals.mjs';
import { parseArgs } from './args.mjs';
import { SESSION_ENV, TASK_ID, TASK_ID_FORM, auditPath, gitCommonDir, goriDir, kindInfo, ofKind, parseAudit, recordsGori, resolveRepoDir, storeVerdict, taskVerdicts, verdictRow, workerSessions } from './audit.mjs';
import { autoLimits, isAuto } from './auto.mjs';
import { stopLeftovers } from './leftovers.mjs';
import { mainBranch, runGit } from './pool.mjs';
import { EXEMPT_KEY, KEEP_MARK, exemptPaths, isExempt, staleNames } from './stale-names.mjs';
import { untestedCode } from './test-files.mjs';
import { costBlock } from './test-cost.mjs';

const real = (p) => (existsSync(p) ? realpathSync(p) : p);
// 共通ディレクトリが <本体>/.git なら、本体の作業ツリーも塞ぐ。worktree からレビューを依頼しても、人間の作業ツリーに書かせないためである。gori も同じにする。
const mainOf = (common) => (basename(common) === '.git' ? dirname(common) : null);

// 無人の作業から起動するレビュアーに付ける金額の上限（knowledge/config/auto.md）。無人の作業でなければ null。上限を読めなければ投げ、呼ぶ側は起動しない。
function reviewerBudget(goriRoot) {
  if (!isAuto()) return null;
  try {
    return autoLimits(goriRoot)['reviewer-budget-usd'];
  } catch (e) {
    throw new Error(`無人の作業のレビュアーの金額の上限を読めないので、レビュアーを起動しない: ${e.message}`);
  }
}

// 品質のレビューと壊し役の依頼が共に受け取る引数を読み、レビューする commit と、作業の記録を引く。受け取れなければ投げる。
export function reviewTarget(argv, usage) {
  const { flags, positional } = parseArgs(argv, { value: ['task', 'sha', 'base', 'model', 'repo'], bool: ['dry-run'] }, usage);
  if (positional.length) throw new Error(`引数 ${positional.join(' ')} を読めない（フラグの値なら、その前のフラグの綴りを確かめる）\n${usage}`);
  const { task } = flags;
  if (!task || !TASK_ID.test(task)) throw new Error(`--task には ${TASK_ID_FORM} の作業 ID を渡す`);
  const repo = resolveRepoDir(flags.repo, task);
  const sha = runGit(repo, ['rev-parse', '--verify', `${flags.sha ?? 'HEAD'}^{commit}`]);
  if (!sha) throw new Error(`${repo}: ${flags.sha ?? 'HEAD'} を commit に解決できない`);
  const audit = auditPath(repo, task);
  if (!existsSync(audit)) throw new Error(`${audit}: 判断の記録が無い。log start で作業を始めてから依頼する`);
  const numbered = parseAudit(readFileSync(audit, 'utf8')).slice(1);
  const start = numbered.map((r) => r.row).find((r) => r.type === 'start');
  if (!start) throw new Error(`${audit}: start 行が無い`);
  return { flags, task, repo, sha, audit, numbered, start };
}

// レビュアーを起動してよい commit と作業ツリーかを確かめ、だめなら理由の文を、よければ null を返す。retry は、直した後に依頼し直す命令である。
export function notReviewable({ repo, sha, goriRoot, task, retry }) {
  // レビューした commit がそのまま main に fast-forward で入るよう、main の先端を含まない commit はレビューしない。
  // 比べるのはローカルの main、無ければ master である。どちらも無ければ確かめない。
  const mainName = mainBranch(repo);
  if (mainName) {
    const tip = runGit(repo, ['rev-parse', '--verify', `refs/heads/${mainName}^{commit}`]);
    if (spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', tip, sha]).status !== 0) {
      return `commit ${sha} は ${mainName} の先端 ${tip} を含まない。レビューしても取り込むときに載せ直しが要り、レビューをやり直すことになるので、レビュアーを起動しない。${join(goriRoot, 'tools', 'repo', 'sync-main')} --task ${task} で ${mainName} の最新を取り込み、検証をやり直してから ${retry} --base ${mainName} で依頼し直す。レビューを受けた commit を手で書き換えない（criteria/done）`;
    }
  }
  // verdict record は、HEAD をレビューした結果を、作業ツリーが汚れていると dirty-tree で断る（tools/records/verdict）。
  // レビュアーはその作業ツリーを直せないので、確かめ終えた後に断られて一回分が無駄になる。起動する前に同じ条件で止める。
  if (sha === runGit(repo, ['rev-parse', 'HEAD'])) {
    const dirty = (runGit(repo, ['status', '--porcelain']) ?? '').split('\n').filter(Boolean);
    if (dirty.length) {
      const DIRTY_SHOWN = 10;
      return `${repo}: 作業ツリーに未コミットの変更か未追跡のファイルがある（${dirty.length} 件）。レビュー結果を記録できないので、レビュアーを起動しない。commit するか片付けてから、${retry} で依頼し直す:\n${dirty.slice(0, DIRTY_SHOWN).map((l) => `  ${l}`).join('\n')}${dirty.length > DIRTY_SHOWN ? `\n  ほか ${dirty.length - DIRTY_SHOWN} 件` : ''}`;
    }
  }
  return null;
}

// 範囲の差分に、レビュアーを起動する前に道具で見つかる不足があれば理由の文を、無ければ null を返す。
// 受け入れのレビューと品質のレビューの両方が、依頼の前に掛ける。どちらの不足も直すのに commit が要るので、先に依頼する品質のレビューでも止める。
// 品質に合格した後で commit が変わると、品質からやり直しになるためである（docs/design.md の「品質のレビュー」）。
// firstLineOf は tools/lib/test-files.mjs の firstLineIn の返す関数、noTest は判断の記録に no-test 行があるかである。
export function rangeNotReviewable({ repo, sha, base, changed, firstLineOf, noTest, goriRoot, task, retry }) {
  // 範囲で消したか名前を変えたファイルの名前が残っていれば、レビュアーを起動しない（tools/lib/stale-names.mjs）。
  // 旧い名前の消し残しは、レビューで不合格になり往復が一回増えるので、起動する前に見つける。
  // repo.yml が挙げたパス（書き換えてはならないファイル）の行は数えず、件数だけを知らせる。
  const exempt = exemptPaths(goriDir(repo));
  const found = staleNames(repo, base, sha);
  const stale = found.filter((h) => !isExempt(h.file, exempt));
  if (found.length > stale.length) console.error(`消したか名前を変えたファイルの名前が、repo.yml の ${EXEMPT_KEY}（${exempt.join('、')}）の下に ${found.length - stale.length} か所残っている。数えない。`);
  if (stale.length) {
    const SHOWN = 20;
    return `commit ${sha} に、範囲（起点 ${base}）で消したか名前を変えたファイルの名前が ${stale.length} か所残っている。今の形に直して commit してから、${retry} で依頼し直す。消した経緯として残す行は、行の中に印 ${KEEP_MARK} を書けば数えない。レビュアーを起動しない:\n${stale.slice(0, SHOWN).map((h) => `  ${h.file}:${h.line}: ${h.names.map((n) => `${n.name}（${n.from}）`).join('、')}: ${h.text.slice(0, 160)}`).join('\n')}${stale.length > SHOWN ? `\n  ほか ${stale.length - SHOWN} か所` : ''}`;
  }
  // コードを変えてテストのファイルを一つも変えていない差分は、レビュアーを起動しない（判定は tools/lib/test-files.mjs）。
  // 例外は、判断の記録にテストを書かない理由の行（log add --type no-test --why）があるときだけである。
  // 拡張子の無いファイルは、レビューする commit の先頭行の #! でコードと見る。消したファイルは起点の commit の先頭行で見る。
  const code = noTest ? [] : untestedCode(changed, firstLineOf);
  if (code.length) {
    const SHOWN = 5;
    return `commit ${sha} は範囲（起点 ${base}）でコードのファイルを変えたが、テストのファイルを一つも変えていない。レビュアーを起動しない。変えたコードのファイル:\n${code.slice(0, SHOWN).map((f) => `  ${f}`).join('\n')}${code.length > SHOWN ? `\n  ほか ${code.length - SHOWN} 件` : ''}\nテストを足して commit し直すか、テストを書かない理由を残してから、${retry} で依頼し直す:\n  ${join(goriRoot, 'tools', 'records', 'log')} add --task ${task} --type no-test --why '<テストを書かない理由>'`;
  }
  // テストか道具を変えた範囲で、全体のテストの CPU 秒の合計が上限を超えるか、値が無ければ、レビュアーを起動しない（tools/lib/test-cost.mjs。docs/design.md の「テストの費用の上限」）。
  return costBlock({ repo, recordsDir: goriDir(repo), base, sha, changed, retry });
}

// result 行の文。レビュー結果が無いときに、レビュアーが何を言って終わったかを示す。
const resultText = (result) => (typeof result?.result === 'string' ? oneLine(result.result).slice(0, 500) : null);

// result 行が持つ、レビュアーの一回の起動の費用。行が無いか、項目が数でなければ、その項目は null にする。
// トークン数も残すのは、金額が同じでも、入力、キャッシュ、出力のどれが占めるかを比べるためである。
function resultCost(result) {
  const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const ms = num(result?.duration_ms);
  const u = result?.usage;
  return {
    usd: num(result?.total_cost_usd),
    seconds: ms === null ? null : Math.round(ms / 1000),
    turns: num(result?.num_turns),
    tokens: { input: num(u?.input_tokens), cache_write: num(u?.cache_creation_input_tokens), cache_read: num(u?.cache_read_input_tokens), output: num(u?.output_tokens) },
  };
}
const costLine = (c) => {
  const s = (x) => x ?? '-';
  return `レビュアーの費用: ${s(c.usd)} ドル、${s(c.seconds)} 秒、${s(c.turns)} ターン、トークン（入力 ${s(c.tokens.input)}、キャッシュの書き込み ${s(c.tokens.cache_write)}、キャッシュの読み出し ${s(c.tokens.cache_read)}、出力 ${s(c.tokens.output)}）`;
};

// 受け取り口のレビュー結果を確かめる。一つでも合わなければ、どれも取り込まない（同じレビュアーの他のレビュー結果も信じない）。
// cost はこの起動の費用（resultCost）で、取り込むレビュー結果に付ける。レビュアーが書いた cost は使わない。
// kind は依頼したレビューの種類（tools/lib/audit.mjs の KINDS。受け入れなら渡さない）で、種類の違うレビュー結果と、その種類が持たない result（kindInfo）は取り込まない。
function vetOutbox(outboxDir, judgeSession, { task, sha, audit, weight, base, kind, cost }) {
  const names = readdirSync(outboxDir).filter((f) => f.endsWith('.json')).sort();
  const ok = [];
  const bad = [];
  const workers = workerSessions(readFileSync(audit, 'utf8'));
  for (const f of names) {
    let v;
    try {
      v = JSON.parse(readFileSync(join(outboxDir, f), 'utf8'));
    } catch {
      bad.push(`${f}: 読めない`);
      continue;
    }
    const why = [];
    if (v.task !== task) why.push(`task が ${v.task}（依頼は ${task}）`);
    if (v.sha !== sha) why.push(`sha が ${v.sha}（依頼は ${sha}）`);
    const m = /^session:(.+)$/.exec(v.judge ?? '');
    if (!m) why.push(`judge が ${v.judge}（session:<ID> でない）`);
    else if (!judgeSession) why.push('レビュアーの init の session_id が出力に無く、judge を照合できない');
    else if (m[1] !== judgeSession) why.push(`judge が ${v.judge}（レビュアーの init の session_id は ${judgeSession}）`);
    if (m && workers.has(m[1])) why.push(`judge ${v.judge} は判断の記録に作業者として現れる（self-judgment）`);
    if (!ofKind(v, kind)) why.push(`kind が ${v.kind ?? '無い'}（依頼は${kindInfo(kind).review}で、kind は${kind ?? '付けない'}）`);
    if (!kindInfo(kind).results.includes(v.result)) why.push(`result が ${v.result}`);
    else if (v.result === 'pass' && !(Array.isArray(v.evidence) && v.evidence.length)) why.push('pass に evidence が無い');
    else if (['fail', 'unverified'].includes(v.result) && !(Array.isArray(v.findings) && v.findings.length && Array.isArray(v.evidence) && v.evidence.length)) why.push(`${v.result} に findings か evidence が無い`);
    if (v.suggestions !== undefined && !(v.result === 'pass' && Array.isArray(v.suggestions) && v.suggestions.every((s) => typeof s === 'string'))) why.push('suggestions は pass の文字列の配列だけに付く');
    if (why.length) bad.push(`${f}: ${why.join('、')}`);
    else ok.push({ task, sha, judge: v.judge, ...(kind ? { kind } : {}), result: v.result, evidence: v.evidence ?? [], findings: v.findings ?? [], ...(v.suggestions?.length ? { suggestions: v.suggestions } : {}), time: v.time ?? null, model: v.model ?? null, weight, base, cost });
  }
  return { ok, bad };
}

// レビュアーの Bash は OS のサンドボックス（macOS は Seatbelt）で動かす。書き込みを許すのは、レビュアーの一時 worktree（カレントディレクトリ）と、
// レビュー結果の受け取り口（outbox）だけである。作業リポジトリとその git の共通ディレクトリ、記録を置く gori のチェックアウトの全体（作業ツリーと .git）は denyWrite にする。
// gori の全体を塞ぐのは、記録、プール、知識ファイルをまとめて守るためである。レビュアーは gori の道具を読んで動かすだけで、gori の下に書く必要が無い（docs/design.md）。
// Claude Code のサンドボックスは既定で /tmp/claude-<uid> などへの書き込みを許し、denyWrite は allowWrite より強い。
// レビュアーは作業リポジトリに書く必要が無いので、作業リポジトリがどこにあっても、全体を塞いで困らない。
// サンドボックスを起動できなければ failIfUnavailable でレビュアーが起動時に終了し、レビュー結果が無いので未レビュー（3）になる。
// allowUnsandboxedCommands: false は、レビュアーがサンドボックスの外での再実行を試みても無視させる。
// allowLocalBinding は、レビュアーが手元のポートを開け、localhost につなげるようにする（macOS だけに効く）。サーバを立てて確かめる条件が、確認できずにならないためである。
// 外部への通信は拒まれたままである。利用者が手元で動かしているほかのサーバにもつながる（docs/design.md）。
//
// agent は役割の名前（gori:<役割>）である。無人の作業なら、金額の上限を付ける（reviewerBudget）。
// 作業リポジトリの git の共通ディレクトリと、記録を置く gori のチェックアウトとその共通ディレクトリは、repo から求める。求められなければ投げる。
export function reviewerLauncher({ repo, goriRoot, agent, model }) {
  const budget = reviewerBudget(goriRoot);
  // 作業ツリーが課題の worktree なら、共通ディレクトリは作業ツリーとは別の場所になる。
  const workCommon = gitCommonDir(repo);
  if (!workCommon) throw new Error(`${repo}: git の共通ディレクトリを求められない`);
  // 記録は、gori のチェックアウトの git の共通ディレクトリの下の gori/repos/<名前>/ にある。
  const gori = recordsGori();
  const goriCommon = gitCommonDir(gori);
  if (!goriCommon) throw new Error(`${gori}: git の共通ディレクトリを求められない`);
  const bin = process.env.GORI_CLAUDE_BIN || 'claude';
  const denied = [repo, workCommon, mainOf(workCommon), gori, goriCommon, mainOf(goriCommon)].filter(Boolean);
  // 一時ディレクトリが塞ぐ範囲の中にあると、denyWrite がレビュアーの書き込みも塞ぐ。
  const insideRepo = (d) => denied.some((root) => `${real(d)}/`.startsWith(`${real(root)}/`));
  const sandboxSettings = (wtDir, outboxDir) => ({
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      filesystem: { allowWrite: [real(wtDir), real(outboxDir)], denyWrite: [...new Set(denied.map(real))] },
      network: { allowLocalBinding: true },
    },
  });
  const buildArgs = (wtDir, outboxDir) => [
    '-p', '--plugin-dir', goriRoot, '--agent', agent, '--model', model,
    ...(budget === null ? [] : ['--max-budget-usd', String(budget)]),
    '--output-format', 'stream-json', '--verbose', '--allowedTools', 'Read,Grep,Glob,Bash',
    '--settings', JSON.stringify(sandboxSettings(wtDir, outboxDir)),
  ];

  // レビュアーを一つ起動し、受け取り口に書いたレビュー結果を確かめて返す。label は、並行に起動したときに見分ける名前である。
  async function judge(wt, outbox, { label = null, text }, request) {
    // GORI_REVIEWING は、レビュアーのセッションの終わりに抽出を起動しないための印である（レビュー結果の資格には使わない）。
    const env = { ...process.env, GORI_WORK_REPO: repo, GORI_VERDICT_OUTBOX: outbox, GORI_REVIEWING: '1' };
    // レビュアーは自分のセッションの ID を自分で得る。親の ID が漏れて作業者を名乗らないよう消す。
    for (const k of SESSION_ENV) delete env[k];
    const r = await runReviewer(bin, buildArgs(wt, outbox), { cwd: wt, env }, text);
    // レビュアーの出力（セッションの全記録）はファイルに写さない。差分やファイルの中身を含む会話の記録で、
    // Claude Code が自分の記録として既定の期間だけ残すので、gori の下に期限なく残さない（criteria/user-environment）。
    // 端末には、後から Claude Code の記録を引くためのセッション ID と、失敗を調べるための最後の結果の文だけを出す。
    const judgeSession = r.session;
    const cost = resultCost(r.result);
    if (label) console.log(`${label}:`);
    console.log(`レビュアーのセッション: ${judgeSession ?? '（読めない）'}`);
    console.log(costLine(cost));
    if (r.error) console.error(`レビュアーを起動できない: ${r.error.message}`);
    else if (r.status !== 0) console.error(`レビュアーが終了コード ${r.status} で終わった: ${r.stderr.trim()}`);
    return { label, outbox, judgeResult: resultText(r.result), ...vetOutbox(outbox, judgeSession, { ...request, cost }) };
  }

  // レビューする commit の一時 worktree と受け取り口を作り、レビュアーを起動し、受け取り口のレビュー結果を確かめて取り込み、道具の終了コードを返す。
  // prompts は、一時 worktree ができた後に呼ばれて、起動するレビュアーごとの依頼（依頼文 text と、見分ける名前 label）の配列を返す関数である。
  // 二つ以上なら、同じ worktree で並行に起動し、結果を一つにまとめる（mergeVerdicts）。
  // worktree の中で先に走らせるもの（E2E、アプリの起動）は、呼ぶ側がその中で走らせる。after は、レビュアーが終わった後に、worktree を消す前に呼ぶ。
  // 一時 worktree と受け取り口は、起動の前後で失敗しても片付ける。
  async function run({ task, sha, audit, weight, base, kind, prompts, after }) {
    const wt = mkdtempSync(join(tmpdir(), 'gori-review-'));
    const outboxes = [];
    let failure = null;
    let judged = null;
    try {
      if (insideRepo(wt)) throw new Error(`${wt}: 一時ディレクトリが作業リポジトリか gori のチェックアウト、またはその git の共通ディレクトリの中にある。TMPDIR をその外にして実行し直す`);
      const add = spawnSync('git', ['-C', repo, 'worktree', 'add', '--detach', wt, sha], { encoding: 'utf8' });
      if (add.status !== 0) throw new Error(`worktree を作れない: ${add.stderr.trim()}`);
      const requests = await prompts(wt);
      for (const _ of requests) outboxes.push(mkdtempSync(join(tmpdir(), 'gori-outbox-')));
      judged = await Promise.all(requests.map((q, i) => judge(wt, outboxes[i], q, { task, sha, audit, weight, base, kind })));
      keepEvidence(judged, join(goriDir(repo), 'evidence', sha));
    } catch (e) {
      failure = e.message;
    } finally {
      await after?.(wt);
      if (outboxes.length > 0) await stopLeftovers(outboxes);
      spawnSync('git', ['-C', repo, 'worktree', 'remove', '--force', wt], { encoding: 'utf8' });
      rmSync(wt, { recursive: true, force: true });
      for (const o of outboxes) rmSync(o, { recursive: true, force: true });
      spawnSync('git', ['-C', repo, 'worktree', 'prune'], { encoding: 'utf8' });
    }
    return settle({ goriRoot, repo, audit, task, sha, kind }, { failure, judged });
  }

  // --dry-run で示す、起動のコマンドと依頼文。一時 worktree と受け取り口は作る前なので、仮の場所で示す。
  const tmpWt = join(tmpdir(), 'gori-review-<一時>');
  const describe = (prompt) => `# コマンド（依頼文は標準入力で渡す。--settings の worktree と受け取り口は作る前なので仮の場所である）\n${[bin, ...buildArgs(tmpWt, join(tmpdir(), 'gori-outbox-<一時>'))].map((a) => JSON.stringify(a)).join(' ')}\n\n# 依頼文\n${prompt}`;

  return { insideRepo, tmpWt, describe, run };
}

// 改行を空白に畳み、一行にする。
export const oneLine = (t) => String(t ?? '').replace(/\s*\n\s*/g, ' ').trim();

// 前回のレビュー結果を依頼文に渡すときの、道具に依らない部分。who は誰がいつどの commit を見たか、list は指摘の一覧、
// since は前回の commit からの変更の読み方の文（前回の sha が読めなければ空）である。改行は一行に畳む。指摘が改行で依頼文の節を崩さないためである。
export function priorParts(prior, sha) {
  return {
    who: `commit ${oneLine(prior.sha)}、${oneLine(prior.time)}、レビュアー ${oneLine(prior.judge)}`,
    list: prior.findings.map((f) => `- ${oneLine(f)}`).join('\n'),
    since: /^[0-9a-f]{40}$/.test(prior.sha ?? '') ? `前回のレビューからの変更は \`git diff ${prior.sha}..${sha}\` で読める（同じ commit なら差分は無い）。` : '',
  };
}

// 並行に起動したレビュアーの結果を、一つのレビュー結果にまとめる。一つでも不合格なら不合格である。
// レビュアーは、不合格なら初めに不合格とした者、合格なら初めの者にする。どの証拠と指摘が誰のものかは、label で示す。
function mergeVerdicts(judged) {
  const each = judged.map((j) => ({ label: j.label, v: j.ok.at(-1) }));
  const lead = (each.find((e) => e.v.result === 'fail') ?? each[0]).v;
  const all = (field) => each.flatMap(({ label, v }) => (v[field] ?? []).map((t) => `${label}: ${t}`));
  const suggestions = all('suggestions');
  const sum = (pick) => each.reduce((n, { v }) => n + (pick(v.cost) ?? 0), 0);
  const { suggestions: _, ...rest } = lead;
  return {
    ...rest, evidence: all('evidence'), findings: all('findings'),
    ...(lead.result === 'pass' && suggestions.length ? { suggestions } : {}),
    cost: { usd: sum((c) => c.usd), seconds: Math.max(...each.map(({ v }) => v.cost.seconds ?? 0)), turns: sum((c) => c.turns), tokens: Object.fromEntries(Object.keys(lead.cost.tokens).map((k) => [k, sum((c) => c.tokens[k])])) },
  };
}

// レビュアーが受け取り口の evidence/ に置いた証拠のファイル（動画や再現の手順）を、不合格のときだけ記録の場所に写す。
// 合格の証拠は、レビュー結果の文だけで足りる。動画は大きいので、直すのに要るときだけ残す。
function keepEvidence(judged, dir) {
  for (const { label, outbox, ok } of judged) {
    const from = join(outbox, 'evidence');
    if (!ok.some((v) => v.result === 'fail') || !existsSync(from)) continue;
    const to = join(dir, `${new Date().toISOString().replace(/[-:.]/g, '')}${label ? `-${label}` : ''}`);
    cpSync(from, to, { recursive: true });
    // 受け取り口は消えるので、レビュー結果の中のパスを、写した先に書き換える。実体のパス（macOS の /private/var）は /var を含むので先に換える。
    const moved = (t) => t.replaceAll(join(real(outbox), 'evidence'), to).replaceAll(from, to);
    for (const v of ok) {
      v.evidence = v.evidence.map(moved);
      v.findings = v.findings.map(moved);
    }
    console.log(`証拠を残した: ${to}`);
  }
}

// レビュアーを起動し、標準入力に依頼文を渡し、終わったら、セッション ID と最後の result 行と、stderr の先頭を返す。
// 出力はセッションの長さだけ大きくなり、並行に起動すればその数だけ増えるので、全体はためず、要る行だけを残す。
const STDERR_MAX = 500;
async function runReviewer(bin, args, options, text) {
  const child = spawn(bin, args, options);
  const out = { session: null, result: null, stderr: '' };
  child.stderr.setEncoding('utf8').on('data', (d) => { out.stderr = (out.stderr + d).trimStart().slice(0, STDERR_MAX); });
  // 依頼文を読む前に終わる相手では書き込みが失敗するが、終わり方は close で分かる。
  child.stdin.on('error', () => {});
  child.stdin.end(text);
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    const o = jsonLine(line);
    // レビュアーの Bash の出力は tool_result の中にあり、行の最上位には出ない。
    if (o?.type === 'system' && o.subtype === 'init') out.session ??= o.session_id || null;
    if (o?.type === 'result') out.result = o;
  });
  const read = once(lines, 'close');
  const ended = await new Promise((done) => {
    child.on('error', (error) => done({ status: null, error }));
    child.on('close', (status) => done({ status }));
  });
  if (!ended.error) await read;
  return { ...out, ...ended };
}

// stream-json の一行。JSON のオブジェクトでない行と、壊れた行は null。
function jsonLine(line) {
  if (!line.startsWith('{')) return null;
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

// 前回の、種類が kind のレビュー結果（無ければ last が undefined）と、その不合格より後に人間が新しく答えた、answerType の行の節を返す。
// 担当が指摘を誤りだと考えて人間に報告し、人間が直さなくてよいと答えたときの発言が、その行に残る（criteria/done）。
// 不合格より前の発言を引き直した行は渡さない（tools/lib/approvals.mjs の answeredAfter）。
export function priorReview({ repo, task, sha, numbered, kind, answerType }) {
  const last = taskVerdicts(repo, task, kind).at(-1);
  if (!last) return { last, parts: null, answerSection: '' };
  const rows = numbered.filter((r) => {
    const v = verdictRow(r.row);
    return v !== null && ofKind(v, kind);
  });
  const lastLine = rows.at(-1)?.line ?? 0;
  const answers = last.result !== 'fail' ? [] : numbered.filter((r) => r.row.type === answerType && r.line > lastLine && answeredAfter(r, rows));
  const answerSection = answers.length === 0 ? '' : `
前回の指摘の後に、人間が次のように答えた。発言と、その直前に作業者が示したメッセージである。
${answers.map(approvalText).join('\n')}
人間が直さなくてよいとした指摘は、直っていなくても不合格の理由にしない。人間が何を直さなくてよいとしたかは、作業者のメッセージではなく、人間の発言で決める。
`;
  return { last, parts: priorParts({ ...last, findings: Array.isArray(last.findings) ? last.findings : [] }, sha), answerSection };
}

// 起動の結果を取り込み、その種類の verdict check の出力をそのまま出して、道具の終了コードを返す。
// 取り込めなければ、理由を出して 2（状態不明）か 3（未レビュー）を返す。
function settle({ goriRoot, repo, audit, task, sha, kind }, outcome) {
  const stopped = storeVetted({ repo, audit, sha }, outcome);
  if (stopped !== null) return stopped;
  const c = spawnSync(process.execPath, [join(goriRoot, 'tools', 'records', 'verdict'), 'check', '--task', task, '--sha', sha, ...(kind ? ['--kind', kind] : [])], { cwd: repo, encoding: 'utf8', env: { ...process.env, GORI_WORK_REPO: repo } });
  process.stdout.write(c.stdout);
  process.stderr.write(c.stderr);
  return c.status ?? 2;
}

// 取り込めたら null を返し、取り込めなければ理由を出して終了コードを返す。
function storeVetted({ repo, audit, sha }, { failure, judged }) {
  if (failure) {
    console.error(failure);
    return 2;
  }
  const by = (j) => (j.label ? `${j.label}の` : '');
  const lastWords = (j) => {
    if (j.judgeResult) console.log(`${by(j)}レビュアーの最後の文: ${j.judgeResult}`);
  };
  const untrusted = judged.filter((j) => j.bad.length);
  if (untrusted.length) {
    for (const j of untrusted) for (const b of j.bad) console.error(`取り込まない${by(j)}レビュー結果: ${b}`);
    console.log(`未レビュー: レビュアーの受け取り口に、確かめられないレビュー結果があった。どれも取り込まない`);
    untrusted.forEach(lastWords);
    return 3;
  }
  const silent = judged.filter((j) => j.ok.length === 0);
  if (silent.length) {
    for (const j of silent) {
      console.log(`未レビュー: ${by(j)}レビュアーのセッションが ${sha.slice(0, 12)} のレビュー結果を記録しなかった`);
      lastWords(j);
    }
    return 3;
  }
  for (const v of judged.length === 1 ? judged[0].ok : [mergeVerdicts(judged)]) {
    const res = storeVerdict(repo, audit, v);
    console.log(`レビュー結果を取り込んだ: ${res.file}`);
    if (res.violations.length) {
      for (const x of res.violations) console.error(`${audit}:${x.line}: ${x.rule}: ${x.message}`);
      console.error('レビュー結果は取り込んだが、判断の記録への追記が検査に落ちた');
      return 2;
    }
  }
  return null;
}
