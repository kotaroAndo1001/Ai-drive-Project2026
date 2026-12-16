// リクエスト受付・応答（DES-RUN-010〜017・028）
import { Request, Response } from 'express';
import { RunModel } from './runModel';
import { FieldError, validateRecordInput } from './runService';

export function sendError(
  res: Response,
  httpStatus: number,
  code: string,
  message: string,
  details: FieldError[] = []
): void {
  res.status(httpStatus).json({ status: 'error', code, message, details });
}

function isDbUnavailable(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const err = error as { code?: string; message?: string };
  const code = err.code ?? '';
  const message = (err.message ?? '').toLowerCase();
  return (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'ETIMEDOUT' ||
    code === '57P01' ||
    code === '53300' ||
    code === '28P01' ||
    message.includes('connection') ||
    message.includes('timeout')
  );
}

function handleError(res: Response, label: string, error: unknown): void {
  console.error(`ランニング記録: ${label}に失敗しました`, error);
  if (isDbUnavailable(error)) {
    sendError(res, 503, 'UNAVAILABLE', 'データベースを利用できません。時間をおいて再度お試しください');
    return;
  }
  sendError(res, 500, 'INTERNAL_ERROR', 'サーバーエラーが発生しました');
}

function parseId(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^[1-9]\d{0,9}$/.test(raw)) {
    return null;
  }
  const id = Number(raw);
  return id <= 2147483647 ? id : null;
}

function readBody(req: Request, res: Response): Record<string, unknown> | null {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    sendError(res, 400, 'BAD_REQUEST', 'リクエスト本文が不正です');
    return null;
  }
  return req.body as Record<string, unknown>;
}

export const RunController = {
  page(_req: Request, res: Response): void {
    res.render('run/index');
  },

  async list(_req: Request, res: Response): Promise<void> {
    try {
      const data = await RunModel.findLatest();
      res.status(200).json({ status: 'success', data });
    } catch (error) {
      handleError(res, '一覧の取得', error);
    }
  },

  async create(req: Request, res: Response): Promise<void> {
    try {
      const body = readBody(req, res);
      if (!body) return;
      const checked = validateRecordInput(body);
      if (!checked.ok) {
        sendError(res, 422, 'VALIDATION_ERROR', '入力内容に不備があります', checked.errors);
        return;
      }
      const data = await RunModel.create(checked.value);
      res.status(201).json({ status: 'success', data });
    } catch (error) {
      handleError(res, '登録', error);
    }
  },

  async update(req: Request, res: Response): Promise<void> {
    try {
      const id = parseId(req.params.id);
      if (id === null) {
        sendError(res, 400, 'BAD_REQUEST', 'IDが不正です');
        return;
      }
      const body = readBody(req, res);
      if (!body) return;
      const checked = validateRecordInput(body);
      if (!checked.ok) {
        sendError(res, 422, 'VALIDATION_ERROR', '入力内容に不備があります', checked.errors);
        return;
      }
      const data = await RunModel.update(id, checked.value);
      if (!data) {
        sendError(res, 404, 'NOT_FOUND', '記録が見つかりません');
        return;
      }
      res.status(200).json({ status: 'success', data });
    } catch (error) {
      handleError(res, '更新', error);
    }
  },

  async remove(req: Request, res: Response): Promise<void> {
    try {
      const id = parseId(req.params.id);
      if (id === null) {
        sendError(res, 400, 'BAD_REQUEST', 'IDが不正です');
        return;
      }
      const deleted = await RunModel.remove(id);
      if (!deleted) {
        sendError(res, 404, 'NOT_FOUND', '記録が見つかりません');
        return;
      }
      res.status(200).json({ status: 'success', data: { id } });
    } catch (error) {
      handleError(res, '削除', error);
    }
  },
};
