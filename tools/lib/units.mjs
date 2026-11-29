import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readFrontmatter } from './frontmatter.mjs';

const FLAT = [
  { dir: 'knowledge/procedures', kind: 'procedure', prefix: 'procedures' },
  { dir: 'knowledge/criteria', kind: 'criterion', prefix: 'criteria' },
  { dir: 'knowledge/agents', kind: 'role', prefix: 'agents' },
  { dir: 'knowledge/config', kind: 'config', prefix: 'config' },
];

function mdFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.md') && statSync(join(dir, f)).isFile())
    .sort();
}

export function discoverUnits(root) {
  const units = [];
  for (const { dir, kind, prefix } of FLAT) {
    for (const f of mdFiles(join(root, dir))) {
      const id = f.slice(0, -3);
      units.push({ kind, id, key: `${prefix}/${id}`, path: `${dir}/${f}` });
    }
  }
  const skillsDir = join(root, 'knowledge', 'skills');
  if (existsSync(skillsDir)) {
    for (const id of readdirSync(skillsDir).sort()) {
      const rel = `knowledge/skills/${id}/SKILL.md`;
      if (existsSync(join(root, rel))) units.push({ kind: 'capability', id, key: `skills/${id}`, path: rel });
    }
  }
  return units.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function loadUnit(root, unit) {
  return { ...unit, ...readFrontmatter(readFileSync(join(root, unit.path), 'utf8')) };
}

export function parseRootArg(argv) {
  const i = argv.indexOf('--root');
  if (i < 0) return null;
  return argv[i + 1] ?? null;
}

// 文字列を、正規表現の中でそのままの文字として当たる形にする。
export const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 前後が参照キーの文字なら別の名前の一部（criteria/done と criteria/done-check）なので、一致に数えない。
export function mentions(text, key) {
  const esc = escapeRegExp(key);
  return new RegExp(`(?<![A-Za-z0-9_/-])${esc}(?![A-Za-z0-9_-])`).test(text);
}

export function unitPath(root, key) {
  const u = discoverUnits(root).find((x) => x.key === key);
  return u ? u.path : null;
}
