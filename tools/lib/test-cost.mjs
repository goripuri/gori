// テストのファイルごとの CPU 秒を、走らせた中身の木（tree）のハッシュを鍵にして、記録の場所（gori/repos/<名前>/test-cost/）に残し、引く部品。
// 設計は docs/design.md の「テストの費用の上限」にある。書くのは tests/run.sh（tests/lib/record-cost.mjs を通す）である。
// 鍵を commit の SHA にしないのは、テストを通してから commit する順で値を残すためである。
// 値は、その木で全体のテストが通った印でもある。知識ファイルだけの変更で、tests/lib/select.mjs が全体を走らせ直すかを決めるのに引く。
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readYamlFile } from './frontmatter.mjs';

const TREE = /^[0-9a-f]{40,64}$/;
const costPath = (recordsDir, tree) => join(recordsDir, 'test-cost', `${tree}.tsv`);

// 作業ツリーの今の中身（未 commit の変更と未追跡のファイルを含み、.gitignore に従う）の木のハッシュ。
// 中身を変えずに git add -A で commit すれば、その commit の木と同じ値になる。
// リポジトリの索引とオブジェクトの置き場には書かず、索引の写しと一時の置き場に書く。求められなければ null。
// レビュアーのサンドボックスは元のリポジトリの .git への書き込みを拒む。git add は、中身が変わっていなくても、作った直後の worktree や更新時刻だけ変わったファイルのオブジェクトを書こうとして失敗する。
export function workTreeHash(repo) {
  const tmp = mkdtempSync(join(tmpdir(), 'gori-cost-index-'));
  try {
    const index = join(tmp, 'index');
    const git = (args, env = process.env) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env });
    const real = git(['rev-parse', '--path-format=absolute', '--git-path', 'index', '--git-path', 'objects']);
    if (real.status !== 0) return null;
    const [realIndex, realObjects] = real.stdout.trim().split('\n');
    if (existsSync(realIndex)) {
      // git は、索引が書かれた秒より前に変わったファイルを、中身を読まずに同じとみなす。写しの時刻が新しいと、元の索引と同じ秒に同じ長さで書き換えたファイルを見落とすので、元の時刻に合わせる。
      // 時刻は写す前に読む。間に別の git が索引を書き換えても、時刻が古い側にずれ、読み直しが増えるだけで済む。
      const sec = Math.floor(statSync(realIndex).mtimeMs / 1000);
      copyFileSync(realIndex, index);
      utimesSync(index, sec, sec);
    }
    const objects = join(tmp, 'objects');
    mkdirSync(objects);
    const env = { ...process.env, GIT_INDEX_FILE: index, GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: realObjects };
    if (git(['add', '-A'], env).status !== 0) return null;
    const tree = git(['write-tree'], env);
    return tree.status === 0 && TREE.test(tree.stdout.trim()) ? tree.stdout.trim() : null;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// 「<ファイル><TAB><CPU 秒>」の行を読む。形の崩れは推測で埋めず投げる。
function parseCost(text, file) {
  const files = new Map();
  for (const [i, line] of text.split('\n').entries()) {
    if (line === '') continue;
    const [name, sec, ...extra] = line.split('\t');
    if (!name || extra.length || !/^\d+(\.\d+)?$/.test(sec ?? '')) throw new Error(`${file}:${i + 1}: 「<ファイル><TAB><CPU 秒>」の行として読めない: ${line}`);
    if (files.has(name)) throw new Error(`${file}:${i + 1}: ${name} が二つある`);
    files.set(name, Number(sec));
  }
  if (files.size === 0) throw new Error(`${file}: 値が一行も無い`);
  return files;
}

const total = (files) => Math.round([...files.values()].reduce((a, b) => a + b, 0) * 100) / 100;

// 木の値を残す。同じ木を測り直したら、新しい値で置き換える。返すのは書いたパスと合計。
export function recordCost(recordsDir, tree, text) {
  if (!TREE.test(tree)) throw new Error(`木のハッシュとして読めない: ${tree}`);
  const files = parseCost(text, '(入力)');
  const path = costPath(recordsDir, tree);
  mkdirSync(join(recordsDir, 'test-cost'), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, [...files].map(([f, s]) => `${f}\t${s.toFixed(2)}\n`).join(''));
  renameSync(tmp, path);
  return { path, total: total(files) };
}

// 木の値を引く。無ければ null。返すのは、ファイルごとの CPU 秒（Map）と合計。
export function readCost(recordsDir, tree) {
  const path = costPath(recordsDir, tree);
  if (!existsSync(path)) return null;
  const files = parseCost(readFileSync(path, 'utf8'), path);
  return { files, total: total(files) };
}

// 上限（CPU 秒の合計）は、記録の場所の repo.yml の test_cost_cap に置く。マシンごとの値なので、commit されるファイルには置かない。
// 値を置くのと変えるのは人間で、repo.yml を書き換える。道具は書かない。
// キーが無ければ null。正の数として読めなければ投げる（黙って上限なしにしない）。
const CAP_KEY = 'test_cost_cap';
export function costCap(recordsDir) {
  const yml = join(recordsDir, 'repo.yml');
  if (!existsSync(yml)) return null;
  const node = readYamlFile(yml)[CAP_KEY];
  if (!node) return null;
  if (node.type !== 'scalar' || !/^\d+(\.\d+)?$/.test(node.value) || Number(node.value) <= 0) throw new Error(`${yml}: ${CAP_KEY} は正の数で書く`);
  return Number(node.value);
}

// 対象の変更か。毎回走るテストの中身は tools/ と tests/ の下にある。tests/e2e/ は全体のテストが走らせない。
const affectsCost = (changed) => changed.some((f) => (f.startsWith('tools/') || f.startsWith('tests/')) && !f.startsWith('tests/e2e/'));
// 前の値を祖先から探すときに、さかのぼる commit の数の上限。
const ANCESTORS = 200;
const TOP = 3;
const num = (n) => n.toFixed(2);

// 範囲（base から sha）の変更の前後の、テストの CPU 秒を比べる。review と land が一行で出し（costLine）、上限の検査も同じ値を使う（costBlock）。
// 対象でない変更と、テストの費用を測っていないリポジトリ（記録の場所に test-cost/ も上限も無い）では null を返す。上限（cap か capError）は呼ぶ側が読んで渡す。
// 後の値は sha の木で引く。前の値は base の木で引き、無ければ、base の祖先のうち値のあるいちばん近い commit の値を使う（beforeFrom がその commit、borrowed が祖先から借りたか）。
// どちらも、無ければ null。
function costChange({ repo, recordsDir, base, sha, changed }, { cap, capError }) {
  // 上限を置いたリポジトリは、test-cost/ がまだ無くても、測っているものとして扱う（値の無い変更として止める）。
  if (!affectsCost(changed) || (cap === null && !capError && !existsSync(join(recordsDir, 'test-cost')))) return null;
  const git = (args) => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim() : '';
  };
  const after = readCost(recordsDir, git(['rev-parse', `${sha}^{tree}`]));
  let before = null;
  let beforeFrom = null;
  let borrowed = false;
  for (const [i, line] of git(['log', `--max-count=${ANCESTORS}`, '--format=%H %T', base]).split('\n').entries()) {
    const [commit, tree] = line.split(' ');
    before = tree ? readCost(recordsDir, tree) : null;
    if (before) {
      beforeFrom = commit;
      borrowed = i > 0;
      break;
    }
  }
  return { before, beforeFrom, borrowed, after, cap, capError };
}

// 上限を読む。読めなければ、理由を capError に入れて返す。
function capInfo(recordsDir) {
  try {
    return { cap: costCap(recordsDir), capError: null };
  } catch (e) {
    return { cap: null, capError: e.message };
  }
}

const capOf = (c) => (c.capError ? `上限を読めない（${c.capError}）` : c.cap === null ? '上限 未設定' : `上限 ${num(c.cap)}`);
const fromOf = (c, base) => `${c.beforeFrom.slice(0, 7)}${c.borrowed ? `。起点 ${base.slice(0, 7)} に値が無いので、いちばん近い祖先の値` : ''}`;
// 起点より増えたファイルの上位。
function risen(c) {
  const up = [...c.after.files]
    .map(([f, s]) => [f, s - (c.before.files.get(f) ?? 0)])
    .filter(([, d]) => d >= 0.005)
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP);
  return up.length ? `増えた上位: ${up.map(([f, d]) => `${f} +${num(d)}`).join('、')}` : '';
}

// costChange の結果を、人間と担当が読む一行にする。
// 残した値の形が崩れていても投げず、一行でそう知らせる。land は取り込みの後に呼ぶので、ここで落ちると片付けが飛ぶ。
export function costLine({ base, sha, ...rest }) {
  let c;
  try {
    c = costChange({ base, sha, ...rest }, capInfo(rest.recordsDir));
  } catch (e) {
    return `テストの CPU 秒: 値を読めない（${e.message}）`;
  }
  if (!c) return null;
  if (!c.after) return `テストの CPU 秒: ${sha.slice(0, 7)} の値が無い（引数なしの tests/run.sh を通すと残る）。${c.before ? `前 ${num(c.before.total)}（${fromOf(c, base)}）、` : ''}${capOf(c)}`;
  if (!c.before) return `テストの CPU 秒: 後 ${num(c.after.total)}、前の値が無い、${capOf(c)}`;
  const diff = c.after.total - c.before.total;
  const up = risen(c);
  return `テストの CPU 秒: 前 ${num(c.before.total)}（${fromOf(c, base)}）→ 後 ${num(c.after.total)}、差 ${diff >= 0 ? '+' : ''}${num(diff)}、${capOf(c)}${up ? `。${up}` : ''}`;
}

// 上限の検査。レビュアーを起動してはならない理由の文を、よければ null を返す（tools/lib/reviewer-launch.mjs の rangeNotReviewable が掛ける）。
// 上限が無ければ検査しない。上限があれば、対象の変更は、レビューする commit の木に値があり、その合計が上限を超えないことを要る。
// 超えていても、起点より合計を減らす変更は通す。減らす変更を塞がないためである。
// 上限か値を読めないときは、通さずに止める（黙って検査なしにしない）。retry は、直した後に依頼し直す命令である。
export function costBlock({ base, sha, retry, ...rest }) {
  const yml = join(rest.recordsDir, 'repo.yml');
  const raise = `上限は ${yml} の ${CAP_KEY} で、置くのも変えるのも人間だけである。担当は書き換えず、上げるかを人間に尋ねる`;
  // 上限が無ければ、値を読む前に通す。値のファイルが壊れていても、止めない。
  const limit = capInfo(rest.recordsDir);
  if (limit.cap === null && !limit.capError) return null;
  let c;
  try {
    c = costChange({ base, sha, ...rest }, limit);
  } catch (e) {
    return `テストの CPU 秒の値を読めない（${e.message}）。レビュアーを起動しない。引数なしの tests/run.sh を通して値を残し直してから、${retry} で依頼し直す`;
  }
  if (!c) return null;
  if (c.capError) return `テストの CPU 秒の上限を読めない（${c.capError}）。レビュアーを起動しない。${raise}`;
  if (!c.after) return `commit ${sha} の木に、テストの CPU 秒の値が無い（上限 ${num(c.cap)}）。レビュアーを起動しない。レビューする commit と同じ中身の作業ツリーで、引数なしの tests/run.sh を通して値を残してから、${retry} で依頼し直す`;
  if (c.after.total <= c.cap || (c.before && c.after.total < c.before.total)) return null;
  const up = c.before ? risen(c) : '';
  return `commit ${sha} の全体のテストの CPU 秒の合計 ${num(c.after.total)} が、上限 ${num(c.cap)} を超えている（${c.before ? `前 ${num(c.before.total)}（${fromOf(c, base)}）` : '前の値は無い'}${up ? `。${up}` : ''}）。レビュアーを起動しない。出口は二つである。同じ変更の中で合計を減らし、引数なしの tests/run.sh を通して commit してから、${retry} で依頼し直す。または、人間が上限を上げる。${raise}`;
}
