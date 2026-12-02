-- リアルタイムチャット V2（パスワード付きルーム）用テーブル
-- docs/chat/v2/02_design.md DES-CHAT-V2-005。V1 の chat_* テーブルとは分離する。
-- 何度実行しても同じ結果になるよう IF NOT EXISTS / ON CONFLICT を使う。

-- 上限値（この1行をロックして部屋の作成を直列化する）
CREATE TABLE IF NOT EXISTS chat_v2_settings (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  max_rooms INTEGER NOT NULL CHECK (max_rooms BETWEEN 1 AND 100),
  seats_per_room INTEGER NOT NULL CHECK (seats_per_room BETWEEN 1 AND 100)
);

INSERT INTO chat_v2_settings (id, max_rooms, seats_per_room)
VALUES (1, 5, 5)
ON CONFLICT (id) DO NOTHING;

-- ルーム（closed_at IS NULL が開いている部屋）
CREATE TABLE IF NOT EXISTS chat_v2_rooms (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 30),
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS chat_v2_rooms_open_name_uq
  ON chat_v2_rooms (lower(name))
  WHERE closed_at IS NULL;

-- 投稿
CREATE TABLE IF NOT EXISTS chat_v2_messages (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES chat_v2_rooms(id),
  username TEXT NOT NULL CHECK (char_length(username) BETWEEN 1 AND 50),
  comment TEXT NOT NULL CHECK (char_length(comment) BETWEEN 1 AND 500),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS chat_v2_messages_room_created_idx
  ON chat_v2_messages (room_id, created_at DESC, id DESC);

-- 席（1行 = 1タブ。expires_at > NOW() の行だけを有効席として数える）
CREATE TABLE IF NOT EXISTS chat_v2_seats (
  seat_id TEXT PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES chat_v2_rooms(id),
  token_hash TEXT NOT NULL,
  socket_id TEXT,
  instance_id TEXT,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS chat_v2_seats_room_expires_idx
  ON chat_v2_seats (room_id, expires_at);

-- パスワード試行制限（client_key は接続元 IP の SHA-256）
CREATE TABLE IF NOT EXISTS chat_v2_login_failures (
  room_id INTEGER NOT NULL REFERENCES chat_v2_rooms(id),
  client_key TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (room_id, client_key)
);

-- 講師の運用：使用済みルームを終了して枠を空ける（docs/chat/v2/02_design.md 7章）
-- UPDATE chat_v2_rooms SET closed_at = NOW() WHERE id = <終了するid> AND closed_at IS NULL;
-- DELETE FROM chat_v2_seats WHERE room_id IN (SELECT id FROM chat_v2_rooms WHERE closed_at IS NOT NULL);
