// 書き込み操作の前提チェック（DES-RUN-018・025・026）
import { createHash, timingSafeEqual } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import { sendError } from './runController';

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/** POST/PUT は application/json だけ受け付ける */
export function requireJson(req: Request, res: Response, next: NextFunction): void {
  if (!req.is('application/json')) {
    sendError(res, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type は application/json にしてください');
    return;
  }
  next();
}

/**
 * 合言葉（環境変数 RUN_EDIT_PASSCODE）と、ヘッダー X-Run-Passcode を比べる。
 * ブラウザは encodeURIComponent した値を送る。合言葉はログに出さない。
 */
export function requireRunPasscode(req: Request, res: Response, next: NextFunction): void {
  const expected = process.env.RUN_EDIT_PASSCODE;
  if (!expected) {
    sendError(res, 503, 'WRITE_DISABLED', '書き込みは現在できません（合言葉がサーバーに設定されていません）');
    return;
  }
  let given = '';
  try {
    given = decodeURIComponent(req.get('X-Run-Passcode') ?? '');
  } catch {
    given = '';
  }
  if (given === '' || !timingSafeEqual(sha256(given), sha256(expected))) {
    sendError(res, 401, 'PASSCODE_INVALID', '合言葉が違います');
    return;
  }
  next();
}
