# sql

- `000_check_connection.sql`：接続先を確かめるための読み取り専用SQLです。
- `010_setup_sample_products.sql`：授業用の商品テーブル（products）と商品3件を用意するSQLです。
- NeonのSQL Editorで実行します（GitHubへpushしても自動では実行されません）。
- パスワードや接続文字列は記載しません。

## 実行記録

| 順序 | ファイル | 実行先（Neonブランチ / DB） | 結果 |
|---|---|---|---|
| 1 | `000_check_connection.sql` | webapp-class / production ブランチ / neondb | 接続確認成功（current_database=neondb） |
| 2 | `010_setup_sample_products.sql` | webapp-class / production ブランチ / neondb | 商品3件を確認（2026-10-28） |
| 3 | `todo/020_create_todo_tasks.sql` | webapp-class / production ブランチ / neondb | テーブル作成成功（2026-11-04）。APIで0件取得・登録を確認 |
| 4 | `ai/030_create_ai_qa_logs.sql` | webapp-class / production ブランチ / neondb | テーブル作成成功（2026-11-11）。history 0件・模擬 ask 201 を確認 |
| 5 | `ai/040_create_ai_conversations.sql` | webapp-class / production ブランチ / neondb | テーブル作成成功（2026-11-18）。A/B作成・文脈送信を確認 |
| 6 | `chat/050_create_chat_tables.sql` | `.env` の `DATABASE_URL` の接続先（ローカルから `pg` で実行） | テーブル作成成功（2026-11-25）。`chat_rooms` に lobby/5。検証用投稿が残っている |
| 7 | `chat/v2/060_create_chat_v2_tables.sql` | `.env` の `DATABASE_URL` の接続先（ローカルから `pg` で実行） | テーブル作成成功（2026-12-02）。`chat_v2_settings` に 5部屋・各5席。検証用ルーム・投稿が残っている |
| 8 | `run/070_create_run_records.sql` | `.env` の `DATABASE_URL` の接続先（neondb、ローカルから `pg` で実行） | テーブル作成成功（2026-12-16）。作成前後で既存テーブルの件数が変わらないことを確認。確認用の記録は削除済み（0件） |
