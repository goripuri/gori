import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { repoRoot, tempTree } from '../helpers.mjs';
import { classify, matchRatio, rewriteThreshold } from '../../tools/lib/inquiry.mjs';

const config = (value) => `## 下書きと送られた文の差\n\n| 項目 | 値 |\n| --- | --- |\n| ほぼ書き直したとする境目（一致の割合） | ${value} |\n`;
function draftDiff(files, args) {
  const dir = tempTree({ 'config.md': config('0.5'), ...files });
  const r = spawnSync(process.execPath, [join(repoRoot, 'tools', 'inquiry', 'draft-diff'), ...args.map((a) => a.replace('@', `${dir}/`))], { encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout, lastLine: r.stdout.trimEnd().split('\n').pop() };
}
const ARGS = ['--sent', '@sent.txt', '--draft', '@draft.txt', '--config', '@config.md'];
const DRAFT = '返金は、購入から30日以内であれば受け付けています。\n手続きは、管理画面の注文履歴から行えます。\n';

test('同じ文面と、空白と改行だけが違う文面は、そのままに分ける', () => {
  for (const sent of [DRAFT, DRAFT.replace('。\n', '。 '), `\n　${DRAFT.replaceAll('、', '、 ')}\n\n`]) {
    const r = draftDiff({ 'draft.txt': DRAFT, 'sent.txt': sent }, ARGS);
    assert.equal(r.status, 0, r.out);
    assert.equal(r.lastLine, 'RESULT=そのまま');
  }
});

test('一文字でも違えば、そのままではなく、一部を直したに分ける', () => {
  const r = draftDiff({ 'draft.txt': DRAFT, 'sent.txt': DRAFT.replace('30日', '31日') }, ARGS);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.lastLine, 'RESULT=一部を直した');
});

test('一致の割合が境目と同じなら一部を直した、境目より小さければほぼ書き直したに分ける', () => {
  // あいうえ と あいかき は二文字が一致し、割合は 2×2÷8 = 0.5。あかきく は一文字で 0.25。
  const edge = draftDiff({ 'draft.txt': 'あいうえ', 'sent.txt': 'あいかき' }, ARGS);
  assert.equal(edge.lastLine, 'RESULT=一部を直した', edge.out);
  assert.match(edge.stdout, /^RATIO=0\.50 THRESHOLD=0\.5$/m);
  const below = draftDiff({ 'draft.txt': 'あいうえ', 'sent.txt': 'あかきく' }, ARGS);
  assert.equal(below.lastLine, 'RESULT=ほぼ書き直した', below.out);
  assert.match(below.stdout, /^RATIO=0\.25 /m);
});

test('境目は設定から読み、設定の値を変えると分け方が変わる', () => {
  const files = { 'draft.txt': 'あいうえ', 'sent.txt': 'あいかき' };
  assert.equal(draftDiff({ ...files, 'config.md': config('0.6') }, ARGS).lastLine, 'RESULT=ほぼ書き直した');
  assert.equal(draftDiff({ ...files, 'config.md': config('0.4') }, ARGS).lastLine, 'RESULT=一部を直した');
});

test('--config を渡さなければ、リポジトリの config/inquiry の境目を読む', () => {
  const r = draftDiff({ 'draft.txt': 'あいうえ', 'sent.txt': 'あいうか' }, ARGS.slice(0, 4));
  assert.equal(r.status, 0, r.out);
  const threshold = rewriteThreshold(join(repoRoot, 'knowledge', 'config', 'inquiry.md'));
  assert.equal(r.stdout.split('\n')[0], `RATIO=0.75 THRESHOLD=${threshold}`);
});

test('下書きを渡さなければ、設定を読まずに不明を出す', () => {
  const r = draftDiff({ 'sent.txt': DRAFT }, ['--sent', '@sent.txt', '--config', '@no-such.md']);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.stdout, 'RESULT=不明\n');
});

test('文面を出力に出さない', () => {
  const r = draftDiff({ 'draft.txt': DRAFT, 'sent.txt': DRAFT.replace('30日', '31日') }, ARGS);
  assert.doesNotMatch(r.out, /返金|管理画面/);
});

test('設定に境目の行が無い、値が空、値が範囲の外なら、推測せず終了コード 1 で止まる', () => {
  const files = { 'draft.txt': 'あいうえ', 'sent.txt': 'あいかき' };
  for (const text of ['| 項目 | 値 |\n', config(''), config('0'), config('1.5'), config('半分')]) {
    const r = draftDiff({ ...files, 'config.md': text }, ARGS);
    assert.equal(r.status, 1, r.out);
    assert.doesNotMatch(r.stdout, /RESULT=/);
  }
  assert.equal(draftDiff(files, [...ARGS.slice(0, 4), '--config', '@no-such.md']).status, 1);
});

test('送られた文が無い、空、下書きが空、知らないフラグは、終了コード 2 で止まる', () => {
  assert.equal(draftDiff({ 'draft.txt': DRAFT }, ['--draft', '@draft.txt']).status, 2);
  assert.equal(draftDiff({}, ['--sent', '@no-such.txt']).status, 2);
  assert.equal(draftDiff({ 'sent.txt': ' \n' }, ['--sent', '@sent.txt']).status, 2);
  assert.equal(draftDiff({ 'sent.txt': DRAFT, 'draft.txt': '\n' }, ARGS).status, 2);
  assert.equal(draftDiff({ 'sent.txt': DRAFT }, ['--sent', '@sent.txt', '--drft', 'x']).status, 2);
});

test('一致の割合は、続けて一致する箇所だけを数え、足した文と消した文の両方で下がる', () => {
  // あいう と あかいきう は、順を保てば三文字が合うが、続けて合うのは一文字ずつなので、あ と、その右の い、その右の う を数える。
  assert.equal(matchRatio('あいう', 'あかいきう'), 6 / 8);
  // かきあいう と あいうかき は、続けて合ういちばん長い あいう だけを数え、その左右に分かれた かき は数えない。
  assert.equal(matchRatio('かきあいう', 'あいうかき'), 6 / 10);
  assert.equal(matchRatio('あいう', 'あいう'), 1);
  assert.equal(matchRatio('あいう', 'かきく'), 0);
  assert.equal(matchRatio('あいうえ', 'あいうえかきくけ'), 8 / 12);
  assert.equal(matchRatio('あいうえかきくけ', 'あいうえ'), 8 / 12);
  assert.equal(matchRatio('𠮷野家', '𠮷野屋'), 4 / 6);
  assert.deepEqual(classify(undefined, 'あ', 0.5), { kind: '不明' });
});
