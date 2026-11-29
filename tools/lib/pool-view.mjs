// 全リポジトリのプールを、ブラウザで読むための応答を作る部品。
// 書き換える口は、proposed の一件を todo に上げる一つだけである。却下と done は tools/records/pool で行う
// （却下は人間の発言との照合を通し、done は main に入った commit を確かめるため）。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nowIso } from './audit.mjs';
import { PoolError, TODO_FROM, loadItems, moveItem, repoNames, reposDir } from './pool.mjs';

const STATIC = join(dirname(fileURLToPath(import.meta.url)), 'pool-view');
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/model.mjs': ['model.mjs', 'text/javascript; charset=utf-8'],
};

// 全リポジトリのプールの全件。形の崩れた一件があるリポジトリは、隠さず errors に載せ、他のリポジトリは読む。
export function collect(gori) {
  const root = reposDir(gori);
  const items = [];
  const errors = [];
  for (const repo of repoNames(gori)) {
    try {
      for (const it of loadItems(join(root, repo, 'pool'))) items.push({ repo, id: it.id, fields: it.fields, body: it.body });
    } catch (e) {
      if (!(e instanceof PoolError)) throw e;
      errors.push({ repo, message: e.message });
    }
  }
  return { items, errors };
}

const text = (status, body, extra = {}) => ({ status, type: 'text/plain; charset=utf-8', body, ...extra });
const TODO_PATH = /^\/api\/pool\/([^/]+)\/([^/]+)\/todo$/;

// proposed の一件を todo に上げる。遷移の決まりは tools/records/pool todo と同じ moveItem を通す。
// Origin がこのページ自身でない要求は断る。ブラウザで開いている別のサイトのページは 127.0.0.1 に POST を送れるので、
// Host の検査だけでは、そのページに着手を承認させてしまうためである。ブラウザは POST に必ず Origin を付ける。
function todo(gori, [, repo, id], { host, origin }) {
  if (origin !== `http://${host}`) return text(403, 'Origin がこのページでない\n');
  if (!repoNames(gori).includes(repo)) return text(404, `リポジトリ ${repo} のプールは無い\n`);
  try {
    moveItem(join(reposDir(gori), repo, 'pool'), id, { from: TODO_FROM, to: 'todo', updated: nowIso() });
  } catch (e) {
    if (!(e instanceof PoolError)) throw e;
    return text(409, `${e.message}\n`);
  }
  return { status: 200, type: 'application/json; charset=utf-8', body: JSON.stringify({ repo, id, status: 'todo' }) };
}

const decode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

// 一つの要求への応答 { status, type, body, allow? } を返す。
// Host がこのマシンを指す名前でない要求は断る。別のサイトのページが、名前を 127.0.0.1 に向け直してプールを読むのを防ぐためである。
export function respond(gori, { method, url, host, origin }) {
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? '')) return text(403, 'Host が 127.0.0.1 か localhost でない\n');
  const path = new URL(url, 'http://127.0.0.1').pathname;
  const m = TODO_PATH.exec(path);
  if (m) return method === 'POST' ? todo(gori, m.map(decode), { host, origin }) : text(405, 'todo への遷移は POST で送る\n', { allow: 'POST' });
  if (method !== 'GET' && method !== 'HEAD') return text(405, '書き込みは todo への遷移だけを受け付ける。却下と done は tools/records/pool で行う\n', { allow: 'GET, HEAD' });
  if (path === '/api/pool') return { status: 200, type: 'application/json; charset=utf-8', body: JSON.stringify(collect(gori)) };
  const file = FILES[path];
  if (!file) return text(404, `${path} は無い\n`);
  return { status: 200, type: file[1], body: readFileSync(join(STATIC, file[0])) };
}
