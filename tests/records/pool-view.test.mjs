import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fakeGori, repoRoot } from '../helpers.mjs';
import { collect, respond } from '../../tools/lib/pool-view.mjs';
import { backlog, blocks, kanban, labelCounts, labelsOf, repoCounts, visible } from '../../tools/lib/pool-view/model.mjs';

// 一時の gori に、リポジトリ repo のプールの一件を置く。
function put(gori, repo, id, { status = 'proposed', kind = 'improvement', title = `${id} の題`, updated = '2026-11-01T10:00:00+09:00', body = '## 現状\n今の状態。\n', labels = '' } = {}) {
  const dir = join(gori, '.git', 'gori', 'repos', repo, 'pool');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.md`);
  writeFileSync(file, `---\nid: ${id}\ntitle: "${title}"\nkind: ${kind}\nstatus: ${status}\ncreated: 2026-11-01T10:00:00+09:00\nupdated: ${updated}\n${labels ? `labels: ${labels}\n` : ''}---\n${body}`);
  return file;
}
const seeded = () => {
  const gori = fakeGori();
  put(gori, 'app', '20261101-100000-a-proposed');
  put(gori, 'app', '20261102-100000-a-todo', { status: 'todo', kind: 'learning' });
  put(gori, 'app', '20261103-100000-a-done', { status: 'done' });
  put(gori, 'web', '20261104-100000-w-rejected', { status: 'rejected', kind: 'procedure' });
  put(gori, 'web', '20261105-100000-w-proposed', { body: '## 現状\n検索に当たる語 needle がある。\n' });
  return gori;
};
const get = (gori, url, extra = {}) => respond(gori, { method: 'GET', url, host: '127.0.0.1:4674', ...extra });
const ids = (items) => items.map((it) => it.id);
const snapshot = (gori) => {
  const root = join(gori, '.git', 'gori', 'repos');
  return readdirSync(root, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => `${join(d.parentPath, d.name)}\n${readFileSync(join(d.parentPath, d.name), 'utf8')}`).sort();
};

test('/api/pool は、全リポジトリのプールの全件を、状態を問わず、リポジトリの名前と項目と本文つきで返す', () => {
  const gori = seeded();
  const r = get(gori, '/api/pool');
  assert.equal(r.status, 200);
  assert.match(r.type, /^application\/json/);
  const data = JSON.parse(r.body);
  assert.deepEqual(data.errors, []);
  assert.deepEqual(data.items.map((it) => `${it.repo}/${it.id}:${it.fields.status}`), [
    'app/20261101-100000-a-proposed:proposed',
    'app/20261102-100000-a-todo:todo',
    'app/20261103-100000-a-done:done',
    'web/20261104-100000-w-rejected:rejected',
    'web/20261105-100000-w-proposed:proposed',
  ]);
  const todo = data.items[1];
  assert.equal(todo.fields.kind, 'learning');
  assert.equal(todo.fields.title, '20261102-100000-a-todo の題');
  assert.equal(todo.body, '## 現状\n今の状態。\n');
});

test('プールの無い gori では、空の一覧を返す', () => {
  assert.deepEqual(collect(fakeGori()), { items: [], errors: [] });
});

test('形の崩れた一件があるリポジトリは errors に載せ、他のリポジトリの一件は返す', () => {
  const gori = seeded();
  const dir = join(gori, '.git', 'gori', 'repos', 'web', 'pool');
  writeFileSync(join(dir, '20261106-100000-broken.md'), '---\nid: [閉じていない\n---\n');
  const data = collect(gori);
  assert.deepEqual(data.errors.map((e) => e.repo), ['web']);
  assert.match(data.errors[0].message, /20261106-100000-broken\.md/);
  assert.deepEqual([...new Set(data.items.map((it) => it.repo))], ['app']);
});

const HOST = '127.0.0.1:4674';
const post = (gori, url, extra = {}) => respond(gori, { method: 'POST', url, host: HOST, origin: `http://${HOST}`, ...extra });
const itemFile = (gori, repo, id) => join(gori, '.git', 'gori', 'repos', repo, 'pool', `${id}.md`);

test('POST …/todo は、proposed の一件を todo にし、updated を更新し、他の項目と本文を変えない', () => {
  const gori = seeded();
  const file = itemFile(gori, 'web', '20261105-100000-w-proposed');
  const before = readFileSync(file, 'utf8');
  const others = snapshot(gori).filter((s) => !s.startsWith(`${file}\n`));
  const r = post(gori, '/api/pool/web/20261105-100000-w-proposed/todo');
  assert.equal(r.status, 200, String(r.body));
  assert.deepEqual(JSON.parse(r.body), { repo: 'web', id: '20261105-100000-w-proposed', status: 'todo' });
  const after = readFileSync(file, 'utf8');
  assert.match(after, /^status: todo$/m);
  const updated = /^updated: (.+)$/m.exec(after)[1];
  assert.notEqual(updated, '2026-11-01T10:00:00+09:00');
  assert.match(updated, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
  // 状態と updated のほかは、一字も変わらない。
  assert.equal(after.replace('status: todo', 'status: proposed').replace(`updated: ${updated}`, 'updated: 2026-11-01T10:00:00+09:00'), before);
  assert.deepEqual(snapshot(gori).filter((s) => !s.startsWith(`${file}\n`)), others);
  // 読み直したデータにも todo で出る。
  assert.equal(collect(gori).items.find((it) => it.id === '20261105-100000-w-proposed').fields.status, 'todo');
});

test('POST …/todo は、道具の pool todo と同じ結果を一件に残す', () => {
  const gori = seeded();
  const work = join(gori, 'work', 'app');
  mkdirSync(work, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !k.startsWith('CLAUDE') && !k.startsWith('GORI_')));
  const git = (...a) => spawnSync('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', env });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'init');
  put(gori, 'app', '20261107-100000-by-tool');
  put(gori, 'app', '20261107-100000-by-page');
  const tool = spawnSync(process.execPath, [join(repoRoot, 'tools', 'records', 'pool'), 'todo', '20261107-100000-by-tool'], { cwd: work, encoding: 'utf8', env: { ...env, GORI_ROOT: gori } });
  assert.equal(tool.status, 0, `${tool.stdout}${tool.stderr}`);
  assert.equal(post(gori, '/api/pool/app/20261107-100000-by-page/todo').status, 200);
  const norm = (id) => readFileSync(itemFile(gori, 'app', id), 'utf8').replaceAll(id, '<id>').replace(/^updated: .+$/m, 'updated: <時刻>');
  assert.equal(norm('20261107-100000-by-page'), norm('20261107-100000-by-tool'));
  // 道具が断る遷移（todo から todo）は、画面からも同じ文で断る。
  const again = spawnSync(process.execPath, [join(repoRoot, 'tools', 'records', 'pool'), 'todo', '20261107-100000-by-tool'], { cwd: work, encoding: 'utf8', env: { ...env, GORI_ROOT: gori } });
  assert.notEqual(again.status, 0);
  const r = post(gori, '/api/pool/app/20261107-100000-by-tool/todo');
  assert.equal(r.status, 409);
  assert.equal(String(r.body).trim(), again.stderr.trim());
});

test('proposed でない一件、無い一件、無いリポジトリへの …/todo は、何も変えずに断る', () => {
  const gori = seeded();
  const before = snapshot(gori);
  for (const [repo, id] of [['app', '20261102-100000-a-todo'], ['app', '20261103-100000-a-done'], ['web', '20261104-100000-w-rejected']]) {
    const r = post(gori, `/api/pool/${repo}/${id}/todo`);
    assert.equal(r.status, 409, id);
    assert.match(String(r.body), /todo にできるのは proposed からだけ/);
  }
  assert.equal(post(gori, '/api/pool/app/20261109-100000-missing/todo').status, 409);
  assert.equal(post(gori, '/api/pool/app/not-an-id/todo').status, 409);
  // 一件はあるが、リポジトリが違う。
  assert.equal(post(gori, '/api/pool/web/20261101-100000-a-proposed/todo').status, 409);
  for (const repo of ['nope', 'app%2Fpool', '%2e%2e%2Fapp']) assert.equal(post(gori, `/api/pool/${repo}/20261101-100000-a-proposed/todo`).status, 404, repo);
  // .. は URL の正規化で消え、todo の口の形でなくなる。
  for (const repo of ['..', '%2e%2e', '']) assert.equal(post(gori, `/api/pool/${repo}/20261101-100000-a-proposed/todo`).status, 405, repo);
  assert.deepEqual(snapshot(gori), before);
});

test('Origin がこのページでない …/todo と、Origin の無い …/todo は 403 で断り、一件を変えない', () => {
  const gori = seeded();
  const before = snapshot(gori);
  const url = '/api/pool/app/20261101-100000-a-proposed/todo';
  for (const origin of [undefined, '', 'null', 'http://evil.example', 'http://127.0.0.1:9999', 'https://127.0.0.1:4674', 'http://localhost:4674', 'http://127.0.0.1:4674.evil.example', 'http://127.0.0.1:4674/']) {
    assert.equal(post(gori, url, { origin }).status, 403, String(origin));
  }
  // Host が別の名前なら、Origin がそれと揃っていても断る。
  assert.equal(post(gori, url, { host: 'evil.example', origin: 'http://evil.example' }).status, 403);
  assert.deepEqual(snapshot(gori), before);
  // localhost で開いたページからは、その Origin で通る。
  assert.equal(post(gori, url, { host: 'localhost:4674', origin: 'http://localhost:4674' }).status, 200);
});

test('todo のほかの書き込みは 405 を返し、プールのファイルを書き換えない', () => {
  const gori = seeded();
  const before = snapshot(gori);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    for (const url of ['/api/pool', '/', '/api/pool/app/20261101-100000-a-proposed', '/api/pool/app/20261101-100000-a-proposed/reject', '/api/pool/app/20261102-100000-a-todo/done', '/api/pool/app/20261101-100000-a-proposed/todo/x']) {
      const r = post(gori, url, { method });
      assert.equal(r.status, 405, `${method} ${url}`);
      assert.equal(r.allow, 'GET, HEAD');
    }
  }
  // todo の口も、POST のほかの方法では動かない。
  for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE']) {
    const r = post(gori, '/api/pool/app/20261101-100000-a-proposed/todo', { method });
    assert.equal(r.status, 405, method);
    assert.equal(r.allow, 'POST');
  }
  assert.equal(get(gori, '/api/pool').status, 200);
  assert.equal(respond(gori, { method: 'HEAD', url: '/api/pool', host: '127.0.0.1:4674' }).status, 200);
  assert.deepEqual(snapshot(gori), before);
});

test('Host が 127.0.0.1 か localhost でない要求は 403 で断る', () => {
  const gori = seeded();
  for (const host of ['127.0.0.1:4674', 'localhost:4674', '127.0.0.1', 'localhost']) assert.equal(get(gori, '/api/pool', { host }).status, 200, host);
  for (const host of ['evil.example:4674', '127.0.0.1.evil.example', 'localhost.evil.example:4674', '192.168.1.5:4674', '', undefined]) {
    const r = get(gori, '/api/pool', { host });
    assert.equal(r.status, 403, String(host));
    assert.doesNotMatch(String(r.body), /a-proposed/);
  }
});

test('ページは、カンバンとバックログの切り替えと、done と rejected の切り替えを持ち、表示の決まりを model.mjs から読む', () => {
  const gori = seeded();
  const page = get(gori, '/');
  assert.equal(page.status, 200);
  assert.match(page.type, /^text\/html/);
  const html = String(page.body);
  assert.match(html, /data-view="kanban"/);
  assert.match(html, /data-view="backlog"/);
  assert.match(html, /<input type="checkbox" id="closed">/);
  assert.doesNotMatch(html, /id="closed"[^>]*checked/);
  assert.match(html, /from '\.\/model\.mjs'/);
  // todo に上げるボタンは proposed の一件にだけ出し、確認を挟んでから POST で送る。
  assert.match(html, /it\.fields\.status === 'proposed' \? \[el\('button', \{[^}]*class: 'promote'/);
  assert.match(html, /if \(!confirm\([^\n]+\)\) return;\n[^\n]*\n\s*try \{\n\s*const res = await fetch\(`api\/pool\/\$\{encodeURIComponent\(it\.repo\)\}\/\$\{encodeURIComponent\(it\.id\)\}\/todo`, \{ method: 'POST' \}\);/);
  const model = get(gori, '/model.mjs');
  assert.equal(model.status, 200);
  assert.match(model.type, /^text\/javascript/);
  assert.match(String(model.body), /export function kanban/);
  // 問い合わせの文字列が付いても同じものを返す。
  assert.equal(get(gori, '/?x=1').status, 200);
});

test('決めた経路の外のパスは 404 を返し、他のファイルを出さない', () => {
  const gori = seeded();
  for (const url of ['/index.html', '/pool-view.mjs', '/../pool.mjs', '/%2e%2e/pool.mjs', '/api', '/api/pool/x']) assert.equal(get(gori, url).status, 404, url);
});

const items = () => collect(seeded()).items;

test('visible は、done と rejected を既定で除き、showClosed で含める', () => {
  const all = items();
  assert.deepEqual(ids(visible(all)), ['20261101-100000-a-proposed', '20261102-100000-a-todo', '20261105-100000-w-proposed']);
  assert.deepEqual(ids(visible(all, { showClosed: false })), ids(visible(all)));
  assert.deepEqual(ids(visible(all, { showClosed: true })), ids(all));
});

test('visible は、リポジトリ、種類、検索の語で絞り込む', () => {
  const all = items();
  assert.deepEqual(ids(visible(all, { repo: 'app' })), ['20261101-100000-a-proposed', '20261102-100000-a-todo']);
  assert.deepEqual(ids(visible(all, { repo: 'web' })), ['20261105-100000-w-proposed']);
  assert.deepEqual(ids(visible(all, { repo: 'web', showClosed: true })), ['20261104-100000-w-rejected', '20261105-100000-w-proposed']);
  assert.deepEqual(ids(visible(all, { repo: '' })), ids(visible(all)));
  assert.deepEqual(ids(visible(all, { repo: 'ap' })), []);
  assert.deepEqual(ids(visible(all, { kind: 'learning' })), ['20261102-100000-a-todo']);
  assert.deepEqual(ids(visible(all, { query: 'NEEDLE' })), ['20261105-100000-w-proposed']);
  assert.deepEqual(ids(visible(all, { query: '  a-todo   題 ' })), ['20261102-100000-a-todo']);
  assert.deepEqual(ids(visible(all, { query: 'needle', repo: 'app' })), []);
});

test('repoCounts は、リポジトリの絞り込みを掛けずに、他の絞り込みを掛けた件数を名前の順で返す', () => {
  const all = items();
  assert.deepEqual(repoCounts(all), [{ repo: 'app', count: 2 }, { repo: 'web', count: 1 }]);
  assert.deepEqual(repoCounts(all, { repo: 'web' }), [{ repo: 'app', count: 2 }, { repo: 'web', count: 1 }]);
  assert.deepEqual(repoCounts(all, { showClosed: true }), [{ repo: 'app', count: 3 }, { repo: 'web', count: 2 }]);
  assert.deepEqual(repoCounts(all, { kind: 'learning' }), [{ repo: 'app', count: 1 }]);
});

test('kanban は、既定で proposed と todo の列を作り、showClosed で done と rejected の列を足す', () => {
  const all = items();
  const open = kanban(visible(all));
  assert.deepEqual(open.map((c) => c.status), ['proposed', 'todo']);
  assert.deepEqual(ids(open[0].items), ['20261101-100000-a-proposed', '20261105-100000-w-proposed']);
  assert.deepEqual(ids(open[1].items), ['20261102-100000-a-todo']);
  const closed = kanban(visible(all, { showClosed: true }), true);
  assert.deepEqual(closed.map((c) => `${c.status}:${c.items.length}`), ['proposed:2', 'todo:1', 'done:1', 'rejected:1']);
  // 当てはまる一件が無い状態の列も作る。
  assert.deepEqual(kanban([]).map((c) => `${c.status}:${c.items.length}`), ['proposed:0', 'todo:0']);
});

test('backlog は、todo、proposed、done、rejected の順に並べ、待っている一件は起票の古い順、済んだ一件は更新の新しい順にする', () => {
  const gori = seeded();
  put(gori, 'web', '20261030-100000-w-todo-old', { status: 'todo' });
  put(gori, 'app', '20261020-100000-a-done-new', { status: 'done', updated: '2026-11-20T10:00:00+09:00' });
  const rows = backlog(visible(collect(gori).items, { showClosed: true }));
  assert.deepEqual(ids(rows), [
    '20261030-100000-w-todo-old',
    '20261102-100000-a-todo',
    '20261101-100000-a-proposed',
    '20261105-100000-w-proposed',
    '20261020-100000-a-done-new',
    '20261103-100000-a-done',
    '20261104-100000-w-rejected',
  ]);
});

test('blocks は、本文を見出し、箇条書き、番号付きの手順、コードの囲み、段落に分ける', () => {
  const body = ['## 現状', '一行目。', '二行目。', '', '別の段落。', '- 一つ', '- 二つ', '', '1. 手順', '2. 次', '```', '## 見出しでない', '- 箇条書きでない', '```', '## 受け入れ条件', '- 通る'].join('\n');
  assert.deepEqual(blocks(body), [
    { type: 'heading', level: 2, text: '現状' },
    { type: 'paragraph', lines: ['一行目。', '二行目。'] },
    { type: 'paragraph', lines: ['別の段落。'] },
    { type: 'list', ordered: false, items: ['一つ', '二つ'] },
    { type: 'list', ordered: true, items: ['手順', '次'] },
    { type: 'code', text: '## 見出しでない\n- 箇条書きでない' },
    { type: 'heading', level: 2, text: '受け入れ条件' },
    { type: 'list', ordered: false, items: ['通る'] },
  ]);
  assert.deepEqual(blocks(''), []);
  // 閉じていない囲みも、落とさずコードとして出す。
  assert.deepEqual(blocks('```\n残り'), [{ type: 'code', text: '残り' }]);
});

// 断る一行が消えると、サーバーが待ち受けを始めて終わらない。その場合は timeout で止めて、終了コードの違いで落とす。
// サンドボックスの中では待ち受けが失敗し（EPERM）、道具は終了コード 2 で終わる。この場合も、期待する 1 と食い違って落ちる。
test('無人の作業（GORI_AUTO）からの pool-view の起動は、URL を出さず、auto-fence の理由を出して終了コード 1 で終わる', () => {
  const r = spawnSync(process.execPath, [join(repoRoot, 'tools', 'records', 'pool-view'), '--port', '0'], {
    encoding: 'utf8',
    env: { ...process.env, GORI_AUTO: '1', GORI_ROOT: fakeGori() },
    timeout: 10000,
  });
  assert.equal(r.status, 1, `stdout: ${r.stdout}\nstderr: ${r.stderr}`);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^auto-fence: .*pool-view の起動/);
});

// ラベルの絞り込みに使う一時の gori。labels の無い一件、一つの一件、二つの一件、済んだ一件を置く。
const labeled = () => {
  const gori = fakeGori();
  put(gori, 'app', '20261101-100000-none');
  put(gori, 'app', '20261102-100000-ui', { labels: '[ui]', kind: 'learning' });
  put(gori, 'app', '20261103-100000-both', { labels: '[ui, "後回し"]', body: '## 現状\n検索に当たる語 needle がある。\n' });
  put(gori, 'web', '20261104-100000-later', { labels: '["後回し"]' });
  put(gori, 'web', '20261105-100000-done', { labels: '[ui, old]', status: 'done' });
  return collect(gori).items;
};

test('/api/pool は一件の labels を項目として返し、labelsOf は labels の無い一件を空として読む', () => {
  const items = labeled();
  assert.deepEqual(items.map((it) => [it.id, labelsOf(it)]), [
    ['20261101-100000-none', []],
    ['20261102-100000-ui', ['ui']],
    ['20261103-100000-both', ['ui', '後回し']],
    ['20261104-100000-later', ['後回し']],
    ['20261105-100000-done', ['ui', 'old']],
  ]);
});

test('visible は labels のすべてを持つ一件に絞り、リポジトリ、種類、検索、済んだ一件の表示と同時に効く', () => {
  const items = labeled();
  assert.deepEqual(ids(visible(items, { labels: [] })), ['20261101-100000-none', '20261102-100000-ui', '20261103-100000-both', '20261104-100000-later']);
  assert.deepEqual(ids(visible(items, { labels: ['ui'] })), ['20261102-100000-ui', '20261103-100000-both']);
  assert.deepEqual(ids(visible(items, { labels: ['ui', '後回し'] })), ['20261103-100000-both']);
  assert.deepEqual(ids(visible(items, { labels: ['ui', 'none'] })), []);
  assert.deepEqual(ids(visible(items, { labels: ['後回し'], repo: 'web' })), ['20261104-100000-later']);
  assert.deepEqual(ids(visible(items, { labels: ['ui'], kind: 'learning' })), ['20261102-100000-ui']);
  assert.deepEqual(ids(visible(items, { labels: ['ui'], query: 'needle' })), ['20261103-100000-both']);
  assert.deepEqual(ids(visible(items, { labels: ['ui'], showClosed: true })), ['20261102-100000-ui', '20261103-100000-both', '20261105-100000-done']);
  // リポジトリの件数にも、ラベルの絞り込みが効く。
  assert.deepEqual(repoCounts(items, { labels: ['後回し'] }), [{ repo: 'app', count: 1 }, { repo: 'web', count: 1 }]);
});

test('labelCounts は、今の絞り込みに当てはまる一件のラベルを名前の順に数え、選んだラベルは当てはまる一件が無くても残す', () => {
  const items = labeled();
  assert.deepEqual(labelCounts(items), [{ label: 'ui', count: 2 }, { label: '後回し', count: 2 }]);
  assert.deepEqual(labelCounts(items, { showClosed: true }), [{ label: 'old', count: 1 }, { label: 'ui', count: 3 }, { label: '後回し', count: 2 }]);
  assert.deepEqual(labelCounts(items, { repo: 'web' }), [{ label: '後回し', count: 1 }]);
  assert.deepEqual(labelCounts(items, { labels: ['後回し'] }), [{ label: 'ui', count: 1 }, { label: '後回し', count: 2 }]);
  assert.deepEqual(labelCounts(items, { labels: ['ui'], repo: 'web' }), [{ label: 'ui', count: 0 }]);
  assert.deepEqual(labelCounts(visible(items, { repo: 'none' })), []);
});

test('ページは、ラベルの札と絞り込みの行を持ち、ラベルを書き換える口を持たない', () => {
  const page = get(fakeGori(), '/').body.toString();
  assert.match(page, /id="labels"/);
  assert.match(page, /labelsOf\(it\)\.map/);
  assert.match(page, /p\.append\('label', l\)/);
  const gori = seeded();
  const before = snapshot(gori);
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const r = respond(gori, { method, url: '/api/pool/app/20261101-100000-a-proposed/labels', host: '127.0.0.1:4674', origin: 'http://127.0.0.1:4674' });
    assert.equal(r.status, 405, method);
  }
  assert.deepEqual(snapshot(gori), before);
});
