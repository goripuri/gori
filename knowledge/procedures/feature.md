---
id: feature
kind: procedure
when: チケット、要望、改善候補のプールの一件、計画の一つの作業で示された機能を実装し、レビューを通して PR か main への取り込みまで進めるとき
refs: [skills/decision-log, skills/delegate, skills/work-branch, agents/implementer, criteria/autonomy, criteria/done, procedures/integrate-main, procedures/gori-harness-change, skills/commit]
provenance:
  added: 2026-11-08
  source: harness-requirements.md H-K2, H-E5, H-E6。作業の種類 comment-only-fix から、振る舞いを変えない直しの確かめ方を足した。委任が担当の裁量で、委任しないセッションが多かったので、実装とテストを原則 implementer に任せる形にした（2026-11-26、人間の指示）。委任を必須にすると、担当がすでに文脈を持つ小さな直しまで委任に回り、担当の判断を上書きするので、自分で書くか委任するかを担当が `skills/delegate` の場面に照らして決める形に戻した（2026-12-09、人間の指示。出所は Anthropic の記事「Unhobbling agent harnesses」の、委任を必須にせず、委任が得になる場面を伝えるという指針）。受け入れ条件ごとのテストを担当が動かし直す手順は、レビュアーが同じテストを動かすので消した（2026-12-09、人間の指示。出所は Anthropic の記事「Unhobbling agent harnesses」の、仕上がった成果を終わりの条件に照らして検査し、重なる確かめの指示を避けるという指針）。プールの一件を feature で進め、gori の道具の変更が内容の承認なしに main に入ったので、gori の知識ファイルと道具の変更を対象から外した（2026-11-28、人間の指示）
  patterns: []
  enforced_by: [lint:procedure-sections, lint:procedure-steps, lint:procedure-review-entry, verdict:check]
---

## 対象

チケット、要望、改善候補のプールの一件、計画の一つの作業で示された機能を実装し、独立したレビューを通して、draft PR にまとめるか main に取り込む作業。
振る舞いを変えないコメント、注記、文書だけの直し（レビューの勧める指摘への対応を含む）も対象にする。
不具合の修正は対象にしない。
gori の知識ファイルと道具（`tools/`）を変える作業は、プールの一件から始めても対象にせず、`procedures/gori-harness-change` で進める。

## 手順

1. `skills/work-branch` の 1 に従って、チケットかプールの一件か計画の作業を読む。チケットの受け入れ条件を読み、何が満たされれば完了かを確かめる。曖昧な条件のうち、観察で決められないものだけを人間に尋ねる。確かめた受け入れ条件は、一つずつ `${CLAUDE_PLUGIN_ROOT}/tools/records/log add --task <作業ID> --type accept --what "<条件>"` で記録する。
2. `skills/work-branch` の 2 に従って作業 ID の worktree に入り、受け入れ条件を満たす変更と、変えた振る舞いを確かめるテストを書く。自分で書くか、`agents/implementer` に任せるかは、`skills/delegate` の委任が得になる場面に照らして決める。振る舞いを変えない変更（コメント、注記、文書だけの直し）なら、テストを書かない。
3. 変更を `skills/commit` に従って commit し、`criteria/done` に従ってレビューを依頼する。
4. 不合格なら、指摘ごとに直すか、直さない理由を示すかを決めて `skills/decision-log` の decision 行に残す。直す指摘は、手順 2 と同じ決め方で、自分で直すか委任し、直したら commit して手順 3 に戻る。
5. `skills/work-branch` の 3 に従って、draft PR を作るか main に取り込む。

## 禁止事項

- draft PR の作成のほかの外部への送信は `criteria/autonomy` に従う。

## 終わりの条件

`skills/work-branch` の 3 で draft PR を作る場合は、draft PR があり、その head の commit で `verdict check` が終了コード 0 を返し、判断の記録に done がある。
main に取り込む場合（リモートが無いか、gori 自身の変更）は、`verdict check` が終了コード 0 を返した commit が main に fast-forward で入り（入らなければ `procedures/integrate-main` の作業を始めていて）、判断の記録に done がある。

## 報告

- チケットと PR の URL。main に取り込んだなら、取り込んだ main の commit。
- 指摘の一覧と、それぞれへの対応（直した commit、または直さない理由）。
- `verdict check` の出力（レビューした commit の SHA とレビュアーを含む）。
- 指摘と対応を残した判断の記録のパス。
