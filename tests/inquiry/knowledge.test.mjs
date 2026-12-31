import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { repoRoot, tempTree } from '../helpers.mjs';

const config = (dir, limit = '2000') => `## 溜めた知識\n\n| 項目 | 値 |\n| --- | --- |\n| 置き場 | ${dir} |\n| 一つのファイルの長さの上限（文字） | ${limit} |\n`;
// 置き場と設定を一時ディレクトリに作る。store が知識の置き場である。
function setup({ limit, dir } = {}) {
  const base = tempTree({ 'store/.keep': '' });
  const store = join(base, 'store');
  writeFileSync(join(base, 'config.md'), config(dir ?? store, limit));
  const run = (args, input = '') => {
    const r = spawnSync(process.execPath, [join(repoRoot, 'tools', 'inquiry', 'knowledge'), ...args, '--config', join(base, 'config.md')], { encoding: 'utf8', input, env: { ...process.env, HOME: base } });
    return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout, lastLine: r.stdout.trimEnd().split('\n').pop() };
  };
  const files = () => readdirSync(store).filter((f) => f !== '.keep').sort();
  return { base, store, run, files, read: (name) => readFileSync(join(store, name), 'utf8') };
}
const now = new Date();
const TODAY = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
const WRITE = ['write', '--topic', '返金の期限', '--source', 'https://example.test/t/1', '--source', 'payments/refund.py', '--verified', '2026-11-01'];

test('write は、置き場に話題の名前のファイルを、題、本文、出どころ、日付だけの形で書く', () => {
  const s = setup();
  const r = s.run(WRITE, '返金は、購入から 30 日以内に受け付ける。\n個別の判断もある。\n');
  assert.equal(r.status, 0, r.out);
  assert.equal(r.lastLine, `FILE=${join(s.store, '返金の期限.md')}`);
  assert.deepEqual(s.files(), ['返金の期限.md']);
  assert.equal(
    s.read('返金の期限.md'),
    '# 返金の期限\n\n返金は、購入から 30 日以内に受け付ける。\n個別の判断もある。\n\n## 根拠の出どころ\n\n- https://example.test/t/1\n- payments/refund.py\n\n## 日付\n\n- 確かめた日：2026-11-01\n- 最後に下書きに使った日：まだ無い\n',
  );
  assert.doesNotMatch(r.out, /30 日以内/);
});

test('確かめた日を省くと、今日の日付を入れる', () => {
  const s = setup();
  assert.equal(s.run(WRITE.slice(0, -2), '本文。\n').status, 0);
  assert.match(s.read('返金の期限.md'), new RegExp(`^- 確かめた日：${TODAY}$`, 'm'));
});

test('同じ話題にもう一度書くと、追記せず、本文、出どころ、確かめた日を置き換え、最後に使った日は引き継ぐ', () => {
  const s = setup();
  assert.equal(s.run(WRITE, '古い本文。\n').status, 0);
  assert.equal(s.run(['used', '--topic', '返金の期限']).status, 0);
  const r = s.run(['write', '--topic', '返金の期限', '--source', 'docs/refund.md', '--verified', '2026-11-20'], '新しい本文。\n');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(s.files(), ['返金の期限.md']);
  assert.equal(
    s.read('返金の期限.md'),
    `# 返金の期限\n\n新しい本文。\n\n## 根拠の出どころ\n\n- docs/refund.md\n\n## 日付\n\n- 確かめた日：2026-11-20\n- 最後に下書きに使った日：${TODAY}\n`,
  );
});

test('used は、最後に下書きに使った日だけを今日に書き換える', () => {
  const s = setup();
  assert.equal(s.run(WRITE, '本文。\n\n- 最後に下書きに使った日：本文の中の行\n').status, 0);
  const before = s.read('返金の期限.md');
  const r = s.run(['used', '--topic', '返金の期限']);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.lastLine, `FILE=${join(s.store, '返金の期限.md')}`);
  assert.equal(s.read('返金の期限.md'), before.replace('- 最後に下書きに使った日：まだ無い', `- 最後に下書きに使った日：${TODAY}`));
});

test('used は、ファイルが無いか、日付の行が無ければ、終了コード 1 で止まり、何も書かない', () => {
  const s = setup();
  assert.equal(s.run(['used', '--topic', '無い話題']).status, 1);
  assert.deepEqual(s.files(), []);
  writeFileSync(join(s.store, '手書き.md'), '# 手書き\n\n本文だけ。\n');
  assert.equal(s.run(['used', '--topic', '手書き']).status, 1);
  assert.equal(s.read('手書き.md'), '# 手書き\n\n本文だけ。\n');
});

test('書いたあとのファイル全体が上限と同じ長さなら書き、一文字でも超えれば終了コード 1 で断ってファイルを変えない', () => {
  // 本文のほかの部分（題、出どころ、日付）は 70 文字なので、本文 30 文字でファイル全体が 100 文字になる。
  const args = ['write', '--topic', '話題', '--source', 'a', '--verified', '2026-11-01'];
  const s = setup({ limit: '100' });
  const fit = s.run(args, `${'あ'.repeat(30)}\n`);
  assert.equal(fit.status, 0, fit.out);
  assert.equal(Array.from(s.read('話題.md')).length, 100);
  const before = s.read('話題.md');
  const over = s.run(args, `${'い'.repeat(31)}\n`);
  assert.equal(over.status, 1, over.out);
  assert.match(over.out, /101 文字.*上限の 100 文字/);
  assert.equal(s.read('話題.md'), before);
  // 新しい話題でも、超える書き込みはファイルを作らない。
  assert.equal(s.run(['write', '--topic', '別の話題', '--source', 'a', '--verified', '2026-11-01'], 'う'.repeat(200)).status, 1);
  assert.deepEqual(s.files(), ['話題.md']);
});

test('置き場が空、相対パス、フォルダが無い、上限が数でない設定は、何が欠けているかを伝えて終了コード 3 で止まる', () => {
  const empty = setup({ dir: '' }).run(WRITE, '本文。\n');
  assert.equal(empty.status, 3, empty.out);
  assert.match(empty.out, /「置き場」が空である/);
  assert.equal(setup({ dir: 'notes/knowledge' }).run(WRITE, '本文。\n').status, 3);
  const missing = setup({ dir: '/no/such/gori-knowledge' }).run(WRITE, '本文。\n');
  assert.equal(missing.status, 3, missing.out);
  assert.match(missing.out, /フォルダ \/no\/such\/gori-knowledge が無い/);
  assert.equal(setup({ limit: 'たくさん' }).run(WRITE, '本文。\n').status, 3);
  assert.equal(setup({ dir: '' }).run(['used', '--topic', '返金の期限']).status, 3);
});

test('置き場が ~/ で始まれば、ホームの下のフォルダに書く', () => {
  const s = setup({ dir: '~/store' });
  const r = s.run(WRITE, '本文。\n');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(s.files(), ['返金の期限.md']);
});

test('出どころが無い、話題が / を含むか . で始まる、本文が空か道具の見出しを含む書き込みは、終了コード 2 で断って何も書かない', () => {
  const s = setup();
  const w = (topic, sources, body) => s.run(['write', '--topic', topic, ...sources.flatMap((x) => ['--source', x])], body).status;
  assert.equal(w('話題', [], '本文。\n'), 2);
  assert.equal(w('上/下', ['a'], '本文。\n'), 2);
  assert.equal(w('../外', ['a'], '本文。\n'), 2);
  assert.equal(w('.隠し', ['a'], '本文。\n'), 2);
  assert.equal(w('話題', ['a'], ' \n'), 2);
  assert.equal(w('話題', ['a'], '本文。\n\n## 根拠の出どころ\n\n- 偽\n'), 2);
  assert.equal(w('話題', ['a'], '本文。\n\n## 日付 \n'), 2);
  assert.equal(s.run(['write', '--topic', '話題', '--source', 'a', '--verified', '11月1日'], '本文。\n').status, 2);
  assert.equal(s.run(['write', '--source', 'a'], '本文。\n').status, 2);
  assert.equal(s.run(['append', '--topic', '話題'], '本文。\n').status, 2);
  assert.equal(s.run(['write', '--topic', '話題', '--source', 'a', '--asker', '誰か'], '本文。\n').status, 2);
  assert.deepEqual(s.files(), []);
  // 見出しに似ていても、行の全体が見出しでなければ本文として書ける。
  assert.equal(w('話題', ['a'], '### 日付の扱い\n本文。\n'), 0);
});
