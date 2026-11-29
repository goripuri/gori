// プールの表示の決まり。ページ（index.html）がブラウザで読み込み、テストが node で読み込む。DOM に触れない。

// カンバンの列の順。左から、起票された、着手を承認した、済んだ、却下した。
const STATUSES = ['proposed', 'todo', 'done', 'rejected'];
// 済んだ状態。既定では表示しない。
const CLOSED = ['done', 'rejected'];
const isClosed = (it) => CLOSED.includes(it.fields.status);

// 一件のラベル。frontmatter の labels が無ければ空。
export const labelsOf = (it) => (Array.isArray(it.fields.labels) ? it.fields.labels : it.fields.labels ? [it.fields.labels] : []);

// 表示する一件。repo と kind は空なら絞らない。labels は、そのすべてを持つ一件に絞る。query は空白で区切った語のすべてを、題か本文か ID に含むもの。
export function visible(items, { repo = '', kind = '', labels = [], showClosed = false, query = '' } = {}) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((it) => {
    if (!showClosed && isClosed(it)) return false;
    if (repo && it.repo !== repo) return false;
    if (kind && it.fields.kind !== kind) return false;
    if (!labels.every((l) => labelsOf(it).includes(l))) return false;
    const hay = `${it.id}\n${it.fields.title ?? ''}\n${it.body}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

// リポジトリごとの件数（名前の順）。絞り込みの選択肢に使うので、リポジトリの絞り込みだけは掛けずに数える。
export function repoCounts(items, filter = {}) {
  const counts = new Map();
  for (const it of visible(items, { ...filter, repo: '' })) counts.set(it.repo, (counts.get(it.repo) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([repo, count]) => ({ repo, count }));
}

// ラベルごとの件数（名前の順）。絞り込みの選択肢に使う。今の絞り込みに当てはまる一件から数えるので、
// 選んだラベルと一緒に持たれているラベルだけが並び、押すとさらに絞れる。選んでいるラベルは、当てはまる一件が無くても残す（外せるようにする）。
export function labelCounts(items, filter = {}) {
  const counts = new Map((filter.labels ?? []).map((l) => [l, 0]));
  for (const it of visible(items, filter)) for (const l of new Set(labelsOf(it))) counts.set(l, (counts.get(l) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([label, count]) => ({ label, count }));
}

// 待っている一件は起票の古い順（待ち行列の順）、済んだ一件は更新の新しい順に並べる。
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byUpdatedDesc = (a, b) => {
  const [x, y] = [a.fields.updated ?? '', b.fields.updated ?? ''];
  return x < y ? 1 : x > y ? -1 : byId(a, b);
};
const sorted = (items, status) => items.filter((it) => it.fields.status === status).sort(CLOSED.includes(status) ? byUpdatedDesc : byId);

// カンバンの列。済んだ状態の列は showClosed のときだけ作る。
export function kanban(items, showClosed = false) {
  return STATUSES.filter((s) => showClosed || !CLOSED.includes(s)).map((status) => ({ status, items: sorted(items, status) }));
}

// バックログの行。次に着手する順で、承認済み（todo）、承認待ち（proposed）、済んだもの（done、rejected）と並べる。
export function backlog(items) {
  return ['todo', 'proposed', 'done', 'rejected'].flatMap((s) => sorted(items, s));
}

// 本文を、表示の塊に分ける。プールの本文が使う形（見出し、箇条書き、番号付きの手順、コードの囲み、段落）だけを扱う。
// 一文一行で書かれるので、段落の中の改行は残す。
export function blocks(body) {
  const out = [];
  let fence = null;
  for (const line of body.replace(/\r\n/g, '\n').split('\n')) {
    const last = out.at(-1);
    if (fence !== null) {
      if (line.trimEnd() === '```') {
        out.push({ type: 'code', text: fence.join('\n') });
        fence = null;
      } else fence.push(line);
      continue;
    }
    let m;
    if (/^```/.test(line)) fence = [];
    else if ((m = /^(#{1,6}) (.+)$/.exec(line))) out.push({ type: 'heading', level: m[1].length, text: m[2].trim() });
    else if ((m = /^\s*(?:-|(\d+)\.) (.+)$/.exec(line))) {
      const ordered = m[1] !== undefined;
      if (last?.type === 'list' && last.ordered === ordered && !last.closed) last.items.push(m[2]);
      else out.push({ type: 'list', ordered, items: [m[2]] });
    } else if (line.trim() === '') {
      if (last) last.closed = true;
    } else if (last?.type === 'paragraph' && !last.closed) last.lines.push(line);
    else out.push({ type: 'paragraph', lines: [line] });
  }
  if (fence !== null) out.push({ type: 'code', text: fence.join('\n') });
  return out.map(({ closed, ...b }) => b);
}
