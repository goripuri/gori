import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { repoRoot, tempTree } from '../helpers.mjs';

// 最小の PNG。IHDR、作った命令の名前を持つ tEXt、IEND の三つのチャンクから成る。
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
const png = (maker) =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0])),
    chunk('tEXt', Buffer.from(`maker\0made by ${maker}`, 'latin1')),
    chunk('IEND', Buffer.alloc(0)),
  ]);

// 変換の命令は、-o の次の語のファイルに、自分の名前を持つ PNG（隣の <名前>.png）を写す偽物に差し替える。FAKE_FAIL があれば何も書かずに失敗し、FAKE_NOT_PNG があれば PNG でない中身を書く。
const FAKE = `#!/bin/sh
out=; prev=
for a in "$@"; do [ "$prev" = "-o" ] && out=$a; prev=$a; done
[ -n "$FAKE_FAIL" ] && { echo boom >&2; exit 1; }
[ -n "$FAKE_NOT_PNG" ] && { printf 'not a png' > "$out"; exit 0; }
cp "$0.png" "$out"
`;
function fakeBin(...names) {
  const dir = tempTree(Object.fromEntries(names.map((n) => [n, FAKE])));
  for (const n of names) {
    chmodSync(join(dir, n), 0o755);
    writeFileSync(join(dir, `${n}.png`), png(n));
  }
  return dir;
}
const BOTH = fakeBin('rsvg-convert', 'mmdc');
// 本物の rsvg-convert と mmdc を拾わないよう、PATH は偽物の置き場と /usr/bin:/bin だけにする。
function figure(args, { bin = BOTH, env = {} } = {}) {
  const r = spawnSync(process.execPath, [join(repoRoot, 'tools', 'material', 'figure'), ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, ...env },
  });
  return { status: r.status, out: `${r.stdout}${r.stderr}`, lastLine: r.stdout.trimEnd().split('\n').pop() };
}

test('.svg と .mmd の元の記述から、同じフォルダに同じ名前の .png を作り、最終行に画像のパスを出す', () => {
  const dir = tempTree({ 'a.svg': '<svg/>', 'b.mmd': 'flowchart LR\n' });
  const svg = figure([join(dir, 'a.svg')]);
  assert.equal(svg.status, 0, svg.out);
  assert.equal(svg.lastLine, `IMAGE=${join(dir, 'a.png')}`);
  assert.ok(readFileSync(join(dir, 'a.png'), 'latin1').includes('made by rsvg-convert'));
  const mmd = figure([join(dir, 'b.mmd')]);
  assert.equal(mmd.status, 0, mmd.out);
  assert.equal(mmd.lastLine, `IMAGE=${join(dir, 'b.png')}`);
  assert.ok(readFileSync(join(dir, 'b.png'), 'latin1').includes('made by mmdc'));
});

test('作り直すと、同じ名前の画像が置き換わり、ほかのファイルが増えない', () => {
  const dir = tempTree({ 'a.svg': '<svg/>', 'a.png': 'old' });
  assert.equal(figure([join(dir, 'a.svg')]).status, 0);
  assert.equal(figure([join(dir, 'a.svg')]).status, 0);
  assert.deepEqual(readdirSync(dir).sort(), ['a.png', 'a.svg']);
  assert.ok(readFileSync(join(dir, 'a.png'), 'latin1').includes('made by rsvg-convert'));
});

test('変換の命令が入っていなければ、名前を伝えて終了コード 3 で止まる。mmdc が無くても SVG は作れる', () => {
  const dir = tempTree({ 'a.svg': '<svg/>', 'b.mmd': 'flowchart LR\n' });
  const onlyRsvg = fakeBin('rsvg-convert');
  const mmd = figure([join(dir, 'b.mmd')], { bin: onlyRsvg });
  assert.equal(mmd.status, 3, mmd.out);
  assert.match(mmd.out, /mmdc が入っていない/);
  assert.equal(existsSync(join(dir, 'b.png')), false);
  assert.equal(figure([join(dir, 'a.svg')], { bin: onlyRsvg }).status, 0);
  const svg = figure([join(dir, 'a.svg')], { bin: fakeBin('mmdc') });
  assert.equal(svg.status, 3, svg.out);
  assert.match(svg.out, /rsvg-convert が入っていない/);
});

test('変換が失敗したら終了コード 1 で止まり、古い画像も一時ファイルも残さない', () => {
  const dir = tempTree({ 'a.svg': '<svg/>', 'a.png': 'old' });
  const r = figure([join(dir, 'a.svg')], { env: { FAKE_FAIL: '1' } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /rsvg-convert が .* の変換に失敗した/);
  assert.match(r.out, /boom/);
  assert.deepEqual(readdirSync(dir), ['a.svg']);
});

test('変換の命令が PNG でない中身を書いたら、終了コード 1 で止まり、古い画像も一時ファイルも残さない', () => {
  const dir = tempTree({ 'a.svg': '<svg/>', 'a.png': 'old' });
  const r = figure([join(dir, 'a.svg')], { env: { FAKE_NOT_PNG: '1' } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /PNG を作らなかった/);
  assert.deepEqual(readdirSync(dir), ['a.svg']);
});

test('check は、画像の無い元の記述と、ハッシュの無い画像を挙げ、作り直せば 0 を返す', () => {
  const dir = tempTree({ 'a.svg': '<svg/>', 'sub/b.mmd': 'flowchart LR\n', 'sub/b.png': png('before'), 'c.svg': '<svg/>', 'note.md': 'x' });
  assert.equal(figure([join(dir, 'c.svg')]).status, 0);
  const r = figure(['check', dir]);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, new RegExp(`画像が無い: ${join(dir, 'a.svg')}`));
  assert.match(r.out, new RegExp(`画像が元の記述と合わない: ${join(dir, 'sub', 'b.mmd')}`));
  assert.doesNotMatch(r.out, /c\.svg|note\.md/);
  assert.equal(figure([join(dir, 'a.svg')]).status, 0);
  assert.equal(figure([join(dir, 'sub', 'b.mmd')]).status, 0);
  const ok = figure(['check', dir]);
  assert.equal(ok.status, 0, ok.out);
  assert.equal(ok.out, '');
});

test('事例: checkout で画像が元の記述より先に書かれても、check は 0 を返す。更新時刻の向きに依らない', () => {
  const dir = tempTree({ 'a.svg': '<svg/>' });
  assert.equal(figure([join(dir, 'a.svg')]).status, 0);
  const past = new Date(Date.now() - 60_000);
  for (const older of ['a.png', 'a.svg']) {
    const now = new Date();
    for (const f of ['a.png', 'a.svg']) utimesSync(join(dir, f), f === older ? past : now, f === older ? past : now);
    const r = figure(['check', dir]);
    assert.equal(r.status, 0, `${older} が古いとき: ${r.out}`);
  }
});

test('画像を作ったあとに元の記述の中身を変えると、更新時刻が画像より古くても、check が 1 で挙げる', () => {
  const dir = tempTree({ 'a.svg': '<svg/>' });
  assert.equal(figure([join(dir, 'a.svg')]).status, 0);
  writeFileSync(join(dir, 'a.svg'), '<svg><g/></svg>');
  const past = new Date(Date.now() - 60_000);
  utimesSync(join(dir, 'a.svg'), past, past);
  const r = figure(['check', dir]);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, new RegExp(`画像が元の記述と合わない: ${join(dir, 'a.svg')}`));
});

test('使い方の誤りは終了コード 2 で止まる', () => {
  const dir = tempTree({ 'a.txt': 'x' });
  mkdirSync(join(dir, 'd.svg'));
  for (const args of [[], [join(dir, 'a.txt')], [join(dir, 'none.svg')], [join(dir, 'd.svg')], ['check'], ['check', join(dir, 'none')], ['--help']]) {
    const r = figure(args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.out}`);
  }
});

test('本物の rsvg-convert があれば、SVG から PNG ができる', (t) => {
  if (spawnSync('rsvg-convert', ['--version']).error) return t.skip('rsvg-convert が入っていない');
  const dir = tempTree({ 'a.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"><rect width="16" height="9" fill="#2563eb"/></svg>' });
  const r = spawnSync(process.execPath, [join(repoRoot, 'tools', 'material', 'figure'), join(dir, 'a.svg')], { encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal(readFileSync(join(dir, 'a.png')).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});
