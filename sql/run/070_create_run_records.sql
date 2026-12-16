-- ランニング記録アプリ（run）のテーブル
-- 設計: docs/run/03_design.md 5章（DES-RUN-021）
-- 新しいテーブルを追加するだけ。既存テーブルの DROP・ALTER・データ変更はしない。
-- 「今日以下」の日付チェックはアプリ側（日本時間）で行う。DB の時刻帯に依存させないため。

CREATE TABLE IF NOT EXISTS run_records (
  id            SERIAL PRIMARY KEY,
  run_date      DATE          NOT NULL CHECK (run_date >= DATE '2000-01-01'),
  distance_km   NUMERIC(5, 2) NOT NULL CHECK (distance_km BETWEEN 0.01 AND 100.00),
  duration_sec  INTEGER       NOT NULL CHECK (duration_sec BETWEEN 1 AND 86399),
  memo          TEXT          NOT NULL DEFAULT '' CHECK (char_length(memo) <= 200),
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now()
);

-- 一覧の並び順（日付の新しい順、同じ日付は後に登録したものが上）
CREATE INDEX IF NOT EXISTS run_records_date_id_idx
  ON run_records (run_date DESC, id DESC);
