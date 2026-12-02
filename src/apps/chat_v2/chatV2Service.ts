import type { Server, Socket } from 'socket.io';
import { DeliveredIds, INSTANCE_ID, validateMessageInput } from '../chat/chatService';
import { ChatV2Model, ChatV2Message, SeatCredential, LOCK_SECONDS } from './chatV2Model';
import { sha256, verifyPassword } from './password';

export const HISTORY_LIMIT = 20;
export const ROOM_NAME_MAX = 30;
export const PASSWORD_MIN = 4;
export const PASSWORD_MAX = 64;

const HEARTBEAT_MS = 10_000;
const POLL_MS = 2_000;
const POLL_LOOKBACK = 20;
const POLL_BATCH = 200;

const MSG_UNAVAILABLE = 'サーバーで処理できませんでした。時間をおいて再試行してください。';

type Ack = (response: unknown) => void;
type V2State = { roomId: number; seatId: string };

export const ioRoom = (roomId: number): string => `v2:${roomId}`;

const charCount = (s: string): number => Array.from(s).length;

/** ルーム作成の入力検証。名前は前後空白を除いて判定・保存、パスワードはそのまま */
export function validateRoomInput(
  body: unknown
): { ok: true; name: string; password: string } | { ok: false; details: Array<{ field: string; issue: string }> } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, details: [{ field: 'body', issue: '送信内容が不正です' }] };
  }
  const { name, password } = body as Record<string, unknown>;
  const details: Array<{ field: string; issue: string }> = [];
  let trimmedName = '';
  if (typeof name !== 'string') {
    details.push({ field: 'name', issue: 'ルーム名は文字列で入力してください' });
  } else {
    trimmedName = name.trim();
    const n = charCount(trimmedName);
    if (n === 0) details.push({ field: 'name', issue: 'ルーム名を入力してください' });
    else if (n > ROOM_NAME_MAX) details.push({ field: 'name', issue: `ルーム名は${ROOM_NAME_MAX}文字以内で入力してください` });
  }
  if (typeof password !== 'string') {
    details.push({ field: 'password', issue: 'パスワードは文字列で入力してください' });
  } else if (password.trim().length === 0) {
    details.push({ field: 'password', issue: 'パスワードを入力してください' });
  } else {
    const n = charCount(password);
    if (n < PASSWORD_MIN || n > PASSWORD_MAX) {
      details.push({ field: 'password', issue: `パスワードは${PASSWORD_MIN}〜${PASSWORD_MAX}文字で入力してください` });
    }
  }
  return details.length > 0 ? { ok: false, details } : { ok: true, name: trimmedName, password: password as string };
}

function safeAck(ack: unknown): Ack {
  return typeof ack === 'function' ? (ack as Ack) : () => undefined;
}

function parseCredential(value: unknown): SeatCredential | null {
  if (!value || typeof value !== 'object') return null;
  const { seatId, token } = value as Record<string, unknown>;
  if (typeof seatId !== 'string' || typeof token !== 'string') return null;
  if (seatId.length > 64 || token.length > 128) return null;
  return { seatId, token };
}

/** 試行制限に使う接続元。IP そのものは保存せず SHA-256 にする */
function clientKey(socket: Socket): string {
  let ip = socket.handshake.address || 'unknown';
  // 偽装を避けるため、プロキシ配下（Vercel）のときだけ X-Forwarded-For を使う
  const xff = socket.handshake.headers['x-forwarded-for'];
  if (process.env.VERCEL && typeof xff === 'string' && xff.trim()) {
    ip = xff.split(',')[0].trim();
  }
  return sha256(`chat-v2:${ip}`);
}

function logThrottled(state: { last: number }, message: string, error: unknown): void {
  const now = Date.now();
  if (now - state.last >= 60_000) {
    state.last = now;
    console.error(message, error);
  }
}

/** V2 のイベント処理・ハートビート・DB 同期を同じ Socket.IO サーバーに登録する */
export function attachChatV2(io: Server): { stop: () => Promise<void> } {
  const delivered = new DeliveredIds();
  let syncReady = false;
  const pollLog = { last: 0 };
  const heartbeatLog = { last: 0 };

  const broadcast = (message: ChatV2Message): void => {
    if (delivered.has(message.id)) return;
    delivered.add(message.id);
    io.to(ioRoom(message.roomId)).emit('v2:message', message);
  };

  const getState = (socket: Socket): V2State | null => (socket.data.v2 as V2State | undefined) ?? null;

  const leaveIoRoom = (socket: Socket): void => {
    const state = getState(socket);
    if (state) socket.leave(ioRoom(state.roomId));
    socket.data.v2 = null;
  };

  const revoke = (socketId: string, code: string, message: string): void => {
    const target = io.of('/').sockets.get(socketId);
    if (!target) return;
    leaveIoRoom(target);
    target.emit('v2:revoked', { code, message });
  };

  /** 入室を許可した接続を配信グループに入れ、履歴を返す（先に参加してから取得する） */
  const enterRoom = async (
    socket: Socket,
    roomId: number,
    roomName: string,
    seat: SeatCredential,
    capacity?: number
  ): Promise<unknown> => {
    leaveIoRoom(socket);
    socket.join(ioRoom(roomId));
    socket.data.v2 = { roomId, seatId: seat.seatId } satisfies V2State;
    const [messages, occupied] = await Promise.all([
      ChatV2Model.findLatest(roomId, HISTORY_LIMIT),
      ChatV2Model.countSeats(roomId),
    ]);
    return {
      ok: true,
      room: { id: roomId, name: roomName },
      seat,
      occupied,
      capacity,
      messages,
    };
  };

  io.on('connection', (socket: Socket) => {
    socket.data.v2 = null;
    // 1つの接続の操作（入室・移動・退出）を順番に処理する
    let chain: Promise<unknown> = Promise.resolve();
    const serial = (task: () => Promise<void>): void => {
      chain = chain.then(task, task);
    };

    socket.on('v2:join', (payload: unknown, ack: unknown) => {
      const reply = safeAck(ack);
      serial(async () => {
        try {
          const body = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
          const roomId = Number(body.roomId);
          if (!Number.isInteger(roomId) || roomId < 1) {
            reply({ ok: false, code: 'ROOM_NOT_FOUND', message: 'このルームは利用できません。' });
            return;
          }
          if (typeof body.password !== 'string' || body.password.length === 0) {
            reply({ ok: false, code: 'PASSWORD_REQUIRED', message: 'パスワードを入力してください。' });
            return;
          }
          if (body.password.length > PASSWORD_MAX * 4) {
            reply({ ok: false, code: 'WRONG_PASSWORD', message: 'パスワードが違います。' });
            return;
          }
          const key = clientKey(socket);
          const lockedUntil = await ChatV2Model.getLock(roomId, key);
          if (lockedUntil) {
            reply({
              ok: false,
              code: 'LOCKED',
              message: `試行回数の上限に達しました。${LOCK_SECONDS}秒ほどしてから再試行してください。`,
            });
            return;
          }
          const room = await ChatV2Model.findOpenRoom(roomId);
          if (!room) {
            reply({ ok: false, code: 'ROOM_NOT_FOUND', message: 'このルームは利用できません。' });
            return;
          }
          if (!(await verifyPassword(body.password, room.passwordHash))) {
            const { locked } = await ChatV2Model.recordFailure(roomId, key);
            reply({
              ok: false,
              code: locked ? 'LOCKED' : 'WRONG_PASSWORD',
              message: locked
                ? `試行回数の上限に達しました。${LOCK_SECONDS}秒ほどしてから再試行してください。`
                : 'パスワードが違います。',
            });
            return;
          }
          await ChatV2Model.clearFailures(roomId, key);

          // このタブが持っている席（接続中の席・ブラウザに残っている再入室情報）を整理対象にする
          const reuse: SeatCredential[] = [];
          const prev = parseCredential(body.seat);
          if (prev) reuse.push(prev);
          const current = getState(socket);
          if (current && socket.data.v2Token) {
            reuse.push({ seatId: current.seatId, token: socket.data.v2Token as string });
          }

          const result = await ChatV2Model.reserveSeat(roomId, socket.id, INSTANCE_ID, reuse);
          if (!result.ok) {
            if (result.reason === 'ROOM_NOT_FOUND') {
              reply({ ok: false, code: 'ROOM_NOT_FOUND', message: 'このルームは利用できません。' });
            } else {
              leaveIoRoom(socket); // 旧部屋の席は解放済みのため配信グループからも外す
              reply({
                ok: false,
                code: 'ROOM_FULL',
                message: `満席です（${result.occupied} / ${result.capacity}）。席が空いたら再試行してください。`,
                occupied: result.occupied,
                capacity: result.capacity,
              });
            }
            return;
          }
          if (!socket.connected) {
            await ChatV2Model.detachSeat(result.seat.seatId, socket.id);
            return;
          }
          socket.data.v2Token = result.seat.token;
          reply(await enterRoom(socket, roomId, result.roomName, result.seat, result.capacity));
        } catch (error) {
          console.error('chat v2: 入室処理に失敗しました', error);
          reply({ ok: false, code: 'UNAVAILABLE', message: MSG_UNAVAILABLE });
        }
      });
    });

    socket.on('v2:rejoin', (payload: unknown, ack: unknown) => {
      const reply = safeAck(ack);
      serial(async () => {
        try {
          const cred = parseCredential(payload);
          if (!cred) {
            reply({ ok: false, code: 'SEAT_EXPIRED', message: '入室情報がありません。パスワードを入力してください。' });
            return;
          }
          const result = await ChatV2Model.rejoinSeat(cred, socket.id, INSTANCE_ID);
          if (!result) {
            reply({
              ok: false,
              code: 'SEAT_EXPIRED',
              message: '入室情報の期限が切れました。パスワードを入力してください。',
            });
            return;
          }
          if (result.previousSocketId && result.previousSocketId !== socket.id) {
            revoke(result.previousSocketId, 'TAKEN_OVER', '別の接続が同じ席で再入室しました。');
          }
          const seat = { seatId: cred.seatId, token: result.token };
          socket.data.v2Token = result.token;
          reply(await enterRoom(socket, result.roomId, result.roomName, seat));
        } catch (error) {
          console.error('chat v2: 再入室処理に失敗しました', error);
          reply({ ok: false, code: 'UNAVAILABLE', message: MSG_UNAVAILABLE });
        }
      });
    });

    socket.on('v2:leave', (ack: unknown) => {
      const reply = safeAck(ack);
      serial(async () => {
        const state = getState(socket);
        leaveIoRoom(socket);
        socket.data.v2Token = null;
        try {
          if (state) await ChatV2Model.releaseSeat(state.seatId, socket.id);
          reply({ ok: true });
        } catch (error) {
          console.error('chat v2: 退出処理に失敗しました（席は期限で回収されます）', error);
          reply({ ok: true });
        }
      });
    });

    socket.on('v2:send', async (payload: unknown, ack: unknown) => {
      const reply = safeAck(ack);
      try {
        const state = getState(socket);
        if (!state) {
          reply({ ok: false, code: 'NOT_JOINED', message: '入室していないため送信できません。' });
          return;
        }
        const input = validateMessageInput(payload);
        if (!input.ok) {
          reply({ ok: false, code: 'VALIDATION_ERROR', message: '入力内容を確認してください。', details: input.details });
          return;
        }
        const saved = await ChatV2Model.insertMessageIfSeated(
          state.roomId,
          state.seatId,
          socket.id,
          input.username,
          input.comment
        );
        if (!saved) {
          leaveIoRoom(socket);
          reply({ ok: false, code: 'NOT_JOINED', message: '入室の資格が確認できないため送信できません。' });
          return;
        }
        broadcast(saved);
        reply({ ok: true, message: saved });
      } catch (error) {
        console.error('chat v2: 投稿の保存に失敗しました', error);
        reply({ ok: false, code: 'UNAVAILABLE', message: 'サーバーで保存できませんでした。時間をおいて再試行してください。' });
      }
    });

    socket.on('disconnect', () => {
      const state = getState(socket);
      socket.data.v2 = null;
      if (!state) return;
      ChatV2Model.detachSeat(state.seatId, socket.id).catch((error) => {
        console.error('chat v2: 切断時の席の更新に失敗しました（席は期限で回収されます）', error);
      });
    });
  });

  const poll = async (): Promise<void> => {
    try {
      if (!syncReady) {
        delivered.maxId = Math.max(delivered.maxId, await ChatV2Model.findMaxId());
        syncReady = true;
        return;
      }
      const from = Math.max(0, delivered.maxId - POLL_LOOKBACK);
      for (const message of await ChatV2Model.findSince(from, POLL_BATCH)) {
        broadcast(message);
      }
    } catch (error) {
      logThrottled(pollLog, 'chat v2: DB同期の取得に失敗しました', error);
    }
  };

  const heartbeat = async (): Promise<void> => {
    const holders = [...io.of('/').sockets.values()]
      .map((s) => ({ socket: s, state: getState(s) }))
      .filter((h): h is { socket: Socket; state: V2State } => h.state !== null);
    if (holders.length === 0) return;
    try {
      const kept = new Set(
        await ChatV2Model.heartbeat(
          holders.map((h) => h.state.seatId),
          holders.map((h) => h.socket.id)
        )
      );
      for (const h of holders) {
        // 確認中に移動・退出した接続は対象外
        if (!kept.has(h.state.seatId) && getState(h.socket)?.seatId === h.state.seatId) {
          revoke(h.socket.id, 'SEAT_LOST', '入室の資格が失われました。一覧から入り直してください。');
        }
      }
    } catch (error) {
      logThrottled(heartbeatLog, 'chat v2: 席のハートビートに失敗しました', error);
    }
  };

  let polling = false;
  const pollTimer = setInterval(() => {
    if (polling) return;
    polling = true;
    poll().finally(() => {
      polling = false;
    });
  }, POLL_MS);
  const heartbeatTimer = setInterval(() => void heartbeat(), HEARTBEAT_MS);
  void poll();

  return {
    async stop(): Promise<void> {
      clearInterval(pollTimer);
      clearInterval(heartbeatTimer);
      await ChatV2Model.detachInstanceSeats(INSTANCE_ID).catch((error) => {
        console.error('chat v2: 終了時の席の更新に失敗しました', error);
      });
    },
  };
}
