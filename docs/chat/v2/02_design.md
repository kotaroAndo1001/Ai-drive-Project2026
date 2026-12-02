# リアルタイムチャット V2 設計書（`docs/chat/v2/02_design.md`）

入力: `00_chat-v2_request.md`、`01_requirements.md`（REQ-CHAT-V2-001〜025）、既存コード（`index.ts`・`src/apps/chat/`・`sql/chat/050_create_chat_tables.sql`）
記録日: 2026-12-02

---

## 1. 画面遷移・責務・変更ファイル

| 設計ID | 対応REQ | 内容 |
|---|---|---|
| DES-CHAT-V2-001 | 001,002,005,006,015 | 画面遷移（下図）。1ページ内で「一覧」「パスワード入力」「会話」「案内」を切り替える |
| DES-CHAT-V2-002 | 001〜004 | HTTP は画面・一覧・作成だけ。入室・履歴・投稿・退出は Socket.IO（入室を許可した接続にだけ履歴を返す） |
| DES-CHAT-V2-003 | 024 | V1（`/chat`・`chat:*` イベント・`chat_*` テーブル）は変更しない。V2 は `chat_v2_*` テーブルと `v2:*` イベントで分離し、V1 の `lobby` は5部屋に数えない |
| DES-CHAT-V2-004 | 全体 | 変更ファイル（下表） |

```text
/chat/v2/ 一覧（部屋名・人数・作成フォーム）
  ├─ 作成 → 成功で一覧更新 / 上限・同名・入力不正は理由を表示
  └─ 部屋を選ぶ → パスワード入力
        ├─ 不一致・未入力・試行制限 → 理由を表示（入力に戻る）
        ├─ 満席 → 満席案内（再試行 / 一覧へ）
        └─ 許可 → 会話（最新20件＋新着＋投稿）
              ├─ 切断 → 投稿停止・再接続中 → 自動で再入室（期限内）→ 履歴を読み直す
              │                         └─ 期限切れ → パスワード入力 / 満席 → 満席案内
              └─ 「一覧へ戻る」→ 席を解放 → 一覧（別の部屋はパスワードを入れ直す）
```

| ファイル | 責務 |
|---|---|
| `src/apps/chat_v2/chatV2Router.ts` | `GET /chat/v2`・`/chat/v2/`、`GET`・`POST /api/chat/v2/rooms` |
| `src/apps/chat_v2/chatV2Controller.ts` | 画面描画、一覧・作成の入力検証と HTTP 応答 |
| `src/apps/chat_v2/chatV2Service.ts` | Socket イベント（入室・再入室・退出・投稿・切断）、パスワード照合、試行制限、配信、ハートビート、DB 同期 |
| `src/apps/chat_v2/chatV2Model.ts` | ルーム・席・投稿・失敗回数の SQL（すべてパラメータ化、上限はトランザクションで判定） |
| `src/apps/chat_v2/password.ts` | `scrypt` によるハッシュ化と定時間比較 |
| `views/chat_v2/index.ejs` / `public/chat_v2/chat.js` | V2 画面とブラウザ処理（`textContent` で描画） |
| `sql/chat/v2/060_create_chat_v2_tables.sql` | V2 テーブル（既存 050 の次） |
| `index.ts` | V2 ルーターの登録（static より前）、同じ Socket.IO サーバーに `attachChatV2` |
| `src/apps/chat/chatService.ts` | 検証関数と配信済み ID 管理を V2 から再利用するため `DeliveredIds` を export（動作は変えない） |

---

## 2. データと入室資格

### 2.1 テーブル（DES-CHAT-V2-005）

| テーブル | 主な列 | 制約・用途 |
|---|---|---|
| `chat_v2_settings` | `id=1`, `max_rooms=5`, `seats_per_room=5` | 作成時にこの1行を `FOR UPDATE` でロックし、作成を直列化する |
| `chat_v2_rooms` | `id`, `name`, `password_hash`, `created_at`, `closed_at` | `closed_at IS NULL` が開いている部屋。開いている部屋の `lower(name)` に部分一意インデックス |
| `chat_v2_messages` | `id`, `room_id`→rooms, `username`, `comment`, `created_at` | 投稿は必ず1部屋にひも付く。`(room_id, created_at DESC, id DESC)` インデックス |
| `chat_v2_seats` | `seat_id`, `room_id`, `token_hash`, `socket_id`, `instance_id`, `joined_at`, `expires_at` | 1行＝1タブの席。`expires_at > NOW()` の行だけを有効席として数える |
| `chat_v2_login_failures` | `(room_id, client_key)`, `failures`, `locked_until`, `updated_at` | パスワード試行制限。`client_key` は接続元 IP の SHA-256（IP そのものは保存しない） |

### 2.2 パスワードと再入室情報（DES-CHAT-V2-006）

| 対象 | 方式 |
|---|---|
| ルームのパスワード | `scrypt`（16バイトのランダムソルト、64バイト）。`scrypt$<salt>$<hash>` を保存。照合は `timingSafeEqual` |
| 再入室情報 | 入室許可時に `seat_id`（UUID）と `token`（32バイト乱数）を発行。DB には `token` の SHA-256 だけを保存。ブラウザはタブ単位の `sessionStorage` に `seat_id`・`token`・部屋 ID を保存（パスワードは保存しない） |
| 期限 | 接続中：10秒ごとのハートビートで `expires_at = NOW()+30秒`。切断時：`socket_id` を外し `expires_at = NOW()+60秒`（再入室の猶予） |

### 2.3 毎回の資格確認（DES-CHAT-V2-007）

- 投稿は `INSERT ... SELECT ... WHERE EXISTS (席が seat_id・room_id・socket_id=この接続 で一致し、期限内、かつ部屋が開いている)` の1文で行う。席を失った接続（期限切れ・別の接続に引き継がれた・部屋の終了）の投稿は保存されない。
- 履歴は入室・再入室の成功時にだけ返す。HTTP には履歴 API を作らない。
- ハートビートで更新できなかった席（失効・引き継ぎ）の接続には `v2:revoked` を送り、ルームから外す。

---

## 3. 5部屋・各5席の処理順（DES-CHAT-V2-008〜010）

### 3.1 作成（DES-CHAT-V2-008）

1. 入力検証（名前1〜30、パスワード4〜64、空白のみ不可）。不正は 422。
2. パスワードをハッシュ化（ロックの外で行い、ロック時間を短くする）。
3. `BEGIN` → `SELECT max_rooms FROM chat_v2_settings WHERE id=1 FOR UPDATE`
4. `SELECT COUNT(*) FROM chat_v2_rooms WHERE closed_at IS NULL` が `max_rooms` 以上 → `ROLLBACK`、409 `ROOM_LIMIT`
5. 同名（開いている部屋）があれば 409 `DUPLICATE_NAME`
6. `INSERT` → `COMMIT` → 201

同じ1行をロックするため、別インスタンスから同時に2件届いても3〜5は1件ずつ実行され、5部屋目を作れるのは1件だけ。

### 3.2 入室（DES-CHAT-V2-009）

1. `roomId`・パスワードの形式確認。未入力は `PASSWORD_REQUIRED`。
2. 試行制限中（`locked_until > NOW()`）なら `LOCKED`（照合しない）。
3. 開いている部屋を取得（なければ `ROOM_NOT_FOUND`）、パスワード照合。不一致は失敗回数を加算し、5回で60秒ロック（最後の失敗から10分たつと回数をリセット）。`WRONG_PASSWORD`。
4. 一致したら失敗記録を削除。
5. `BEGIN` → 対象部屋の行を `FOR UPDATE` → その部屋の期限切れ席を削除。
6. このタブが持つ席（接続に記録済みの席、またはブラウザが送った有効な再入室情報）が**同じ部屋**なら、その行を更新して使い回す（席数は増えない）。**別の部屋**ならその席を削除する。
7. 同じ部屋の有効席数が `seats_per_room` 以上 → `COMMIT` して `ROOM_FULL`。
8. 新しい席を `INSERT`（新しい token）→ `COMMIT`。
9. 確保後に接続が切れていたら席を猶予状態にする。接続中なら旧ルームの配信グループを離れ、`v2:<roomId>` に参加 → 最新20件を取得して ack。

### 3.3 二重に数えない条件（DES-CHAT-V2-010）

| 場面 | 条件 |
|---|---|
| 退出 | `v2:leave` で席の行を削除。再入室はパスワードから（新規確保として上限を再判定） |
| 切断 | 席を残し `socket_id=NULL`・`expires_at=NOW()+60秒`。その間は席として数える |
| 再入室 | `seat_id`＋`token` が一致し期限内の行を、この接続に付け替える（`UPDATE`。行は増えない）。古い接続が同じインスタンスにあれば `v2:revoked` |
| 期限切れ | `expires_at <= NOW()` の行は数えず、入室時に削除。再入室は `SEAT_EXPIRED` → パスワード |
| 異常終了 | ハートビートが止まるので30秒で失効 |
| 同時入室 | 部屋の行ロックで「数える→確保」を直列化 |
| 部屋の移動 | 同じトランザクションで旧部屋の席を削除してから新しい部屋の席を確保 |

---

## 4. 複数インスタンスと Vercel（DES-CHAT-V2-011〜013）

| 設計ID | 内容 |
|---|---|
| DES-CHAT-V2-011 | **状態の正本は Neon**：部屋数・席・投稿・試行回数はすべて DB。インスタンスのメモリには「自分に接続している Socket が持つ席 ID」だけを置く |
| DES-CHAT-V2-012 | **配信**：保存したインスタンスは直後に `v2:<roomId>` へ配信。各インスタンスは2秒ごとに `chat_v2_messages` を `id > 配信済み最大ID − 20` で取得し、未配信分を `v2:<room_id>` へ配信（V1 と同じ DB 同期方式）。Redis Adapter は候補として比較したが、追加サービスが不要な DB 同期を採用。遅延は最大約2秒 |
| DES-CHAT-V2-013 | **Vercel**：Vercel Functions は Fluid Compute で WebSocket を扱えるが、接続は最大実行時間（Hobby 300秒）で切れ、再接続は別インスタンスに届き得る。インスタンス間の共有は DB で行うため、この設計で上限と配信は保たれる。ブラウザは `transports: ['websocket']`（long-polling を使わず、インスタンスをまたぐ polling の問題を避ける）。Express 一体の起動構成で Socket.IO が Vercel 上で受け付けられるかは**要確認**。既定では V1 と同じく Vercel 上で Socket.IO を起動せず、環境変数 `CHAT_REALTIME_ON_VERCEL=true` のときだけ起動する |

### 4.1 共有サービス障害時

| 障害 | 画面 | 処理 |
|---|---|---|
| DB 不通で作成・一覧 | 「サーバーで処理できませんでした」 | 503、作成しない |
| DB 不通で入室・再入室 | 同上と再試行ボタン | 席を確保しない（上限を確認できないため許可しない） |
| DB 不通で投稿 | 送信失敗の表示 | 保存しないので配信もしない |
| ポーリング・ハートビート失敗 | — | ログ（1分に1回まで）。席は30秒で失効し得る → 再入室で回復 |

### 4.2 検証方法

- ローカル：同じ `.env` で `PORT=3000`・`PORT=3001` を起動し、接続先を分けて検証（`tests/chat_v2/socket-check.mjs`）。サーバーログの起動メッセージと `instance_id` で接続先を区別する。
- Vercel プレビュー：`CHAT_REALTIME_ON_VERCEL=true` を Preview 環境に設定してデプロイし、WebSocket 接続と再入室を確認（**要確認**。実施できない場合は未実施とする）。

---

## 5. 配信順序・履歴・重複・移動（DES-CHAT-V2-014〜016）

| 設計ID | 内容 |
|---|---|
| DES-CHAT-V2-014 | 保存してから配信。配信データは `{id, roomId, username, comment, createdAt}`。保存失敗時は配信しない |
| DES-CHAT-V2-015 | 最新20件：`WHERE room_id=$1 ORDER BY created_at DESC, id DESC LIMIT 20` を外側で古い順に並べ直す。入室時は先に配信グループへ参加してから履歴を取得し、取得中の新着はブラウザがバッファして ID で統合 |
| DES-CHAT-V2-016 | 移動：ブラウザは入室ごとに番号（世代）を進め、古い世代の ack を無視する。`roomId` が現在の部屋と違う新着は表示しない。一覧へ戻ると一覧・表示済み ID・バッファを消す。サーバーは旧ルームの配信グループから外す |

---

## 6. セキュリティ（DES-CHAT-V2-017〜019）

| 設計ID | 内容 |
|---|---|
| DES-CHAT-V2-017 | 試行制限：同じ部屋・同じ接続元（IP の SHA-256、`x-forwarded-for` の先頭を優先）で連続5回失敗 → 60秒。制限中は照合しない |
| DES-CHAT-V2-018 | 表示：部屋名・ユーザー名・投稿・エラーはすべて `textContent`。EJS に利用者入力を出力しない |
| DES-CHAT-V2-019 | 秘密情報：パスワードは HTTP の本文（POST）か Socket の payload でだけ送り、URL に載せない。一覧 API・ack・ログ・エラー応答にパスワード・ハッシュ・token を含めない。ログはエラーオブジェクトのみ（payload を出力しない）。テスト記録にも実際のパスワードは書かない |

---

## 7. 講師の運用（使用済みルームの終了）

検証用 Neon の SQL Editor で次を実行し、枠を空ける（投稿と部屋の行は残る）。

```sql
-- 終了する部屋を確認
SELECT id, name, created_at FROM chat_v2_rooms WHERE closed_at IS NULL ORDER BY id;
-- 指定した部屋を終了（id を指定）
UPDATE chat_v2_rooms SET closed_at = NOW() WHERE id = <終了するid> AND closed_at IS NULL;
-- 終了した部屋の席を片付ける
DELETE FROM chat_v2_seats WHERE room_id IN (SELECT id FROM chat_v2_rooms WHERE closed_at IS NOT NULL);
```

終了した部屋の接続は、次の投稿またはハートビートで資格を失い、一覧へ戻される。

## 8. 要確認

- Vercel 上の Socket.IO 起動構成（Express 一体のエントリーで WebSocket の upgrade が届くか、`api/` 配下に分けるか）。
- 教室で IP を共有する場合の試行制限の影響。
