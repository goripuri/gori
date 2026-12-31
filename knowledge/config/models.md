---
id: models
kind: config
refs: []
provenance:
  added: 2026-11-08
  source: harness-requirements.md H-E7。作業者とレビュアーを別のモデルにする制約は、要件ごと取り下げた（2026-11-26、人間の指示）
  patterns: []
  enforced_by: [test:models]
---

役割ごとのモデルの対応表である。
道具は、次の行を機械的に読む。
`tools/records/review` は reviewer の行を読み、文書だけの変更の軽いレビューでは reviewer-light の行を読む。
`tools/records/quality-review` は quality-reviewer の行を読む。
`tools/records/break` は breaker の行を読む。
`tools/auto/run` は implementer の行を読む。
`tools/learning/extract-run` は extract-run の行と procedure-scout の行を読み、extract-run の行が無ければ、抽出も手順書の候補も起動せず、失敗としてログに書く。
行の形は `| <役割> | <モデル名> |` に固定する。

| 役割 | モデル |
| --- | --- |
| implementer | sonnet |
| reviewer | opus |
| reviewer-light | sonnet |
| quality-reviewer | opus |
| breaker | sonnet |
| extract-run | sonnet |
| extract-judgment | opus |
| extract-tooling | sonnet |
| extract-alternative | opus |
| procedure-scout | opus |
