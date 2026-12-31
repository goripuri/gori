---
id: design-dialogue
kind: procedure
when: 製品、仕組み、文書の構成などの設計を、人間と一つずつ決めながら固め、設計の文書に反映するとき
refs: [skills/decision-log, skills/doc-writing, skills/work-branch, skills/commit, skills/delegate, agents/researcher, criteria/autonomy, criteria/done, procedures/feature, procedures/gori-harness-change, procedures/investigation]
provenance:
  added: 2026-11-08
  source: 利用者の依頼。設計を人間と一つずつ決める作業を、その場で書いた手順書で進めていたのを手順書にした
  patterns: [alternatives-not-weighed]
  enforced_by: [lint:procedure-sections, lint:procedure-steps]
---

## 対象

設計を人間との対話で決め、設計の文書に反映する作業。
決めるのは人間で、担当は現状の把握、案と推奨、決定の記録を受け持つ。
決めた設計の実装は対象にせず、別の作業として `procedures/feature` で進める。
gori の知識ファイルと道具を変える実装は、`procedures/gori-harness-change` で進める。
調べて答えるだけで何も決めない問いは、`procedures/investigation` で進める。

## 手順

1. 対象の文書と実装を読み、文書と実装のずれと、まだ決まっていない点を人間に示す。
2. 解決したい問題を一文にする。誰が、どんな場面で、何に困っているかを人間に尋ね、答えから問題文の案を二つか三つ作り、推奨と理由を添えて人間に選んでもらう。選ばれた問題文を `skills/decision-log` の decision 行に残す。
3. 問題文から、決める項目と決める順序を挙げて人間に示し、増減を確かめる。確かめた項目と反映する文書を、`${CLAUDE_PLUGIN_ROOT}/tools/records/log add --task <作業ID> --type accept --what "<文書>に<項目>の決定が書かれている"` で accept 行として記録する。
4. 項目を順に一つずつ決める。一度に出す問いは一つにし、選択肢と推奨と理由を添える。推奨を添える項目では、問いを出す前に、問題文とその項目だけを依頼文にして、`agents/researcher` に案を一つ作らせる（`skills/delegate`）。担当の案と推奨は、依頼文に書かない。返った案を担当の選択肢に加え、同じ観点の表で比べてから、推奨と理由を添える。観察や調査で決まる点と、人間が既に答えを示した項目では、作らせない。観察や調査で決まる点は、`criteria/autonomy` に従って人間に尋ねずに調べ、結果を添えて示す。人間の外の事実（利用者の今のやり方や不満など）が要るなら、担当が質問票を用意し、人間が集めて持ち帰る。質問は過去の実際の行動を聞く形にし、案を先に見せない。人間が選んだ答えを、理由とともに decision 行に残す。
5. 後の項目で、前の決定と食い違う事実が出たら、前の決定の直し方を人間に示し、承認を得てから decision 行で直す。
6. `skills/work-branch` の 2 に従って作業 ID の worktree に入り、その中で、決めたことを `skills/doc-writing` に従って手順 3 の文書に反映し、取り下げた案や古い前提を置き換える。差分を人間に示して確認を得る。
7. 人間に commit を頼まれたら、worktree の中で `skills/commit` に従って commit し、`criteria/done` に従ってレビューを依頼する。合格したら、`skills/work-branch` の 3 の、リモートが無い場合の手順に従って main に入れる。リモート（origin）があっても PR は作らない。

## 禁止事項

- 人間の代わりに決めない。推奨を出しても、人間が選ぶまで決定として扱わない。
- 人間が答えていない点を決定として文書に書かない。答えが無かった点は未確認として残す。
- 実装を変えない。
- 人間に頼まれていない commit をしない。
- 本体のチェックアウトの作業ツリーを変えない。文書は作業 ID の worktree の中で書き、直す。

## 終わりの条件

手順 3 の accept 行の決定がすべて文書に書かれ、人間が差分を確認したと会話で述べ、各決定が decision 行に残っている。
commit を頼まれたなら、`verdict check` が終了コード 0 を返した commit が main に fast-forward で入っている。

## 報告

- 問題文。
- 決めた項目ごとの決定と、未確認として残した点。
- 反映した文書と、その差分。
