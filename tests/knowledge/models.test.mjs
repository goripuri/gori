import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { modelFor, parseModels } from '../../tools/lib/models.mjs';
import { readFrontmatter } from '../../tools/lib/frontmatter.mjs';
import { repoRoot, tempTree } from '../helpers.mjs';

test('models.md は implementer と reviewer の行を持つ', () => {
  assert.ok(modelFor(repoRoot, 'implementer'));
  assert.ok(modelFor(repoRoot, 'reviewer'));
});

test('models.md の表の行は | <役割> | <モデル名> | の形で読める', () => {
  const t = parseModels('| 役割 | モデル |\n| --- | --- |\n| reviewer | opus |\n| implementer | sonnet |\n');
  assert.equal(t.get('reviewer'), 'opus');
  assert.equal(t.get('implementer'), 'sonnet');
  assert.equal(t.size, 2);
});

test('reviewer の行が無い、またはファイルが無ければ推測せず失敗する', () => {
  const noRow = tempTree({ 'knowledge/config/models.md': '| implementer | sonnet |\n' });
  assert.throws(() => modelFor(noRow, 'reviewer'), /reviewer/);
  const noFile = tempTree({ 'x': '' });
  assert.throws(() => modelFor(noFile, 'reviewer'), /読めない/);
  const loose = tempTree({ 'knowledge/config/models.md': 'reviewer は opus である\n' });
  assert.throws(() => modelFor(loose, 'reviewer'));
});

test('agents/implementer の前置きの model は、models.md の implementer の行と同じである', () => {
  const fm = readFrontmatter(readFileSync(join(repoRoot, 'knowledge', 'agents', 'implementer.md'), 'utf8'));
  assert.ok(!fm.error, fm.error?.message);
  assert.equal(fm.fields.model?.value, modelFor(repoRoot, 'implementer'));
});
