// チャット V2 の自動確認（docs/chat/v2/04_test_results.md の「自動」ケース）
// 使い方: 同じ .env で PORT=3000 と PORT=3001 を起動し（任意で DB 不通の PORT=3002）、
//   node tests/chat_v2/socket-check.mjs
// 注意: 検証用 DB 専用。開始時に「講師の運用」と同じ手順で開いている V2 ルームをすべて終了する。
//       パスワードはこのスクリプト内で乱数生成し、記録には出力しない。
import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import pg from 'pg';
import { io } from 'socket.io-client';

const A = process.env.CHAT_URL_A || 'http://localhost:3000';
const B = process.env.CHAT_URL_B || 'http://localhost:3001';
const BAD = process.env.CHAT_URL_BADDB;
const LOGS = (process.env.CHAT_SERVER_LOGS || '').split(',').filter(Boolean);

const db = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
const results = [];
const opened = new Set();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tag = `v2t${Date.now().toString(36)}`;
const PW = `pw-${crypto.randomBytes(6).toString('hex')}`; // 記録には出さない
const usedPasswords = [PW];

function record(id, title, pass, detail) {
  results.push({ id, title, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id} ${title} :: ${detail}`);
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const s = io(url, { reconnection: false, forceNew: true, transports: ['websocket'] });
    s.received = [];
    s.revoked = [];
    s.on('v2:message', (m) => s.received.push(m));
    s.on('v2:revoked', (r) => s.revoked.push(r));
    s.once('connect', () => resolve(s));
    s.once('connect_error', reject);
    opened.add(s);
  });
}
const ack = (s, ev, ...args) => s.timeout(10000).emitWithAck(ev, ...args);
const join = (s, roomId, password = PW, seat) => ack(s, 'v2:join', { roomId, password, seat });
const send = (s, username, comment) => ack(s, 'v2:send', { username, comment });
async function joined(url, roomId) {
  const s = await connect(url);
  const r = await join(s, roomId);
  if (!r.ok) throw new Error(`join failed ${JSON.stringify(r)}`);
  s.seat = r.seat;
  return s;
}
function close(...ss) { ss.forEach((s) => { s.disconnect(); opened.delete(s); }); }
// ケースの区切り：接続を閉じ、切断の猶予（60秒）で残る席を片付ける（講師運用の席片付けと同じ）
async function closeAll() {
  [...opened].forEach((s) => s.disconnect());
  opened.clear();
  await sleep(600);
  await db.query('DELETE FROM chat_v2_seats');
}

async function api(url, method = 'GET', body) {
  const res = await fetch(`${url}/api/chat/v2/rooms`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null), text: '' };
}
const create = (url, name, password = PW) => api(url, 'POST', { name, password });

async function adminCloseAll() {
  await db.query('UPDATE chat_v2_rooms SET closed_at = NOW() WHERE closed_at IS NULL');
  await db.query('DELETE FROM chat_v2_seats WHERE room_id IN (SELECT id FROM chat_v2_rooms WHERE closed_at IS NOT NULL)');
  await db.query('DELETE FROM chat_v2_login_failures');
}
async function openRoomCount() {
  return (await db.query('SELECT COUNT(*)::int n FROM chat_v2_rooms WHERE closed_at IS NULL')).rows[0].n;
}
async function seats(roomId) {
  return (await db.query('SELECT COUNT(*)::int n FROM chat_v2_seats WHERE room_id=$1 AND expires_at > NOW()', [roomId])).rows[0].n;
}
async function msgCount(roomId) {
  return (await db.query('SELECT COUNT(*)::int n FROM chat_v2_messages WHERE room_id=$1', [roomId])).rows[0].n;
}
async function waitFor(fn, ms = 6000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await sleep(100); }
  return fn();
}

async function main() {
  await adminCloseAll();

  // ---- 001 作成・一覧 ----
  const roomA = (await create(A, `${tag}-A`)).json.data;
  const roomB = (await create(B, `${tag}-B`)).json.data;
  {
    const fromOther = await api(B); // 別のサーバー（別ブラウザ相当）から一覧
    const names = fromOther.json.data.rooms.map((r) => r.name);
    const raw = JSON.stringify(fromOther.json);
    record('TST-CHAT-V2-001', '作成した部屋が別の接続元の一覧に出る・パスワードを返さない',
      names.includes(`${tag}-A`) && names.includes(`${tag}-B`) && !raw.includes(PW) && !raw.includes('scrypt') && !raw.toLowerCase().includes('password'),
      `一覧=${JSON.stringify(names)} パスワード/ハッシュ/password キーの出現=${raw.includes(PW) || raw.includes('scrypt') || raw.toLowerCase().includes('password')}`);
  }

  // ---- 002 入力検証 ----
  {
    const cases = [
      ['名前が空欄', { name: '', password: PW }, 422],
      ['名前が空白のみ（全角含む）', { name: ' 　 ', password: PW }, 422],
      ['名前31文字', { name: 'あ'.repeat(31), password: PW }, 422],
      ['パスワード空欄', { name: `${tag}-x1`, password: '' }, 422],
      ['パスワード空白のみ', { name: `${tag}-x2`, password: '      ' }, 422],
      ['パスワード3文字', { name: `${tag}-x3`, password: 'abc' }, 422],
      ['パスワード65文字', { name: `${tag}-x4`, password: 'a'.repeat(65) }, 422],
      ['名前が数値', { name: 123, password: PW }, 422],
      ['同名（大文字小文字・前後空白違い）', { name: `  ${tag}-a `.toUpperCase(), password: PW }, 409],
    ];
    const before = await openRoomCount();
    const lines = [];
    let ok = true;
    for (const [n, body, expected] of cases) {
      const r = await api(A, 'POST', body);
      if (r.status !== expected) ok = false;
      lines.push(`${n}=${r.status}`);
    }
    const name30 = await create(A, `${tag}`.padEnd(30, 'x'));
    ok = ok && name30.status === 201 && (await openRoomCount()) === before + 1;
    lines.push(`名前30文字=${name30.status}`);
    record('TST-CHAT-V2-002', '作成の入力検証（空・空白・上限・型・同名）', ok, lines.join(', '));
  }

  // ---- 003/004 5部屋の上限（同時作成） ----
  {
    const detail = [];
    let okRounds = 0;
    for (let round = 0; round < 3; round += 1) {
      // 4部屋にそろえる
      let n = await openRoomCount();
      while (n < 4) { await create(A, `${tag}-fill${round}-${n}`); n += 1; }
      while (n > 4) {
        await db.query(`UPDATE chat_v2_rooms SET closed_at = NOW() WHERE id = (SELECT MAX(id) FROM chat_v2_rooms WHERE closed_at IS NULL AND id NOT IN ($1,$2))`, [roomA.id, roomB.id]);
        n -= 1;
      }
      const [r1, r2] = await Promise.all([create(A, `${tag}-c${round}-1`), create(B, `${tag}-c${round}-2`)]);
      const after = await openRoomCount();
      const okCount = [r1, r2].filter((r) => r.status === 201).length;
      const limited = [r1, r2].find((r) => r.status === 409);
      detail.push(`成功${okCount}件/部屋${after}`);
      if (okCount === 1 && after === 5 && limited?.json?.code === 'ROOM_LIMIT') okRounds += 1;
    }
    record('TST-CHAT-V2-003', '4部屋から別インスタンスで2件同時作成→成功1件・5部屋', okRounds === 3, `3回: ${detail.join(', ')}`);
    const extra = await create(A, `${tag}-extra`);
    record('TST-CHAT-V2-004', '5部屋で作成不可の案内', extra.status === 409 && extra.json.code === 'ROOM_LIMIT' && (await openRoomCount()) === 5,
      `status=${extra.status} code=${extra.json.code} message="${extra.json.message}" 部屋数=${await openRoomCount()}`);
  }

  // ---- 005/006 パスワード ----
  {
    const ins = await joined(A, roomA.id);
    const x = await connect(A);
    const empty = await join(x, roomA.id, '');
    const wrong = await join(x, roomA.id, 'wrong-password');
    const sendRes = await send(x, 'X', `${tag} 未入室から`);
    await send(ins, 'A', `${tag} 入室者の投稿`);
    await sleep(2500);
    record('TST-CHAT-V2-005', '未入力・不一致は入室不可、履歴・新着・投稿なし',
      empty.code === 'PASSWORD_REQUIRED' && wrong.code === 'WRONG_PASSWORD' && !('messages' in wrong) && sendRes.code === 'NOT_JOINED' && x.received.length === 0,
      `未入力=${empty.code} 不一致=${wrong.code} 履歴返却=${'messages' in wrong} 投稿=${sendRes.code} 受信=${x.received.length}`);
    const good = await join(x, roomA.id);
    record('TST-CHAT-V2-006', '正しいパスワードで入室し履歴を表示', good.ok && Array.isArray(good.messages) && good.messages.length >= 1 && good.room.id === roomA.id,
      `入室=${good.ok} 履歴件数=${good.messages?.length} 部屋=${good.room?.id === roomA.id ? 'A' : '?'}`);
    close(ins, x);
  }
  await closeAll();

  // ---- 007 パスワードが残らない ----
  {
    const row = (await db.query('SELECT password_hash FROM chat_v2_rooms WHERE id=$1', [roomA.id])).rows[0];
    const anyPlain = (await db.query(
      `SELECT COUNT(*)::int n FROM chat_v2_rooms WHERE password_hash = ANY($1::text[])`, [usedPasswords]
    )).rows[0].n;
    let logHit = 'ログ未指定';
    if (LOGS.length) {
      const text = LOGS.map((f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '')).join('\n');
      logHit = String(usedPasswords.some((p) => text.includes(p)));
    }
    record('TST-CHAT-V2-007', 'DB はソルト付きハッシュのみ・ログに平文なし',
      row.password_hash.startsWith('scrypt$') && row.password_hash.split('$').length === 3 && anyPlain === 0 && logHit === 'false',
      `形式=${row.password_hash.split('$')[0]}$<salt>$<hash> 平文一致=${anyPlain} サーバーログ中の平文=${logHit}`);
  }

  // ---- 008 試行制限 ----
  {
    const s = await connect(A);
    const codes = [];
    for (let i = 0; i < 5; i += 1) codes.push((await join(s, roomB.id, `bad-${i}`)).code);
    const sixth = await join(s, roomB.id); // 正しいパスワード
    await db.query('UPDATE chat_v2_login_failures SET locked_until = NOW() - INTERVAL \'1 second\' WHERE room_id=$1', [roomB.id]);
    const after = await join(s, roomB.id);
    record('TST-CHAT-V2-008', '連続5回失敗でロック、正しくても拒否、期限後は入室可',
      codes.slice(0, 4).every((c) => c === 'WRONG_PASSWORD') && codes[4] === 'LOCKED' && sixth.code === 'LOCKED' && after.ok,
      `1〜5回目=${codes.join(',')} 6回目(正)=${sixth.code} ロック期限後=${after.ok ? 'OK' : after.code}`);
    close(s);
  }
  await closeAll();

  // ---- 009 各5席（別インスタンスから同時入室） ----
  {
    const detail = [];
    let okRounds = 0;
    for (let round = 0; round < 5; round += 1) {
      const base = [await joined(A, roomA.id), await joined(A, roomA.id), await joined(B, roomA.id), await joined(B, roomA.id)];
      const x = await connect(A);
      const y = await connect(B);
      const [rx, ry] = await Promise.all([join(x, roomA.id), join(y, roomA.id)]);
      const n = await seats(roomA.id);
      const okCount = [rx, ry].filter((r) => r.ok).length;
      const fail = [rx, ry].find((r) => !r.ok);
      detail.push(`成功${okCount}/席${n}`);
      if (okCount === 1 && n === 5 && fail?.code === 'ROOM_FULL') okRounds += 1;
      close(...base, x, y);
      await closeAll();
      await db.query('DELETE FROM chat_v2_seats WHERE room_id=$1', [roomA.id]); // 切断の猶予席を片付ける（講師運用と同じ）
    }
    record('TST-CHAT-V2-009', '4席から別インスタンスで2タブ同時入室→成功1・5席', okRounds === 5, `5回: ${detail.join(', ')}`);
  }

  // ---- 010/011 満席・別の部屋・退出後 ----
  {
    const five = [];
    for (let i = 0; i < 5; i += 1) five.push(await joined(i % 2 ? B : A, roomA.id));
    const sixth = await connect(A);
    const full = await join(sixth, roomA.id);
    const other = await connect(A);
    const otherJoin = await join(other, roomB.id);
    record('TST-CHAT-V2-010', '満席は ROOM_FULL（不一致と別）・別の部屋は入室可',
      full.code === 'ROOM_FULL' && !('messages' in full) && otherJoin.ok,
      `満席=${full.code} message="${full.message}" 別室=${otherJoin.ok}`);
    await ack(five[0], 'v2:leave');
    const retry = await join(sixth, roomA.id);
    record('TST-CHAT-V2-011', '退出で席が空き、再試行で入室', retry.ok && (await seats(roomA.id)) === 5, `再試行=${retry.ok} 席=${await seats(roomA.id)}`);
  }
  await closeAll();
  await db.query('DELETE FROM chat_v2_seats WHERE room_id IN ($1,$2)', [roomA.id, roomB.id]);

  // ---- 012 同じ部屋だけに配信 ----
  {
    const a1 = await joined(A, roomA.id);
    const a2 = await joined(B, roomA.id);
    const b1 = await joined(A, roomB.id);
    const before = await msgCount(roomA.id);
    const r = await send(a1, 'A1', `${tag} A室だけ`);
    await waitFor(() => a2.received.length >= 1, 6000);
    await sleep(2500);
    const ids = (s) => s.received.map((m) => m.id);
    record('TST-CHAT-V2-012', 'A室の2タブ（別インスタンス含む）に各1件、B室には届かない、DB1行',
      r.ok && ids(a1).join() === String(r.message.id) && ids(a2).join() === String(r.message.id) && b1.received.length === 0 && (await msgCount(roomA.id)) - before === 1,
      `A1=${JSON.stringify(ids(a1))} A2(別台)=${JSON.stringify(ids(a2))} B=${JSON.stringify(ids(b1))} DB増分=${(await msgCount(roomA.id)) - before}`);
    close(a1, a2, b1);
  }
  await closeAll();

  // ---- 013 最新20件を古い順（部屋ごと） ----
  {
    const w = await joined(A, roomA.id);
    const wb = await joined(A, roomB.id);
    for (let i = await msgCount(roomA.id); i < 23; i += 1) await send(w, 'seed', `${tag} A履歴 ${i}`);
    await send(wb, 'seedB', `${tag} B室の新しい投稿`);
    close(w, wb);
    await closeAll();
    const expected = (await db.query(
      'SELECT id FROM chat_v2_messages WHERE room_id=$1 ORDER BY created_at DESC, id DESC LIMIT 20', [roomA.id]
    )).rows.map((r) => r.id).reverse();
    const v = await connect(A);
    const res = await join(v, roomA.id);
    const got = res.messages.map((m) => m.id);
    record('TST-CHAT-V2-013', '21件以上から A室の最新20件を古い順、B室を含まない',
      got.length === 20 && JSON.stringify(got) === JSON.stringify(expected) && res.messages.every((m) => m.roomId === roomA.id),
      `A室総数=${await msgCount(roomA.id)} 受信=${got.length} 先頭id=${got[0]} 末尾id=${got.at(-1)} 期待と一致=${JSON.stringify(got) === JSON.stringify(expected)}`);
    close(v);
  }
  await closeAll();
  await db.query('DELETE FROM chat_v2_seats WHERE room_id IN ($1,$2)', [roomA.id, roomB.id]);

  // ---- 014 履歴取得中の新着 ----
  {
    const a = await joined(A, roomA.id);
    let okCount = 0;
    for (let i = 0; i < 5; i += 1) {
      const x = await connect(B);
      const [jr, sr] = await Promise.all([join(x, roomA.id), send(a, 'A', `${tag} 同時 ${i}`)]);
      await sleep(2500);
      const merged = new Map();
      jr.messages.concat(x.received).forEach((m) => merged.set(m.id, m));
      if (jr.ok && sr.ok && [...merged.values()].filter((m) => m.id === sr.message.id).length === 1) okCount += 1;
      await ack(x, 'v2:leave');
      close(x);
    }
    record('TST-CHAT-V2-014', '入室と同時の新着を ID で統合して1件', okCount === 5, `5回中${okCount}回`);
    close(a);
  }
  await closeAll();
  await db.query('DELETE FROM chat_v2_seats WHERE room_id IN ($1,$2)', [roomA.id, roomB.id]);

  // ---- 015 移動 ----
  {
    const mover = await joined(A, roomA.id);
    const stayA = await joined(B, roomA.id);
    const seatsBefore = await seats(roomA.id);
    await ack(mover, 'v2:leave');
    const moved = await join(mover, roomB.id);
    const seatsAfter = await seats(roomA.id);
    mover.received = [];
    await send(stayA, 'A残留', `${tag} 移動後のA室投稿`);
    const sendB = await send(mover, '移動者', `${tag} B室へ`);
    await sleep(2500);
    record('TST-CHAT-V2-015', '移動で旧室の席を解放し、移動後は B室だけ受信',
      moved.ok && moved.messages.every((m) => m.roomId === roomB.id) && seatsAfter === seatsBefore - 1 && mover.received.every((m) => m.roomId === roomB.id) && sendB.ok,
      `A席 ${seatsBefore}→${seatsAfter} 移動後受信の部屋=${JSON.stringify([...new Set(mover.received.map((m) => m.roomId === roomB.id ? 'B' : 'A'))])}`);
    close(mover, stayA);
  }
  await closeAll();
  await db.query('DELETE FROM chat_v2_seats WHERE room_id IN ($1,$2)', [roomA.id, roomB.id]);

  // ---- 016 保存できない投稿は配信しない（資格喪失 / DB 不通） ----
  {
    const tmp = (await create(A, `${tag}-tmp`)).json?.data; // 5部屋なら作れないので既存の部屋を使う
    const rid = tmp ? tmp.id : roomB.id;
    const p = await joined(A, rid);
    const q = await joined(B, rid);
    const before = await msgCount(rid);
    await db.query('UPDATE chat_v2_rooms SET closed_at = NOW() WHERE id=$1', [rid]); // 講師が終了
    const r = await send(p, 'P', `${tag} 終了後の投稿`);
    await sleep(2500);
    record('TST-CHAT-V2-016', '保存されない投稿は配信されない（部屋終了で資格喪失）',
      r.code === 'NOT_JOINED' && q.received.length === 0 && (await msgCount(rid)) === before,
      `投稿=${r.code} 他の参加者の受信=${q.received.length} DB増分=${(await msgCount(rid)) - before}`);
    close(p, q);
    if (rid === roomB.id) {
      // roomB を使った場合は作り直す
      const nb = await create(A, `${tag}-B2`);
      roomB.id = nb.json.data.id;
    }
  }
  await closeAll();

  // ---- 017 切断→再入室（席を二重に数えない） ----
  {
    const a = await joined(A, roomA.id);
    let b = await joined(B, roomA.id);
    let cred = b.seat;
    const base = await seats(roomA.id);
    let ok = true;
    const detail = [];
    for (let i = 0; i < 3; i += 1) {
      close(b);
      await sleep(700);
      const during = await seats(roomA.id);
      const posted = await send(a, 'A', `${tag} 切断中 ${i}`);
      b = await connect(i % 2 ? A : B);
      const r = await ack(b, 'v2:rejoin', cred);
      const n = await seats(roomA.id);
      const hits = r.ok ? r.messages.filter((m) => m.id === posted.message.id).length : 0;
      detail.push(`切断中の席=${during} 再入室=${r.ok} 席=${n} 切断中投稿=${hits}件`);
      if (!(r.ok && during === base && n === base && hits === 1)) ok = false;
      cred = r.seat;
    }
    const sendAfter = await send(b, 'B', `${tag} 再入室後`);
    record('TST-CHAT-V2-017', '切断中も席を保持し、再入室で席が増えず履歴を復元', ok && sendAfter.ok, detail.join(' / '));
    close(a, b);
  }
  await closeAll();
  await db.query('DELETE FROM chat_v2_seats WHERE room_id IN ($1,$2)', [roomA.id, roomB.id]);

  // ---- 018/019 期限切れ・満席での再入室 ----
  {
    let b = await joined(A, roomA.id);
    const cred = b.seat;
    close(b);
    await sleep(600);
    await db.query('UPDATE chat_v2_seats SET expires_at = NOW() - INTERVAL \'1 second\' WHERE seat_id=$1', [cred.seatId]);
    b = await connect(A);
    const r = await ack(b, 'v2:rejoin', cred);
    const s = await send(b, 'B', `${tag} 期限切れ後`);
    record('TST-CHAT-V2-018', '期限切れの再入室はパスワード要求・投稿不可',
      r.code === 'SEAT_EXPIRED' && !('messages' in r) && s.code === 'NOT_JOINED', `再入室=${r.code} 投稿=${s.code}`);
    const five = [];
    for (let i = 0; i < 5; i += 1) five.push(await joined(i % 2 ? A : B, roomA.id));
    const again = await join(b, roomA.id, PW, cred);
    record('TST-CHAT-V2-019', '期限切れ後に戻る部屋が満席なら満席案内', again.code === 'ROOM_FULL' && !('messages' in again),
      `パスワード再入力の結果=${again.code}`);
    close(b, ...five);
  }
  await closeAll();
  await db.query('DELETE FROM chat_v2_seats WHERE room_id IN ($1,$2)', [roomA.id, roomB.id]);

  // ---- 022 異常終了の席を期限で回収 ----
  {
    for (let i = 0; i < 5; i += 1) {
      await db.query(
        `INSERT INTO chat_v2_seats (seat_id, room_id, token_hash, socket_id, instance_id, expires_at)
         VALUES ($1, $2, 'x', 'dead', 'crashed', NOW() + INTERVAL '30 seconds')`,
        [`${tag}-stale-${i}`, roomA.id]
      );
    }
    const s = await connect(A);
    const full = await join(s, roomA.id);
    await db.query(`UPDATE chat_v2_seats SET expires_at = NOW() - INTERVAL '1 second' WHERE instance_id='crashed'`);
    const after = await join(s, roomA.id);
    const left = (await db.query(`SELECT COUNT(*)::int n FROM chat_v2_seats WHERE instance_id='crashed'`)).rows[0].n;
    record('TST-CHAT-V2-022', '異常終了で残った席は期限前は満席、期限後に回収', full.code === 'ROOM_FULL' && after.ok && left === 0,
      `期限前=${full.code} 期限後=${after.ok} 残存=${left}`);
    close(s);
  }
  await closeAll();
  await db.query('DELETE FROM chat_v2_seats WHERE room_id IN ($1,$2)', [roomA.id, roomB.id]);

  // ---- 023 同じ席を別接続で再入室（リロード等）→ 古い接続は資格喪失 ----
  {
    const old = await joined(A, roomA.id);
    const neu = await connect(A);
    const r = await ack(neu, 'v2:rejoin', old.seat);
    await sleep(300);
    const oldSend = await send(old, 'old', `${tag} 古い接続`);
    const n = await seats(roomA.id);
    record('TST-CHAT-V2-023', '同じ席の引き継ぎで席は1つのまま、古い接続は投稿不可', r.ok && old.revoked.length === 1 && oldSend.code === 'NOT_JOINED' && n === 1,
      `再入室=${r.ok} 古い接続への通知=${old.revoked[0]?.code} 古い接続の投稿=${oldSend.code} 席=${n}`);
    close(old, neu);
  }
  await closeAll();

  // ---- 024 V1 と既存機能 ----
  {
    const v1 = await connect(A);
    const j = await v1.timeout(8000).emitWithAck('chat:join');
    const status = await (await fetch(`${A}/api/chat/status`)).json();
    const codes = {};
    for (const p of ['/', '/chat', '/chat/v2', '/chat/v2/', '/todo', '/api/v1/todos', '/ai', '/ai/v2', '/api/db-check', '/no-such-page']) {
      codes[p] = (await fetch(`${A}${p}`)).status;
    }
    const rooms = await api(A);
    record('TST-CHAT-V2-024', 'V1 の入室・履歴、既存ページ、V1 は V2 の部屋数に入らない',
      j.ok && Array.isArray(j.messages) && status.data.roomId === 'lobby' && codes['/no-such-page'] === 404 &&
      Object.entries(codes).filter(([p]) => p !== '/no-such-page').every(([, c]) => c === 200) &&
      !rooms.json.data.rooms.some((r) => r.name === 'lobby'),
      `V1入室=${j.ok} V1履歴=${j.messages?.length}件 ${Object.entries(codes).map(([p, c]) => `${p}=${c}`).join(' ')} V2部屋数=${rooms.json.data.rooms.length}`);
    close(v1);
  }

  // ---- 026 DB 不通 ----
  if (BAD) {
    const list = await api(BAD);
    const c = await create(BAD, `${tag}-bad`);
    const s = await connect(BAD);
    const j = await join(s, roomA.id);
    const top = await fetch(`${BAD}/`);
    record('TST-CHAT-V2-026', 'DB 不通で一覧・作成・入室を拒否、プロセス継続',
      list.status === 503 && c.status === 503 && j.code === 'UNAVAILABLE' && top.status === 200,
      `一覧=${list.status} 作成=${c.status} 入室=${j.code} TOP=${top.status}`);
    close(s);
  } else {
    record('TST-CHAT-V2-026', 'DB 不通', false, '未実施（CHAT_URL_BADDB 未指定）');
  }

  await closeAll();
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  await db.end();
  process.exit(failed.length ? 1 : 0);
}

main().catch(async (e) => {
  console.error('テスト実行エラー', e);
  await db.end().catch(() => undefined);
  process.exit(2);
});
