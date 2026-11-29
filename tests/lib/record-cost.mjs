#!/usr/bin/env node
// tests/run.sh が使う、テストの費用（ファイルごとの CPU 秒）の残し方（tools/lib/test-cost.mjs）への入口。
//   record-cost.mjs tree                 作業ツリーの中身の木のハッシュを出す。求められなければ何も出さない
//   record-cost.mjs record <木> <ファイル>  「<ファイル><TAB><CPU 秒>」の行を、記録の場所に残す
// どちらも、求められないときと残せないときに、テストの合否を変えない（理由を標準エラーに一行出して 0 で終わる）。
// 記録の場所を持たない環境（git の外、gori のチェックアウトでない写し）でも、テストは走らせられるようにするためである。
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { goriDir } from '../../tools/lib/audit.mjs';
import { recordCost, workTreeHash } from '../../tools/lib/test-cost.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const [cmd, tree, file] = process.argv.slice(2);
if (cmd === 'tree') {
  const t = workTreeHash(root);
  if (t) console.log(t);
} else if (cmd === 'record' && tree && file) {
  try {
    const { path, total } = recordCost(goriDir(root, { write: true }), tree, readFileSync(file, 'utf8'));
    console.log(`テストの CPU 秒の合計: ${total.toFixed(2)}（木 ${tree.slice(0, 12)}、${path}）`);
  } catch (e) {
    console.error(`テストの CPU 秒を残せなかった（テストの合否は変えない）: ${e.message}`);
  }
} else {
  console.error('使い方: record-cost.mjs tree | record <木> <ファイル>');
  process.exit(2);
}
