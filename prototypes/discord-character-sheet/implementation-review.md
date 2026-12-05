# Discordキャラクターシート表示：分離型の仮組みと実装確認

確認日：2026-12-02。検討用のHTMLモック。Bot本体への組込み・Discordへの投稿は行っていない。

## 対象

- モック：このフォルダの `index.html`。サーバー不要でブラウザから開ける。
- 実装確認：`ローカルの開発ワークツリー` の `develop`（HEAD `797c766d`）と現在の未コミット変更を含むファイル。
- 現在のOrca作業フォルダ `danio` は旧Remix checkout（HEAD `d56a0485`）。現在のDiscord実装を判断する根拠には、開発側のNext.js/NestJSツリーを使った。
- 開発側の既存変更は編集していない。実機Discord・本番Bot・実DBの動作確認ではない。

## 仮組み

同じキャラクタースレッドに別メッセージとして次の2つを置く案。

1. 閲覧用シート：公開用に選んだレイアウトの画像。クリックで拡大、Web閲覧への導線。
2. 操作パネル：現在のリソース、よく使う判定、グループ選択。グループ操作は本人だけに見えるパネルで開く。

架空キャラクター「朝霧アリス」で作成。「現在の実装」と「分離型」、PC幅とスマホ幅、所有者と他の参加者を切り替えられる。HP変更と判定結果の表示はローカルシミュレーション。画像はSVGによる画像添付の代用で、既存のWebレイアウトから出力したものではない。現在モードもコードの挙動を使った再現で、Discordクライアントそのものではない。

仮案ではHP最大値とバーも付けたが、現行実装にはない。バーはモックの視覚表現であり、Discordに同じHTML/CSSを埋め込む案ではない。Bot実装時はテキスト・画像などへの変換が必要。

画像は作成時点のスナップショット、操作パネルは現在値に追従する前提を仮置きした。画像更新の手動／自動は未決定。モックでは画像中の値が固定であることを注記し、変更後にも説明する。

## 現在の実装

| 項目 | 確認結果 | 主な根拠（開発ツリー相対パス） |
|---|---|---|
| 投稿場所・単位 | キャラクタースレッドにハブ1件。送信先はスレッドであることを確認。画像メッセージと操作メッセージの2件構成ではない | `TRPG-SERVER/src/discord/features/characterSheet/services/hub-publication.service.ts:33`、`adapters/hub-discord.gateway.ts` |
| 表示データ | キャラ名、テンプレート版、palette、解決済みリソース値、opId。現在の呼出側はtemplateName・pinnedKeysを渡していない | `TRPG-SERVER/src/discord/features/characterSheet/services/hub-projection.service.ts:16` |
| メッセージ構築 | Embed 1件＋ボタン行＋グループ選択。画像、添付、Webへのリンクボタンをこのbuilderは生成しない | `TRPG-SERVER/src/discord/features/characterSheet/adapters/hub-discord-view.builder.ts:23` |
| リソース | resource種別をpalette順で表示し、表示上限で切詰め。値は現在値の文字列で、最大値専用表示やバーはない | `packages/sheet-projection/src/projection.ts:233`、`:258` |
| 判定ボタン | 呼出側でpinnedKeysを指定しないため、roll種別をpalette順に先頭最大20件。作者が選んだお気に入りという意味にはまだ接続されていない | `packages/sheet-projection/src/projection.ts:372`、`src/constants.ts:14` |
| グループ選択 | 選んだ人だけにEphemeralパネルを返す。操作は1ページ最大20個、超過時はページ切替 | `TRPG-SERVER/src/discord/features/characterSheet/handlers/hub-group-select.handler.ts`、`packages/sheet-projection/src/projection.ts:551` |
| 所有者以外の操作 | 判定は所有者以外も可。グループパネルは非所有者からリソース変更を除外し、変更handlerでも所有者を確認 | `packages/sheet-projection/src/projection.ts:570`、`TRPG-SERVER/src/discord/features/characterSheet/handlers/resource-delta.handler.ts` |
| 判定結果 | キャラスレッドの実親チャンネルへ投稿する | `TRPG-SERVER/src/discord/features/characterSheet/handlers/roll-palette.handler.ts`、`adapters/parent-channel-result.adapter.ts` |
| 更新 | リソース変更後にrefresh workerを起こし、同じハブmessageIdを編集する。新しいメッセージを毎回積む構成ではない | `TRPG-SERVER/src/discord/features/characterSheet/services/hub-refresh.worker.ts:96` |
| レイアウト | Discord投影にはWebのlayouts・カード設定・PDFを渡していない。現行のDiscord builderはそれらを描画しない | `hub-projection.service.ts`、`hub-discord-view.builder.ts`（上記フルパス） |
| 表示範囲 | sheet.visibilityをDiscordProjectionInputへ渡さないことを既存テストで明示。Webの非表示設定をそのままDiscordの非公開保証に使えない | `TRPG-SERVER/src/discord/features/characterSheet/services/hub-projection.service.spec.ts:54` |
| Web導線 | `/user/character/[id]/view` はJWT必須。取得APIは所有者スコープ。共有用リンクとしてそのまま使うことはできない | `trpg-next-app/app/user/character/[id]/view/page.tsx`、`TRPG-SERVER/src/domains/character/character.controller.ts:162` |

## 分離型をBotへ入れるときの追加箇所

- 既存ハブは操作パネルとして継続利用する。
- 閲覧用画像の作成と投稿を追加する。現在のカード/PDFレイアウトからDiscord用画像を生成する経路は、確認したハブ投影・投稿経路にはない。
- ハブとは別に閲覧用メッセージのID・画像作成時点を追跡する。既存hub状態はmessageIdを1つ管理しているため、単純に同じIDへ上書きしない。
- 最初に表示する判定を選ぶ設定を接続する。projection関数のpinnedKeys受口はあるが、現行serviceからは渡していない。
- 投稿する情報を指定する方針を決める。Webの「隠す」を秘密管理と解釈せず、画像へ含める範囲を明示する。
- 他の参加者向けWeb閲覧は、既存の所有者向けページとは別にアクセス条件を設計する。

画像をEmbedに添付して表示する方法はDiscord公式に記載がある。既存Embed＋Action Rowの構成を生かせるため、この仮案ではComponents V2への移行を前提にしない。

- [Discord公式：Uploading Files / attachmentスキーム](https://github.com/discord/discord-api-docs/blob/main/developers/reference.mdx)
- [Discord公式：Component Reference](https://github.com/discord/discord-api-docs/blob/main/developers/components/reference.mdx)

## 検証

- sheet-projection：既存2 suite / 32 test成功。
- server characterSheet関連：既存7 suite / 69 test成功。builder、グループ操作、roll、resource delta、projection、publication、refresh workerを対象。Discord・DBはモック。
- 計9 suite / 101 test成功。失敗ケースを扱う既存テストのログ、ts-jestの非推奨設定・allowJs警告は出たが失敗はない。
- HTMLモック：Orcaブラウザで表示、PC幅の画像確認、390px幅で横スクロールがないことを確認。表示案切替、所有者HP変更、非所有者変更制限、非所有者判定、画像拡大、Web導線の説明など10項目をブラウザ内で確認。
- 実機Discordでの画像サイズ、改行、モバイルクライアント差異は未確認。
