// 承認の行（log add --type approval）を、レビューの依頼文の材料として読む。
// レビュアーは、承認の行が何を承認しているかを、その発言の直前に担当が示したメッセージ（問いと案）で確かめる。
import { NOTIFICATION, assistantText, choiceAnswers, humanText, projectsDir, readLines, sessionFiles, squash } from './transcripts.mjs';

// 直前のメッセージは、一つ前の人間の発言から後の担当の発言をつないだものである。
// 選択式の質問（AskUserQuestion）への回答で書いた承認では、回答も人間の入力として区切りに数える。
// 文章の発言の承認では回答で区切らない。回答の前に示した案の本文を、レビュアーに渡し続けるためである。
// 作業の通知（<task-notification>）は人間の発言に数えず、またいでつなぐ。
// 長いメッセージでも問いは末尾に来やすいので、末尾の BEFORE_MAX 文字を残す。
const BEFORE_MAX = 4000;
function clip(t) {
  const s = squash(t);
  return [...s].length > BEFORE_MAX ? `…${[...s].slice(-BEFORE_MAX).join('')}` : s;
}
// 承認の行が指す人間の入力を探し、その直前のメッセージを返す。選択式の回答なら、各問いの文と選択肢と選んだ答えも返す。
function shownBefore(session, message, byChoice) {
  const file = session && session !== '-' ? sessionFiles(projectsDir()).get(session) : null;
  if (!file) return null;
  let said = [];
  for (const o of readLines(file)) {
    const a = assistantText(o);
    if (a !== null) said.push(a);
    const h = humanText(o);
    const answers = byChoice ? choiceAnswers(o) : null;
    if ((h === null || NOTIFICATION.test(h)) && !answers) continue;
    if (o.uuid === message) {
      const before = clip(said.join('\n'));
      if (!answers) return { before };
      const asked = o.toolUseResult?.questions ?? [];
      const choices = answers.map(({ question, answer }) => {
        const labels = (asked.find((q) => q.question === question)?.options ?? []).map((x) => x.label).filter(Boolean);
        return `問い「${squash(question)}」${labels.length ? ` 選択肢: ${labels.map((l) => `「${squash(l)}」`).join('、')}` : ''} 選んだ答え「${squash(answer)}」`;
      });
      return { before, choices };
    }
    said = [];
  }
  return null;
}

// 承認の行一つを、依頼文の一項目にする。r は判断の記録の行（{ line, row }）である。
export function approvalText(r) {
  const head = `- 行 ${r.line}: ${r.row.what}（${r.row.evidence}）`;
  const m = /^(発言|回答) (\S+) /.exec(r.row.evidence);
  if (!m) return `${head}\n  端末の人間が書いた承認で、直前のメッセージは無い。`;
  const found = shownBefore(r.row.session, m[2], m[1] === '回答');
  if (!found || (m[1] === '発言' && !found.before)) return `${head}\n  会話の記録を引けないので、直前のメッセージは確かめられない。`;
  const lines = [head];
  if (m[1] === '回答') {
    lines.push('  選択式の質問への回答で書いた承認である。問いの文は作業者が書いたもので、人間が選んだのは答えである。');
    if (found.choices) for (const c of found.choices) lines.push(`  - ${c}`);
  }
  lines.push(found.before ? `  この${m[1]}の直前に作業者が示したメッセージ:\n  > ${found.before}` : `  この${m[1]}の直前に、作業者のメッセージは無い。`);
  return lines.join('\n');
}

// 承認の行が指す発言の時刻（ミリ秒）。会話の記録で引けなければ null を返す。
function saidAt(session, message) {
  const file = session && session !== '-' ? sessionFiles(projectsDir()).get(session) : null;
  const at = file ? Date.parse(readLines(file).find((o) => o.uuid === message)?.timestamp) : NaN;
  return Number.isNaN(at) ? null : at;
}

// 承認の行 r が、その行より前の最後のレビュー結果の行（verdictRows のうち）より後に、人間が新しく答えたものか。
// 端末の人間が書いた行は、新しい答えである。指す発言の時刻を引けなければ、新しい答えとは数えない。
// log add は引用が最後の人間の発言に含まれることだけを確かめるので、レビューの前の発言を引き直した承認の行を、ここで外す。
export function answeredAfter(r, verdictRows) {
  const before = verdictRows.findLast((v) => v.line < r.line);
  if (!before) return true;
  const m = /^(?:発言|回答) (\S+) /.exec(r.row.evidence);
  if (!m) return true;
  const at = saidAt(r.row.session, m[1]);
  return at !== null && at > Date.parse(before.row.time);
}
