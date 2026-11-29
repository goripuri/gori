import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { modelFor } from '../../tools/lib/models.mjs';
import { readFrontmatter } from '../../tools/lib/frontmatter.mjs';
import { repoRoot } from '../helpers.mjs';

const toolsOf = (name) => {
  const fm = readFrontmatter(readFileSync(join(repoRoot, 'knowledge', 'agents', `${name}.md`), 'utf8'));
  assert.ok(!fm.error, fm.error?.message);
  return fm.fields.tools.value.split(',').map((s) => s.trim());
};

test('reviewer は読むことと Bash だけを持ち、編集の道具を持たない', () => {
  assert.deepEqual(toolsOf('reviewer').sort(), ['Bash', 'Glob', 'Grep', 'Read']);
});

test('quality-reviewer は読むことと Bash だけを持ち、編集の道具を持たない。models.md に quality-reviewer の行がある', () => {
  assert.deepEqual(toolsOf('quality-reviewer').sort(), ['Bash', 'Glob', 'Grep', 'Read']);
  assert.ok(modelFor(repoRoot, 'quality-reviewer'));
});

test('researcher は読むことと Bash と Web だけを持ち、編集の道具を持たない', () => {
  assert.deepEqual(toolsOf('researcher').sort(), ['Bash', 'Glob', 'Grep', 'Read', 'WebFetch', 'WebSearch']);
});

test('implementer は編集の道具を持つ', () => {
  const t = toolsOf('implementer');
  assert.ok(t.includes('Edit') && t.includes('Write'));
});

test('extract-reader は読むことと Bash だけを持ち、編集の道具を持たない', () => {
  assert.deepEqual(toolsOf('extract-reader').sort(), ['Bash', 'Glob', 'Grep', 'Read']);
});
