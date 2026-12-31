import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { repoRoot, tempTree } from '../helpers.mjs';

const PAGE = join(repoRoot, 'tools', 'material', 'page');
const SHELL = readFileSync(join(repoRoot, 'tools', 'material', 'slides.html'), 'utf8');
const SHELL_SCRIPT = /<script>[\s\S]*?<\/script>/.exec(SHELL)[0];
const MD = `# 経費精算の刷新

- 7 月 1 日に稼働
- **今日決めたいこと**
  各部が担当者を出すことへの[合意](https://example.com/a)

---

## 体制

| 役割 | 担当 |
| --- | --- |
| 責任者 | 経理部長 |

![流れ](flow.png)

2 人 & 1 人で進める
`;
const page = (body, head = '') =>
  `<!doctype html><html><head><title>経費精算の刷新</title><style>p{color:red}</style>${head}</head><body>${body}<nav><button>←</button>1 / 2<button>→</button></nav>${SHELL_SCRIPT}</body></html>`;
// 見せ方と順序を変えた HTML。体制を先に置き、表を定義のリストにし、見出し語を別の要素にしている。
const BODY = `<section><h2>体制</h2><dl><dt>役割</dt><dd>担当</dd><dt>責任者</dt><dd><span class="k">経理</span>部長</dd></dl>
<img src="data:image/png;base64,AAAA" alt="流れ"><p>2 人 &amp; 1 人で進める</p></section>
<!-- 一枚目 -->
<section><h1>経費精算の刷新</h1><ul><li>7 月 1 日に稼働</li></ul>
<div class="lead"><strong>今日決めたいこと</strong></div><p>各部が担当者を出すことへの<a href="https://example.com/a">合意</a></p></section>`;

function check(md, html) {
  const dir = tempTree({ 'a.md': md, 'a.html': html });
  const r = spawnSync(PAGE, ['check', join(dir, 'a.md'), join(dir, 'a.html')], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout };
}

test('見せ方と順序が違っても、かたまりごとの文が同じなら 0 を返す。nav、title、スタイル、スクリプト、注釈の文字は比べない', () => {
  const r = check(MD, page(BODY));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /一致（10 かたまり）/);
});

test('HTML に文を足すと、足した文を挙げて 1 を返す', () => {
  const r = check(MD, page(BODY.replace('</ul>', '<li>準備は順調</li></ul>')));
  assert.equal(r.code, 1);
  assert.match(r.out, /HTML にあって正本に無い: 準備は順調/);
});

test('HTML から文を削ると、削った文を挙げて 1 を返す', () => {
  const r = check(MD, page(BODY.replace('<li>7 月 1 日に稼働</li>', '')));
  assert.equal(r.code, 1);
  assert.match(r.out, /正本にあって HTML に無い: 7月1日に稼働/);
});

test('文を言い換えると、正本の文と HTML の文の両方を挙げる', () => {
  const r = check(MD, page(BODY.replace('7 月 1 日に稼働', '7 月 1 日に稼働する')));
  assert.equal(r.code, 1);
  assert.match(r.out, /正本にあって HTML に無い: 7月1日に稼働\n/);
  assert.match(r.out, /HTML にあって正本に無い: 7月1日に稼働する/);
});

test('一つのかたまりを二つの要素に分けると挙げる', () => {
  const r = check(MD, page(BODY.replace('<li>7 月 1 日に稼働</li>', '<li>7 月 1 日に</li><li>稼働</li>')));
  assert.equal(r.code, 1);
  assert.match(r.out, /HTML にあって正本に無い: 稼働\n/);
});

test('同じ文が正本に一度しか無いのに HTML に二度あると挙げる', () => {
  const r = check(MD, page(BODY.replace('<li>7 月 1 日に稼働</li>', '<li>7 月 1 日に稼働</li><li>7 月 1 日に稼働</li>')));
  assert.equal(r.code, 1);
  assert.match(r.out, /page: 1 件/);
});

test('正本のコードブロックは、中の行をまとめて一つのかたまりとして比べる', () => {
  const md = '# 題\n\n```\na | b\n--- \n- c\n```\n';
  assert.equal(check(md, page('<h1>題</h1><pre>a | b\n--- \n- c</pre>')).code, 0);
  assert.equal(check(md, page('<h1>題</h1><pre>a | b</pre>')).code, 1);
});

test('外のスタイル、スクリプト、画像、フォントの読み込みを挙げて 1 を返す。data: の埋め込みと a の href は挙げない', () => {
  for (const [head, hit] of [
    ['<link rel="stylesheet" href="https://example.com/a.css">', /<link href=https:\/\/example\.com\/a\.css>/],
    ['<script src="a.js"></script>', /<script src=a\.js>/],
    ['<style>@import url("b.css");</style>', /@import/],
    ['<style>@font-face{src:url(https://example.com/f.woff2)}</style>', /url\(https:\/\/example\.com\/f\.woff2\)/],
  ]) {
    const r = check(MD, page(BODY, head));
    assert.equal(r.code, 1, head);
    assert.match(r.out, hit);
    assert.match(r.out, /外のファイルを読み込んでいる/);
  }
  for (const [el, hit] of [
    ['<img srcset="https://example.com/x.png 2x" alt="">', /<img srcset=https:\/\/example\.com\/x\.png 2x>/],
    ['<video poster="p.png"></video>', /<video poster=p\.png>/],
    ['<object data="o.svg"></object>', /<object data=o\.svg>/],
    ['<p style="background:url(bg.png)"></p>', /url\(bg\.png\)/],
    ['<svg><image href="https://example.com/a.png" width="1" height="1"/></svg>', /<image href=https:\/\/example\.com\/a\.png>/],
    ['<svg><image xlink:href="a.png"/></svg>', /<image xlink:href=a\.png>/],
    ['<svg><use href="a.svg#x"/></svg>', /<use href=a\.svg#x>/],
    ['<style>.a{background:image-set("a.png" 1x)}</style>', /image-set\(a\.png\)/],
    ['<style>@import"a.css";</style>', /@import"a\.css"/],
    ['<img srcset="data:image/png;base64,AA 1x, b.png 2x" alt="">', /<img srcset=data:image\/png;base64,AA 1x, b\.png 2x>/],
  ]) {
    const r = check(MD, page(BODY + el));
    assert.equal(r.code, 1, el);
    assert.match(r.out, hit);
  }
  const img = check(MD, page(BODY.replace('data:image/png;base64,AAAA', 'flow.png')));
  assert.equal(img.code, 1);
  assert.match(img.out, /<img src=flow\.png>/);
  assert.equal(check(MD, page(BODY, '<style>.a{background:url(data:image/png;base64,AAAA)}</style>')).code, 0);
});

test('引数が足りない、知らない命令、ファイルが無いときは 2 を返す', () => {
  const dir = tempTree({ 'a.md': MD });
  for (const args of [[], ['check', join(dir, 'a.md')], ['make', 'a', 'b'], ['check', join(dir, 'a.md'), join(dir, 'none.html')]])
    assert.equal(spawnSync(PAGE, args, { encoding: 'utf8' }).status, 2, args.join(' '));
});

test('本文に書かれた @import と url( は、外の読み込みとして挙げない', () => {
  const md = '# 題\n\n@import x; と url(a.png) の書き方\n';
  assert.equal(check(md, page('<h1>題</h1><p>@import x; と url(a.png) の書き方</p>')).code, 0);
});

test('一つの * の強調と、引用の記号は、文字として比べない', () => {
  const md = '# 題\n\n> *大事*な点\n> - 項目\n\n2 * 3 * 4\n';
  const r = check(md, page('<h1>題</h1><blockquote><p><em>大事</em>な点</p><ul><li>項目</li></ul></blockquote><p>2 * 3 * 4</p>'));
  assert.equal(r.code, 0, r.out);
});

test('範囲の外の数値の文字参照は、そのままの文字として比べ、例外で落ちない', () => {
  const r = check('# 題\n', page('<h1>題</h1><p>&#99999999;</p>'));
  assert.equal(r.code, 1);
  assert.match(r.out, /HTML にあって正本に無い: &#99999999;/);
});

test('同じファイルの中の参照（# で始まる href）と、area の href は、外の読み込みとして挙げない', () => {
  const body = '<h1>題</h1><svg><defs><g id="x"></g></defs><use href="#x"/><use xlink:href="#x"/></svg><map><area href="https://example.com/"></map><svg><a xlink:href="https://example.com/"></a></svg>';
  const r = check('# 題\n', page(body));
  assert.equal(r.code, 0, r.out);
});

test('行内コードの中の * は文字として比べ、強調の記号として外さない', () => {
  const md = '# 題\n\n`*.md` と `*.ts` を**変える**。`src/**/a` も\n';
  const r = check(md, page('<h1>題</h1><p><code>*.md</code> と <code>*.ts</code> を<strong>変える</strong>。<code>src/**/a</code> も</p>'));
  assert.equal(r.code, 0, r.out);
});

test('image-set の中の url( は一件として挙げる', () => {
  const r = check('# 題\n', page('<h1>題</h1>', '<style>.a{background:image-set(url("a.png") 1x)}</style>'));
  assert.match(r.out, /page: 1 件/);
});

test('行内コードの中のリンクの記法は、文字として比べる', () => {
  const r = check('# 題\n\n`[x](y)` と書く。[`z`](https://example.com/) を見る\n', page('<h1>題</h1><p><code>[x](y)</code> と書く。<a href="https://example.com/"><code>z</code></a> を見る</p>'));
  assert.equal(r.code, 0, r.out);
});

test('スクリプト、スタイル、注釈の中の文字は、要素と属性として読まない', () => {
  const head = '<style>.a>b{color:red} /* <img src="x.png"> */</style><!-- <img src="a.png"> <script>x()</script> -->';
  const r = check('# 題\n', page('<h1>題</h1>', head));
  assert.equal(r.code, 0, r.out);
});

test('image-set の中で、url( の後ろに並ぶ文字列の候補も挙げる', () => {
  const r = check('# 題\n', page('<h1>題</h1>', '<style>.a{background:image-set(url(data:image/png;base64,AA) 1x, "b.png" 2x)}</style>'));
  assert.equal(r.code, 1);
  assert.match(r.out, /image-set\(b\.png\)/);
});

test('読む範囲の外の書き方（名前付きの文字参照、取り消し線）は、食い違いとして挙げる', () => {
  assert.equal(check('# 題\n\nA → B\n', page('<h1>題</h1><p>A &rarr; B</p>')).code, 1);
  assert.equal(check('# 題\n\nA → B\n', page('<h1>題</h1><p>A &#8594; B</p>')).code, 0);
  assert.equal(check('# 題\n\n~~古い~~\n', page('<h1>題</h1><p><s>古い</s></p>')).code, 1);
});

test('srcset の候補がすべて data: の埋め込みなら、外の読み込みとして挙げない', () => {
  const r = check('# 題\n', page('<h1>題</h1><img srcset="data:image/png;base64,AA 1x, data:image/png;base64,BB 2x" alt="">'));
  assert.equal(r.code, 0, r.out);
});

test('表の区切りの行は二行目だけを読み飛ばし、ハイフンだけの本体の行は文として比べる', () => {
  const md = '# 題\n\n| 役割 | 担当 |\n| --- | :-: |\n| - | - |\n';
  assert.equal(check(md, page('<h1>題</h1><table><tr><th>役割</th><th>担当</th></tr><tr><td>-</td><td>-</td></tr></table>')).code, 0);
  assert.equal(check(md, page('<h1>題</h1><table><tr><th>役割</th><th>担当</th></tr></table>')).code, 1);
});

test('閉じていないコードブロックの中身も、文として比べる', () => {
  const md = '# 題\n\n```\na = 1\n';
  assert.equal(check(md, page('<h1>題</h1><pre>a = 1</pre>')).code, 0);
  assert.equal(check(md, page('<h1>題</h1>')).code, 1);
});

test('英字で始まらない < > の中に足した文を挙げる', () => {
  for (const added of ['<追加した文>', ' < 追加した文 >']) {
    const r = check('# 題\n\na\n', page(`<h1>題</h1><p>a${added}</p>`));
    assert.equal(r.code, 1, added);
    assert.match(r.out, /追加した文/);
  }
});

test('属性の値の中の > は、タグの終わりとして読まない', () => {
  const md = '# 題\n\n![申請 -> 承認](f.png)\n\n本文\n';
  const r = check(md, page(`<h1>題</h1><img alt="申請 -> 承認" src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'></svg>"><p title='a > b'>本文</p>`));
  assert.equal(r.code, 0, r.out);
});

test('style の属性の文字参照で書いた data: の埋め込みと、スタイルの注釈の中の url( は、外の読み込みとして挙げない', () => {
  const body = '<h1>題</h1><p style="background:url(&quot;data:image/png;base64,AA&quot;)"></p>';
  assert.equal(check('# 題\n', page(body, '<style>/* url(a.png) @import "b.css"; */ .a{color:red}</style>')).code, 0);
});

test('読む書き方の外の記法（+ の箇条書き、二重のバッククォート）は、食い違いとして挙げる', () => {
  assert.equal(check('# 題\n\n+ 項目\n', page('<h1>題</h1><ul><li>項目</li></ul>')).code, 1);
  assert.equal(check('# 題\n\n``a`b``\n', page('<h1>題</h1><p><code>a`b</code></p>')).code, 1);
});

test('style の開始タグの属性の値に > があっても、中身を要素と属性として読まない', () => {
  const r = check('# 題\n', page('<h1>題</h1>', `<style title="a > b">.a>b{color:red} .c[data=x]{color:red}</style>`));
  assert.equal(r.code, 0, r.out);
});

test('骨組みのスクリプトは通し、骨組みと違うスクリプトは挙げる。スクリプトの無い HTML は通す', () => {
  assert.equal(check('# 題\n', '<html><body><h1>題</h1></body></html>').code, 0);
  assert.equal(check('# 題\n', `<html><body><h1>題</h1>${SHELL_SCRIPT}</body></html>`).code, 0);
  for (const script of ['<script>var a = 1</script>', SHELL_SCRIPT.replace('var cur=0;', 'var cur=0;<!-- x -->'), SHELL_SCRIPT.replace('cur+1', 'cur+2'), SHELL_SCRIPT.replace('</script>', 'fetch("https://example.com/")</script>'), `<script data-note="a > b">go()</script>`]) {
    const r = check('# 題\n', `<html><body><h1>題</h1>${script}</body></html>`);
    assert.equal(r.code, 1, script.slice(0, 40));
    assert.match(r.out, /スクリプトが骨組み（slides\.html）と違う/);
  }
  // 注釈の中の script は動かないので、挙げない。
  assert.equal(check('# 題\n', `<html><body><h1>題</h1><!-- <script>var a = 1</script> -->${SHELL_SCRIPT}</body></html>`).code, 0);
});

test('骨組みそのものは、外のファイルを読み込まず、スクリプトも通る', () => {
  const dir = tempTree({ 'a.md': '' });
  const r = spawnSync(PAGE, ['check', join(dir, 'a.md'), join(repoRoot, 'tools', 'material', 'slides.html')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout);
});
