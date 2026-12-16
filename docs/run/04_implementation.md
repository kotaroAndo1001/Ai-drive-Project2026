# ランニング記録アプリ 実装手順書（`docs/run/04_implementation.md`）

作成日: 2026-12-16 / 入力: `01_request.md`、`02_requirements.md`、`03_design.md`
作業ブランチ: `feature/run`（`main` = `7f181eb` から作成）/ npm scripts: `dev`（tsx watch）、`build`（tsc）、`start`（node dist）

---

## 1. 作業の進め方

各 TASK は「対象を確認 → 実装 → `npm run build` → 動作確認 → 既存機能の確認 → コミット」で進める。対象 TASK 以外のファイルは変えない。

## 2. TASK 一覧

| TASK | 要件ID / 設計ID | 目的 | 依存 | 対象ファイル | 変更概要 | 確認方法 | 完了条件 |
|---|---|---|---|---|---|---|---|
| RUN-T0 | REQ-RUN-022 | 作業前の状態を記録 | — | なし | `git status`・`git log -1`、既存機能の確認 | 8章の回帰確認 | 結果を 4章に記録 |
| RUN-T1 | REQ-RUN-020・021 / DES-RUN-001・010 | 最小構成（画面表示） | T0 | `src/apps/run/runRouter.ts`・`runController.ts`、`views/run/index.ejs`、`public/run/run.css`、`index.ts`、`views/index.ejs`、`tsconfig.json` | `GET /run` と TOP リンク | `/run` と `/run/` が 200、TOP から遷移、build 成功 | AC-02 |
| RUN-T2 | REQ-RUN-003 / DES-RUN-021 | テーブル作成 | T1 | `sql/run/070_create_run_records.sql`、`sql/README.md` | `CREATE TABLE IF NOT EXISTS run_records` | 接続先を確認してから実行。列・制約・インデックスを確認。既存テーブルの件数が変わらない | テーブルあり・0件 |
| RUN-T3 | REQ-RUN-001〜007・015〜019 / DES-RUN-011・012・015・018〜028 | 登録と一覧（最重要機能） | T2 | `runService.ts`・`runModel.ts`・`runAuth.ts`・`runController.ts`・`runRouter.ts`、`index.ts`（API 登録）、`public/run/run.js`、`views/run/index.ejs` | GET/POST API、合言葉、検証、一覧表示 | `tests/run/api-check.mjs` と画面操作。正常系・異常系 | AC-01・03〜08・14〜18 |
| RUN-T4 | REQ-RUN-008〜012 / DES-RUN-004・005・013・014・016・017 | 編集・削除 | T3 | `runController.ts`・`runModel.ts`・`runRouter.ts`、`run.js` | PUT/DELETE API、編集モード、削除確認 | スクリプトと画面操作 | AC-09〜13 |
| RUN-T5 | REQ-RUN-022・023 | ローカル総合確認 | T4 | `README.md` | アプリの説明を追記 | `npm run build` → `npm start`、回帰確認 | AC-21・22・24 |
| RUN-T6 | REQ-RUN-024 | Vercel 初回デプロイ | T5 | なし（Vercel の設定） | `RUN_EDIT_PASSCODE` を Preview に設定 → `feature/run` を push → Preview で確認 | 5章のチェック | AC-23（実装済みの範囲） |
| RUN-T7 | REQ-RUN-013・014（B） | 追加機能 | T6 | 未設計 | 月別集計・絞り込み | — | 1/13 までに余裕があれば |

## 3. 安全な実行手順（DB）

1. `.env` の `DATABASE_URL` の接続先（ホスト名・DB 名）を `SELECT current_database()` で確認する。値そのものは記録しない。
2. 作成前に既存テーブルの一覧と件数を記録する。
3. `070_create_run_records.sql` を実行する（`CREATE ... IF NOT EXISTS` のみ。DROP・ALTER・DELETE を含まない）。
4. 作成後に既存テーブルの件数が同じことを確認する。
5. 確認スクリプトが作った記録はスクリプトの最後に削除する（自分が作った ID だけ）。

## 4. 作業前の状態（RUN-T0）

確認日時: 2026-12-16 / コミット: `445fb7f`（`origin/main` の `7f181eb` と内容の差分なし）/ 未コミット: `docs/run/`（12/9 の 01・02。**まだ Git に入っていない**）、`20261209_daily_report.md`

| 確認 | 結果 |
|---|---|
| 既存機能（`tests/run/regression-check.mjs`、`PORT=3100 npx tsx index.ts`） | 18/18 OK（TOP・TODO・AI・AI V2・チャット・チャットV2・商品一覧の画面 200、静的ファイル 200、`/api/db-check` connected、TODO の一覧・追加・完了・削除、空タイトル 422、壊れた JSON 400、存在しない URL 404） |
| DB（`current_database()` = neondb）の既存テーブル件数 | ai_conversation_turns 3 / ai_conversations 2 / ai_qa_logs 4 / chat_messages 87 / chat_room_seats 0 / chat_rooms 1 / chat_v2_login_failures 0 / chat_v2_messages 38 / chat_v2_rooms 17 / chat_v2_seats 2 / chat_v2_settings 1 / products 3 / todo_tasks 2 |
| 既存の不具合 | 見つからず |

## 5. Vercel 初回デプロイ チェック

- [ ] 対象コミットのデプロイが成功し、確認用 URL で TOP と `/run` が開ける
- [ ] CSS・JS が読み込まれる（Network で 200）
- [ ] 合言葉なしで一覧が表示され、登録は拒否される
- [ ] 合言葉ありで検証用データを登録・編集・削除できる
- [ ] TOP・TODO・AI・チャット・チャットV2 の主要操作が追加前と同じ
- [ ] URL・環境（Preview / Production）・コミット・日時・結果を 6章に記録

## 6. 実施記録

### 6.1 TASK の状況（2026-12-16）

| TASK | 状況 | 内容 |
|---|---|---|
| RUN-T0 | 完了 | 4章 |
| RUN-T1 | 完了 | `/run` 画面・TOP リンク・`index.ts`・`tsconfig.json` |
| RUN-T2 | 完了 | `run_records` を作成（neondb）。作成後も既存テーブルの件数は 4章と同じ |
| RUN-T3 | 完了 | 登録・一覧・合言葉・検証 |
| RUN-T4 | 完了 | 編集・削除 |
| RUN-T5 | 完了（ローカル） | `npm run build` 成功、`node dist/index.js` で確認 |
| RUN-T6 | **未実施** | Vercel への push と `RUN_EDIT_PASSCODE` の設定は本人が行う（7章）。Preview の確認結果はまだない |
| RUN-T7 | 未着手 | 追加機能（B） |

コミット: まだ作成していない（本人が `feature/run` でコミット・push する）。

### 6.2 ローカル確認（2026-12-16、`npm run build` → `node dist/index.js`）

サーバー: `PORT=3100`（合言葉あり）、`3101`（合言葉なし）、`3102`（存在しない DB に接続）。合言葉はテスト用に生成した値を使い、確認後に破棄した。

| 確認 | 結果 |
|---|---|
| `tests/run/api-check.mjs` | **17/17 OK**。AC-01・02・03/04（17パターン＋4項目同時）・05・06・07・09・10・12/13・14・15・16（401・415・本文超過・GET・合言葉未設定 503）・17・18。作成した 20 件はスクリプトが削除し、残り 0 件 |
| `tests/run/regression-check.mjs`（追加後） | **18/18 OK**（作業前と同じ） |
| サーバーログ | 合言葉の値が出ていないことを確認（0 件） |
| 画面（ブラウザ） | TOP のリンクから `/run` へ遷移 / 0件表示 / 不正入力で項目ごとのエラー・入力値が残る / 合言葉なしで「合言葉が違います」 / `<script>`・`<img onerror>` を含むメモが文字として表示され、要素は作られずダイアログも出ない / 編集の読み込み・キャンセルで変化なし・距離0でエラー・保存でペース 5:55/km / 削除の確認でキャンセルなら残る・OK なら消え、再読み込み後も消えている / 別タブで削除済みの記録を保存すると「記録が見つかりません」で一覧を更新 |
| 確認方法の注意 | 削除の確認ダイアログは、自動操作のため `window.confirm` をテスト用に置き換えて「キャンセル」「OK」を返した。表示される文言（「2026-12-15 の記録（3.00km）を削除しますか？」）は確認した |

### 6.3 未確認・未実施

| 項目 | 理由 |
|---|---|
| Vercel（AC-23） | push・環境変数の設定がまだ。7章の手順で本人が実施し、結果をここに追記する |
| スマートフォンでの表示 | 未確認 |
| チャットの Socket.IO 送受信の回帰 | 画面と静的ファイルの読み込みは確認した。Socket の処理（`index.ts` の後半）は変更していないため今回は実行していない |
| 合言葉の総当たり対策 | 設計の残るリスク（03_design.md 6章）。1/13 に再評価 |
| 追加機能（月別集計・絞り込み） | 未着手 |

## 7. Vercel 初回デプロイの手順（本人が行う）

1. Vercel のプロジェクト → Settings → Environment Variables に `RUN_EDIT_PASSCODE` を追加する（Environment: Preview と Production）。値は12文字以上のランダムな文字列を自分で決め、文書や Git には書かない。
2. `feature/run` を push する → Vercel が Preview をデプロイする。
3. Preview の URL で 5章のチェックを行う。データは検証用（メモに「テスト」など）を使い、確認後に削除する。
4. 結果（URL・環境・コミット・日時・結果）を 6章に追記する。問題がなければ PR で `main` に取り込む。

## 8. 次回の作業

- Vercel 確認（RUN-T6）の結果を記録する。
- 05_test_spec.md・06_test_results.md を作成する（今回の `tests/run/*.mjs` を元にする）。
- 余裕があれば追加機能（RUN-T7）を設計・実装する。
