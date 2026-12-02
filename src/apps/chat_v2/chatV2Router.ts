import { Router } from 'express';
import { ChatV2Controller } from './chatV2Controller';

export const chatV2Router = Router();

// /chat/v2 と /chat/v2/ の両方（Express の既定は末尾スラッシュを区別しない）
chatV2Router.get('/chat/v2', ChatV2Controller.page);
chatV2Router.get('/api/chat/v2/rooms', ChatV2Controller.list);
chatV2Router.post('/api/chat/v2/rooms', ChatV2Controller.create);
