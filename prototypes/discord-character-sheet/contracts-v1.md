# 分離表示の操作契約と受入条件 v1

2026-12-05改訂。[主設計](./design-v1.md)と[テスト要求仕様](./test-requirements-v1.md)を対応させる。以下は新仕様の契約。

## Domain Contract

主要な操作・受入条件を記載した。未決の応答・旧ハブ削除は末尾の質問一覧で追跡し、PNG生成の実性能とDiscord実機での確認はG1/G5で行う。

Model purpose: P-01＝所有者が確認したシートの画像と、現在のプレイ操作を、同じキャラスレッドで混同なく提供する。

Normal state: 操作ハブは現在値を表示し、閲覧画像は承認済みsnapshotId・S番号・作成時刻に対応する。画像が未掲載・失敗中でも、現行の有効な操作ハブは利用できる。

分離表示、同一投稿の編集、削除済みなら所有者による明示修復のみ、という方針はユーザー確認済み。旧キャラの互換・旧ハブの移行は2026-12-05の決定で対象外。その他の競合処理、保持期間、初期表示は初版の設計判断。

### Evidence

| ID | 出典と位置 | 根拠／例 | Authority | Confidence |
|---|---|---|---|---|
| E-01 | 会話と主設計§1 | 同一スレッドで閲覧と操作を分ける。旧キャラ互換は対象外（2026-12-05） | ユーザー採用 | confirmed |
| E-02〜E-04 | 主設計§2のコード | 現行ハブの値・操作・送信と更新 | 現行実装 | read verified |
| E-05 | design-v1-ui.md U16 | Web visibilityはDiscordを制御しない | 既存の確定設計 | read verified |
| E-06〜E-08 | 主設計§2の描画・計算コード | hiddenは出力権限ではない、raw数値を保持 | 現行実装 | read verified |
| E-09〜E-10 | 主設計§2の保存・全体規約 | CAS、保存境界、依存方向 | 既存規約／コード | read verified |
| E-11 | 主設計§11のDiscord公式資料 | 添付置換、応答期限、nonce、429 | Discord一次資料 | 429は2026-12-04、他は2026-12-03確認 |
| E-12 | 主設計§1、§4〜§9 | 手動確認、状態、出力対象、予算 | 今回の設計判断 | proposed design |

### Completeness Inventory

| ID | 分類 | 要素とP-01への寄与 | Scope | 根拠 | 理由 |
|---|---|---|---|---|---|
| M-01 | data | 値、template pin、描画時snapshot | target | E-06〜E-09 | 表示の正本を1つにする |
| M-02 | data | 出力対象、見せ方、設定revision | target | E-12 | 確認した内容だけ掲載 |
| M-03 | data | 2つのmessageIdと送信状態 | target | E-04/E-12 | 片側失敗を独立管理 |
| M-04 | logic | sourceTokenと公開直前照合 | target | E-06/E-12 | 同版のlayout変更も識別 |
| M-05 | logic | 所有者・thread・generation・出力キー検査 | target | E-02/E-12 | 古いボタン・別threadの操作拒否 |
| M-06 | state | preview→apply、unknown→reconcile、withdraw→confirmed | target | E-11/E-12 | 外部APIの不確定を隠さない |
| M-07 | data/logic | durableなrequest ledger、asset manifest、GC | target | E-12 | 再起動後の要求と画像を復元 |
| M-08 | operation | OP-01〜OP-12 | target | E-01/E-12 | 下表で公開・内部の操作境界を定義 |
| M-09 | operation | 匿名Web閲覧／GM別出力 | excluded | E-05 | 新たな権限モデルは初版外 |
| M-10 | logic | Chromium実メモリ、日本語PDF最大シート | unknown | E-07/E-12 | G1で実測、予算の見直し条件 |
| M-11 | operation | 実機PC版の拡大・改行 | unknown | E-11 | G5の初回受入。スマホは対象外 |
| M-12 | operation | 画像自動生成／旧投稿並べ替え／複数worker運用 | excluded | E-04/E-12 | 初版では実行しない |

### Operations

| OP | 入力と旧状態 | 呼出し側の事前条件 | 供給側の責任・成功結果／新状態 | 期待される拒否 | 契約違反となる不具合 | エラー／失敗後状態 | 原子性・副作用 |
|---|---|---|---|---|---|---|---|
| OP-01 下書き保存 | settings, baseSettingsRevision | 所有者、有効な参照・配置、同revision | 下書きrevisionを1増加。掲載設定・値revisionは維持 | 他人、不正参照、常設5件超過・重複・対象外roll／resource、CAS競合 | 他人の下書き保存、公開物の無断変更 | 404/422/409。旧下書き保持 | DB1更新。Discord呼出し0。応答喪失後の同版PUTは409から再取得 |
| OP-02 preview生成 | requestId, settingsRevision | 所有者、最新下書き、同要求IDのpayload一致 | 要求別status URLから結果を照会する。同一キャラの新要求の受付確定で旧私有previewを失効させる。旧描画の遅延完了や新描画の失敗でも復活しない。受付済みapplyが参照する承認画像と配信状態は保持する。S番号と日時を予約し、順序付きdigestを保存。別ユーザーから参照不可 | 期限切れID、崩れたlayout、画像予算超過 | 未許可データの混入、途中画像をready化 | 新規受付のtransaction使用不能は503（preview-transaction-unavailable）。受付不成立なら旧preview維持。受付後の描画失敗では旧previewは復活しない。既掲載画像・ハブは維持。初回受付期間外の未知IDの応答詳細はQ案-05。画像失効・入力不正などは既定の応答を返す | ledger受付とjob予約をtransactionで対応付け。失敗ファイルはGC、共有送信0 |
| OP-03 画像・設定反映 | requestId, snapshotId, sourceToken, settingsRevision, restoreMissing?（側・欠落世代） | 所有者が実画像を確認、未失効、token一致、確認した掲載ID・thread・親・紐付け世代が受付と予約で一致 | 範囲縮小も承認済みpreviewによるこの操作で受け付ける。承認した画像と設定を既存側は同じ既知IDへ適用。各側で確実に未作成の場合のみ初回1件を予約。再紐付け後の初回は画像→操作の順。実在側のIDは維持。例外として新previewで所有者が明示した確定欠落側は、現行欠落世代へのCASで各1件を再作成。送信確認後delivered更新 | stale preview、削除済みasset、適用中 | プレビューと異なる画像投稿、古いjobが後勝ち | 旧版・利用不能な承認画像の新規applyは409。失効画像へのGETは410。PATCH中の確定欠落は元の要求を明示再作成待ちで終了し、再確認・別IDによる復旧へ。その他の途中失敗は最後に確認した段階、曖昧ならuncertain | DBとDiscordは非原子的。外部送信前に意図を永続化、画像成功・panel失敗は反映途中として再開。既知IDのGET待ちでもローカル縮小は先に確定。明示再作成待ちからは保存済みの有効範囲を引き継ぐ |
| OP-04 現在値保存・同期 | 既存値保存、sheet.revision | 既存保存契約、有限値 | 有効な掲載があれば値の確定直後に分離表示の操作パネルを編集。明示停止・再紐付け後の未承認状態では通常同期による共有送信0。画像のsnapshotは保持、鮮度欄を再計算 | 既存の値競合・非有限値 | 画像を無断再生成、12/10を10と偽装 | 既存エラー契約。Discord失敗で値保存を巻き戻さない | 値保存はDB原子更新、panelは再試行可能な派生物 |
| OP-05 グループ表示 | group, generation, page | 閲覧可能thread、有効な掲載generation | 本人だけに許可された操作を表示。非所有者はrollのみ | 古い設定・別thread | 他人へprivateパネル、対象外resourceがgroupから露出 | stale-control等をEphemeral表示。変異なし | Discord応答のみ、DB値変更0 |
| OP-06 判定 | actionKey, generation, interactionId | 現行の出力対象roll、同thread、参加者 | 本人への初回応答を先に返す。認可・受付と停止の順を確定して1回振り、出目が得られ次第、受理時の掲載2投稿の編集待ちを経ず実親へdetails（空なら判定名）を送信。履歴保存は送信開始後 | 古い／消えたキー、違うfieldRef、別thread | 拒否後にロール・投稿、副作用の自動二重実行 | 応答tokenが有効な間、親送信の確認・確定失敗・未確認を本人に伝える。履歴は待たない。再送時は既知の結果を返す。元の出目を一意に復元できる場合だけ同じIDで履歴を補い、不能なら結果未確認。重複受信・送達不明時の再ロールと再送は0。明確な429だけは同じ宛先・本文の配信を期限内に1回継続可能（C-16）。403は親投稿0、既知の出目の履歴1件。token失効後の案内はQ案-04 | ダイス・履歴・Discordは非原子的。既存保証を超えるexactly-onceを主張しない |
| OP-07 リソース変更 | actionKey, delta, interactionId | 所有者、有効対象・generation・delta | 本人に処理中を即応。認可世代と値版を含むCASで値を保存し、本人への結果とキャラ単位で直列化した既存パネル編集を直ちに起動 | 非所有者、無効delta、古いボタン | 権限拒否後の値変更、同interactionで2回増減 | 確定拒否は本人に通知し、同一interactionの再送には同じ拒否を返す。値不変。CAS結果が不明なら先に受付記録を照合 | splitは同一ID受付と値保存を同じキャラ文書の一回の条件付き更新で確定。初回受付15分未満・既存受付記録24時間 |
| OP-08 修復・照合 | requestId, target（view/control）, missingGeneration?, candidateMessageId? | 所有者の明示要求。再作成は掲載中＋確定欠落世代だけ。再紐付け中を除く全掲載段階でuncertainの照合可。停止中に採用したIDは認可を空に保って停止編集し、除去確認で完了。再紐付け中はOP-11。元threadのBot・opIdを確認 | 既知IDを採用、または欠落を確認した片側だけ1件再作成。相方のリンクは同じIDで編集 | 権限不足・旧送信未確定。missingで世代なし、uncertainで欠落世代あり、uncertain以外で候補IDありは422 | timeout後の盲目的POST、相方の自動再作成 | uncertain維持、missing/blockedと理由表示 | 観測と送信は別。nonceは補助、同時送信を許可しない |
| OP-09 掲載停止 | requestId, expectedPublicationVersion | 所有者、所有者GETが返す案内のみ・未掲載・切替中を含む掲載操作版に一致 | 初回適用の片側失敗中にも割り込める。停止受付で認可を先に失効。旧本文・添付の除去を確認して停止完了。共通範囲へ絞る縮小はOP-03で同じ失効順序を使う | 外部編集の権限不足・先行送信不明は反映保留 | 添付が残るのに「停止完了」、旧ボタンからの継続実行 | 反映未完了／uncertain。新規操作は拒否し続ける | revoke fenceを先に保存。外部除去確認まで完了にしない |
| OP-10 layout・asset変更検出 | 通知／定期検査 | 対象掲載が存在、snapshot読取可 | controlMetadataRevisionを進め、更新確認の表示へ。再生成0 | 資産・template不解決 | 別見せ方の全項目へ自動fallback、勝手に画像投稿 | layout-unavailable等、旧画像は作成時点として維持 | メタデータだけCAS。OP-03の縮小中は有効範囲だけを描き、OP-09の停止中は除去を優先する |
| OP-11 送信先の再紐付け | expectedBindingGeneration、候補参照candidateRef。再開は元世代 | 所有者、正規の選択先への紐付け資格、元世代一致 | 202＋状態URL。A停止・B再検証後に1回だけ切替。Bは両投稿未作成・操作未許可から新規承認で開始。同じ開始要求は進捗または直近の終了結果を返す | 他人404、不正候補422、別候補・古い世代・旧側停止未完の新規指定409。再送・競合判定後の現thread新規指定は全段階で422 | Aの未処理投稿の放置、Bへの旧画像転送 | Aの403は保留、Bの資格喪失確定はA停止済みで失敗終了。withdrawは候補を取り消しA停止を継続 | pendingRebind作成・旧認可失効を同一CAS。新規OP-02/03/08は保留中409。成功・取消・確定失敗は終端CASで世代を1進める |
| OP-12 新規splitの案内初期化 | 既存の所有者用スレッド作成成功イベント。interactionId・キャラ・確定宛先・紐付け世代 | 所有者確認済み、新規splitの未初期化印・未掲載状態・世代一致。切替／停止先行時は拒否 | 認可空の案内を画像場所→操作の順で用意し、所有者GETで各側の進捗を返す | 他人・旧世代・未移行ハブ・再紐付けを新規作成とみなさない | 遅延イベントで旧ボタン復活、重複投稿、未承認の値の露出 | 確定未送信ならnone、送達不明はuncertainで照合 | 世代・新規threadごとの初期化CASは元のoperationFenceVersionの一致を検査し、操作フェンス版と掲載操作版を各1回加算。OP-03/09/11先行時は印を閉じる。案内作成中の後着applyは409。各側の送信意図はC-08に従う |

OP-02のledger＋job予約は既存MongoDBのtransaction条件に依存する。起動時の非対応・稼働中の開始不能とも、未受付の有効な新規preview要求だけを503で拒否する。台帳・予約・旧previewの失効はいずれも0件。受付済みの同一IDは既存結果を返し、要求別GET・有効なpreviewの取得・承認、通常のDiscord操作にこの503判定を適用しない。commitの応答だけを失った場合は同じIDで台帳と予約を照合する。成立済みなら同じ受付を返し、不成立を確認した場合だけ通常の新規受付を試す。ファイル本体とDBは非原子的なので、manifestのpreparing/readyとchecksumで整合を回復する。OP-03/08の不確定は正常な運用状態であり、原子性違反を隠した成功ではない。

OP-03・08・09は、要求台帳でID・操作・payloadを確保し、キャラ文書の条件付き更新で受付記録と操作の効果（反映予約・修復予約・停止または縮小）を一緒に確定する。台帳だけが残れば要求別GETは「受付照合中」。元の生存試行だけが30秒以内にキャラCASを行う。中断・期限切れはGET・定期走査・起動・再送で正本を照合し、未受付なら終了を確定する。回復処理から新しい副作用を発動しない。キャラ側で確定済みならその記録を正として台帳を補い、予約・世代変更を繰り返さない。Discordへの送信は必要な予約確定後ただちに開始できる。送信結果が曖昧なら照合へ進む。 受付／終了CASでは試行が固定したoperationFenceVersionを照合して進める。終了記録を転記・除去した後も後着の旧CASは成立しない。

キャラ削除はOP-09と同じ認可停止を伴う。掲載先・未確定送信・私有資産の片付けを引き継ぐ場合に、本体削除と片付け記録への移管を同一transactionで確定する。移管不能なら本体・移管先とも変更せず、削除成功を返さない（応答と再試行案内はQ案-03）。未処理の掲載先・配信・描画予約／writer・私有資産・未転記受付・未完ダイスがすべてないことを本体削除時にも確認した場合に既存の削除契約を使う（旧ハブ単独はQ案-06）。移管後は外部確認・writer終了／資産GC・全台帳転記・ダイス証拠の独立記録への引継ぎをすべて確認して片付けを完了する（TR-23）。

### Conditions

| 条件 | OP | 種類 | 保証する条件 | 契約境界 | Enforcement owner | 根拠 |
|---|---|---|---|---|---|---|
| C-01 | 01/02/03/07/08/09/11/12 | Pre/Failure | 所有者だけが設定・画像・値・修復を変更。他人は状態／私有画像も取得不可 | API／handler | owner scope＋domain更新条件 | E-05/E-09/E-12 |
| C-02 | 全 | Invariant | 画像と操作は別ID。画像状態がhubの値同期を置換しない | 保存完了・応答 | character schema＋feature | E-04/E-12 |
| C-03 | 02/03/10 | Invariant | 画像の値・配置・版は1つの固定snapshotに属する | ready化・公開直前 | snapshot preparation | E-06/E-12 |
| C-04 | 03 | Pre/Failure | 確認後に値・layout・対象設定が変わったpreviewを新しい画像として適用しない | applyのキャラCAS（現行私有preview参照・期限を再照合） | sourceToken照合＋applyのキャラCAS | E-06/E-12 |
| C-05 | 02/03/05/06/07 | Invariant | imageの出力参照、panelの出力キーを別々にallow-list適用。新規項目を自動追加しない | 表示文書生成・handler | output projector＋handler | E-05/E-12 |
| C-06 | 02/03 | Invariant | 未許可raw values・palette・token・任意HTMLを画像workerへ送らない | worker入力 | 固定schemaとallow-list mapper | E-06/E-12 |
| C-07 | 02/03/09 | Invariant | 許可前のPNGは所有者領域。PDF背景も確認済み。範囲縮小の旧添付を残して完了にしない | preview read・送信・停止完了 | owner API＋delivery orchestrator | E-05/E-11/E-12 |
| C-08 | 03/08/12 | Failure/Invariant | 存否が曖昧な新規POSTを自動再送せずuncertainへ。送信権未消費・確定欠落・確認不能を区別し、元threadの削除を確認できたら旧宛先の片付けを閉じる。lease切れだけで送信を重ねない | 外部呼出し・再開 | durable送信意図＋照合 | E-04/E-11/E-12 |
| C-09 | 02/03/08/09 | Invariant | 同requestId・同payloadは再実行しない。OP-03/08/09の生存試行に合流した再送POSTは正本確定後に202、未受付終了なら409、操作フェンス版だけを進め掲載操作版は維持。別payloadは拒否。初回受付期間外の未知IDは拒否し、状態を変えない。HTTP応答の詳細はQ案-05 | 受付 | unique ledger＋時刻検査。03/08/09はキャラ文書の受付記録と照合 | E-12 |
| C-10 | 04 | Post/Invariant | 表示値はraw。trackの上限超過・負数を数値で隠さない | materialize・projection | existing engine policy | E-08 |
| C-11 | 04/10 | Post | 値更新とmetadata更新のどちらもパネル再描画を起動する。画像生成は起動しない | 保存・worker sweep | 両revisionの比較 | E-04/E-12 |
| C-12 | 05/06/07 | Pre/Failure | thread・generation・出力キー・fieldRefを照合。範囲切替の直前世代は主設計§4.3の共通キーと旧パネルの有効期間だけ受理。旧形式のボタンからsplitの操作を実行させない | 操作直前 | interaction受付とキャラCAS | E-02/E-12 |
| C-13 | 03/04/08/09 | Post | 実在する2投稿は同じIDで編集し、更新・停止時にメッセージDELETE/POSTは0。画像更新時は新PNGへ差替え。appliedSnapshotは送信確認後のみ | edit応答確認。確定欠落側の明示再作成はOP-03・08 | gateway＋manifest CAS | E-11/E-12 |
| C-14 | 03/08/09/12 | Invariant | 新規スレッド・再紐付け後の両側初回作成は通常画像場所→操作の順。画像場所の確定失敗時は操作側を先に作成可能。分離表示で作成済みの側は同じIDを編集 | 初回掲載・更新 | orchestrator | E-04/E-12 |
| C-15 | 02 | Failure | ページ・byte・時間上限を超えた画像は、切捨てて成功にしない | worker出力検証 | worker＋API budget validation | E-12 |
| C-16 | 03/04/06/07/08/09/12 | Failure | 429の再試行日時・回数が再起動後も残る。同一の制限下にある画像・パネル編集はともに期限後に再開する。全キャラのBot送信でglobalまたはbucket・リソースの待機を共有する。親の明確な429のみ同一結果で期限内に最大1回継続し、送達不明は再送0。403/404を区別 | 外部API失敗 | delivery state＋repository | E-11/E-12 |
| C-17 | 全 | Invariant | 初版は単一Nest、同一キャラの掲載2投稿の作成・編集・修復は直列。OP-06の親送信と本人への応答はこの待ち列の外。HPの即時編集も同じ直列処理を通し、範囲変更中は両投稿の版とパネルの最新確定値を確認して新範囲を有効化。画像失敗は値保存を無効化しない | 起動・worker実行 | deployment条件＋job CAS | E-04/E-12 |
| C-18 | 06/07 | Invariant | splitでは同じinteractionIdの受付は一度。ダイスの生存試行への重複到達は進行中のまま。出目と親への送達は別々の証拠で復元し、重複受信で再ロール・再投稿しない。未完履歴は起動・定期照合で補完。HPの成功と最終拒否は同じIDに片方だけを原子的に記録する。書込みの成否が曖昧なら照合し、確定拒否後の再送で値を変えない | 操作受付・再起動・再送 | キャラ文書の条件付き更新、同IDの履歴、親の応答記録 | 主設計§3.4・§8.2 |
| C-19 | キャラ削除（09関連） | Invariant | 分離表示の描画writer・未転記受付・未完ダイスも追跡し、片付け対象の有無を削除確定時に判定。削除先行なら予約・送信を開始しない。移管対象があれば本体削除と引継ぎが両方成立するか両方不成立 | 通常DELETE・内部削除・受付との競合 | 受付と共通の本体更新条件、移管transaction | 主設計§4.3 |
| C-20 | 02 | Failure | transaction開始不能でpreview専用503を返すのは、有効な新規生成の受付だけ。既受付の照会・再送と有効な旧版の承認は継続 | preview受付 | owner・既存ID照合、ledgerとjobの予約 | 主設計§6.1・§8.1 |
| C-21 | 11（02/03/08/09/12関連） | Invariant | 再紐付けの開始・終端とOP-12初期化でoperationFenceVersionを進める。OP-03/08/09の旧試行は元の紐付け世代・版が一致した場合だけ確定。pendingRebindが旧両IDと候補宛先を保持。旧側の停止・欠落確認と候補の再検証後、元世代へのCASでだけ切替確定。所有者版の加算は主設計§4.1の列挙に限定し、内部リトライ中のwithdrawを妨げない。取消と候補再検証の確定失敗は旧側の停止を維持して終了 | 所有者の紐付け・状態GET・再開 | ドメインの世代照合と配信worker | 主設計§4.1・§8.1 |

### One-condition Tests

実装時は以下の各行を独立したテストにする。主設計のG0〜G5へ割り当てた受入設計で、今回実行した新規テストではない。

| テスト | 条件 | 入力／例 | 期待結果 | 失敗後の検査 | レベル |
|---|---|---|---|---|---|
| T-01 | C-01 | 他人がdraftをPUT | 所有者不在と同じ404 | DB・Discord呼出し0 | API |
| T-02 | C-01 | 他人がpreview page URLを開く | 404、PNG本文0 | 私有pathやassetIdの関連を返さない | API |
| T-03 | C-01 | 非所有者がresourceを押す | Ephemeral拒否 | 値・revision不変 | handler |
| T-04 | C-02 | rendererが停止 | 画像jobだけfailed | hubの判定・値同期は利用可能 | integration |
| T-05 | C-03 | PDF生成中に配置版が更新 | 取得済みsnapshotの版だけで完了 | 旧値＋新配置の混在0 | renderer |
| T-06 | C-04 | preview後にHPを保存 | applyは409 preview-outdated | 既存画像維持、新規送信0 | feature |
| T-07 | C-04 | 同templateVersionのlayout編集 | sourceTokenが変化、apply拒否 | 自動全項目fallbackなし | feature |
| T-08 | C-05 | templateに項目／list行が増える | 新参照は出力候補だけ、未確認の出力0 | active allow-list維持 | pure |
| T-09 | C-05 | 常設のみ除外／パネル全体から除外した判定 | 前者はgroupに残り、後者はgroupにも出ない | 非対象action0 | projection |
| T-10 | C-06 | 未選択のtextに秘密文字列を入れる | worker payloadに文字列が無い | エラーログにも元値無し | pure |
| T-11 | C-07 | 確認前previewを作成 | 私有ファイルのみ | Discord送信0 | integration |
| T-12 | C-07 | PDF背景に固定の名前がある | previewへ残ることを示す | 「除外項目は全て消える」と案内しない | visual |
| T-13 | C-07 | 添付除去が403 | 停止は反映未完了 | 停止完了フラグ無し | gateway mock |
| T-14 | C-08 | POST成功後DB保存に失敗 | uncertainで照合待ち | 次のPOST回数0 | fault injection |
| T-15 | C-08 | sending中に再起動／lease失効 | 照合から再開 | 並行POST0 | restart integration |
| T-16 | C-09 | applyの同ID／同payloadを再送 | 同じ受付・結果参照 | 外部送信回数不変 | repository |
| T-17 | C-09 | 同ID／別snapshotId | 409 | 元要求保持 | API |
| T-18 | C-09 | ledger削除後の古いUUIDv7 | 新規受付を拒否。HTTPステータス・固定codeは判定保留（Q案-05） | 新job0 | feature |
| T-19 | C-10 | raw HP=12、max=10 | 数字は12/10 | 保存値12 | projection |
| T-20 | C-10 | raw HP=-2 | 数字は-2 | 0へ補正しない | projection |
| T-21 | C-11 | 画像反映だけ成功、sheet.revision不変 | metadata dirtyでpanel再編集 | 更新漏れなし | worker |
| T-22 | C-11 | 値を連続変更 | panelは最終値へ追従 | imageJob増加0 | worker |
| T-23 | C-12 | 直前世代の受付終了後の古いgenerationのEphemeral操作 | stale-control | 値変更・roll実行0 | handler |
| T-24 | C-12 | splitの操作に旧形式の常設／Ephemeralボタンを入力 | 拒否 | 判定・値変更・親投稿0 | interaction受付 |
| T-25 | C-12 | 別threadから同じcustomId | 拒否 | 親channel投稿0 | handler |
| T-26 | C-13 | 3画像から2画像へ更新 | 同messageId、添付2つのみ | 古い添付ID残存0 | Discord integration |
| T-27 | C-14 | 分離表示で操作側作成済み・画像側は確定未作成の状態から初回承認 | 画像1件を追加し、同じ操作IDとの相互リンクを確認 | 操作パネルの再投稿0 | orchestrator |
| T-28 | C-14 | 新スレッド作成 | 画像場所→hubの順 | 画像生成待ちでhubを止めない | orchestrator |
| T-29 | C-15 | 長いlistで7ページ必要 | image-budget-exceeded | 切れた6ページをreadyにしない | renderer |
| T-30 | C-15 | 全体20MiB超 | 予算超過拒否 | Discord送信0 | renderer |
| T-31 | C-16 | 429応答後に再起動 | retryAt以降に再開 | 試行回数を0に戻さない | restart integration |
| T-32 | C-16 | 到達可能なthreadで既知IDがUnknown Message | missing、自動POST 0、所有者の明示修復で片側1件 | 相方のmessageId維持・リンク編集のみ | gateway mock |
| T-33 | C-17 | job実行中に別要求を適用 | CAS競合／既存受付を返す | 同一キャラの掲載2投稿に対する並行送信0 | repository |
| T-34 | C-12 | 短縮actionKeyが衝突 | ViewModel生成を拒否 | 誤ったfieldへroutingしない | pure |
| T-35 | C-03 | 日本語PDF、計算値、全overlay | font・canvas・overlay完了後にPNG | 未描画のready化0 | visual / G1 |
| T-36 | C-18 | 親に結果が1件届いた直後、最初の事後書込み前に中断し、同じinteractionを再送（再送なしでも起動走査で照合） | 受付しか残らなければ結果・送達とも未確認 | 追加ロール・親投稿・推測した履歴0（TR-13・32） | restart integration |
| T-37 | C-18 | HP変更の最終拒否を保存し、別操作で値版を進めてから同IDを再送 | 元の拒否 | 再送によるHP・revision差分0（TR-12・22） | handler |
| T-38 | C-19 | 片付け不要の確認直後に描画予約を確定させ、古い条件で本体を削除 | 予約を含め再判定し、移管が成立するまで本体を保持 | キャラ本体と移管先の両方から予約が消えた時点0（TR-23） | repository |
| T-39 | C-20 | transaction開始不能時に新規previewを要求し、別に受付済みの同一IDを再送 | 新規のみ503とpreview-transaction-unavailable、既知IDは元の参照 | 台帳・job増加0、旧previewは有効（TR-18） | API |
| T-40 | C-21 | Aで掲載済みのままBへ再紐付け。A停止が403の間に再起動し、所有者GETから同じ世代で2回再開 | 保留理由・A両側・候補Bが復元され、権限回復後にA停止を確認して1回だけ切替 | Bへの無確認送信0、完了後の旧世代の再開は409。保留中の新規apply・repairは409。Bでの新規承認後はB内の両IDがAと異なる（TR-09・28） | API／restart integration |
| T-41 | C-14 | 同一の所有者用スレッド作成成功を2回通知し、両側の間で再起動 | 認可空の案内は各1件、初期化CASで操作フェンス版・掲載操作版が各+1、再送では各+0 | 実投稿と送信意図を照合。画像・値・有効な判定ボタン0（TR-10・26） | command／restart integration |

### Gaps and Questions

| Gap | 関係ID | 未確認事項 | 影響 | Authority | 閉じ方 |
|---|---|---|---|---|---|
| 技術確認-01 | C-03/C-15 | card/PDFの部品抽出後の日本語・改ページと処理時間・実メモリ | 初期予算とコンテナ制限の確定 | 実装担当、画像品質はユーザー受入 | G1。小さい代表fixtureと最悪fixtureで実測 |
| 技術確認-02 | C-13/C-14 | 実機Discordでの添付差替え、PC版の画像拡大 | 公開品質と送信adapterの成立 | Discord一次仕様＋実機 | G5、テスト用サーバー |
| 技術確認-03 | C-07 | PDF原本に書かれた固定文言の意味 | 自動墨消しでは除けない | キャラクター所有者 | 毎回の実画像previewで出力を確認 |

製品判断を要する質問は[テスト要求の未決一覧](./test-requirements-v1.md#未決の質問)で追跡する。Q案-03は移管できない削除の応答（OP-09関連）、Q案-04は判定結果を確認できない場合の履歴表示と応答token失効後の案内（OP-06）。Q案-05は受付期間外の未知requestIdのHTTP応答、Q案-06は旧ハブ単独の削除時の取扱い。技術確認-01〜03は実測・実機・所有者確認のゲートとする。
