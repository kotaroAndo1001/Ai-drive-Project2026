// 既存機能の回帰確認（ランニング記録の追加前後で同じ結果になることを確認する）
// 使い方: BASE_URL=http://localhost:3000 node tests/run/regression-check.mjs
// TODO は確認用に1件作成し、最後に削除する。他のデータは変更しない。
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const results = [];

async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail });
  } catch (e) {
    results.push({ name, ok: false, detail: String(e.message || e) });
  }
}
function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}
async function get(path) {
  const r = await fetch(BASE + path, { redirect: 'manual' });
  return { status: r.status, text: await r.text(), type: r.headers.get('content-type') || '' };
}

const pages = ['/', '/todo', '/ai', '/ai/v2', '/chat', '/chat/v2/', '/db-sample'];
for (const p of pages) {
  await check(`GET ${p}`, async () => {
    const r = await get(p);
    expect(r.status === 200, `status ${r.status}`);
    return `200 ${r.type.split(';')[0]}`;
  });
}
for (const p of ['/css/style.css', '/js/todo.js', '/js/ai.js', '/chat/chat.js', '/chat_v2/chat.js']) {
  await check(`static ${p}`, async () => {
    const r = await get(p);
    expect(r.status === 200, `status ${r.status}`);
    return '200';
  });
}
await check('GET /api/db-check', async () => {
  const r = await get('/api/db-check');
  expect(r.status === 200 && r.text.includes('connected'), `${r.status} ${r.text}`);
  return 'connected';
});
await check('GET /api/chat/v2/rooms', async () => {
  const r = await get('/api/chat/v2/rooms');
  expect(r.status === 200, `status ${r.status}`);
  return '200';
});
await check('GET /no-such-page (404)', async () => {
  const r = await get('/no-such-page');
  expect(r.status === 404, `status ${r.status}`);
  return '404';
});
await check('TODO 一覧→追加→完了→削除', async () => {
  const list = await fetch(BASE + '/api/v1/todos');
  expect(list.status === 200, `list ${list.status}`);
  const c = await fetch(BASE + '/api/v1/todos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '回帰確認用（自動削除）' }),
  });
  expect(c.status === 201, `create ${c.status}`);
  const id = (await c.json()).data.id;
  const u = await fetch(`${BASE}/api/v1/todos/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ isDone: true }),
  });
  expect(u.status === 200, `patch ${u.status}`);
  const d = await fetch(`${BASE}/api/v1/todos/${id}`, { method: 'DELETE' });
  expect(d.status === 200 || d.status === 204, `delete ${d.status}`);
  return 'list 200 / create 201 / patch 200 / delete ok';
});
await check('TODO 不正入力（空タイトル）', async () => {
  const r = await fetch(BASE + '/api/v1/todos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: '   ' }),
  });
  expect(r.status === 422, `status ${r.status}`);
  return '422';
});
await check('壊れた JSON（共通エラーハンドラー）', async () => {
  const r = await fetch(BASE + '/api/v1/todos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{bad',
  });
  expect(r.status === 400, `status ${r.status}`);
  return '400';
});

let fail = 0;
for (const r of results) {
  if (!r.ok) fail++;
  console.log(`${r.ok ? 'OK ' : 'NG '} ${r.name} … ${r.detail}`);
}
console.log(`\n${results.length - fail}/${results.length} OK`);
process.exit(fail ? 1 : 0);
