// ランニング記録のルーティング（DES-RUN-010〜014）
import { Router } from 'express';
import { requireJson, requireRunPasscode } from './runAuth';
import { RunController } from './runController';

/** 画面 GET /run（index.ts で express.static より前に登録する） */
export const runPageRouter = Router();
runPageRouter.get('/run', RunController.page);

/** API（index.ts で /api/run に専用の JSON パーサーと一緒に登録する） */
export const runApiRouter = Router();
runApiRouter.get('/records', RunController.list);
runApiRouter.post('/records', requireJson, requireRunPasscode, RunController.create);
runApiRouter.put('/records/:id', requireJson, requireRunPasscode, RunController.update);
runApiRouter.delete('/records/:id', requireRunPasscode, RunController.remove);
