// メンバーの状況の把握の道具が共有する、設定の読み方と、動いていない日数の数え方。設計は docs/member-status.md にある。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { configValue } from './inquiry.mjs';

export const CONFIG_PATH = join('knowledge', 'config', 'member-status.md');
const STALL_ITEM = '止まっていると見る日数';

// 日数が読めなければ推測せず失敗する。黙って既定値で拾うと、導入先が動かした値と、出てくる止まりが食い違うためである。
export function stallDays(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (e) {
    throw new Error(`${path} を読めない: ${e.message}`);
  }
  const raw = configValue(text, STALL_ITEM);
  if (raw === undefined) throw new Error(`${path} に「| ${STALL_ITEM} | <値> |」の行がない`);
  if (!/^[1-9]\d*$/.test(raw)) throw new Error(`${path} の「${STALL_ITEM}」の値 ${raw || '（空）'} が、1 以上の整数でない`);
  return Number(raw);
}

// 日時を読む。日付だけ（YYYY-MM-DD）は、動かしているマシンのタイムゾーンの日付として読む。読めなければ undefined を返す。
export function parseMoment(text) {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const date = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : new Date(text);
  if (Number.isNaN(date.getTime())) return undefined;
  if (day && (date.getMonth() !== Number(day[2]) - 1 || date.getDate() !== Number(day[3]))) return undefined;
  return date;
}

// 日付の通し番号。時刻は捨て、動かしているマシンのタイムゾーンの日付で数える。
const dayIndex = (date) => Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
// 通し番号 0 は 1970-01-01 で、木曜である。
const isWeekend = (index) => [0, 6].includes((((index + 4) % 7) + 7) % 7);

// 最後に動いた日の翌日から今日までの日のうち、土曜と日曜でない日の数。祝日は見ない。
// 最後に動いた日が今日より後なら 0 とする。
function idleDays(last, now) {
  const from = dayIndex(last);
  const to = dayIndex(now);
  if (to <= from) return 0;
  const span = to - from;
  let count = Math.floor(span / 7) * 5;
  for (let i = to - (span % 7) + 1; i <= to; i++) if (!isWeekend(i)) count++;
  return count;
}

// 設定の日数以上動いていないものだけを、日数の長い順に並べる。同じ日数なら、最後に動いた日時が古いほうを先にする。
export function stalled(items, now, threshold) {
  return items
    .map(({ id, last }) => ({ id, last, days: idleDays(last, now) }))
    .filter((item) => item.days >= threshold)
    .sort((a, b) => b.days - a.days || a.last.getTime() - b.last.getTime())
    .map(({ id, days }) => ({ id, days }));
}
