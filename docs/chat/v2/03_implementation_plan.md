# リアルタイムチャット V2 実装手順書（`docs/chat/v2/03_implementation_plan.md`）

入力: `01_requirements.md`・`02_design.md`、既存コード（`index.ts`・`src/apps/chat/`・`package.json`）
作業ブランチ: `feature/chat-v2`（`feature/chat` の `40fb7a5` から作成）
起動・ビルド: `npm run dev`（`tsx watch ./index.ts`）、`npm run build`（`tsc`）、2台検証は `PORT` を変えて `npx tsx index.ts`
記録日: 2026-12-02

すべてプロジェクトのルートで実行する。各工程の「確認結果」は実際に行った結果。

---

## A. V1 の確認・検証環境・V2 一覧と作成・部屋数上限

| 項目 | 内容 |
|---|---|
| 対応 | REQ-CHAT-V2-001〜004, 024 / DES-CHAT-V2-001〜005, 008 |
| 変更ファイル | `sql/chat/v2/060_create_chat_v2_tables.sql`、`src/apps/chat_v2/chatV2Router.ts`・`chatV2Controller.ts`・`chatV2Model.ts`・`password.ts`、`views/chat_v2/index.ejs`、`index.ts`、`tsconfig.json`、`views/index.ejs` |

作業

1. V1 を起動し `/chat` の入室・投稿・履歴を確認（`node tests/chat/socket-check.mjs`）。
2. `git checkout -b feature/chat-v2`
3. SQL 番号を確認（000〜050 使用済み）→ `060`。Neon の SQL Editor（または `pg`）で `sql/chat/v2/060_create_chat_v2_tables.sql` を実行。
4. `chatV2Router` を `index.ts` の `express.static` より前に `app.use`。`tsconfig.json` の `include` に `src/apps/chat_v2/**/*.ts`。
5. 作成は `chat_v2_settings` の1行を `FOR UPDATE` でロックしてから数える。パスワードは `scrypt` でハッシュ化（ロックの前に計算）。

確認と期待結果：`/chat/v2/` が 200。作成すると別のサーバー（3001）の一覧にも出る。空欄・空白・31文字・3文字のパスワードは 422、同名は 409、5部屋目の次は 409 `ROOM_LIMIT`。

失敗時に見る場所：`relation "chat_v2_..." does not exist` → SQL の適用先と `.env` の接続先。一覧にパスワードが出ていないか → `/api/chat/v2/rooms` の応答。

確認結果：V1 13/13 合格。TST-CHAT-V2-001〜004 合格。

---

## B. パスワード照合・席の確保と解放・満席表示

| 項目 | 内容 |
|---|---|
| 対応 | REQ-CHAT-V2-005〜011 / DES-CHAT-V2-006, 009, 017 |
| 変更ファイル | `chatV2Service.ts`（`v2:join`・`v2:leave`）、`chatV2Model.ts`（`reserveSeat`・`releaseSeat`・失敗回数）、`public/chat_v2/chat.js` |

作業

1. `v2:join` は「形式確認 → 試行制限の確認 → 部屋の取得 → 照合（不一致は失敗を記録）→ 部屋行ロックで席確保」の順。
2. 1つの接続の入室・退出は順番に処理する（同じタブの連打で二重確保しない）。
3. 満席は `ROOM_FULL`、不一致は `WRONG_PASSWORD` と別のコードで返し、画面も別の表示にする。
4. 画面はパスワードを `sessionStorage` に保存しない。満席の「再試行」用にだけメモリに持ち、一覧へ戻ると消す。

確認と期待結果：不一致・未入力では入室できず履歴も来ない。5回失敗でロック。4席に2タブ同時入室で1件だけ成功。

失敗時に見る場所：`chat_v2_seats`（`expires_at` が未来の行が有効席）、`chat_v2_login_failures`。

確認結果：TST-CHAT-V2-005・006・008〜011 合格。

---

## C. ルームごとの履歴・保存・配信・移動

| 項目 | 内容 |
|---|---|
| 対応 | REQ-CHAT-V2-012〜016 / DES-CHAT-V2-007, 014〜016 |
| 変更ファイル | `chatV2Service.ts`（`v2:send`・配信）、`chatV2Model.ts`（`insertMessageIfSeated`・`findLatest`）、`chat.js` |

作業

1. 投稿は「有効な席を持つ接続のときだけ INSERT」の1文。保存できた投稿だけを `v2:<roomId>` に配信。
2. 入室は「配信グループに参加 → 最新20件を取得」の順。ブラウザは入室中に届いた新着をためて ID で統合。
3. 新着には `roomId` を付け、ブラウザは現在の部屋と違うものを捨てる。入室操作ごとに番号を進め、古い ack を無視する。

確認と期待結果：A室の投稿が A室の2タブ（3000・3001）に各1件、B室には0件。履歴は最新20件を古い順。移動後は B室だけ。

確認結果：TST-CHAT-V2-012〜016 合格。画面でも A室の投稿が別サーバーのタブに1件、B室のタブには届かないことを確認。

---

## D. 再接続・期限切れ・席の二重計上防止・重複除去

| 項目 | 内容 |
|---|---|
| 対応 | REQ-CHAT-V2-017〜019, 022 / DES-CHAT-V2-006, 010 |
| 変更ファイル | `chatV2Service.ts`（`v2:rejoin`・`disconnect`・ハートビート）、`chatV2Model.ts`（`rejoinSeat`・`detachSeat`・`heartbeat`）、`chat.js` |

作業

1. 入室成功時に `seat_id` と `token` を返し、ブラウザはタブの `sessionStorage` に保存。DB には token の SHA-256。
2. 切断で席を残して `expires_at = NOW()+60秒`。`connect` のたびに保存済みの席で `v2:rejoin`（行を付け替えるだけで増えない）。
3. ハートビート（10秒）で接続中の席を30秒延長。延長できなかった接続には `v2:revoked`。
4. 送信前に「接続中かつ入室中」を確認（切断中の emit を Socket.IO がためて後から送るのを防ぐ）。

確認と期待結果：再接続3回でも席数は変わらず、切断中の投稿が履歴に1件。期限切れは `SEAT_EXPIRED` でパスワード入力へ。

確認結果：TST-CHAT-V2-017〜019・022・023 合格。画面で 3001 を強制終了→再起動すると、パスワードなしで同じ部屋に戻り席数が変わらないことを確認。

---

## E. Vercel プレビュー・インスタンス間通信・回帰確認

| 項目 | 内容 |
|---|---|
| 対応 | REQ-CHAT-V2-020〜024 / DES-CHAT-V2-011〜013 |
| 変更ファイル | `chatV2Service.ts`（DB 同期ポーリング）、`index.ts`（`CHAT_REALTIME_ON_VERCEL`）、`tests/chat_v2/socket-check.mjs` |

作業

1. 各インスタンスが2秒ごとに `chat_v2_messages` の新着を取得して配信（DB 同期）。
2. ローカル2台：同じ `.env` で起動（PowerShell）。

```powershell
$env:PORT=3000; npx tsx index.ts
```

```powershell
$env:PORT=3001; npx tsx index.ts
```

```powershell
$env:PORT=3002; $env:DATABASE_URL="postgresql://u:p@127.0.0.1:1/x"; npx tsx index.ts
```

```powershell
$env:CHAT_URL_BADDB="http://localhost:3002"; node tests/chat_v2/socket-check.mjs
```

3. Vercel プレビュー：Preview 環境に `CHAT_REALTIME_ON_VERCEL=true` を設定し、検証用 Neon を指す `DATABASE_URL` でデプロイ。Fluid Compute が有効か確認。`/chat/v2/` で接続・再入室を試し、Functions のログで接続先インスタンスを確認する。
4. 回帰：`/`・`/chat`・`/todo`・`/api/v1/todos`・`/ai`・`/ai/v2`・`/api/db-check`・404、`npm run build`。

確認結果：ローカル2台で TST-CHAT-V2-003・009・012・020・021 合格。V1 13/13 合格、`npm run build` 成功。Vercel プレビューは未実施（`04_test_results.md` 参照）。

---

## 設計からの変更

| 内容 | 理由 | 設計書への反映 |
|---|---|---|
| V1 の `DeliveredIds` を export して再利用 | 配信済み ID の管理が同じ | 反映済み（DES-CHAT-V2-004 の表） |
| 自動テストの区切りで席を片付ける | 切断の猶予（60秒）で席が残り、次のケースの前提（4席など）が崩れるため。講師運用の席片付けと同じ操作 | テスト仕様の前提に記載 |

## 環境変数（名前のみ）

| 名前 | 用途 |
|---|---|
| `DATABASE_URL` | 既存。V2 も同じ `pool` を使う |
| `PORT` | 任意（2台検証用） |
| `CHAT_REALTIME_ON_VERCEL` | Vercel 上で Socket.IO を起動するときだけ `true`（既定は起動しない） |
