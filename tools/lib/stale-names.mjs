// レビューする範囲（base..sha）で消したか名前を変えたファイルの名前が、sha の時点のファイルに残っていないかを探す。
// 消した仕組みの名前がコメントや README に残ったまま判定に出て、レビューが不合格にした事例が続いたため、review がレビュアーを起動する前に走らせる。
// 探す名前は、旧いパス、知識ファイルの参照キー（skills/<id>、procedures/<id> など）、ファイル名の拡張子を除いた部分である。
// ファイル名は、- か _ を含むときだけ探す。log や run のような短い一般の語は、別の意味の一致ばかりになるためである。
// ファイル名は、同じ名前のファイルが sha の時点にどこにも無いときだけ探す。写しだけを消したとき、残した方への参照を数えないためである。
// 消した経緯として残す行は、行の中の印 keep-name で外す。
// 書き換えてはならないファイル（追記専用の台帳、過去のレポート）には印を足せないので、リポジトリごとの repo.yml の stale_names_exempt に挙げたパスの下の行は数えない（exemptPaths）。
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { readYamlFile } from './frontmatter.mjs';
import { escapeRegExp } from './units.mjs';

export const KEEP_MARK = 'keep-name';
export const EXEMPT_KEY = 'stale_names_exempt';

// 記録の場所（gori/repos/<名前>/）の repo.yml が挙げる、数えないパス。キーが無ければ空。リストでなければ投げる（黙って全部を数えない、にしない）。
export function exemptPaths(recordsDir) {
  const yml = join(recordsDir, 'repo.yml');
  if (!existsSync(yml)) return [];
  const node = readYamlFile(yml)[EXEMPT_KEY];
  if (!node) return [];
  if (node.type !== 'list') throw new Error(`${yml}: ${EXEMPT_KEY} は [a/, b/] の形のリストで書く`);
  return node.value.filter(Boolean);
}
// file が、挙げたパスそのものか、その下にあるか。
export const isExempt = (file, exempt) => exempt.some((p) => file === p || file.startsWith(p.endsWith('/') ? p : `${p}/`));
// ファイル名がこれらのときは、置き場所のフォルダの名前をそのファイルの名前とみなす（knowledge/skills/<id>/SKILL.md など）。
const GENERIC = new Set(['SKILL', 'README', 'index']);

const git = (repo, args) => {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : null;
};

// 旧いパスから探す名前を作る。newPath は名前を変えたときの新しいパスで、ファイル名が同じなら移しただけなのでファイル名は探さない。
const stem = (p) => {
  const b = basename(p, extname(p));
  return GENERIC.has(b) ? basename(dirname(p)) : b;
};

export function namesOf(oldPath, newPath = null) {
  const names = new Set([oldPath]);
  const k = /^knowledge\/(skills)\/([^/]+)\/SKILL\.md$/.exec(oldPath) ?? /^knowledge\/([^/]+)\/([^/]+)\.md$/.exec(oldPath);
  if (k && k[2] !== 'index') names.add(`${k[1]}/${k[2]}`);
  const s = stem(oldPath);
  if (/[-_]/.test(s) && (!newPath || stem(newPath) !== s)) names.add(s);
  return [...names];
}

// 範囲で消したか名前を変えたファイルの、探す名前の一覧。
function removedNames(repo, base, sha) {
  // 名前は -z で読む。-z が無いと、git は ASCII でない名前や引用符、タブを含む名前を、引用符で囲んで返す。
  // --name-status -z は「状態、名前」を NUL で区切って並べ、名前を変えたファイルだけ「状態、旧い名前、新しい名前」になる。
  const out = (git(repo, ['diff', '--name-status', '-M', '-z', base, sha]) ?? '').split('\0');
  const kept = new Set((git(repo, ['ls-tree', '-r', '--name-only', '-z', sha]) ?? '').split('\0').filter(Boolean).map(stem));
  const names = [];
  for (let i = 0; out[i]; ) {
    const st = out[i++];
    const from = out[i++];
    const to = st.startsWith('R') ? out[i++] : undefined;
    const found = st === 'D' ? namesOf(from) : st.startsWith('R') ? namesOf(from, to) : [];
    names.push(...found.filter((name) => name !== stem(from) || !kept.has(name)).map((name) => ({ name, from })));
  }
  return names;
}

// sha の時点のファイルで、名前が語として現れ、印の無い行を返す。名前の前後に英数字、-、_ が続く一致は、別の名前の一部なので数えない。
// 一つの行は一件にまとめ、names にその行に残った消したファイルごとの名前を並べる。同じファイルの名前（パス、参照キー、ファイル名）は、最初に当たった一つだけを示す。
export function staleNames(repo, base, sha) {
  const byLine = new Map();
  for (const { name, from } of removedNames(repo, base, sha)) {
    // -z を付けると、一行は「<sha>:<パス>、行番号、行の中身」を NUL で区切った形になり、パスはそのまま返る。
    const out = git(repo, ['grep', '-n', '-I', '-F', '-z', '-e', name, sha]) ?? '';
    const re = new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(name)}(?![A-Za-z0-9_-])`);
    for (const l of out.split('\n').filter(Boolean)) {
      const [at, lineNo, text] = l.split('\0');
      if (text === undefined) continue;
      const file = at.slice(sha.length + 1);
      if (!re.test(text) || text.includes(KEEP_MARK)) continue;
      const key = `${file}:${lineNo}`;
      if (!byLine.has(key)) byLine.set(key, { file, line: Number(lineNo), text: text.trim(), names: [] });
      const hit = byLine.get(key);
      if (!hit.names.some((n) => n.from === from)) hit.names.push({ name, from });
    }
  }
  return [...byLine.values()];
}
