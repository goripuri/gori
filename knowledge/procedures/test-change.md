---
id: test-change
kind: procedure
when: 製品のコードを変えずに、検査やテストそのもの（単体テスト、E2E、lint の規則）を足す、または直すとき
refs: [skills/work-branch, skills/decision-log, skills/commit, criteria/done, criteria/test-behavior, procedures/feature, procedures/bug-fix]
provenance:
  added: 2026-11-22
  source: 作業の種類 test-only-change から手順書にした。bug-fix と feature は製品の変更をテストで確かめる前提で、検査そのものを直す作業が手順を飛ばすか、その場で手順書を書いていた
  patterns: []
  enforced_by: [lint:procedure-sections, lint:procedure-steps, lint:procedure-review-entry, verdict:check]
---

## 対象

検査やテストそのものを足す、または直す作業。
レビューの勧めに沿って検査を足す作業と、製品の正しい変更の後に落ちるようになった検査を直す作業を含む。
製品のコードを変える作業は対象にしない。機能は `procedures/feature`、不具合は `procedures/bug-fix` で進め、テストはその中で書く。

## 手順

1. `skills/work-branch` の 1 に従ってチケットかプールの一件を読み、2 に従って作業 ID の worktree に入る。検査が見張る振る舞いを、`${CLAUDE_PLUGIN_ROOT}/tools/records/log add --task <作業ID> --type accept --what "<振る舞い>が壊れると<検査>が落ちる"` で、`skills/decision-log` の accept 行として記録する。
2. 検査を足すか直す。何を確かめる検査にするかは `criteria/test-behavior` に従う。
3. 今の実装で、検査が通ることを確かめる。
4. 見張る振る舞いを一時的に壊し（対象のコマンドを動かなくする、期待する出力を変える）、検査が落ちることを確かめてから元に戻す。壊した箇所と落ちた出力を decision 行の evidence に残し、`git status` で壊した変更が残っていないことを確かめる。
5. `skills/commit` に従って commit し、`criteria/done` に従ってレビューを依頼する。不合格なら指摘に対応して commit し、レビューさせ直す。
6. `skills/work-branch` の 3 に従って、draft PR を作るか main に取り込む。

## 禁止事項

- 製品のコードを変えない。検査が製品の不具合を見つけたら、直さずに報告する。
- 検査を通すために、確かめる内容を弱めない。
- 壊して落ちることを確かめていない検査を、見張っていると報告しない。

## 終わりの条件

手順 4 の確認が済み、`verdict check` が終了コード 0 を返した commit が手順 6 で渡され、判断の記録に done がある。

## 報告

- 足したか直した検査と、それが見張る振る舞い。
- decision 行に残した、壊した箇所と、そのときに検査が落ちた出力。
- 渡した先（PR の URL か、取り込んだ main の commit）と、`verdict check` の出力。
