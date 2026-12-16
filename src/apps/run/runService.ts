// ランニング記録の業務ロジック（入力検証・日本時間の今日・ペース計算）
// 設計: docs/run/03_design.md DES-RUN-019・020・022

export const MIN_DATE = '2000-01-01';
export const MIN_DISTANCE_KM = 0.01;
export const MAX_DISTANCE_KM = 100;
export const MIN_DURATION_SEC = 1;
export const MAX_DURATION_SEC = 86399; // 23:59:59
export const MAX_MEMO_LENGTH = 200;
export const LIST_LIMIT = 200;

export type FieldError = { field: string; issue: string };

export type RecordInput = {
  runDate: string; // YYYY-MM-DD
  distanceKm: string; // "5.00" の形（NUMERIC にそのまま渡す）
  durationSec: number;
  memo: string;
};

export type RunRecord = {
  id: number;
  runDate: string;
  distanceKm: number;
  durationSec: number;
  paceSecPerKm: number;
  memo: string;
  createdAt: string;
  updatedAt: string;
};

export type RunRecordRow = {
  id: number;
  run_date: string;
  distance_km: string;
  duration_sec: number;
  memo: string;
  created_at: Date | string;
  updated_at: Date | string;
};

/** 日本時間の今日を YYYY-MM-DD で返す（サーバーの時刻帯に依存しない） */
export function todayInTokyo(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function isRealDate(value: string): boolean {
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function validateDate(value: unknown, errors: FieldError[]): string | null {
  if (typeof value !== 'string' || value === '') {
    errors.push({ field: 'runDate', issue: '日付を入力してください' });
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !isRealDate(value)) {
    errors.push({ field: 'runDate', issue: '日付が正しくありません' });
    return null;
  }
  if (value < MIN_DATE) {
    errors.push({ field: 'runDate', issue: '日付は2000-01-01以降にしてください' });
    return null;
  }
  if (value > todayInTokyo()) {
    errors.push({ field: 'runDate', issue: '未来の日付は登録できません' });
    return null;
  }
  return value;
}

function validateDistance(value: unknown, errors: FieldError[]): string | null {
  let text: string;
  if (typeof value === 'number' && Number.isFinite(value)) {
    text = String(value);
  } else if (typeof value === 'string') {
    text = value.trim();
  } else {
    errors.push({ field: 'distanceKm', issue: '距離を入力してください' });
    return null;
  }
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text)) {
    errors.push({ field: 'distanceKm', issue: '距離は小数点以下2桁までの数値で入力してください' });
    return null;
  }
  const n = Number(text);
  if (n < MIN_DISTANCE_KM || n > MAX_DISTANCE_KM) {
    errors.push({ field: 'distanceKm', issue: '距離は0.01〜100kmで入力してください' });
    return null;
  }
  return n.toFixed(2);
}

function validateDuration(value: unknown, errors: FieldError[]): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    errors.push({ field: 'durationSec', issue: '時間を整数の秒で指定してください' });
    return null;
  }
  if (value < MIN_DURATION_SEC || value > MAX_DURATION_SEC) {
    errors.push({ field: 'durationSec', issue: '時間は0:00:01〜23:59:59で入力してください' });
    return null;
  }
  return value;
}

function validateMemo(value: unknown, errors: FieldError[]): string | null {
  if (value === undefined || value === null) {
    return '';
  }
  if (typeof value !== 'string') {
    errors.push({ field: 'memo', issue: 'メモは文字列で入力してください' });
    return null;
  }
  const memo = value.trim();
  if ([...memo].length > MAX_MEMO_LENGTH) {
    errors.push({ field: 'memo', issue: 'メモは200文字以内で入力してください' });
    return null;
  }
  return memo;
}

/** 登録・編集の本文を検証する。不正な項目はすべて errors に入れて返す */
export function validateRecordInput(
  body: Record<string, unknown>
): { ok: true; value: RecordInput } | { ok: false; errors: FieldError[] } {
  const errors: FieldError[] = [];
  const runDate = validateDate(body.runDate, errors);
  const distanceKm = validateDistance(body.distanceKm, errors);
  const durationSec = validateDuration(body.durationSec, errors);
  const memo = validateMemo(body.memo, errors);
  if (errors.length > 0 || runDate === null || distanceKm === null || durationSec === null || memo === null) {
    return { ok: false, errors };
  }
  return { ok: true, value: { runDate, distanceKm, durationSec, memo } };
}

function toIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

/** DB の行を画面に返す形にし、ペース（秒/km、四捨五入）を付ける */
export function toRunRecord(row: RunRecordRow): RunRecord {
  const distanceKm = Number(row.distance_km);
  return {
    id: row.id,
    runDate: row.run_date,
    distanceKm,
    durationSec: row.duration_sec,
    paceSecPerKm: Math.round(row.duration_sec / distanceKm),
    memo: row.memo,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}
