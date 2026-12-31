import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { cpSync, mkdirSync, mkdtempSync, openSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const fixture = (name) => join(repoRoot, 'tests', 'knowledge', 'fixtures', name);

export function run(bin, args) {
  const r = spawnSync(process.execPath, [join(repoRoot, 'tools', bin), ...args], { encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

export function tempTree(files) {
  const dir = mkdtempSync(join(tmpdir(), 'gori-test-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

export function copyFixture(name) {
  const dir = mkdtempSync(join(tmpdir(), 'gori-test-'));
  cpSync(fixture(name), dir, { recursive: true });
  return dir;
}

// 一時ツリーを git init する。
function asGoriRepo(dir) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const r = spawnSync('git', ['init', '-q', dir], { encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`git init に失敗した: ${r.stderr}`);
  return dir;
}
export const gitTree = (files) => asGoriRepo(tempTree(files));

// 記録（判断の記録、レビュー結果、E2E のログ）は gori のチェックアウトの .git/gori/repos/<名前>/ に置く（docs/design.md）。
// テストは一時の gori のチェックアウト（git init と .claude-plugin/plugin.json の name が gori）を作り、GORI_ROOT で道具に渡す。
// GORI_ROOT を渡し忘れると、道具は本物の gori のチェックアウトに書くので、記録の道具を呼ぶテストは必ず渡す。
export function fakeGori(prefix = 'gori-fake-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const r = spawnSync('git', ['init', '-q', dir], { encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`git init に失敗した: ${r.stderr}`);
  mkdirSync(join(dir, '.claude-plugin'), { recursive: true });
  writeFileSync(join(dir, '.claude-plugin', 'plugin.json'), '{"name":"gori"}\n');
  return dir;
}

// 偽の gh。--version には答え、api は `<METHOD> <endpoint（? より前）>` を routes.json で引いて応答し、呼び出しを calls.jsonl に残す。
export const FAKE_GH = `#!${process.execPath}
const fs = require('fs');
const dir = process.env.FAKE_GH_DIR;
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('gh version 0.0.0'); process.exit(0); }
let method = 'GET', input = false, endpoint = null;
for (let i = 1; i < args.length; i++) {
  if (args[i] === '--method') method = args[++i];
  else if (args[i] === '--input') { input = true; i++; }
  else if (!args[i].startsWith('-')) endpoint = args[i];
}
const stdin = input ? fs.readFileSync(0, 'utf8') : null;
fs.appendFileSync(dir + '/calls.jsonl', JSON.stringify({ args, method, endpoint, stdin }) + '\\n');
const routes = JSON.parse(fs.readFileSync(dir + '/routes.json', 'utf8'));
const key = method + ' ' + endpoint.split('?')[0];
if (!(key in routes)) { process.stderr.write('HTTP 404: no route ' + key); process.exit(1); }
process.stdout.write(JSON.stringify(routes[key]));
`;

// テストのプロセスで共有する一時の gori。一時リポジトリは mkdtemp の名前で互いに違うので、記録の場所も重ならない。
let shared = null;
export const testGori = () => (shared ??= fakeGori());

// 本体のチェックアウト main の記録の場所。名前は本体のチェックアウトのディレクトリ名である（worktree から書いても同じ）。
export const recordsDir = (main, gori = testGori()) => join(gori, '.git', 'gori', 'repos', basename(main));

// 疑似端末を開けない環境（review が起動したレビュアーの Seatbelt は openpty を拒む）では、疑似端末を要するテストを飛ばす。
// 飛ばすのは script が openpty の拒否で落ちたときだけで、それ以外の失敗は飛ばさない。
const ptyDenied = (() => {
  const argv = process.platform === 'darwin' ? ['-q', '/dev/null', '/usr/bin/true'] : ['-qec', 'true', '/dev/null'];
  const r = spawnSync('script', argv, { encoding: 'utf8', stdio: [openSync('/dev/null', 'r'), 'pipe', 'pipe'] });
  return r.status !== 0 && /openpty/i.test(`${r.stderr}${r.stdout}`);
})();
export const ptyTest = (name, fn) => test(name, ptyDenied ? { skip: '疑似端末を開けない環境（script: openpty が拒まれた）なので飛ばす' } : {}, fn);
