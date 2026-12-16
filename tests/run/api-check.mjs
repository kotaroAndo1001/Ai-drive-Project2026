// ランニング記録 API の確認（02_requirements.md の受入条件のうち API で確かめられるもの）
// 使い方:
//   RUN_URL=http://localhost:3000 RUN_EDIT_PASSCODE=<サーバーと同じ合言葉> node tests/run/api-check.mjs
//   任意: RUN_URL_NOPASS=<合言葉未設定で起動したサーバー>  RUN_URL_BADDB=<DB接続できない設定のサーバー>
// 合言葉の値は表示しない。作成した記録は最後に削除する（自分が作った ID だけ）。
const BASE = process.env.RUN_URL || 'http://localhost:3000';
const PASS = process.env.RUN_EDIT_PASSCODE || '';
const NOPASS = process.env.RUN_URL_NOPASS;
const BADDB = process.env.RUN_URL_BADDB;
if (!PASS) {
  console.error('RUN_EDIT_PASSCODE を指定してください');
  process.exit(2);
}

const results = [];
const created = new Set();

function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}
async function tc(id, name, fn) {
  try {
    const detail = await fn();
    results.push({ id, name, ok: true, detail: detail ?? '' });
  } catch (e) {
    results.push({ id, name, ok: false, detail: String(e.message || e) });
  }
}
async function call(method, path, { body, pass = PASS, raw, contentType = 'application/json', base = BASE } = {}) {
  const headers = {};
  if (pass !== null) headers['X-Run-Passcode'] = encodeURIComponent(pass);
  if (body !== undefined || raw !== undefined) headers['Content-Type'] = contentType;
  const res = await fetch(base + path, {
    method,
    headers,
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  let json = null;
  const text = await res.text();
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}
async function create(body) {
  const r = await call('POST', '/api/run/records', { body });
  if (r.status === 201) created.add(r.json.data.id);
  return r;
}
async function list() {
  const r = await call('GET', '/api/run/records', { pass: null });
  expect(r.status === 200, `list ${r.status}`);
  return r.json.data;
}
function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function tomorrow() {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
const valid = { runDate: '2026-12-08', distanceKm: '5.00', durationSec: 1710, memo: '朝ラン' };

// ---------- 画面 ----------
await tc('AC-02', 'GET /run と /run/ が 200（リダイレクトしない）・TOP にリンク', async () => {
  const a = await fetch(BASE + '/run', { redirect: 'manual' });
  const b = await fetch(BASE + '/run/', { redirect: 'manual' });
  expect(a.status === 200 && b.status === 200, `/run ${a.status} /run/ ${b.status}`);
  const top = await (await fetch(BASE + '/')).text();
  expect(top.includes('href="/run"'), 'TOP にリンクがない');
  const js = await fetch(BASE + '/run/run.js');
  const css = await fetch(BASE + '/run/run.css');
  expect(js.status === 200 && css.status === 200, `js ${js.status} css ${css.status}`);
  return '/run 200, /run/ 200, run.js・run.css 200';
});

// ---------- 正常系 ----------
let first;
await tc('AC-01', '登録→一覧の先頭・ペース 5:42/km（342秒）', async () => {
  const r = await create(valid);
  expect(r.status === 201, `status ${r.status} ${r.text}`);
  first = r.json.data;
  expect(first.paceSecPerKm === 342, `pace ${first.paceSecPerKm}`);
  const l = await list();
  expect(l[0].id === first.id, '先頭ではない');
  expect(l[0].memo === '朝ラン' && l[0].distanceKm === 5 && l[0].durationSec === 1710, JSON.stringify(l[0]));
  return `id=${first.id} pace=342`;
});

await tc('AC-05', '境界値はすべて保存できる', async () => {
  const cases = [
    { ...valid, distanceKm: 0.01 },
    { ...valid, distanceKm: 100 },
    { ...valid, durationSec: 1 },
    { ...valid, durationSec: 86399 },
    { ...valid, memo: 'あ'.repeat(200) },
    { ...valid, memo: '🏃'.repeat(200) },
    { ...valid, runDate: '2000-01-01' },
    { ...valid, runDate: today() },
    { ...valid, memo: undefined },
  ];
  for (const c of cases) {
    const r = await create(c);
    expect(r.status === 201, `${JSON.stringify(c).slice(0, 60)} → ${r.status} ${r.text}`);
  }
  return `${cases.length}件 201`;
});

await tc('AC-06', '並び順: 日付の新しい順、同じ日付は後に登録したものが上', async () => {
  const ids = [];
  for (const d of ['2001-01-03', '2001-01-01', '2001-01-02', '2001-01-02']) {
    const r = await create({ ...valid, runDate: d, memo: `order-${d}` });
    expect(r.status === 201, `create ${r.status}`);
    ids.push(r.json.data.id);
  }
  const l = (await list()).filter((x) => ids.includes(x.id)).map((x) => x.id);
  const expected = [ids[0], ids[3], ids[2], ids[1]];
  expect(JSON.stringify(l) === JSON.stringify(expected), `got ${l} expected ${expected}`);
  return '順序一致';
});

await tc('AC-07', 'ペースの計算例（4.2）', async () => {
  const cases = [
    [5, 1500, 300],
    [10, 3550, 355],
    [3, 1200, 400],
    [0.5, 2400, 4800],
  ];
  for (const [d, t, p] of cases) {
    const r = await create({ ...valid, distanceKm: d, durationSec: t });
    expect(r.status === 201 && r.json.data.paceSecPerKm === p, `${d}km ${t}s → ${r.json?.data?.paceSecPerKm}`);
  }
  return '300 / 355 / 400 / 4800 秒';
});

// ---------- 異常系（サーバー側検証） ----------
await tc('AC-03/04', '不正な値は 422 で保存されず、項目名が返る', async () => {
  const before = (await list()).length;
  const bad = [
    [{ ...valid, runDate: '' }, 'runDate'],
    [{ ...valid, runDate: '2026-02-30' }, 'runDate'],
    [{ ...valid, runDate: tomorrow() }, 'runDate'],
    [{ ...valid, runDate: '1999-12-31' }, 'runDate'],
    [{ ...valid, runDate: '2026/12/08' }, 'runDate'],
    [{ ...valid, distanceKm: '' }, 'distanceKm'],
    [{ ...valid, distanceKm: 0 }, 'distanceKm'],
    [{ ...valid, distanceKm: -1 }, 'distanceKm'],
    [{ ...valid, distanceKm: 100.01 }, 'distanceKm'],
    [{ ...valid, distanceKm: 1.234 }, 'distanceKm'],
    [{ ...valid, distanceKm: 'abc' }, 'distanceKm'],
    [{ ...valid, durationSec: 0 }, 'durationSec'],
    [{ ...valid, durationSec: 86400 }, 'durationSec'],
    [{ ...valid, durationSec: 1.5 }, 'durationSec'],
    [{ ...valid, durationSec: '1710' }, 'durationSec'],
    [{ ...valid, memo: 'あ'.repeat(201) }, 'memo'],
    [{ ...valid, memo: 123 }, 'memo'],
  ];
  for (const [body, field] of bad) {
    const r = await create(body);
    expect(r.status === 422, `${JSON.stringify(body).slice(0, 70)} → ${r.status}`);
    expect(r.json.details.some((d) => d.field === field), `field ${field} not in ${r.text}`);
  }
  const multi = await create({ runDate: '', distanceKm: '', durationSec: 0, memo: 'a'.repeat(201) });
  expect(multi.status === 422 && multi.json.details.length === 4, `複数項目: ${multi.text}`);
  const after = (await list()).length;
  expect(before === after, `件数が変わった ${before}→${after}`);
  return `${bad.length}パターン＋4項目同時 → 422、件数不変`;
});

await tc('5章', '本文が配列・JSON 破損・ID 不正 → 400', async () => {
  const a = await call('POST', '/api/run/records', { raw: '[1,2]' });
  const b = await call('POST', '/api/run/records', { raw: '{bad' });
  const c = await call('PUT', '/api/run/records/abc', { body: valid });
  const d = await call('DELETE', '/api/run/records/0');
  const e = await call('DELETE', '/api/run/records/1e3');
  expect([a, b, c, d, e].every((x) => x.status === 400), [a, b, c, d, e].map((x) => x.status).join(','));
  for (const x of [a, b, c, d, e]) expect(!/at |stack|SELECT|postgres/i.test(x.text), `内部情報: ${x.text}`);
  return '400 ×5、内部情報なし';
});

// ---------- 編集・削除 ----------
await tc('AC-09', '編集 → 10.00km / 0:59:10、ペース 5:55/km', async () => {
  const r = await call('PUT', `/api/run/records/${first.id}`, {
    body: { ...valid, distanceKm: '10.00', durationSec: 3550, memo: '編集後' },
  });
  expect(r.status === 200 && r.json.data.paceSecPerKm === 355, `${r.status} ${r.text}`);
  const row = (await list()).find((x) => x.id === first.id);
  expect(row.distanceKm === 10 && row.memo === '編集後', JSON.stringify(row));
  return 'pace=355';
});

await tc('AC-10', '編集で距離0 → 422、元の値のまま', async () => {
  const r = await call('PUT', `/api/run/records/${first.id}`, { body: { ...valid, distanceKm: 0 } });
  expect(r.status === 422, `status ${r.status}`);
  const row = (await list()).find((x) => x.id === first.id);
  expect(row.distanceKm === 10, `distance ${row.distanceKm}`);
  return '422、10.00km のまま';
});

await tc('AC-12/13', '削除 → 一覧から消える。削除済みの編集・削除は 404', async () => {
  const r = await create({ ...valid, memo: 'delete-me' });
  const id = r.json.data.id;
  const d1 = await call('DELETE', `/api/run/records/${id}`);
  expect(d1.status === 200, `delete ${d1.status}`);
  created.delete(id);
  expect(!(await list()).some((x) => x.id === id), 'まだ一覧にある');
  const d2 = await call('DELETE', `/api/run/records/${id}`);
  const u2 = await call('PUT', `/api/run/records/${id}`, { body: valid });
  expect(d2.status === 404 && u2.status === 404, `delete ${d2.status} put ${u2.status}`);
  expect(d2.json.message === '記録が見つかりません', d2.text);
  return 'delete 200 → 再 delete 404・put 404';
});

// ---------- セキュリティ ----------
await tc('AC-14', "SQL 断片 ' OR 1=1 -- はそのまま保存・取得", async () => {
  const before = (await list()).length;
  const memo = "' OR 1=1 --; DROP TABLE run_records; --";
  const r = await create({ ...valid, memo });
  expect(r.status === 201, `status ${r.status}`);
  const l = await list();
  expect(l.find((x) => x.id === r.json.data.id).memo === memo, 'memo 不一致');
  expect(l.length === before + 1, '件数が想定外');
  return 'そのまま保存、件数 +1';
});

await tc('AC-15', 'HTML タグはそのままの文字列で返る（表示は textContent）', async () => {
  const memo = '<script>alert(1)</script><img src=x onerror=alert(1)>';
  const r = await create({ ...valid, memo });
  expect(r.status === 201 && r.json.data.memo === memo, r.text);
  const page = await (await fetch(BASE + '/run')).text();
  expect(!page.includes('onerror=alert'), '画面 HTML に利用者データが埋め込まれている');
  return 'API はそのまま、画面 HTML には埋め込まれない';
});

await tc('AC-16', '合言葉なし・違う → 401、変更されない。閲覧は合言葉なしで可', async () => {
  const before = await list();
  const a = await call('POST', '/api/run/records', { body: valid, pass: null });
  const b = await call('POST', '/api/run/records', { body: valid, pass: PASS + 'x' });
  const c = await call('PUT', `/api/run/records/${first.id}`, { body: { ...valid, memo: 'hack' }, pass: 'wrong' });
  const d = await call('DELETE', `/api/run/records/${first.id}`, { pass: '' });
  expect([a, b, c, d].every((x) => x.status === 401), [a, b, c, d].map((x) => x.status).join(','));
  const bad422 = await call('POST', '/api/run/records', { body: { runDate: '' }, pass: 'wrong' });
  expect(bad422.status === 401, `合言葉より先に検証している: ${bad422.status}`);
  const after = await list();
  expect(JSON.stringify(before) === JSON.stringify(after), '一覧が変わった');
  return '401 ×5、一覧不変';
});

await tc('AC-16', 'GET では変更できない・Content-Type 違い 415・本文 4KiB 超 400', async () => {
  const g = await call('GET', `/api/run/records/${first.id}`, { pass: null });
  expect(g.status === 404, `GET /records/:id ${g.status}`);
  const f = await call('POST', '/api/run/records', {
    raw: 'runDate=2026-12-08&distanceKm=5&durationSec=1710',
    contentType: 'application/x-www-form-urlencoded',
  });
  expect(f.status === 415, `form ${f.status}`);
  const big = await call('POST', '/api/run/records', { body: { ...valid, memo: 'a'.repeat(5000) } });
  expect(big.status === 400, `big ${big.status}`);
  return 'GET 404 / form 415 / 5KB 400';
});

await tc('AC-17', '応答に接続文字列・合言葉が含まれない', async () => {
  const r = await call('POST', '/api/run/records', { body: valid, pass: 'wrong' });
  expect(!r.text.includes(PASS) && !/postgres(ql)?:\/\//.test(r.text), r.text);
  return 'なし';
});

if (NOPASS) {
  await tc('AC-16', '合言葉未設定のサーバー: 書き込み 503 WRITE_DISABLED、閲覧は可', async () => {
    const r = await call('POST', '/api/run/records', { body: valid, base: NOPASS });
    expect(r.status === 503 && r.json.code === 'WRITE_DISABLED', `${r.status} ${r.text}`);
    const r2 = await call('POST', '/api/run/records', { body: valid, base: NOPASS, pass: '' });
    expect(r2.status === 503, `empty pass ${r2.status}`);
    const l = await call('GET', '/api/run/records', { base: NOPASS, pass: null });
    expect(l.status === 200, `list ${l.status}`);
    return '503 / list 200';
  });
}

if (BADDB) {
  await tc('AC-18', 'DB 接続不可: 503、サーバーは停止しない', async () => {
    const l = await call('GET', '/api/run/records', { base: BADDB, pass: null });
    const c = await call('POST', '/api/run/records', { body: valid, base: BADDB });
    expect(l.status === 503 && c.status === 503, `list ${l.status} create ${c.status} ${c.text}`);
    expect(!/postgres(ql)?:\/\/|ECONN|at /.test(c.text), `内部情報: ${c.text}`);
    const again = await fetch(BADDB + '/run');
    expect(again.status === 200, `再アクセス ${again.status}`);
    return '503 ×2、その後も /run 200';
  });
}

// ---------- 後片付け ----------
for (const id of created) {
  await call('DELETE', `/api/run/records/${id}`);
}
const leftover = (await list()).filter((x) => created.has(x.id));

let fail = 0;
for (const r of results) {
  if (!r.ok) fail++;
  console.log(`${r.ok ? 'OK ' : 'NG '} [${r.id}] ${r.name} … ${r.detail}`);
}
console.log(`\n${results.length - fail}/${results.length} OK（作成 ${created.size} 件を削除、残り ${leftover.length} 件）`);
process.exit(fail ? 1 : 0);
