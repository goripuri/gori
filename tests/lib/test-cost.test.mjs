// テストの費用（ファイルごとの CPU 秒）を、中身の木のハッシュを鍵に残して引く部品（tools/lib/test-cost.mjs）のテスト。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { costBlock, costCap, costLine, readCost, recordCost, workTreeHash } from '../../tools/lib/test-cost.mjs';

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'gori-cost-'));
  const g = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', env });
  g('init', '-q');
  g('config', 'user.name', 't');
  g('config', 'user.email', 't@t');
  writeFileSync(join(dir, '.gitignore'), 'ignored\n');
  writeFileSync(join(dir, 'a.txt'), 'a\n');
  g('add', '-A');
  g('commit', '-q', '-m', 'c');
  return { dir, g };
}

test('テストを通してから中身を変えずに commit すると、その commit の木で値を引ける', () => {
  const { dir, g } = repo();
  const records = mkdtempSync(join(tmpdir(), 'gori-cost-records-'));
  // 未 commit の変更、未追跡のファイル、.gitignore に当たるファイルがある作業ツリーで測る。
  writeFileSync(join(dir, 'a.txt'), 'changed\n');
  writeFileSync(join(dir, 'new.txt'), 'new\n');
  writeFileSync(join(dir, 'ignored'), 'x\n');
  const staged = g('diff', '--cached', '--name-only').stdout;
  const tree = workTreeHash(dir);
  assert.match(tree, /^[0-9a-f]{40}$/);
  assert.notEqual(tree, g('rev-parse', 'HEAD^{tree}').stdout.trim());
  // リポジトリの索引には触れない。
  assert.equal(g('diff', '--cached', '--name-only').stdout, staged);
  const { total } = recordCost(records, tree, 'tests/a.test.mjs\t1.25\ntests/repo/test_b.sh\t0.50\n');
  assert.equal(total, 1.75);

  g('add', '-A');
  g('commit', '-q', '-m', 'c2');
  const got = readCost(records, g('rev-parse', 'HEAD^{tree}').stdout.trim());
  assert.equal(got.total, 1.75);
  assert.deepEqual([...got.files], [['tests/a.test.mjs', 1.25], ['tests/repo/test_b.sh', 0.5]]);
});

// git は、索引と同じ秒に変わったファイルだけ中身を読み直す。索引とファイルの時刻を過去の同じ秒に揃えて、秒をまたいでから呼んだ場合を、待たずに真似る。
test('索引が書かれたのと同じ秒に、同じ長さの中身に書き換えたファイルも見落とさない', () => {
  const { dir, g } = repo();
  const past = Math.floor(Date.now() / 1000) - 10;
  utimesSync(join(dir, 'a.txt'), past, past);
  g('add', '-A');
  g('update-index', '--refresh');
  const old = g('rev-parse', 'HEAD^{tree}').stdout.trim();
  writeFileSync(join(dir, 'a.txt'), 'b\n');
  utimesSync(join(dir, 'a.txt'), past, past);
  utimesSync(join(dir, '.git', 'index'), past, past);
  const tree = workTreeHash(dir);
  assert.notEqual(tree, old);
  g('add', '-A');
  assert.equal(g('write-tree').stdout.trim(), tree);
});

// レビュアーのサンドボックスは、元のリポジトリの .git への書き込みを拒む。書き込みを外したオブジェクトの置き場で、それを真似る。
test('オブジェクトの置き場に書けなくても、木のハッシュを返す。置き場には何も足さない', () => {
  const { dir, g } = repo();
  const objects = join(dir, '.git', 'objects');
  const list = () => readdirSync(objects, { recursive: true }).sort();
  const dirs = [objects, ...readdirSync(objects).map((d) => join(objects, d))];
  const before = list();
  for (const d of dirs) chmodSync(d, 0o555);
  try {
    // 中身は同じで、更新時刻だけが変わったファイル。git add はオブジェクトを書き直そうとする。
    utimesSync(join(dir, 'a.txt'), 1, 1);
    assert.equal(workTreeHash(dir), g('rev-parse', 'HEAD^{tree}').stdout.trim());
    writeFileSync(join(dir, 'new.txt'), 'new\n');
    assert.match(workTreeHash(dir), /^[0-9a-f]{40}$/);
    assert.deepEqual(list(), before);
  } finally {
    for (const d of dirs) chmodSync(d, 0o755);
  }
});

test('値の無い木は null を返し、同じ木を測り直すと新しい値で置き換える', () => {
  const records = mkdtempSync(join(tmpdir(), 'gori-cost-records-'));
  const tree = 'a'.repeat(40);
  assert.equal(readCost(records, tree), null);
  recordCost(records, tree, 'tests/a.test.mjs\t3.00\n');
  recordCost(records, tree, 'tests/a.test.mjs\t2.00\n');
  assert.equal(readCost(records, tree).total, 2);
  assert.deepEqual(readdirSync(join(records, 'test-cost')), [`${tree}.tsv`]);
});

test('形の崩れた値と木のハッシュでない鍵は、残さずに投げる', () => {
  const records = mkdtempSync(join(tmpdir(), 'gori-cost-records-'));
  const tree = 'b'.repeat(40);
  assert.throws(() => recordCost(records, tree, 'tests/a.test.mjs\tabc\n'), /読めない/);
  assert.throws(() => recordCost(records, tree, ''), /一行も無い/);
  assert.throws(() => recordCost(records, tree, 'tests/a.test.mjs\t1\ntests/a.test.mjs\t2\n'), /二つある/);
  assert.throws(() => recordCost(records, '../x', 'tests/a.test.mjs\t1\n'), /木のハッシュ/);
  assert.equal(readCost(records, tree), null);
});

test('git のリポジトリでない場所では、木のハッシュを null で返す', () => {
  assert.equal(workTreeHash(mkdtempSync(join(tmpdir(), 'gori-cost-norepo-'))), null);
});

// commit を重ねた一時リポジトリと、空の記録の場所。commit(files) は、ファイルを書いて commit し、その SHA を返す。cost(sha, 行) は、その commit の木に値を残す。
function history() {
  const { dir, g } = repo();
  const records = mkdtempSync(join(tmpdir(), 'gori-cost-records-'));
  const commit = (files) => {
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), text);
    }
    g('add', '-A');
    g('commit', '-q', '-m', 'c');
    return g('rev-parse', 'HEAD').stdout.trim();
  };
  const cost = (sha, text) => recordCost(records, g('rev-parse', `${sha}^{tree}`).stdout.trim(), text);
  const line = (base, sha) => costLine({ repo: dir, recordsDir: records, base, sha, changed: g('diff', '--name-only', base, sha).stdout.trim().split('\n') });
  const block = (base, sha) => costBlock({ repo: dir, recordsDir: records, base, sha, changed: g('diff', '--name-only', base, sha).stdout.trim().split('\n'), retry: 'review --task t' });
  const cap = (v) => writeFileSync(join(records, 'repo.yml'), `path: ${dir}\n${v === null ? '' : `test_cost_cap: ${v}\n`}`);
  return { dir, records, commit, cost, line, block, cap };
}

test('一行に、前後の合計、差、上限、増えたファイルの上位三つを出す', () => {
  const h = history();
  const base = h.commit({ 'tests/a.test.mjs': '1' });
  h.cost(base, 'tests/a.test.mjs\t10.00\ntests/b.test.mjs\t5.00\ntests/c.test.mjs\t1.00\n');
  const sha = h.commit({ 'tests/a.test.mjs': '2', 'tools/x': 'x' });
  h.cost(sha, 'tests/a.test.mjs\t12.50\ntests/b.test.mjs\t4.00\ntests/c.test.mjs\t1.25\ntests/d.test.mjs\t3.00\ntests/e.test.mjs\t0.10\n');
  assert.equal(h.line(base, sha), `テストの CPU 秒: 前 16.00（${base.slice(0, 7)}）→ 後 20.85、差 +4.85、上限 未設定。増えた上位: tests/d.test.mjs +3.00、tests/a.test.mjs +2.50、tests/c.test.mjs +0.25`);
  // 上限があれば出す。減った変更は、差を負で出し、増えたファイルが無ければ上位を出さない。
  writeFileSync(join(h.records, 'repo.yml'), `path: ${h.dir}\ntest_cost_cap: 30\n`);
  assert.equal(costCap(h.records), 30);
  const less = h.commit({ 'tests/a.test.mjs': '3' });
  h.cost(less, 'tests/a.test.mjs\t2.00\n');
  assert.equal(h.line(sha, less), `テストの CPU 秒: 前 20.85（${sha.slice(0, 7)}）→ 後 2.00、差 -18.85、上限 30.00`);
});

test('起点の commit の木に値が無いときは、値のあるいちばん近い祖先の値を使い、どの commit の値かを出す', () => {
  const h = history();
  const far = h.commit({ 'tests/a.test.mjs': '1' });
  h.cost(far, 'tests/a.test.mjs\t9.00\n');
  const near = h.commit({ 'tests/a.test.mjs': '2' });
  h.cost(near, 'tests/a.test.mjs\t10.00\n');
  const base = h.commit({ 'docs/x.md': 'x' });
  const sha = h.commit({ 'tests/a.test.mjs': '3' });
  h.cost(sha, 'tests/a.test.mjs\t11.00\n');
  assert.equal(h.line(base, sha), `テストの CPU 秒: 前 10.00（${near.slice(0, 7)}。起点 ${base.slice(0, 7)} に値が無いので、いちばん近い祖先の値）→ 後 11.00、差 +1.00、上限 未設定。増えた上位: tests/a.test.mjs +1.00`);
});

test('後の値か前の値が無ければ、数の代わりにそのことを出す', () => {
  const h = history();
  const base = h.commit({ 'tests/a.test.mjs': '1' });
  const sha = h.commit({ 'tests/a.test.mjs': '2' });
  mkdirSync(join(h.records, 'test-cost'));
  assert.equal(h.line(base, sha), `テストの CPU 秒: ${sha.slice(0, 7)} の値が無い（引数なしの tests/run.sh を通すと残る）。上限 未設定`);
  h.cost(sha, 'tests/a.test.mjs\t2.00\n');
  assert.equal(h.line(base, sha), 'テストの CPU 秒: 後 2.00、前の値が無い、上限 未設定');
  h.cost(base, 'tests/a.test.mjs\t1.00\n');
  const next = h.commit({ 'tests/a.test.mjs': '3' });
  assert.equal(h.line(sha, next), `テストの CPU 秒: ${next.slice(0, 7)} の値が無い（引数なしの tests/run.sh を通すと残る）。前 2.00（${sha.slice(0, 7)}）、上限 未設定`);
});

test('tools/ も tests/ も変えない変更、tests/e2e/ だけの変更、test-cost/ の無い記録の場所では、一行を出さない', () => {
  const h = history();
  const base = h.commit({ 'tests/a.test.mjs': '1' });
  const untouched = h.commit({ 'tests/a.test.mjs': '2' });
  // test-cost/ が無い（テストの費用を測っていないリポジトリ）。
  assert.equal(h.line(base, untouched), null);
  h.cost(base, 'tests/a.test.mjs\t1.00\n');
  assert.match(h.line(base, untouched), /^テストの CPU 秒: /);
  const docs = h.commit({ 'docs/x.md': 'x', 'knowledge/a.md': 'a' });
  assert.equal(h.line(untouched, docs), null);
  const e2e = h.commit({ 'tests/e2e/x.sh': 'x' });
  assert.equal(h.line(docs, e2e), null);
  const tool = h.commit({ 'tools/x': 'x' });
  assert.match(h.line(e2e, tool), /^テストの CPU 秒: /);
});

test('上限は正の数だけを読む。読めない値は、上限なしにせず、一行でそう知らせる', () => {
  const h = history();
  assert.equal(costCap(h.records), null);
  writeFileSync(join(h.records, 'repo.yml'), `path: ${h.dir}\n`);
  assert.equal(costCap(h.records), null);
  for (const bad of ['abc', '0', '-5', '[1, 2]']) {
    writeFileSync(join(h.records, 'repo.yml'), `path: ${h.dir}\ntest_cost_cap: ${bad}\n`);
    assert.throws(() => costCap(h.records), /test_cost_cap は正の数で書く/, bad);
  }
  const base = h.commit({ 'tests/a.test.mjs': '1' });
  h.cost(base, 'tests/a.test.mjs\t1.00\n');
  const sha = h.commit({ 'tests/a.test.mjs': '2' });
  h.cost(sha, 'tests/a.test.mjs\t1.00\n');
  assert.match(h.line(base, sha), /差 \+0\.00、上限を読めない（.*test_cost_cap は正の数で書く）$/);
});

test('残した値の形が崩れていれば、投げずに、一行でそう知らせる', () => {
  const h = history();
  const base = h.commit({ 'tests/a.test.mjs': '1' });
  const sha = h.commit({ 'tests/a.test.mjs': '2' });
  h.cost(base, 'tests/a.test.mjs\t1.00\n');
  const { path } = h.cost(sha, 'tests/a.test.mjs\t1.00\n');
  writeFileSync(path, 'こわれた行\n');
  assert.match(h.line(base, sha), /^テストの CPU 秒: 値を読めない（.*読めない: こわれた行）$/);
});

test('上限の検査: 上限が無ければ検査せず、あれば、合計が上限を超える変更を止めて出口を二つ示す。上限ちょうどは通す', () => {
  const h = history();
  const base = h.commit({ 'tests/a.test.mjs': '1' });
  h.cost(base, 'tests/a.test.mjs\t10.00\n');
  const sha = h.commit({ 'tests/a.test.mjs': '2' });
  h.cost(sha, 'tests/a.test.mjs\t12.00\ntests/b.test.mjs\t0.50\n');
  assert.equal(h.block(base, sha), null);
  h.cap(null);
  assert.equal(h.block(base, sha), null);
  h.cap('12.5');
  assert.equal(h.block(base, sha), null);
  h.cap('12.49');
  const why = h.block(base, sha);
  assert.ok(why.startsWith(`commit ${sha} の全体のテストの CPU 秒の合計 12.50 が、上限 12.49 を超えている（前 10.00（${base.slice(0, 7)}）。増えた上位: tests/a.test.mjs +2.00、tests/b.test.mjs +0.50）。レビュアーを起動しない。`), why);
  assert.match(why, /出口は二つである。同じ変更の中で合計を減らし、引数なしの tests\/run\.sh を通して commit してから、review --task t で依頼し直す。または、人間が上限を上げる。/);
  // 書き換える場所と、書き換えるのは人間だけであることを示す。
  assert.ok(why.includes(`上限は ${join(h.records, 'repo.yml')} の test_cost_cap で、置くのも変えるのも人間だけである。担当は書き換えず、上げるかを人間に尋ねる`), why);
});

test('上限の検査: 超えていても、起点より合計を減らす変更は通す。同じか増やす変更と、前の値が無い変更は止める', () => {
  const h = history();
  const base = h.commit({ 'tests/a.test.mjs': '1' });
  h.cost(base, 'tests/a.test.mjs\t20.00\n');
  h.cap('10');
  const less = h.commit({ 'tests/a.test.mjs': '2' });
  h.cost(less, 'tests/a.test.mjs\t19.99\n');
  assert.equal(h.block(base, less), null);
  const same = h.commit({ 'tests/a.test.mjs': '3' });
  h.cost(same, 'tests/a.test.mjs\t19.99\n');
  assert.match(h.block(less, same), /合計 19\.99 が、上限 10\.00 を超えている（前 19\.99/);
  const fresh = history();
  const b = fresh.commit({ 'tests/a.test.mjs': '1' });
  const s2 = fresh.commit({ 'tests/a.test.mjs': '2' });
  fresh.cost(s2, 'tests/a.test.mjs\t11.00\n');
  fresh.cap('10');
  assert.match(fresh.block(b, s2), /上限 10\.00 を超えている（前の値は無い）/);
});

test('上限の検査: 上限があれば、レビューする commit の木に値が無い対象の変更を止める。対象でない変更は止めない', () => {
  const h = history();
  const base = h.commit({ 'tests/a.test.mjs': '1' });
  h.cost(base, 'tests/a.test.mjs\t1.00\n');
  h.cap('10');
  const sha = h.commit({ 'tools/x': 'x' });
  const why = h.block(base, sha);
  assert.ok(why.startsWith(`commit ${sha} の木に、テストの CPU 秒の値が無い（上限 10.00）。レビュアーを起動しない。`), why);
  assert.match(why, /引数なしの tests\/run\.sh を通して値を残してから、review --task t で依頼し直す/);
  const docs = h.commit({ 'docs/x.md': 'x' });
  assert.equal(h.block(sha, docs), null);
  // 上限を置いたが、まだ一度も値を残していない（test-cost/ が無い）記録の場所でも、値の無い対象の変更は止まり、一行も値が無いと出す。
  const fresh = history();
  const b = fresh.commit({ 'tests/a.test.mjs': '1' });
  const s2 = fresh.commit({ 'tests/a.test.mjs': '2' });
  assert.equal(fresh.block(b, s2), null);
  assert.equal(fresh.line(b, s2), null);
  fresh.cap('10');
  assert.ok(fresh.block(b, s2).startsWith(`commit ${s2} の木に、テストの CPU 秒の値が無い（上限 10.00）。レビュアーを起動しない。`));
  assert.equal(fresh.line(b, s2), `テストの CPU 秒: ${s2.slice(0, 7)} の値が無い（引数なしの tests/run.sh を通すと残る）。上限 10.00`);
});

test('上限の検査: 上限か値を読めないときは、通さずに止める', () => {
  const h = history();
  const base = h.commit({ 'tests/a.test.mjs': '1' });
  h.cost(base, 'tests/a.test.mjs\t1.00\n');
  const sha = h.commit({ 'tests/a.test.mjs': '2' });
  const { path } = h.cost(sha, 'tests/a.test.mjs\t1.00\n');
  // 読めない上限は、対象でない変更を止めない。
  h.cap('abc');
  const docs = h.commit({ 'docs/x.md': 'x' });
  assert.equal(h.block(sha, docs), null);
  assert.match(h.block(base, sha), /^テストの CPU 秒の上限を読めない（.*test_cost_cap は正の数で書く）。レビュアーを起動しない。/);
  h.cap('10');
  writeFileSync(path, 'こわれた行\n');
  assert.match(h.block(base, sha), /^テストの CPU 秒の値を読めない（.*こわれた行）。レビュアーを起動しない。/);
  // 上限が無ければ、値のファイルが壊れていても止めない。
  h.cap(null);
  assert.equal(h.block(base, sha), null);
});
