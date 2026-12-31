// リポジトリごとの計画（gori の git の共通ディレクトリの下の gori/repos/<名前>/plans/）を読み書きする部品。
// 設計は docs/design.md の「計画」にある。
// 一つの計画を一つのファイルに置き、作業（## W<n>）ごとに状態、依存、受け入れ条件を持たせる。
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PoolError, STAMPED_ID, acceptanceItems, goriCheckout, parseItem, readItem, resolvePool, serializeItem } from './pool.mjs';

const fail = (msg, code = 2) => {
  throw new PoolError(msg, code);
};

export const PLAN_ID = STAMPED_ID;
// closed はすべての作業が done になった計画、withdrawn は人間がやめると決めた計画。
export const PLAN_STATUSES = ['open', 'closed', 'withdrawn'];
const WORK_HEADING = /^## (W\d+)\s+(\S.*)$/;
const STATE_LINE = /^- 状態:\s*(.+)$/;
const DEPS_LINE = /^- 依存:\s*(.+)$/;
const SHA = /^[0-9a-f]{7,40}$/;

export const plansDir = (dir) => join(dir, 'plans');
export const planPath = (dir, id) => join(plansDir(dir), `${id}.md`);

// 本文から作業を読む。形の崩れは推測で埋めず失敗にする。
// 作業は「## W<n> <題>」で始まり、次の「## 」の前までである。その中に「- 状態: todo」か「- 状態: done <SHA>」、
// 「- 依存: なし」か「- 依存: W1, W2」、「### 受け入れ条件」の下の - で始まる行を持つ。
export function parseWorks(body, file) {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const works = [];
  let cur = null;
  lines.forEach((l, i) => {
    if (/^## /.test(l)) {
      const m = WORK_HEADING.exec(l.trimEnd());
      // W<番号> で始まるのに形に合わない見出しは、節として読み飛ばさない。読み飛ばすと、その作業が着手されないまま計画が閉じる。
      if (!m && /^## W\d+(?![A-Za-z0-9])/.test(l)) fail(`${file}:${i + 1}: 作業の見出しとして読めない（## W<番号> <題> の形で書く）: ${l.trimEnd()}`);
      cur = m ? { id: m[1], title: m[2], lines: [] } : null;
      if (cur) works.push(cur);
      return;
    }
    if (cur) cur.lines.push({ text: l, at: i });
  });
  if (works.length === 0) fail(`${file}: 作業（## W<番号> <題>）が無い`);
  const ids = new Set();
  for (const w of works) {
    if (ids.has(w.id)) fail(`${file}: ${w.id} が二つある`);
    ids.add(w.id);
    const state = w.lines.map((x) => ({ ...x, m: STATE_LINE.exec(x.text.trim()) })).filter((x) => x.m);
    if (state.length !== 1) fail(`${file}: ${w.id} に「- 状態: todo」か「- 状態: done <SHA>」の行がちょうど一つ要る`);
    const [kind, sha, ...extra] = state[0].m[1].trim().split(/\s+/);
    if (kind === 'todo' && sha === undefined) w.status = 'todo';
    else if (kind === 'done' && sha && SHA.test(sha) && extra.length === 0) Object.assign(w, { status: 'done', commit: sha });
    else fail(`${file}: ${w.id} の状態「${state[0].m[1].trim()}」は todo か done <SHA> でない`);
    w.stateAt = state[0].at;
    const deps = w.lines.map((x) => DEPS_LINE.exec(x.text.trim())).filter(Boolean);
    if (deps.length !== 1) fail(`${file}: ${w.id} に「- 依存: なし」か「- 依存: W1, W2」の行がちょうど一つ要る`);
    const d = deps[0][1].trim();
    w.deps = d === 'なし' ? [] : d.split(/\s*[,、]\s*/);
    const criteria = w.lines.map((x) => x.text);
    const at = criteria.findIndex((l) => l.trimEnd() === '### 受け入れ条件');
    const section = at < 0 ? [] : criteria.slice(at + 1);
    const next = section.findIndex((l) => /^#{1,3} /.test(l));
    w.criteria = (next < 0 ? section : section.slice(0, next)).map((l) => /^- (.+)$/.exec(l.trim())?.[1]?.trim()).filter(Boolean);
    if (w.criteria.length === 0) fail(`${file}: ${w.id} に受け入れ条件（### 受け入れ条件 の下の - で始まる行）が無い`);
  }
  for (const w of works) {
    for (const d of w.deps) {
      if (!ids.has(d)) fail(`${file}: ${w.id} の依存 ${d} がこの計画に無い`);
      if (d === w.id) fail(`${file}: ${w.id} が自分に依存している`);
    }
  }
  return works;
}

// 一つの計画を読む。fields は frontmatter、works は parseWorks の結果。
function parsePlan(text, file) {
  const { fields, body } = parseItem(text, file);
  for (const k of ['id', 'title', 'status', 'approved_by']) if (!fields[k]) fail(`${file}: frontmatter に ${k} が無い`);
  if (!PLAN_STATUSES.includes(fields.status)) fail(`${file}: status は ${PLAN_STATUSES.join(' か ')}`);
  return { fields, body, works: parseWorks(body, file) };
}

export function readPlan(dir, id) {
  if (!PLAN_ID.test(id)) fail(`${id} は計画の ID（計画を立てた作業 ID）の形でない`);
  const file = planPath(dir, id);
  if (!existsSync(file)) fail(`${id}: 計画が無い（${file}）`);
  const text = readFileSync(file, 'utf8');
  return { id, file, text, ...parsePlan(text, file) };
}

export function loadPlans(dir) {
  const pd = plansDir(dir);
  if (!existsSync(pd)) return [];
  return readdirSync(pd)
    .filter((f) => f.endsWith('.md') && PLAN_ID.test(f.slice(0, -3)))
    .sort()
    .map((f) => readPlan(dir, f.slice(0, -3)));
}

// 書き換えは一時ファイルに書いてから置き換え、書いた後に読み戻せることを確かめる。
export function writePlan(file, fields, body, { create = false } = {}) {
  const text = serializeItem(fields, body);
  parsePlan(text, file);
  if (create) {
    try {
      writeFileSync(file, text, { flag: 'wx' });
    } catch {
      fail(`${file} が既にある`);
    }
    return;
  }
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

// 依存がすべて done の、最初の todo の作業。無ければ null。
export function nextWork(plan) {
  const done = new Set(plan.works.filter((w) => w.status === 'done').map((w) => w.id));
  return plan.works.find((w) => w.status === 'todo' && w.deps.every((d) => done.has(d))) ?? null;
}

// 本文の作業 wid の状態の行を書き換えた本文を返す。parseWorks が字下げした行も読むので、字下げは保つ。
export function setWorkState(plan, wid, state) {
  const w = plan.works.find((x) => x.id === wid);
  const lines = plan.body.replace(/\r\n/g, '\n').split('\n');
  lines[w.stateAt] = `${/^\s*/.exec(lines[w.stateAt])[0]}- 状態: ${state}`;
  return lines.join('\n');
}

// 受け入れ条件の行の参照。pool:<ID> はプールの一件、plan:<計画ID>#W<n> は計画の一つの作業を指す（skills/decision-log）。
// 参照でなければ null、参照なら { ref, kind, items, approved } を返す。items はその時点の受け入れ条件、
// approved は、計画の作業で、計画が open かつ作業が todo のときに真（計画ごと人間が承認しているため。docs/design.md の「計画」）。
// 読めないときは PoolError を投げる。
const POOL_REF = /^pool:(\S+)$/;
const PLAN_REF = /^plan:([^#\s]+)#(W\d+)$/;
export function acceptRef(goriRoot, repo, what) {
  const text = what.trim();
  const p = POOL_REF.exec(text);
  const q = PLAN_REF.exec(text);
  if (!p && !q) return null;
  const pool = resolvePool(goriCheckout(goriRoot), repo);
  if (p) {
    const item = readItem(pool.poolDir, p[1]);
    const items = acceptanceItems(item.body);
    if (items.length === 0) fail(`${item.file}: 受け入れ条件（「## 受け入れ条件」の下の - で始まる行）が無い`);
    return { ref: p[1], kind: 'pool', items, approved: false, status: item.fields.status };
  }
  const plan = readPlan(pool.dir, q[1]);
  const w = plan.works.find((x) => x.id === q[2]);
  if (!w) fail(`${plan.file}: ${q[2]} が無い`);
  return { ref: `${q[1]}#${q[2]}`, kind: 'plan', items: w.criteria, approved: plan.fields.status === 'open' && w.status === 'todo', status: w.status };
}
