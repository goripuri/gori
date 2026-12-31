// 壊し役の設定と、壊し役の要る差分の見分け（docs/design.md の「壊し役」）。
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readYamlFile } from './frontmatter.mjs';
import { isExempt } from './stale-names.mjs';

// 記録の場所の repo.yml に、人間が置くキー。break_paths が無いリポジトリには、壊し役は掛からない。
//   break_paths  製品のコードの置き場所。ここを変えた差分に、壊し役の合格を求める
//   break_guide  操作の道具の使い方を書いた文書（リポジトリの中のパス）
//   break_build  レビューする commit の一時 worktree で、一度だけ走らせる組み立ての命令
//   break_up     壊し役ごとに、アプリを別々に起動する命令。壊し役の名前を環境変数 GORI_BREAK_NAME で受け取る
//   break_down   break_up で起動したものを片付ける命令。同じ環境変数を受け取る
//   break_count  壊し役の数。無ければ DEFAULT_COUNT
const COMMANDS = ['break_guide', 'break_build', 'break_up', 'break_down'];
const DEFAULT_COUNT = 3;

// 設定を読む。break_paths が無ければ null。書き方が誤っていれば投げる（黙って掛からないことにしない）。
export function breakConfig(recordsDir) {
  const yml = join(recordsDir, 'repo.yml');
  const node = existsSync(yml) ? readYamlFile(yml) : {};
  if (!node.break_paths) return null;
  if (node.break_paths.type !== 'list' || node.break_paths.value.length === 0) throw new Error(`${yml}: break_paths は [a/, b/] の形のリストで書く`);
  const missing = COMMANDS.filter((k) => node[k]?.type !== 'scalar' || !node[k].value);
  if (missing.length) throw new Error(`${yml}: break_paths があるのに ${missing.join('、')} が無い`);
  const count = node.break_count?.value ?? String(DEFAULT_COUNT);
  if (!/^[1-9]\d?$/.test(count)) throw new Error(`${yml}: break_count は 1 から 99 の整数で書く`);
  const [guide, build, up, down] = COMMANDS.map((k) => node[k].value);
  return { paths: node.break_paths.value, guide, build, up, down, count: Number(count) };
}

export const needsBreak = (config, changed) => config !== null && changed.some((f) => isExempt(f, config.paths));
