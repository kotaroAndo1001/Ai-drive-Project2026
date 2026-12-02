import crypto from 'crypto';
import { pool } from '../../../db';
import { randomToken, sha256 } from './password';

/** 接続中の席の有効期間（ハートビートで延長） */
export const SEAT_ACTIVE_SECONDS = 30;
/** 切断後に再入室できる期間 */
export const SEAT_REJOIN_SECONDS = 60;
/** パスワード試行制限 */
export const MAX_FAILURES = 5;
export const LOCK_SECONDS = 60;
export const FAILURE_RESET_SECONDS = 600;

export type RoomSummary = {
  id: number;
  name: string;
  occupied: number;
  capacity: number;
  createdAt: string;
};

export type ChatV2Message = {
  id: number;
  roomId: number;
  username: string;
  comment: string;
  createdAt: string;
};

type MessageRow = {
  id: number;
  room_id: number;
  username: string;
  comment: string;
  created_at: Date | string;
};

export type SeatCredential = { seatId: string; token: string };

export type CreateRoomResult =
  | { ok: true; room: { id: number; name: string } }
  | { ok: false; reason: 'ROOM_LIMIT'; maxRooms: number }
  | { ok: false; reason: 'DUPLICATE_NAME' };

export type ReserveResult =
  | { ok: true; seat: SeatCredential; occupied: number; capacity: number; roomName: string }
  | { ok: false; reason: 'ROOM_FULL'; occupied: number; capacity: number }
  | { ok: false; reason: 'ROOM_NOT_FOUND' };

const toIso = (v: Date | string): string =>
  v instanceof Date ? v.toISOString() : new Date(v).toISOString();

function toMessage(row: MessageRow): ChatV2Message {
  return {
    id: Number(row.id),
    roomId: Number(row.room_id),
    username: row.username,
    comment: row.comment,
    createdAt: toIso(row.created_at),
  };
}

export const ChatV2Model = {
  async listRooms(): Promise<{ rooms: RoomSummary[]; maxRooms: number; seatsPerRoom: number }> {
    const settings = await pool.query<{ max_rooms: number; seats_per_room: number }>(
      'SELECT max_rooms, seats_per_room FROM chat_v2_settings WHERE id = 1'
    );
    const { max_rooms: maxRooms, seats_per_room: seatsPerRoom } = settings.rows[0];
    const result = await pool.query<{ id: number; name: string; occupied: string; created_at: Date }>(
      `SELECT r.id, r.name, r.created_at,
              (SELECT COUNT(*) FROM chat_v2_seats s
               WHERE s.room_id = r.id AND s.expires_at > NOW()) AS occupied
       FROM chat_v2_rooms r
       WHERE r.closed_at IS NULL
       ORDER BY r.id ASC`
    );
    return {
      maxRooms: Number(maxRooms),
      seatsPerRoom: Number(seatsPerRoom),
      rooms: result.rows.map((r) => ({
        id: Number(r.id),
        name: r.name,
        occupied: Number(r.occupied),
        capacity: Number(seatsPerRoom),
        createdAt: toIso(r.created_at),
      })),
    };
  },

  /** 設定行をロックして「数える→作成」を直列化する（全インスタンスで最大 max_rooms） */
  async createRoom(name: string, passwordHash: string): Promise<CreateRoomResult> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const settings = await client.query<{ max_rooms: number }>(
        'SELECT max_rooms FROM chat_v2_settings WHERE id = 1 FOR UPDATE'
      );
      const maxRooms = Number(settings.rows[0].max_rooms);
      const counted = await client.query<{ n: string }>(
        'SELECT COUNT(*) AS n FROM chat_v2_rooms WHERE closed_at IS NULL'
      );
      if (Number(counted.rows[0].n) >= maxRooms) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'ROOM_LIMIT', maxRooms };
      }
      const dup = await client.query(
        'SELECT 1 FROM chat_v2_rooms WHERE closed_at IS NULL AND lower(name) = lower($1)',
        [name]
      );
      if (dup.rows.length > 0) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'DUPLICATE_NAME' };
      }
      const inserted = await client.query<{ id: number; name: string }>(
        `INSERT INTO chat_v2_rooms (name, password_hash) VALUES ($1, $2) RETURNING id, name`,
        [name, passwordHash]
      );
      await client.query('COMMIT');
      return { ok: true, room: { id: Number(inserted.rows[0].id), name: inserted.rows[0].name } };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  },

  async findOpenRoom(roomId: number): Promise<{ id: number; name: string; passwordHash: string } | null> {
    const result = await pool.query<{ id: number; name: string; password_hash: string }>(
      'SELECT id, name, password_hash FROM chat_v2_rooms WHERE id = $1 AND closed_at IS NULL',
      [roomId]
    );
    const row = result.rows[0];
    return row ? { id: Number(row.id), name: row.name, passwordHash: row.password_hash } : null;
  },

  /** 試行制限中なら解除時刻を返す */
  async getLock(roomId: number, clientKey: string): Promise<Date | null> {
    const result = await pool.query<{ locked_until: Date | null }>(
      `SELECT locked_until FROM chat_v2_login_failures
       WHERE room_id = $1 AND client_key = $2 AND locked_until > NOW()`,
      [roomId, clientKey]
    );
    return result.rows[0]?.locked_until ?? null;
  },

  /** 失敗を1回記録し、上限に達したらロックする */
  async recordFailure(roomId: number, clientKey: string): Promise<{ locked: boolean }> {
    const result = await pool.query<{ locked: boolean }>(
      `INSERT INTO chat_v2_login_failures (room_id, client_key, failures, updated_at)
       VALUES ($1, $2, 1, NOW())
       ON CONFLICT (room_id, client_key) DO UPDATE SET
         failures = CASE
           WHEN chat_v2_login_failures.updated_at < NOW() - make_interval(secs => $4)
             OR chat_v2_login_failures.locked_until <= NOW()
           THEN 1 ELSE chat_v2_login_failures.failures + 1 END,
         locked_until = NULL,
         updated_at = NOW()
       RETURNING failures >= $3 AS locked`,
      [roomId, clientKey, MAX_FAILURES, FAILURE_RESET_SECONDS]
    );
    const locked = result.rows[0].locked;
    if (locked) {
      await pool.query(
        `UPDATE chat_v2_login_failures
         SET locked_until = NOW() + make_interval(secs => $3)
         WHERE room_id = $1 AND client_key = $2`,
        [roomId, clientKey, LOCK_SECONDS]
      );
    }
    return { locked };
  },

  async clearFailures(roomId: number, clientKey: string): Promise<void> {
    await pool.query('DELETE FROM chat_v2_login_failures WHERE room_id = $1 AND client_key = $2', [
      roomId,
      clientKey,
    ]);
  },

  /**
   * 部屋の行をロックし「期限切れ席の削除→自タブの席の整理→数える→確保」を1トランザクションで行う。
   * reuse: このタブが既に持っている席（接続に記録済み、またはブラウザが送った再入室情報）
   */
  async reserveSeat(
    roomId: number,
    socketId: string,
    instanceId: string,
    reuse: SeatCredential[]
  ): Promise<ReserveResult> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const room = await client.query<{ name: string; seats_per_room: number }>(
        `SELECT r.name, s.seats_per_room
         FROM chat_v2_rooms r CROSS JOIN chat_v2_settings s
         WHERE r.id = $1 AND r.closed_at IS NULL AND s.id = 1
         FOR UPDATE OF r`,
        [roomId]
      );
      if (room.rows.length === 0) {
        await client.query('ROLLBACK');
        return { ok: false, reason: 'ROOM_NOT_FOUND' };
      }
      const capacity = Number(room.rows[0].seats_per_room);
      const roomName = room.rows[0].name;

      await client.query('DELETE FROM chat_v2_seats WHERE room_id = $1 AND expires_at <= NOW()', [roomId]);

      // このタブが持つ有効な席を探す（同じ部屋なら使い回し、別の部屋なら解放）
      let reusable: string | null = null;
      for (const cred of reuse) {
        const found = await client.query<{ room_id: number }>(
          `SELECT room_id FROM chat_v2_seats
           WHERE seat_id = $1 AND token_hash = $2 AND expires_at > NOW()`,
          [cred.seatId, sha256(cred.token)]
        );
        if (found.rows.length === 0) continue;
        if (Number(found.rows[0].room_id) === roomId && reusable === null) {
          reusable = cred.seatId;
        } else {
          await client.query('DELETE FROM chat_v2_seats WHERE seat_id = $1', [cred.seatId]);
        }
      }

      const counted = await client.query<{ n: string }>(
        'SELECT COUNT(*) AS n FROM chat_v2_seats WHERE room_id = $1 AND expires_at > NOW()',
        [roomId]
      );
      let occupied = Number(counted.rows[0].n);

      const token = randomToken();
      let seatId: string;
      if (reusable) {
        seatId = reusable;
        await client.query(
          `UPDATE chat_v2_seats
           SET token_hash = $2, socket_id = $3, instance_id = $4,
               expires_at = NOW() + make_interval(secs => $5)
           WHERE seat_id = $1`,
          [seatId, sha256(token), socketId, instanceId, SEAT_ACTIVE_SECONDS]
        );
      } else {
        if (occupied >= capacity) {
          await client.query('COMMIT'); // 期限切れ席・旧席の削除は確定してよい
          return { ok: false, reason: 'ROOM_FULL', occupied, capacity };
        }
        seatId = crypto.randomUUID();
        await client.query(
          `INSERT INTO chat_v2_seats (seat_id, room_id, token_hash, socket_id, instance_id, expires_at)
           VALUES ($1, $2, $3, $4, $5, NOW() + make_interval(secs => $6))`,
          [seatId, roomId, sha256(token), socketId, instanceId, SEAT_ACTIVE_SECONDS]
        );
        occupied += 1;
      }
      await client.query('COMMIT');
      return { ok: true, seat: { seatId, token }, occupied, capacity, roomName };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  },

  /** 再入室：有効な席をこの接続に付け替える（行は増えない） */
  async rejoinSeat(
    cred: SeatCredential,
    socketId: string,
    instanceId: string
  ): Promise<{ roomId: number; roomName: string; previousSocketId: string | null; token: string } | null> {
    const token = randomToken();
    const result = await pool.query<{ room_id: number; name: string; previous_socket_id: string | null }>(
      `WITH old AS (
         SELECT s.seat_id, s.socket_id AS previous_socket_id
         FROM chat_v2_seats s
         JOIN chat_v2_rooms r ON r.id = s.room_id AND r.closed_at IS NULL
         WHERE s.seat_id = $1 AND s.token_hash = $2 AND s.expires_at > NOW()
         FOR UPDATE OF s
       )
       UPDATE chat_v2_seats s
       SET socket_id = $3, instance_id = $4, token_hash = $5,
           expires_at = NOW() + make_interval(secs => $6)
       FROM old, chat_v2_rooms r
       WHERE s.seat_id = old.seat_id AND r.id = s.room_id
       RETURNING s.room_id, r.name, old.previous_socket_id`,
      [cred.seatId, sha256(cred.token), socketId, instanceId, sha256(token), SEAT_ACTIVE_SECONDS]
    );
    const row = result.rows[0];
    return row
      ? { roomId: Number(row.room_id), roomName: row.name, previousSocketId: row.previous_socket_id, token }
      : null;
  },

  async countSeats(roomId: number): Promise<number> {
    const r = await pool.query<{ n: string }>(
      'SELECT COUNT(*) AS n FROM chat_v2_seats WHERE room_id = $1 AND expires_at > NOW()',
      [roomId]
    );
    return Number(r.rows[0].n);
  },

  /** 退出：この接続が持つ席を削除 */
  async releaseSeat(seatId: string, socketId: string): Promise<void> {
    await pool.query('DELETE FROM chat_v2_seats WHERE seat_id = $1 AND socket_id = $2', [seatId, socketId]);
  },

  /** 切断：席を残して再入室の猶予を与える */
  async detachSeat(seatId: string, socketId: string): Promise<void> {
    await pool.query(
      `UPDATE chat_v2_seats
       SET socket_id = NULL, expires_at = NOW() + make_interval(secs => $3)
       WHERE seat_id = $1 AND socket_id = $2`,
      [seatId, socketId, SEAT_REJOIN_SECONDS]
    );
  },

  /** 接続中の席を延長し、延長できた席 ID を返す */
  async heartbeat(seatIds: string[], socketIds: string[]): Promise<string[]> {
    if (seatIds.length === 0) return [];
    const result = await pool.query<{ seat_id: string }>(
      `UPDATE chat_v2_seats s
       SET expires_at = NOW() + make_interval(secs => $3)
       FROM unnest($1::text[], $2::text[]) AS t(seat_id, socket_id), chat_v2_rooms r
       WHERE s.seat_id = t.seat_id AND s.socket_id = t.socket_id
         AND s.expires_at > NOW() AND r.id = s.room_id AND r.closed_at IS NULL
       RETURNING s.seat_id`,
      [seatIds, socketIds, SEAT_ACTIVE_SECONDS]
    );
    return result.rows.map((r) => r.seat_id);
  },

  /** 有効な席を持つ接続からの投稿だけを保存する（資格確認と保存を1文で行う） */
  async insertMessageIfSeated(
    roomId: number,
    seatId: string,
    socketId: string,
    username: string,
    comment: string
  ): Promise<ChatV2Message | null> {
    const result = await pool.query<MessageRow>(
      `INSERT INTO chat_v2_messages (room_id, username, comment)
       SELECT $1, $4, $5
       WHERE EXISTS (
         SELECT 1 FROM chat_v2_seats s
         JOIN chat_v2_rooms r ON r.id = s.room_id AND r.closed_at IS NULL
         WHERE s.seat_id = $2 AND s.room_id = $1 AND s.socket_id = $3 AND s.expires_at > NOW()
       )
       RETURNING id, room_id, username, comment, created_at`,
      [roomId, seatId, socketId, username, comment]
    );
    return result.rows[0] ? toMessage(result.rows[0]) : null;
  },

  async findLatest(roomId: number, limit: number): Promise<ChatV2Message[]> {
    const result = await pool.query<MessageRow>(
      `SELECT id, room_id, username, comment, created_at FROM (
         SELECT id, room_id, username, comment, created_at FROM chat_v2_messages
         WHERE room_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2
       ) latest ORDER BY created_at ASC, id ASC`,
      [roomId, limit]
    );
    return result.rows.map(toMessage);
  },

  async findSince(afterId: number, limit: number): Promise<ChatV2Message[]> {
    const result = await pool.query<MessageRow>(
      `SELECT id, room_id, username, comment, created_at FROM chat_v2_messages
       WHERE id > $1 ORDER BY id ASC LIMIT $2`,
      [afterId, limit]
    );
    return result.rows.map(toMessage);
  },

  async findMaxId(): Promise<number> {
    const r = await pool.query<{ max_id: number | null }>('SELECT MAX(id) AS max_id FROM chat_v2_messages');
    return Number(r.rows[0]?.max_id ?? 0);
  },

  /** 正常終了時：このインスタンスの席を再入室の猶予状態にする */
  async detachInstanceSeats(instanceId: string): Promise<void> {
    await pool.query(
      `UPDATE chat_v2_seats
       SET socket_id = NULL, expires_at = NOW() + make_interval(secs => $2)
       WHERE instance_id = $1 AND socket_id IS NOT NULL`,
      [instanceId, SEAT_REJOIN_SECONDS]
    );
  },
};
