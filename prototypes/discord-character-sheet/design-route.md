# 分離表示の設計経路・レビュー記録

2026-12-03。ユーザーの「設計つめてくれ」を、採用済みモックの詳細設計と操作契約へ具体化した。

## Design Route

Result: Partial（詳細設計を文書化。画像生成の技術検証・実機受入は未実施）

Mode: Route and orchestrate。ここでのorchestrateは専門手順の順次接続であり、別エージェントへの委譲はしていない。

### Evidence and Inherited Policies

| ID | Type | 根拠／規則 | 状態 | 引継ぎ先 |
|---|---|---|---|---|
| EP-01 | evidence | 会話で分離型を採用、今回の設計依頼 | confirmed | 主設計、契約化 |
| EP-02 | evidence | 主設計E-02〜E-10の現行コード・既存U16 | read verified、開発側checkoutを明示 | 主設計、契約化 |
| EP-03 | source-policy | source-policy-no-qiita-zenn、技術情報は公式一次資料 | applied | 全成果物 |
| EP-04 | change-scope | 設計書のみ。Bot実装・Discord投稿・開発側既存変更の編集はしない | applied | 全成果物 |
| EP-05 | evidence | nonce・添付更新・応答期限・429、Playwright撮影 | 2026-12-03公式資料確認 | 主設計§11、操作契約 |
| EP-06 | approval | 詳細の可逆的な設計判断は依頼範囲内。画像の公開確認は将来の製品操作 | assistantの承認待ちを設けない | 全成果物 |

### Request Coverage / Route

| 順 | Request | Artifact | 手順／Skill | 目的 | 入力と完了条件 | 結果 |
|---|---|---|---|---|---|---|
| 1 | R-01 表示・更新・出力範囲を詰める | A-01 `design-v1.md` §1〜§4 | 現行調査＋技術設計 | モックの曖昧さを実装判断へ変える | EP-01/02/03、既存U16と値の正本を守る | 文書化完了 |
| 2 | R-02 保存・送信・移行・復旧を詰める | A-01 §5〜§9 | 現行調査＋技術設計 | 片側失敗と外部APIの不確定を扱う | EP-02/04/05、ID・状態・責任・実装順を定義 | 文書化完了、G1/G5未検証 |
| 3 | R-03 正常／失敗の契約と受入条件を作る | A-02 `contracts-v1.md` | model-domain-invariants | 条件・操作・責任・テストの追跡 | A-01の目的・用語・設計判断とE-ID、全OPに事前・成功・失敗・副作用を定義 | Partial、実性能と実機のgapを残す |
| 4 | R-01〜03 変更・根拠を追跡する | A-03 本書 | route-design-work | 必要な専門手順だけ接続し結果を偽らない | EP-01〜06、未検証を独立記録 | Partialを維持 |

### Handoffs / Execution Record

| From | Result | 成果物 | To | 受入前提 | 未解決 |
|---|---|---|---|---|---|
| 現行コード調査 | Complete（読み取り範囲） | A-01 E-ID | 詳細設計 | 分離型の目的、現行ハブとU16、保存境界が判明 | 実装時の差分再確認 |
| 詳細設計 | Partial（実測前） | A-01 | model-domain-invariants | 正常状態と各操作・例外を定義済み、技術gapは保証条件に含めず分離 | G1/G5 |
| model-domain-invariants | Partial | A-02 | 実装時のG0〜G5 | 条件・テストをIDで接続。未実行テストを成功扱いにしない | Q-01〜03 |

### Excluded Skills

| Skill | 選ばない理由 |
|---|---|
| frame-purpose-goal-means | 閲覧と操作の並行稼働、分離型という目的・手段が会話で採用済み |
| interpret-design-context | 同じ語の意味衝突を調停する依頼ではない。visibility/hidden/output対象は現行U16を確認して区別 |
| discover-bounded-contexts / encapsulate-by-purpose | ドメインの全面再編をせず、既存feature/domain境界を維持 |
| analyze-data-destruction | 現行の送信状態・U16・保存契約から対象制約が判明。破壊実験はしない |
| plan-ai-assisted-refactoring | 本番のリファクタ実施計画ではない。追加機能の段階実装だけ示す |
| Claude／Orca worker | ユーザーから委譲依頼なし。単独で設計と照合 |

### Review / Result Decision

- R-01〜03はA-01〜03へ追跡できる。既存事実、今回の設計判断、実装前の検証事項を分離した。
- U16のWeb限定visibility、所有者向けread、min/maxの助言扱い、単一Nest前提に整合させた。
- 「送信timeoutなら再POST」「同版templateは不変」「古いメッセージの上へ後挿入」「Webのhiddenを秘密管理と同一視」「画像とDBの原子的確定」「nonceの永久保証」「固定20件の冪等枠の永久保証」を採用しない。
- 設計の自己レビュー後、durable request ledger、失効後の古いID拒否、私有PNGページAPI、legacyボタンからの迂回拒否、操作修復時のgeneration更新を補完した。
- 条件C-01〜C-17は独立のT-IDに接続した。OP-01〜10の期待拒否・不具合・失敗後状態と原子性を明記した。
- 完了を妨げる不明な製品方針はない。専門SkillのComplete要件にある「未確認事項なし」はG1/G5の実測前には満たさないため、全体状態はPartial。今回の依頼である設計文書作成はここまで仕上げ、実装や投稿へ範囲を広げない。

Router事後条件：PC-COMMON-1〜4＝適合（各R/AとEPを上表に記録）、PC-EXEC-1＝適合（Blockedなし、Partialを保持）、PC-EXEC-2＝適合（全依頼の設計成果物または実装時の検証gateへ追跡）。PC-ROUTE-1＝N/A（Route onlyではない）。
