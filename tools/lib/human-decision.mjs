// 記録を終わらせる人間の決定（プールの却下、計画の取り下げ）を確かめ、記録に書く欄にする部品。設計は docs/design.md の「改善候補のプール」と「計画」にある。
import { envSessionId } from './audit.mjs';
import { PoolError } from './pool.mjs';
import { secretRefusal } from './secrets.mjs';
import { checkHumanQuote, squash } from './transcripts.mjs';

// 秘密情報らしい文字列を含む欄があれば、書かずに終える。
export function rejectSecrets(fields) {
  const refusal = secretRefusal(fields);
  if (refusal) throw new PoolError(refusal, 2);
}

// 決定は人間が下す。Claude Code はコマンドに CLAUDECODE を渡すので、これがあれば、決定を頼んだ人間の発言を --quote で求め、
// 今の会話の最後の人間の発言と照らす（checkHumanQuote）。照らせた発言を記録に残す。エージェントが自分の判断で決めないためである。
// Claude Code の外の端末（CLAUDECODE が無い）では、人間が自分で実行しているので照らさない。
function decidedBy(quote, sub, act) {
  const refuse = (msg) => {
    throw new PoolError(msg, 2);
  };
  if (!process.env.CLAUDECODE) return squash(quote) ? `端末の人間 「${squash(quote)}」` : '端末の人間';
  if (!squash(quote)) refuse(`${sub}: Claude Code の中では、人間が会話で${act}を頼んだ発言を --quote にそのまま切り出して渡す。人間が頼んでいなければ実行しない（Claude Code の外の端末からは --quote なしで実行できる）`);
  const session = envSessionId();
  if (!session) refuse(`${sub}-unverified: 会話のセッション ID が無いので、${act}を頼んだ発言を照らせない。人間に Claude Code の外の端末から実行してもらう`);
  const r = checkHumanQuote(quote, { session });
  if (r.rule === 'question') refuse(`${sub}-question: ${r.reason}。問いへの答えの無い返事は、${act}の依頼ではない。問いに答えてから、${act}の言葉をもう一度もらう`);
  if (r.rule) refuse(`${sub}-unverified: ${r.reason}。最後の発言から切り出すか、${act}の言葉をもう一度送ってもらう`);
  return r.evidence;
}

// sub はサブコマンド、act は文面に出す決定の名前、by は決めた人を書く欄の名前。記録に足す欄（理由と、決めた人）を返す。
export function humanDecision({ sub, act, by, why, quote }) {
  // --quote は、照らす前に検査する。照らせなかったときの文面が、引用と最後の発言の先頭を出すためである。
  rejectSecrets({ '--why': why, '--quote': quote });
  const who = decidedBy(quote, sub, act);
  // 照らした結果には、選択式の質問の問いと答えも入る（checkHumanQuote）。記録に書く値をそのまま検査する。
  rejectSecrets({ [by]: who });
  return { reason: why, [by]: who };
}
