---
id: repo-prune
kind: procedure
when: gori の外のリポジトリのコード、テスト、文書から、使われなくなったもの、重複、消えた仕組みの残りを探して刈り込むとき
refs: [skills/delegate, skills/work-branch, procedures/gori-prune, criteria/done, criteria/no-bad-examples]
provenance:
  added: 2026-11-22
  source: 作業の種類 repo-prune から手順書にした。procedures/gori-prune は gori のリポジトリに固有で、ほかのリポジトリの刈り込みでは毎回その場で手順書を書いていた
  patterns: []
  enforced_by: [lint:procedure-sections, lint:procedure-steps]
---

## 対象

gori の外のリポジトリの全体（コード、テスト、文書）の棚卸しと、承認された候補の刈り込み。
gori のリポジトリの刈り込みは `procedures/gori-prune` で進める。

## 手順

1. コード、テストとフィクスチャとスクリプト、文書と散文の三つの観点に分け、読むだけの委任先に並行で棚卸しさせる（`skills/delegate`）。候補ごとに、パス:行、種類、根拠（実行したコマンドと結果）、確度（確か／要判断）を返させる。種類の分け方は `procedures/gori-prune` の手順 2 と同じで、真似されると困る書き方（`criteria/no-bad-examples`）も探させる。
2. 確かとされた候補を、自分で開いて確かめる。
3. 候補を、`procedures/gori-prune` の手順 4 に従って束に分け、人間に示し、承認を求めて止まる。
4. 同じ種類の候補が二件以上あるときの扱いと、止める検査を先に入れてから古いものを消す順序は、`procedures/gori-prune` の手順 5 に従う。検査は、そのリポジトリの lint かテストに足す。
5. 承認された束を、`skills/work-branch` に従って作業 ID の worktree で直し、そのリポジトリのテストの全体を通して commit し、`criteria/done` のレビューに合格してから渡す。

## 禁止事項

- 棚卸しの段階で、ファイルを変えない。
- 承認されていない候補を直さない。

## 終わりの条件

棚卸しの候補が、直したものと、理由を付けて外したものに分かれ、承認された束が、レビューに合格して渡されている。

## 報告

- 束ごとの、直したものと外したもの、その理由。
- 足した検査。
- 残した候補と、残した理由。
- 渡した先（PR の URL か、取り込んだ commit）と、`verdict check` の出力。
