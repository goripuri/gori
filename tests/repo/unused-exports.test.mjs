import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { repoRoot } from '../helpers.mjs';
import { escapeRegExp } from '../../tools/lib/units.mjs';

// tools/ と tests/ の .mjs の export が、定義したファイルの外のどこかから使われていることを確かめる。
// 刈り込みで、どこからも import されない export が五つ見つかったためである。
// 使われているとは、別のファイルが、定義したファイルを import する文で、その名前を取り込んでいることである。注釈での名指しは数えない。

// text が、名前が base で終わるファイルから取り込む名前の並び（import の { } の中、または * as）を返す。
function importClauses(text, base) {
  const b = escapeRegExp(base);
  const fixed = new RegExp(`import\\s+([^;]*?)\\s+from\\s+['"][^'"]*${b}['"]`, 'g');
  const dynamic = new RegExp(`(?:const|let)\\s+([^=;]*?)=\\s*await import\\([^)]*${b}[^)]*\\)`, 'g');
  return [...text.matchAll(fixed), ...text.matchAll(dynamic)].map((m) => m[1]);
}

// files は、パスから中身への Map。使われていない export を「<パス>: <名前>」の形で返す。
function unusedExports(files) {
  const unused = [];
  for (const [path, text] of files) {
    if (!path.endsWith('.mjs')) continue;
    const clauses = [...files].filter(([other]) => other !== path).flatMap(([, body]) => importClauses(body, basename(path)));
    for (const m of text.matchAll(/^export (?:async )?(?:const|let|function\*?|class) ([A-Za-z_$][\w$]*)/gm)) {
      const name = new RegExp(`(?<![\\w$])${escapeRegExp(m[1])}(?![\\w$])`);
      if (!clauses.some((c) => c.includes('*') || name.test(c))) unused.push(`${path}: ${m[1]}`);
    }
  }
  return unused;
}

test('別のファイルから使われない export を挙げ、使われている export は挙げない', () => {
  const files = new Map([
    ['tools/lib/a.mjs', 'export const used = 1;\nexport function lonely() {}\nconst x = lonely;\n'],
    ['tools/x/run', "import { used } from '../lib/a.mjs';\n"],
    ['tools/lib/b.mjs', 'export const lonely = 2;\nexport const named = 3;\n'],
    ['tools/x/note', '// b.mjs の named を指す注釈\n'],
    ['tests/b.test.mjs', "const { lonely } = await import('../tools/lib/b.mjs');\n"],
  ]);
  assert.deepEqual(unusedExports(files), ['tools/lib/a.mjs: lonely', 'tools/lib/b.mjs: named']);
});

test('tools/ と tests/ の .mjs に、どこからも使われない export が無い', () => {
  const paths = execFileSync('git', ['-C', repoRoot, 'ls-files', '-z', 'tools', 'tests'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  const files = new Map(paths.filter((p) => !/\.(png|svg)$/.test(p)).map((p) => [p, readFileSync(join(repoRoot, p), 'utf8')]));
  assert.deepEqual(unusedExports(files), []);
});
