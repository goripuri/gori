// 差分のファイルを、テストのファイル、コードのファイル、そのほかに分ける。tools/records/review が、コードを変えてテストを変えない差分を止めるのに使い、
// tools/records/quality-review が、品質のレビューの要る差分（コードかテストのある差分）を見分けるのに使う。
// 判定は下の表で持つ。表に当たらないもの（.md、設定、画像など）は、そのほかである。
import { spawnSync } from 'node:child_process';

// テストのファイルのディレクトリ。パスの区切りのどこかに、この名前のディレクトリがあればテストのファイルである。
const TEST_DIRS = ['tests', 'test', '__tests__', 'spec', 'e2e'];
// テストのファイルの名前の形。
const TEST_NAMES = [/_test\.go$/, /^test_.*\.py$/, /_test\.py$/, /\.test\.[^.]+$/, /\.spec\.[^.]+$/, /_spec\.rb$/];
// コードのファイルの拡張子。
const CODE_EXTS = ['go', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'rs', 'java', 'kt', 'swift', 'sh', 'bash', 'zsh', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'php', 'scala', 'lua'];

export function isTestFile(path) {
  const parts = path.split('/');
  const name = parts.at(-1);
  return parts.slice(0, -1).some((d) => TEST_DIRS.includes(d)) || TEST_NAMES.some((re) => re.test(name));
}

// 拡張子の無いファイルだけが、先頭行の #! でコードのファイルになる。firstLineOf(path) はファイルの先頭行を返し、拡張子の無いファイルにだけ呼ぶ。
export function isCodeFile(path, firstLineOf = () => '') {
  if (isTestFile(path)) return false;
  const name = path.split('/').at(-1);
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return firstLineOf(path).startsWith('#!');
  return CODE_EXTS.includes(name.slice(dot + 1).toLowerCase());
}

// 差分のファイルのうち、テストを伴わずに変えたコードのファイル。テストのファイルが一つでも変わっていれば、空の配列を返す。
export function untestedCode(files, firstLineOf) {
  if (files.some(isTestFile)) return [];
  return files.filter((f) => isCodeFile(f, firstLineOf));
}

// 差分に、コードのファイルかテストのファイルが一つでもあるか。品質のレビューは、これが真の差分にだけ要る（docs/design.md の「品質のレビュー」）。
export function hasCodeOrTest(files, firstLineOf) {
  return files.some((f) => isTestFile(f) || isCodeFile(f, firstLineOf));
}

// isCodeFile に渡す firstLineOf を作る。ファイルの先頭行を、revs の commit を順に当たって読む。
// レビューする commit を先に、起点の commit を後に渡すと、消したファイルは起点の先頭行で見ることになる。
export function firstLineIn(repo, revs) {
  return (f) => {
    for (const at of revs) {
      const r = spawnSync('git', ['-C', repo, 'show', `${at}:${f}`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      if (r.status === 0) return r.stdout.split('\n')[0];
    }
    return '';
  };
}
