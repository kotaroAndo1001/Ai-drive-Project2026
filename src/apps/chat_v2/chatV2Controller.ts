import { Request, Response } from 'express';
import { ChatV2Model } from './chatV2Model';
import { hashPassword } from './password';
import { validateRoomInput } from './chatV2Service';

function sendError(res: Response, status: number, code: string, message: string, details: unknown[] = []): void {
  res.status(status).json({ status: 'error', code, message, details });
}

export const ChatV2Controller = {
  page(_req: Request, res: Response): void {
    res.render('chat_v2/index');
  },

  /** 開いている部屋の一覧（パスワード・ハッシュは返さない） */
  async list(_req: Request, res: Response): Promise<void> {
    try {
      const data = await ChatV2Model.listRooms();
      res.status(200).json({ status: 'success', data });
    } catch (error) {
      console.error('chat v2: ルーム一覧の取得に失敗しました', error);
      sendError(res, 503, 'UNAVAILABLE', 'ルーム一覧を取得できません');
    }
  },

  async create(req: Request, res: Response): Promise<void> {
    const input = validateRoomInput(req.body);
    if (!input.ok) {
      sendError(res, 422, 'VALIDATION_ERROR', '入力内容を確認してください。', input.details);
      return;
    }
    try {
      const passwordHash = await hashPassword(input.password);
      const result = await ChatV2Model.createRoom(input.name, passwordHash);
      if (!result.ok) {
        if (result.reason === 'ROOM_LIMIT') {
          sendError(res, 409, 'ROOM_LIMIT', `作成できるルームの上限（${result.maxRooms}部屋）に達しています。`);
        } else {
          sendError(res, 409, 'DUPLICATE_NAME', '同じ名前のルームがあります。別の名前にしてください。', [
            { field: 'name', issue: '同じ名前のルームがあります' },
          ]);
        }
        return;
      }
      res.status(201).json({ status: 'success', data: result.room });
    } catch (error) {
      // 同名の同時作成は一意インデックスで弾かれる
      if ((error as { code?: string }).code === '23505') {
        sendError(res, 409, 'DUPLICATE_NAME', '同じ名前のルームがあります。別の名前にしてください。');
        return;
      }
      console.error('chat v2: ルームの作成に失敗しました', error);
      sendError(res, 503, 'UNAVAILABLE', 'サーバーで処理できませんでした。時間をおいて再試行してください。');
    }
  },
};
