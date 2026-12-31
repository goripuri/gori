---
id: planning
kind: procedure
when: 一回の作業に収まらない大きな依頼を、作業に分けて計画にするとき
refs: [criteria/verify-each-unit, criteria/data-shape-first, procedures/design-dialogue]
provenance:
  added: 2026-11-18
  source: 人間が、開発作業のベースラインとして選んだ。大きな依頼を作業に分ける進め方を持つ手順書が無かった
  patterns: []
  enforced_by: [lint:procedure-sections, lint:procedure-steps]
---

## 対象

大きな依頼を、順に進められる作業に分け、作業ごとの受け入れ条件と順序を計画にまとめる作業。実装はしない。
設計そのものを決める作業は `procedures/design-dialogue` で進める。

## 手順

1. 依頼の目的と、終わったと言える状態を人間と確かめる。
2. 現状（コード、文書、進行中の作業）を調べる。
3. 作業に分ける。一つの作業は、一回のレビューで確かめられる大きさにし、確かめられる状態で終わるようにする（`criteria/verify-each-unit`）。後の作業を助ける土台を先に置く（`criteria/data-shape-first`）。
4. 作業ごとに、受け入れ条件、順序、依存を書く。分かっていない点と、人間の判断が要る点を分けて挙げる。
5. 計画を人間に示し、承認を得て、`${CLAUDE_PLUGIN_ROOT}/tools/records/log add --type approval` で記録する。
6. 承認された計画を、`${CLAUDE_PLUGIN_ROOT}/tools/records/plan add --task <この作業ID> --title <題>` で置く。本文の形は道具が検査し、断られたら直して置き直す。

## 禁止事項

- 計画の中の作業を、この作業の中で実装しない。
- 計画の作業を、改善候補のプールに載せない。
- 承認を得ずに、課題管理に起票しない。

## 終わりの条件

承認された計画が `plan list` に open で出て、どの作業にも受け入れ条件と依存がある。

## 報告

- 計画の ID（この作業 ID）。
- 作業の一覧と順序。
- 人間の判断が要る点。
