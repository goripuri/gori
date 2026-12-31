import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '../helpers.mjs';

// docs/design.md の「リポジトリの構成」の木に、tools/ の直下のディレクトリと docs/ の下の文書がすべて載っていることを確かめる。
// 道具のディレクトリや文書を足したときに木へ足し忘れ、刈り込みで三つのディレクトリと三つの文書の抜けが見つかったためである。
// 木の行は「<字下げ><名前>  <説明>」の形で読む。tools/ の直下のディレクトリは tools/ の行の下の字下げした行の名前と、docs/ の文書は docs/ の行の説明と照らす。

// 木に載っていないものを返す。doc は docs/design.md の全文、toolDirs は tools/ の直下のディレクトリ名、docs は docs/ の下の文書名。
function missingFromTree(doc, toolDirs, docs) {
  const block = /^## \d+\. リポジトリの構成\n+```\n([\s\S]*?)\n```/m.exec(doc);
  if (!block) return ['「リポジトリの構成」の節のコードブロック'];
  const children = new Set();
  let docsLine = '';
  let top = '';
  for (const line of block[1].split('\n')) {
    const m = /^( *)(\S+)/.exec(line);
    if (!m) continue;
    if (m[1] === '') {
      top = m[2];
      if (top === 'docs/') docsLine = line;
    } else if (top === 'tools/') children.add(m[2]);
  }
  return [
    ...toolDirs.filter((d) => !children.has(`${d}/`)).map((d) => `tools/${d}/`),
    ...docs.filter((d) => !docsLine.includes(d)).map((d) => `docs/${d}`),
  ];
}

// 実物は git ls-files で並べる。無視されるファイルや一時のファイルを数えないためである。
const tracked = (dir) => execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', dir], { cwd: repoRoot, encoding: 'utf8' }).split('\0').filter(Boolean).map((f) => f.split('/'));
const toolDirs = [...new Set(tracked('tools').filter((p) => p.length > 2).map((p) => p[1]))].sort();
const docs = tracked('docs').filter((p) => p.length === 2).map((p) => p[1]).sort();
const doc = readFileSync(join(repoRoot, 'docs', 'design.md'), 'utf8');

test('docs/design.md の構成の木が、tools/ の直下のディレクトリと docs/ の文書をすべて載せている', () => {
  assert.ok(toolDirs.length > 0 && docs.length > 0, 'tools/ の直下のディレクトリか docs/ の文書を並べられない');
  assert.deepEqual(missingFromTree(doc, toolDirs, docs), [], 'docs/design.md の「リポジトリの構成」の木に載っていない。木に行（docs/ の文書は docs/ の行に名前）を足す');
});

test('木から tools/ の直下のディレクトリの行か docs/ の文書の名前を除くと、載っていないものとして挙げる', () => {
  const dir = toolDirs[0];
  const without = doc.split('\n').filter((l) => !l.startsWith(`  ${dir}/`)).join('\n');
  assert.notEqual(without, doc);
  assert.deepEqual(missingFromTree(without, toolDirs, docs), [`tools/${dir}/`]);
  // knowledge/ の下にも同じ名前の行（skills/ など）がありうるので、tools/ の下の行だけを数える。
  const moved = doc.replace(/^tools\/ .*$/m, 'other/            別の木').replace(/^tests\/ .*$/m, 'tools/            道具');
  assert.deepEqual(missingFromTree(moved, toolDirs, docs), toolDirs.map((d) => `tools/${d}/`));
  assert.deepEqual(missingFromTree(doc.replaceAll(docs[0], 'x.md'), toolDirs, docs), [`docs/${docs[0]}`]);
  assert.deepEqual(missingFromTree(doc.replace('. リポジトリの構成', '. 構成'), toolDirs, docs), ['「リポジトリの構成」の節のコードブロック']);
});
