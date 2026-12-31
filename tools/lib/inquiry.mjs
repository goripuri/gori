// 問い合わせ対応の道具が共有する、設定の読み方と、下書きと送られた文の差の分け方。設計は docs/inquiry.md にある。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const CONFIG_PATH = join('knowledge', 'config', 'inquiry.md');
const THRESHOLD_ITEM = 'ほぼ書き直したとする境目（一致の割合）';

// 「| 項目 | 値 |」の表から、項目の値を読む。行が無ければ undefined、値が空なら空文字を返す。
export function configValue(text, item) {
  for (const line of text.split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length === 4 && cells[0] === '' && cells[3] === '' && cells[1] === item) return cells[2];
  }
  return undefined;
}

// 境目が読めなければ推測せず失敗する。黙って既定値で分けると、導入先が動かした境目と記録の数字が食い違うためである。
export function rewriteThreshold(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new Error(`${path} を読めない: ${e.message}`);
  }
  const raw = configValue(text, THRESHOLD_ITEM);
  if (raw === undefined) throw new Error(`${path} に「| ${THRESHOLD_ITEM} | <値> |」の行がない`);
  const n = Number(raw);
  if (!/^(0(\.\d+)?|1(\.0+)?)$/.test(raw) || !(n > 0)) throw new Error(`${path} の「${THRESHOLD_ITEM}」の値 ${raw || '（空）'} が、0 より大きく 1 以下の数でない`);
  return n;
}

// 空白と改行は比べない。貼り付けや折り返しで変わり、人間が直した箇所ではないためである。
const chars = (s) => Array.from(s.replace(/\s+/gu, ''));

// 一致の割合は、二つの文面に共通する部分の文字数の二倍を、二つの文字数の和で割ったもの。
// 共通する部分は、いちばん長く続けて一致する箇所を取り、その左と右で同じことを繰り返して数える。
// 続けて一致する箇所だけを数えるのは、順を保った一文字ずつの一致まで数えると、書き直した文面でも助詞やかなが偶然に合って割合が上がるためである。
// 文の単位で比べないのは、語尾を一か所直しただけで一文がまるごと変わったと数えられるためである。
export function matchRatio(draft, sent) {
  const a = chars(draft);
  const b = chars(sent);
  if (a.length + b.length === 0) return 1;
  let matched = 0;
  const todo = [[0, a.length, 0, b.length]];
  while (todo.length > 0) {
    const [alo, ahi, blo, bhi] = todo.pop();
    if (alo >= ahi || blo >= bhi) continue;
    // 同じ長さなら、下書きの中で先に現れる箇所、次に送られた文の中で先に現れる箇所を取る。
    let best = 0;
    let bestA = alo;
    let bestB = blo;
    let prev = new Uint32Array(bhi - blo + 1);
    let cur = new Uint32Array(bhi - blo + 1);
    for (let i = alo; i < ahi; i++) {
      for (let j = blo; j < bhi; j++) {
        const k = a[i] === b[j] ? prev[j - blo] + 1 : 0;
        cur[j - blo + 1] = k;
        if (k > best) {
          best = k;
          bestA = i - k + 1;
          bestB = j - k + 1;
        }
      }
      [prev, cur] = [cur, prev];
    }
    if (best === 0) continue;
    matched += best;
    todo.push([alo, bestA, blo, bestB], [bestA + best, ahi, bestB + best, bhi]);
  }
  return (2 * matched) / (a.length + b.length);
}

export const KINDS = { same: 'そのまま', edited: '一部を直した', rewritten: 'ほぼ書き直した', unknown: '不明' };

// draft が undefined なら不明。下書きは保存しないので、会話をまたぐと差が取れない。
export function classify(draft, sent, threshold) {
  if (draft === undefined) return { kind: KINDS.unknown };
  if (chars(draft).join('') === chars(sent).join('')) return { kind: KINDS.same, ratio: 1 };
  const ratio = matchRatio(draft, sent);
  return { kind: ratio < threshold ? KINDS.rewritten : KINDS.edited, ratio };
}

const DIR_ITEM = '置き場';
const LIMIT_ITEM = '一つのファイルの長さの上限（文字）';

// 溜めた知識の置き場と上限を読む。欠けていれば、何が欠けているかを伝えて失敗する。
// 置き場は絶対パスか ~/ で始まるパスだけを受ける。相対パスは、どこから呼ぶかで別のフォルダを指すためである。
export function knowledgeSettings(path, home) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new Error(`${path} を読めない: ${e.message}`);
  }
  const dir = configValue(text, DIR_ITEM);
  if (dir === undefined) throw new Error(`${path} に「| ${DIR_ITEM} | <フォルダ> |」の行がない`);
  if (dir === '') throw new Error(`${path} の「溜めた知識」の表の「${DIR_ITEM}」が空である。知識のファイルを置くフォルダを書く`);
  if (!dir.startsWith('/') && !dir.startsWith('~/')) throw new Error(`${path} の「${DIR_ITEM}」の値 ${dir} が、絶対パスでも ~/ で始まるパスでもない`);
  const raw = configValue(text, LIMIT_ITEM);
  if (raw === undefined) throw new Error(`${path} に「| ${LIMIT_ITEM} | <値> |」の行がない`);
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`${path} の「${LIMIT_ITEM}」の値 ${raw || '（空）'} が、1 以上の整数でない`);
  return { dir: dir.startsWith('~/') ? join(home, dir.slice(2)) : dir, limit: Number(raw) };
}

export const SOURCES_HEADING = '## 根拠の出どころ';
export const DATES_HEADING = '## 日付';
export const NOT_USED = 'まだ無い';
const USED_LINE = /^- 最後に下書きに使った日：(.*)$/m;

// 知識のファイルの形。題、本文、根拠の出どころ、日付だけから成り、誰が尋ねたかと問い合わせの原文を入れる欄を持たない。
export function renderKnowledge({ topic, body, sources, verified, lastUsed }) {
  return `# ${topic}\n\n${body.trim()}\n\n${SOURCES_HEADING}\n\n${sources.map((s) => `- ${s}`).join('\n')}\n\n${DATES_HEADING}\n\n- 確かめた日：${verified}\n- 最後に下書きに使った日：${lastUsed}\n`;
}

// 日付の節の、最後に下書きに使った日。行が無ければ undefined。
export function lastUsedOf(text) {
  const at = text.lastIndexOf(`\n${DATES_HEADING}\n`);
  return at < 0 ? undefined : USED_LINE.exec(text.slice(at))?.[1].trim();
}

export function withLastUsed(text, date) {
  const at = text.lastIndexOf(`\n${DATES_HEADING}\n`);
  if (at < 0 || !USED_LINE.test(text.slice(at))) return undefined;
  return text.slice(0, at) + text.slice(at).replace(USED_LINE, `- 最後に下書きに使った日：${date}`);
}

export const charCount = (text) => Array.from(text).length;
