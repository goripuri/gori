import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fixture, repoRoot, run, tempTree } from '../helpers.mjs';

test('正しいツリーは終了コード 0', () => {
  const r = run('knowledge/lint', ['--root', fixture('ok')]);
  assert.equal(r.status, 0, r.out);
});

test('リポジトリ自身が通る', () => {
  const r = run('knowledge/lint', ['--root', repoRoot]);
  assert.equal(r.status, 0, r.out);
});

const broken = [
  ['missing-section', 'knowledge/procedures/investigate.md', 'procedure-sections'],
  ['bad-ref', 'knowledge/procedures/feature.md', 'unresolved-ref'],
  ['copied-paragraph', 'knowledge/procedures/migrate.md', 'duplicated-paragraph'],
  ['kind-mismatch', 'knowledge/procedures/design.md', 'kind-mismatch'],
  ['bad-frontmatter', 'knowledge/procedures/research.md', 'bad-frontmatter'],
  ['missing-field', 'knowledge/procedures/maintain.md', 'missing-field'],
  ['bad-steps', 'knowledge/procedures/audit.md', 'procedure-steps'],
  ['unmentioned-ref', 'knowledge/procedures/review.md', 'unmentioned-ref'],
];

for (const [name, path, rule] of broken) {
  test(`${name}: ${path} が ${rule} で落ちる`, () => {
    const r = run('knowledge/lint', ['--root', fixture(name)]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, new RegExp(`^${path}:\\d+: ${rule}: `, 'm'));
  });
}

test('書き写しは両方のパスを名指しする', () => {
  const r = run('knowledge/lint', ['--root', fixture('copied-paragraph')]);
  assert.match(r.out, /knowledge\/procedures\/migrate\.md/);
  assert.match(r.out, /knowledge\/criteria\/done-check\.md/);
});

const unit = (extra) => `---
id: x
kind: procedure
when: 試験のとき
${extra}
provenance:
  added: 2026-11-10
  source: s
  patterns: []
  enforced_by: []
---
`;

const subsetViolations = {
  ブロックリスト: unit('refs:\n  - a'),
  'フロー map': unit('refs: {a: b}'),
  二段のネスト: unit('extra:\n  a:\n    b: c'),
  アンカー: unit('refs: &a []'),
  複数行スカラー: unit('refs: |'),
  キーの重複: unit('refs: []\nrefs: []'),
  リストが閉じない: unit('refs: [a, b'),
};

for (const [label, text] of Object.entries(subsetViolations)) {
  test(`部分集合の外 (${label}) は bad-frontmatter`, () => {
    const dir = tempTree({ 'knowledge/procedures/x.md': text });
    const r = run('knowledge/lint', ['--root', dir]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /^knowledge\/procedures\/x\.md:\d+: bad-frontmatter: /m);
  });
}

test('閉じの --- が無いと bad-frontmatter', () => {
  const dir = tempTree({ 'knowledge/procedures/x.md': '---\nid: x\n' });
  const r = run('knowledge/lint', ['--root', dir]);
  assert.match(r.out, /^knowledge\/procedures\/x\.md:1: bad-frontmatter: /m);
});

test('許される記法: 引用符つき文字列、行末コメント、空のリスト', () => {
  const body = ['## 対象', '', 'a', '## 手順', '', '1. b', '## 禁止事項', '', 'c', '## 終わりの条件', '', 'd', '## 報告', '', 'e'].join('\n');
  const text = unit('refs: []').replace('when: 試験のとき', 'when: "説明: コロンを含む" # コメント') + body;
  const dir = tempTree({ 'knowledge/procedures/x.md': text });
  const r = run('knowledge/lint', ['--root', dir]);
  assert.equal(r.status, 0, r.out);
});

test('不正な値は bad-value', () => {
  const body = ['## 対象', '## 手順', '## 禁止事項', '## 終わりの条件', '## 報告'].join('\n\n');
  const text = (unit('refs: []') + body).replace('added: 2026-11-10', 'added: 2026-13-45');
  const dir = tempTree({ 'knowledge/procedures/x.md': text });
  const r = run('knowledge/lint', ['--root', dir]);
  assert.match(r.out, /x\.md:\d+: bad-value: provenance\.added/);
});

test('見出しの順序違いは procedure-sections', () => {
  const body = ['## 手順', '## 対象', '## 禁止事項', '## 終わりの条件', '## 報告'].join('\n\n');
  const dir = tempTree({ 'knowledge/procedures/x.md': unit('refs: []') + body });
  const r = run('knowledge/lint', ['--root', dir]);
  assert.match(r.out, /^knowledge\/procedures\/x\.md:\d+: procedure-sections: /m);
});

test('id が違えば id-mismatch', () => {
  const body = ['## 対象', '## 手順', '## 禁止事項', '## 終わりの条件', '## 報告'].join('\n\n');
  const dir = tempTree({ 'knowledge/procedures/y.md': unit('refs: []') + body });
  const r = run('knowledge/lint', ['--root', dir]);
  assert.match(r.out, /^knowledge\/procedures\/y\.md:\d+: id-mismatch: /m);
});

test('コードブロックの中の段落は書き写しに数えない', () => {
  const long = 'これは四十文字を超える十分に長い一行であり、コードブロックの中に置かれている。';
  const mk = (id) => ({
    [`knowledge/criteria/${id}.md`]: `---
id: ${id}
kind: criterion
when: 試験
rule: 試験の規則。
refs: []
provenance:
  added: 2026-11-10
  source: s
  patterns: []
  enforced_by: []
---

\`\`\`
${long}
\`\`\`
`,
  });
  const dir = tempTree({ ...mk('a'), ...mk('b') });
  const r = run('knowledge/lint', ['--root', dir]);
  assert.equal(r.status, 0, r.out);
});

const procedure = (steps, refs = '[]', extra = '') =>
  unit(`refs: ${refs}`) + ['## 対象', '', 'a', '', '## 手順', '', steps, '', '## 禁止事項', '', 'c', '', '## 終わりの条件', '', 'd', '', '## 報告', '', `e${extra}`].join('\n');

const stepsViolations = {
  段落だけ: 'b をする。',
  空: '',
  '番号が 2 から': '2. b',
  '連番でない': '1. b\n3. c',
  '箇条書き': '- b',
  '項目の後に地の文': '1. b\n\nc をする。',
};

for (const [label, steps] of Object.entries(stepsViolations)) {
  test(`手順の形が不正 (${label}) は procedure-steps`, () => {
    const dir = tempTree({ 'knowledge/procedures/x.md': procedure(steps) });
    const r = run('knowledge/lint', ['--root', dir]);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /^knowledge\/procedures\/x\.md:\d+: procedure-steps: /m);
  });
}

test('複数行の項目と入れ子の箇条書きは手順として通る', () => {
  const dir = tempTree({ 'knowledge/procedures/x.md': procedure('1. b\n   続き\n   - 入れ子\n2. c') });
  assert.equal(run('knowledge/lint', ['--root', dir]).status, 0);
});

test('unmentioned-ref は別の名前の一部としての出現を数えない', () => {
  const crit = (id) => ({
    [`knowledge/criteria/${id}.md`]: `---\nid: ${id}\nkind: criterion\nwhen: 試験\nrule: 試験の規則。\nrefs: []\nprovenance:\n  added: 2026-11-10\n  source: s\n  patterns: []\n  enforced_by: []\n---\n\n${id} の本文。\n`,
  });
  const files = { ...crit('done'), ...crit('done-check'), 'knowledge/procedures/x.md': procedure('1. b', '[criteria/done]', ' `criteria/done-check` に従う') };
  const r = run('knowledge/lint', ['--root', tempTree(files)]);
  assert.match(r.out, /^knowledge\/procedures\/x\.md:\d+: unmentioned-ref: .*criteria\/done /m);
  files['knowledge/procedures/x.md'] = procedure('1. b', '[criteria/done]', ' `criteria/done` に従う');
  assert.equal(run('knowledge/lint', ['--root', tempTree(files)]).status, 0);
});

test('unlisted-ref は本文で名指して refs に無い知識ファイルを報告し、別の名前の一部と自分自身は数えない', () => {
  const crit = (id, body = `${id} の本文。`) => ({
    [`knowledge/criteria/${id}.md`]: `---\nid: ${id}\nkind: criterion\nwhen: 試験\nrule: 試験の規則。\nrefs: []\nprovenance:\n  added: 2026-11-10\n  source: s\n  patterns: []\n  enforced_by: []\n---\n\n${body}\n`,
  });
  const files = { ...crit('done'), ...crit('done-check', '`criteria/done-check` は自分を名指す。'), 'knowledge/procedures/x.md': procedure('1. b', '[]', ' `criteria/done` に従う') };
  const r = run('knowledge/lint', ['--root', tempTree(files)]);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /^knowledge\/procedures\/x\.md:\d+: unlisted-ref: .*criteria\/done /m);
  assert.doesNotMatch(r.out, /done-check\.md:\d+: unlisted-ref/);
  files['knowledge/procedures/x.md'] = procedure('1. b', '[]', ' `criteria/done-check2` に従う');
  assert.doesNotMatch(run('knowledge/lint', ['--root', tempTree(files)]).out, /unlisted-ref/);
});

const skill = (id, extra = '') => `---\nname: ${id}\n${extra}description: d\nid: ${id}\nkind: capability\nrefs: []\nprovenance:\n  added: 2026-11-10\n  source: s\n  patterns: []\n  enforced_by: []\n---\n\n${id} の本文。\n`;
const triggers = (rows) => `---\nid: triggers\nkind: config\nrefs: [skills/manual, skills/auto]\nprovenance:\n  added: 2026-11-10\n  source: s\n  patterns: []\n  enforced_by: []\n---\n\n能力は Skill ツールで \`gori:<id>\` として呼ぶ。\n\n| 状況 | 使うもの |\n| ---- | -------- |\n${rows}\n`;
const triggerTree = (manualRow) => ({
  'knowledge/skills/manual/SKILL.md': skill('manual', 'disable-model-invocation: true\n'),
  'knowledge/skills/auto/SKILL.md': skill('auto'),
  'knowledge/config/triggers.md': triggers(`| a のとき | \`skills/auto\` |\n${manualRow}`),
});

test('triggers の行が Skill ツールで呼べない能力を起動の仕方なしに指すと uninvocable-trigger', () => {
  const r = run('knowledge/lint', ['--root', tempTree(triggerTree('| b のとき | `skills/manual` |'))]);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /^knowledge\/config\/triggers\.md:\d+: uninvocable-trigger: skills\/manual /m);
  assert.doesNotMatch(r.out, /uninvocable-trigger: skills\/auto /);
});

test('Skill ツールの名前（gori:<id>）を書いても uninvocable-trigger は消えない', () => {
  const r = run('knowledge/lint', ['--root', tempTree(triggerTree('| b のとき | `skills/manual`（Skill ツールで `gori:manual` を呼ぶ） |'))]);
  assert.match(r.out, /^knowledge\/config\/triggers\.md:\d+: uninvocable-trigger: skills\/manual /m);
});

test('同じ行にスラッシュの起動形（/gori:<id>）を書けば uninvocable-trigger で落ちない', () => {
  const r = run('knowledge/lint', ['--root', tempTree(triggerTree('| b のとき | `skills/manual`（人間が `/loop /gori:manual` で起動する） |'))]);
  assert.equal(r.status, 0, r.out);
});

test('uninvocable-trigger は triggers 以外の知識ファイルと表の外の文を見ない', () => {
  const files = triggerTree('| b のとき | `skills/manual`（`/gori:manual`） |');
  files['knowledge/config/triggers.md'] = files['knowledge/config/triggers.md'].replace('能力は Skill', '`skills/manual` は表の外の文。能力は Skill');
  files['knowledge/config/other.md'] = triggers('| a のとき | `skills/auto` |\n| b のとき | `skills/manual` |').replace('id: triggers', 'id: other');
  const r = run('knowledge/lint', ['--root', tempTree(files)]);
  assert.equal(r.status, 0, r.out);
});

test('手順書が tools/records/review を直に名指しすると procedure-review-entry。quality-review と criteria/done は通る', () => {
  const bad = run('knowledge/lint', ['--root', tempTree({ 'knowledge/procedures/x.md': procedure('1. `${CLAUDE_PLUGIN_ROOT}/tools/records/review --task <作業ID>` でレビューさせる。') })]);
  assert.equal(bad.status, 1, bad.out);
  assert.match(bad.out, /^knowledge\/procedures\/x\.md:\d+: procedure-review-entry: /m);
  const ok = run('knowledge/lint', ['--root', tempTree({ 'knowledge/procedures/x.md': procedure('1. `tools/records/quality-review` の後、レビューを依頼する。') })]);
  assert.doesNotMatch(ok.out, /procedure-review-entry/);
});

// 来歴の検査。知識ファイルは判断基準一つにして、provenance だけを変える。
const sourced = ({ source = 's', patterns = '[]', extra = '', enforced = '[]' } = {}) =>
  `---\nid: x\nkind: criterion\nwhen: 試験\nrule: 試験の規則。\nrefs: []\nprovenance:\n  added: 2026-11-10\n  source: ${source}\n  patterns: ${patterns}\n${extra}  enforced_by: ${enforced}\n---\n\nx の本文。\n`;
const X = 'knowledge/criteria/x.md';
const lintTree = (files) => run('knowledge/lint', ['--root', tempTree(files)]);

test('enforced_by が実在しない検査を指すと unknown-enforcer で知識ファイルと項目を名指しする', () => {
  const r = lintTree({ [X]: sourced({ enforced: '[lint:no-such-rule, test:no-such-test, verdict:no-such, nokind, other:x, lint:procedure-steps, verdict:check, log:check]' }) });
  assert.equal(r.status, 1, r.out);
  for (const item of ['lint:no-such-rule', 'test:no-such-test', 'verdict:no-such', 'nokind', 'other:x']) {
    assert.match(r.out, new RegExp(`^knowledge/criteria/x\\.md:\\d+: unknown-enforcer: enforced_by の ${item} `, 'm'));
  }
  for (const item of ['lint:procedure-steps', 'verdict:check', 'log:check']) assert.doesNotMatch(r.out, new RegExp(`の ${item} `));
});

test('test:<名前> は tests/ の下の <名前>.test.mjs か <名前>.sh を指し、fixtures の下は数えない', () => {
  const files = { 'tests/a/foo.test.mjs': '', 'tests/b/test_bar.sh': '', 'tests/knowledge/fixtures/baz.sh': '' };
  assert.equal(lintTree({ ...files, [X]: sourced({ enforced: '[test:foo, test:test_bar]' }) }).status, 0);
  const r = lintTree({ ...files, [X]: sourced({ enforced: '[test:baz]' }) });
  assert.match(r.out, /^knowledge\/criteria\/x\.md:\d+: unknown-enforcer: enforced_by の test:baz /m);
});

test('verdict: と log: の表の名前は、道具の中に検査として実在する', () => {
  const src = readFileSync(join(repoRoot, 'tools', 'knowledge', 'lint'), 'utf8');
  for (const [kind, tool] of [['verdict', 'tools/records/verdict'], ['log', 'tools/records/log']]) {
    const m = new RegExp(`^\\s*${kind}: \\{.*names: \\(\\) => \\[([^\\]]*)\\]`, 'm').exec(src);
    assert.ok(m, `${kind} の表が読めない`);
    const names = m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
    assert.ok(names.length > 0);
    const toolSrc = readFileSync(join(repoRoot, tool), 'utf8');
    for (const name of names) assert.ok(toolSrc.includes(`'${name}'`) || toolSrc.includes(`function ${name}(`), `${tool} に ${name} が無い`);
  }
});

test('provenance.patterns が無いと missing-field、pattern の形でない要素は bad-value', () => {
  const missing = lintTree({ [X]: sourced().replace('  patterns: []\n', '') });
  assert.equal(missing.status, 1, missing.out);
  assert.match(missing.out, /^knowledge\/criteria\/x\.md:\d+: missing-field: 必須項目 provenance\.patterns /m);
  const bad = lintTree({ [X]: sourced({ patterns: '[ok-one, Bad_Name, "a b"]' }) });
  assert.equal(bad.status, 1, bad.out);
  assert.match(bad.out, /^knowledge\/criteria\/x\.md:\d+: bad-value: provenance\.patterns の「Bad_Name」/m);
  assert.match(bad.out, /bad-value: provenance\.patterns の「a b」/);
  assert.doesNotMatch(bad.out, /「ok-one」/);
});

test('provenance.cases を書くと、事例の id の有無に依らず bad-value で落ち、置き換えの案内は付かない', () => {
  for (const cases of ['[]', '[2026-01-01-a]']) {
    const r = lintTree({ [X]: sourced({ extra: `  cases: ${cases}\n` }) });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /^knowledge\/criteria\/x\.md:\d+: bad-value: provenance\.cases は使わない。.*provenance\.patterns に書く。$/m);
    assert.doesNotMatch(r.out, /cases の行を消し/);
  }
});

// 来歴がプールの一件を指す書き方。手元にプール（gori/repos/）が無くても落ちる。
test('来歴がプールの一件を指すと pool-provenance で落ち、直し方を示す', () => {
  const byId = lintTree({ [X]: sourced({ source: '"学び: x"', patterns: '[20260101-090000-demo-item, 20261108-090000-y]' }) });
  assert.equal(byId.status, 1, byId.out);
  assert.match(byId.out, /^knowledge\/criteria\/x\.md:\d+: pool-provenance: provenance\.patterns の「20260101-090000-demo-item」が.*patterns には学びの pattern を/m);
  assert.match(byId.out, /pool-provenance: provenance\.patterns の「20261108-090000-y」/);
  const byRef = lintTree({ [X]: sourced({ source: 'pool:20260101-090000-demo-item' }) });
  assert.equal(byRef.status, 1, byRef.out);
  assert.match(byRef.out, /^knowledge\/criteria\/x\.md:\d+: pool-provenance: provenance\.source の「pool:20260101-090000-demo-item」/m);
  assert.match(lintTree({ [X]: sourced({ source: '"学び: x、20260101-090000-demo"' }) }).out, /pool-provenance: provenance\.source/);
});

test('pattern、「学び: <pattern>」、課題管理のチケット番号は pool-provenance で落ちない', () => {
  const r = lintTree({ [X]: sourced({ source: '"学び: pool-dependency"', patterns: '[pool-dependency, label-dependency, task-15-x]' }) });
  assert.equal(r.status, 0, r.out);
  // 来歴がプールの一件を指すかだけを見るので、課題管理のチケット番号やラベルの語では落とさない。
  const ticket = lintTree({ [X]: sourced({ source: 'PROJ-3（成熟度は Backlog のラベル）' }) });
  assert.doesNotMatch(ticket.out, /provenance/);
});

test('判断基準は rule が無いと missing-field、空だと bad-value で落ちる。手順書には rule を求めない', () => {
  const none = lintTree({ [X]: sourced().replace('rule: 試験の規則。\n', '') });
  assert.equal(none.status, 1, none.out);
  assert.match(none.out, /x\.md:\d+: missing-field: 必須項目 rule がない$/m);
  const empty = lintTree({ [X]: sourced().replace('rule: 試験の規則。', 'rule: ""') });
  assert.equal(empty.status, 1, empty.out);
  assert.match(empty.out, /x\.md:\d+: bad-value: rule が空/);
  assert.equal(lintTree({ [X]: sourced() }).status, 0);
  assert.equal(run('knowledge/lint', ['--root', fixture('ok')]).status, 0);
});

test('知らないフラグと余分な引数は、検査をせずに終了コード 2 で止まる', () => {
  // 違反のあるツリーを渡す。検査が走れば 1 で終わり、違反の行が出る。
  for (const extra of [['--rot', 'x'], ['--check'], ['extra']]) {
    const r = run('knowledge/lint', ['--root', fixture('bad-ref'), ...extra]);
    assert.equal(r.status, 2, `${extra.join(' ')}: ${r.out}`);
    assert.doesNotMatch(r.out, /unresolved-ref/, extra.join(' '));
  }
});

test('知識ファイルが一つも無いルートは、合格を返さず 1 で終わり、ルートを名指しする', () => {
  // 出力にはルートのパスが入る。一時フォルダの名前は乱数で OK を含みうるので、合格の文は、パスを除いた出力で見る。
  // 名前に OK が入る場合を毎回起こすため、OK という名前のフォルダを渡す。
  const empty = join(tempTree({}), 'OK');
  mkdirSync(empty);
  const r = run('knowledge/lint', ['--root', empty]);
  assert.equal(r.status, 1, r.out);
  assert.ok(r.out.includes(empty), r.out);
  assert.doesNotMatch(r.out.replaceAll(empty, ''), /OK/);
  const missing = join(empty, 'no-such-dir');
  assert.equal(run('knowledge/lint', ['--root', missing]).status, 1);
});

const materialType = (items, sections) => `---\nid: material-x\nkind: config\nrefs: []\nprovenance:\n  added: 2026-12-13\n  source: s\n  patterns: []\n  enforced_by: []\n---\n\nx の型である。\n\n| 項目 | 値 |\n| --- | --- |\n${items}\n\n| 節 | 役目 |\n| --- | --- |\n${sections}\n`;
const typeItems = { 種類の名前: 'x の資料', 呼ぶ言い方: 'x', 主張: '要る', 相手: 'メンバー', 求める決定: '合意', 形式と分量: '文書、一枚', 要る材料: '記録' };
const itemRows = (over = {}) =>
  Object.entries({ ...typeItems, ...over })
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `| ${k} | ${v} |`)
    .join('\n');
const lintType = (items, sections = '| 冒頭 | 主張を言う |') => run('knowledge/lint', ['--root', tempTree({ 'knowledge/config/material-x.md': materialType(items, sections) })]);

test('資料の型は、七つの項目と節の表が埋まっていれば通る。主張は 要らない でも通る', () => {
  const ok = lintType(itemRows());
  assert.equal(ok.status, 0, ok.out);
  assert.equal(lintType(itemRows({ 主張: '要らない' })).status, 0);
});

for (const name of Object.keys(typeItems)) {
  test(`資料の型は、項目の表に「${name}」の行が無いと material-type-shape で落ちる`, () => {
    const r = lintType(itemRows({ [name]: null }));
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, new RegExp(`^knowledge/config/material-x\\.md:\\d+: material-type-shape: 項目の表に「${name}」の行が無い`, 'm'));
  });
}

test('資料の型は、項目の値が空か、主張の値が 要る でも 要らない でもないと落ちる', () => {
  const empty = lintType(itemRows({ 相手: '' }));
  assert.equal(empty.status, 1, empty.out);
  assert.match(empty.out, /material-type-shape: 「相手」の値が空である/);
  const claim = lintType(itemRows({ 主張: 'あれば' }));
  assert.equal(claim.status, 1, claim.out);
  assert.match(claim.out, /material-type-shape: 「主張」の値は/);
});

test('資料の型は、節の表が無い、行が無い、役目が空のどれでも落ちる', () => {
  const noTable = run('knowledge/lint', ['--root', tempTree({ 'knowledge/config/material-x.md': materialType(itemRows(), '').replace('| 節 | 役目 |\n| --- | --- |\n', '') })]);
  assert.match(noTable.out, /material-type-shape: 「節 \| 役目」の表が無い/);
  assert.match(lintType(itemRows(), '').out, /material-type-shape: 節の表に行が無い/);
  assert.match(lintType(itemRows(), '| 冒頭 | |').out, /material-type-shape: 節の名前か役目が空である/);
});

test('共通の書き方の設定（config/material）は、型の形の検査の対象にしない', () => {
  const body = materialType('| 文書の文体 | である |', '').replace('id: material-x', 'id: material').replace('| 節 | 役目 |\n| --- | --- |\n', '');
  const r = run('knowledge/lint', ['--root', tempTree({ 'knowledge/config/material.md': body })]);
  assert.equal(r.status, 0, r.out);
});

test('資料の型は、コードブロックの中に書いた表を、型の表として読まない', () => {
  const fenced = '```\n| 項目 | 値 |\n| --- | --- |\n' + itemRows() + '\n```';
  const body = materialType('| 種類の名前 | x |', '| 冒頭 | 主張を言う |').replace('x の型である。', 'x の型である。\n\n' + fenced);
  const r = run('knowledge/lint', ['--root', tempTree({ 'knowledge/config/material-x.md': body })]);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /material-type-shape: 項目の表に「呼ぶ言い方」の行が無い/);
});
