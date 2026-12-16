# ランニング記録アプリ 設計書（`docs/run/03_design.md`）

作成日: 2026-12-16 / 入力: `01_request.md`（WISH-RUN-001〜008）、`02_requirements.md`（REQ-RUN-001〜024、AC-01〜24）
確認した既存構成: `index.ts`、`db.ts`、`package.json`、`tsconfig.json`、`src/apps/todo/*`、`views/todo/index.ejs`、`.gitignore`、`sql/README.md`（`main` = `7f181eb` と同じ内容）

---

## 0. 未確定事項の決定（02_requirements.md 11.2）

| No | 決定 | 理由 | 影響した文書 |
|---|---|---|---|
| U-1 | **閲覧は誰でも可。登録・編集・削除は合言葉が必要**。合言葉はサーバーの環境変数 `RUN_EDIT_PASSCODE` に置く。未設定のときは書き込みを止める（503） | ログインは対象外のまま、URL を知った第三者による改ざん・大量登録を防ぐ最小の方法。未設定時に止めれば、設定忘れで無防備に公開されない | 02 の REQ-RUN-018・024 を更新（新しい環境変数1つ） |
| U-2 | 件数上限は設けない | 書き込みは合言葉を知る本人だけになるため | — |
| U-3 | 時間は「時・分・秒」の3欄 | スマートフォンで入力しやすく、各欄の範囲チェックが単純 | — |
| U-4 | 一覧は新しい順に最大200件 | 1人の記録なら数か月分は収まる。応答を軽く保つ | 02 の REQ-RUN-004 に追記 |
| U-5 | 作業ブランチ `feature/run`（`main` から作成）→ PR で `main` へ | `main` に AI・チャットが取り込み済み（PR #7）で、`main` を基準にできる | — |

---

## 1. 概要・システム構成

| DES ID | 内容 |
|---|---|
| DES-RUN-001 | 画面は `GET /run` の1画面（EJS）。データ操作はブラウザ側 JavaScript から JSON API（`/api/run/*`）を呼ぶ。既存 TODO と同じ方式 |

```
ブラウザ（views/run/index.ejs + public/run/run.js, run.css）
   ↓ fetch（JSON）
runRouter.ts       URL・メソッドの振り分け、ミドルウェアの順序
   ↓
runAuth.ts         合言葉の確認（書き込みだけ）、Content-Type の確認
   ↓
runController.ts   リクエスト受付・ID解析・HTTPステータスと応答の形
   ↓
runService.ts      入力検証、日本時間の今日、ペース計算、DTO 変換
   ↓
runModel.ts        run_records への SQL（パラメータ化）
   ↓
Neon（既存の db.ts の pool を共用）
```

## 2. 画面構成・画面遷移・利用手順

| DES ID | 内容 |
|---|---|
| DES-RUN-002 | `/run` の構成: ①合言葉欄（パスワード型、ページを開いている間だけメモリに保持。保存しない）②入力フォーム（日付・距離・時・分・秒・メモ、登録ボタン）③メッセージ欄 ④一覧表（日付・距離・時間・ペース・メモ・編集・削除）⑤TOPへのリンク |
| DES-RUN-003 | 日付の初期値は日本時間の今日。距離は `type=number step=0.01`、時分秒は整数欄、メモは `maxlength=200` |
| DES-RUN-004 | 編集: 一覧の「編集」で、その記録の値を入力フォームに読み込み、見出しを「記録の編集」、ボタンを「保存」「キャンセル」に切り替える。キャンセルで登録モードに戻る（データは変えない） |
| DES-RUN-005 | 削除: `confirm()` で「◯月◯日の記録を削除しますか？」。OK のときだけ API を呼ぶ |
| DES-RUN-006 | 表示は**すべて `textContent`**。`innerHTML` に利用者の値を入れない。EJS には利用者データを埋め込まない |
| DES-RUN-007 | エラー表示: 項目ごとの欄（`err-date` 等）と全体メッセージ欄。失敗しても入力値は消さない。成功時だけフォームを空に戻す（日付は今日） |
| DES-RUN-008 | 0件のとき「まだ記録がありません」。読み込み失敗時は「記録を読み込めませんでした」 |
| DES-RUN-009 | 表示形式: 距離 `5.00km`、時間 `h:mm:ss`、ペース `m:ss/km`（3600秒以上は `h:mm:ss/km`）。ペースはサーバーが返す `paceSecPerKm` を整形するだけ |

## 3. URL・HTTPメソッド・API 仕様

| DES ID | メソッド・URL | 認証 | 入力 | 成功 | 主なエラー |
|---|---|---|---|---|---|
| DES-RUN-010 | `GET /run` | なし | — | 200 画面 | — |
| DES-RUN-011 | `GET /api/run/records` | なし | — | 200 `{status:'success', data:Record[]}`（最大200件） | 503 UNAVAILABLE / 500 |
| DES-RUN-012 | `POST /api/run/records` | 合言葉 | JSON 本文（下記） | 201 `{status:'success', data:Record}` | 415 / 400 / 401 / 422 / 503 |
| DES-RUN-013 | `PUT /api/run/records/:id` | 合言葉 | JSON 本文（下記） | 200 `{status:'success', data:Record}` | 415 / 400 / 401 / 404 / 422 / 503 |
| DES-RUN-014 | `DELETE /api/run/records/:id` | 合言葉 | — | 200 `{status:'success', data:{id}}` | 400 / 401 / 404 / 503 |

**本文**: `{ "runDate": "2026-12-08", "distanceKm": 5 | "5.00", "durationSec": 1710, "memo": "朝ラン" }`
（時分秒→秒の変換はブラウザが行い、サーバーは秒の範囲を検証する）

**Record**: `{ id, runDate, distanceKm(number), durationSec, paceSecPerKm, memo, createdAt, updatedAt }`

**エラー応答**（TODO と同じ形）: `{ status:'error', code, message, details:[{field, issue}] }`

| HTTP | code | 使う場面 |
|---|---|---|
| 400 | BAD_REQUEST | 本文がオブジェクトでない、ID が正の整数でない、JSON 破損・4KiB 超過（既存の共通ハンドラーの形 `{success:false,...}` になる） |
| 401 | PASSCODE_INVALID | 合言葉なし・不一致 |
| 404 | NOT_FOUND | 対象 ID がない（削除済み） |
| 415 | UNSUPPORTED_MEDIA_TYPE | POST/PUT で `Content-Type` が `application/json` でない |
| 422 | VALIDATION_ERROR | 4章の制約違反。`details` に項目ごとの理由 |
| 503 | WRITE_DISABLED | `RUN_EDIT_PASSCODE` 未設定で書き込み |
| 503 | UNAVAILABLE | DB 接続不可 |
| 500 | INTERNAL_ERROR | その他。内部情報は返さず、サーバーログに出す |

- 変更系は POST/PUT/DELETE のみ。`GET /api/run/records/:id` などは定義せず、Express 既定の 404（REQ-RUN-018）。
- 判定の順序: Content-Type → 合言葉 → ID → 本文の検証 → DB。合言葉なしの相手には検証結果を返さない。

## 4. 処理フロー・各層の責務

| DES ID | 内容 |
|---|---|
| DES-RUN-015 | **登録**: run.js が値を検証（補助）→ POST（ヘッダー `X-Run-Passcode`）→ `requireJson` → `requireRunPasscode` → Controller が `RunService.validate(body)` → 不正なら 422 → `RunModel.create` → 201 → run.js が一覧を再取得 |
| DES-RUN-016 | **編集**: PUT。検証は登録と同じ。`UPDATE ... WHERE id=$n RETURNING` が0行なら 404 |
| DES-RUN-017 | **削除**: DELETE。`DELETE ... RETURNING id` が0行なら 404。run.js は 404 なら「記録が見つかりません」を出して一覧を再取得（REQ-RUN-012） |
| DES-RUN-018 | **合言葉**: ブラウザは入力値を `encodeURIComponent` してヘッダーに入れる（日本語の合言葉でもヘッダーに入れられるように）。サーバーは `decodeURIComponent` し、期待値と SHA-256 したもの同士を `timingSafeEqual` で比べる。合言葉はログに出さない |
| DES-RUN-019 | **日本時間の今日**: `Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Tokyo'})` で `YYYY-MM-DD` を作る。サーバーの時刻帯（Vercel は未確認）に依存しない |
| DES-RUN-020 | **ペース**: `Math.round(durationSec / distanceKm)`。Service で計算して Record に含める |

| ファイル | 責務 |
|---|---|
| `runRouter.ts` | `runPageRouter`（`GET /run`）と `runApiRouter`（`/records`）。ミドルウェアの順序 |
| `runAuth.ts` | `requireJson`、`requireRunPasscode` |
| `runController.ts` | 画面描画、ID 解析、Service/Model 呼び出し、HTTP 応答、DB エラーの分類 |
| `runService.ts` | `validateRecordInput`、`todayInTokyo`、`toRecord`（ペース計算） |
| `runModel.ts` | `findLatest`、`create`、`update`、`remove` |
| `public/run/run.js` | 入力の補助検証、API 呼び出し、一覧・編集・削除の画面操作、表示整形 |

## 5. DB 設計

| DES ID | 内容 |
|---|---|
| DES-RUN-021 | テーブル `run_records`（`sql/run/070_create_run_records.sql`、`CREATE TABLE IF NOT EXISTS`。既存の番号 000〜060 の次） |

| 列 | 型 | NULL | 制約・初期値 |
|---|---|---|---|
| id | SERIAL | NOT NULL | PRIMARY KEY |
| run_date | DATE | NOT NULL | `CHECK (run_date >= DATE '2000-01-01')`（今日以下はアプリで確認。DB の時刻帯に依存させない） |
| distance_km | NUMERIC(5,2) | NOT NULL | `CHECK (distance_km BETWEEN 0.01 AND 100.00)` |
| duration_sec | INTEGER | NOT NULL | `CHECK (duration_sec BETWEEN 1 AND 86399)` |
| memo | TEXT | NOT NULL | `DEFAULT ''`、`CHECK (char_length(memo) <= 200)` |
| created_at | TIMESTAMPTZ | NOT NULL | `DEFAULT now()` |
| updated_at | TIMESTAMPTZ | NOT NULL | `DEFAULT now()`（更新時に SQL で `now()`） |

- インデックス: `(run_date DESC, id DESC)`（一覧の並び順。同じ日付は ID の大きい＝後に登録したものが上）。
- 実行先: `.env` の `DATABASE_URL`（これまでの TODO・チャットと同じ Neon DB）。新規テーブルの追加のみで、既存テーブルの DROP・ALTER・データ変更はしない。検証用データはテスト終了時に削除する。
- Vercel も同じ DB を使う（既存アプリと同じ構成）。

## 6. 入力検証・認証認可・セキュリティ・例外処理

| DES ID | 内容 | 要件 |
|---|---|---|
| DES-RUN-022 | サーバー検証（`validateRecordInput`）: 日付 = 文字列・`^\d{4}-\d{2}-\d{2}$`・実在日・2000-01-01〜日本時間の今日 / 距離 = 数値か文字列、`^\d{1,3}(\.\d{1,2})?$`、0.01〜100 / 時間 = 整数 1〜86399 / メモ = 省略可、文字列、trim 後 200 文字以下（コードポイント数）。すべての項目を調べてまとめて返す | REQ-RUN-002・009・015 |
| DES-RUN-023 | SQL はすべて `$1..$n` のプレースホルダ。並び順・列名も固定文字列 | REQ-RUN-016 |
| DES-RUN-024 | XSS: DES-RUN-006 のとおり `textContent` のみ。EJS に利用者データを出さない | REQ-RUN-017 |
| DES-RUN-025 | `/api/run` には専用の `express.json({limit: 4KiB})` を、共通の `express.json()` より前に付ける。JSON 破損・超過は既存の共通エラーハンドラーが 400 を返す | REQ-RUN-018 |
| DES-RUN-026 | CSRF: ログイン Cookie を使わない。書き込みには独自ヘッダー `X-Run-Passcode` と `application/json` が必要で、他サイトの単純なフォーム送信では届かない | REQ-RUN-018 |
| DES-RUN-027 | 秘密情報: `DATABASE_URL`・`RUN_EDIT_PASSCODE` は環境変数のみ。値をコード・文書・ログ・応答に出さない。`.env` は `.gitignore` 済み（確認済み） | REQ-RUN-019 |
| DES-RUN-028 | 例外: Controller の各処理を try/catch。DB 接続系エラーは 503、その他は 500。`console.error` に詳細、応答には一般的な文言だけ | 5章 |

**残るリスク**: 合言葉の総当たりへの回数制限はない（Vercel では複数インスタンスでメモリを共有できないため、メモリ内カウンタは効かない）。合言葉は12文字以上のランダムな値を使う運用で補う。1/13 のセキュリティテストで再評価する。

## 7. 追加・変更するファイル一覧

| 区分 | ファイル | 責務・変更理由 |
|---|---|---|
| 新規 | `src/apps/run/runRouter.ts`・`runAuth.ts`・`runController.ts`・`runService.ts`・`runModel.ts` | 4章 |
| 新規 | `views/run/index.ejs` | 画面 |
| 新規 | `public/run/run.js`・`public/run/run.css` | 画面操作・見た目 |
| 新規 | `sql/run/070_create_run_records.sql` | テーブル定義 |
| 新規 | `tests/run/api-check.mjs` | API の確認スクリプト |
| 変更 | `index.ts` | ①`/api/run` に専用 JSON パーサーと API ルーターを登録（共通 `express.json()` より前）②`runPageRouter` を `express.static` より前に登録（`public/run/` があると `/run` が `/run/` にリダイレクトされるため）。既存の登録順・404・エラーハンドラーは変えない |
| 変更 | `views/index.ejs` | TOP に「ランニング記録」リンクを追加 |
| 変更 | `tsconfig.json` | `include` に `src/apps/run/**/*.ts` を追加（アプリ個別指定のため） |
| 追記 | `sql/README.md`・`README.md` | SQL の実行記録、アプリの説明 |

## 8. 既存機能への影響と回帰テスト方針

| 影響点 | 対策・確認 |
|---|---|
| `/api/run` の JSON パーサーを共通パーサーより前に置く | パス限定なので他の API の本文処理は変わらない。TODO の追加・完了・削除で確認 |
| `runPageRouter` を static より前に置く | `GET /run` だけを扱う。`/css/style.css`・`/js/todo.js`・`/chat_v2/chat.js` の読み込みで確認 |
| DB | 新規テーブルのみ。既存テーブルの件数を作業前後で比較 |
| 回帰テスト | 作業前と作業後に: TOP、TODO API（一覧・追加・完了・削除）、`/ai`・`/ai/v2` 画面、`/chat`・`/chat/v2/` 画面と既存のチャット確認スクリプト、`/db-sample`、`/api/db-check` |

## 9. ローカル・Vercel の実行構成と環境変数

| 環境変数 | 用途 | 設定場所 |
|---|---|---|
| `DATABASE_URL` | 既存。DB 接続 | `.env`・Vercel（設定済み） |
| `RUN_EDIT_PASSCODE` | **新規**。書き込み用の合言葉 | ローカルは `.env`、Vercel は Project Settings → Environment Variables（Preview と Production）。値は本人が決めて入力し、文書・Git に書かない |

- ローカル: `npm run dev`（tsx）または `npm run build` → `npm start`。
- Vercel: 既存と同じ GitHub 連携。`vercel.json` はない（確認済み）。新しいファイルは `index.ts` から import され、`views/`・`public/` は既存と同じ扱い。常駐メモリやローカルファイルには保存しない。
- 初回デプロイは `feature/run` を push したときの Preview で確認し、問題がなければ PR で `main` に取り込む。

## 10. 要件IDと設計IDの対応・未確定事項

| 要件ID | 設計ID |
|---|---|
| REQ-RUN-001・002・003 | DES-RUN-002・003・007・012・015・021・022 |
| REQ-RUN-004〜007 | DES-RUN-008・009・011・020・021 |
| REQ-RUN-008〜012 | DES-RUN-004・005・013・014・016・017 |
| REQ-RUN-013・014（B） | **今回は設計しない**。必須機能の完成後に追記する（API は `GET /api/run/summary?month=YYYY-MM` を予定） |
| REQ-RUN-015〜019 | DES-RUN-006・018・022〜028 |
| REQ-RUN-020〜022 | 7章・8章 |
| REQ-RUN-023・024 | 9章 |

**未確定事項**

- Vercel の関数の時刻帯・実行時間の上限は未確認（設計は時刻帯に依存しないようにした）。
- 合言葉の総当たり対策（6章の残るリスク）。
