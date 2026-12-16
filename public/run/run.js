// ランニング記録の画面操作（DES-RUN-002〜009・015〜018）
// 利用者の値はすべて textContent で表示する（innerHTML は使わない）
(function () {
  'use strict';

  const API = '/api/run/records';
  const FIELDS = ['runDate', 'distanceKm', 'durationSec', 'memo'];

  const el = {
    passcode: document.getElementById('passcode'),
    form: document.getElementById('run-form'),
    formTitle: document.getElementById('form-title'),
    runDate: document.getElementById('runDate'),
    distanceKm: document.getElementById('distanceKm'),
    hours: document.getElementById('hours'),
    minutes: document.getElementById('minutes'),
    seconds: document.getElementById('seconds'),
    memo: document.getElementById('memo'),
    submit: document.getElementById('submit-button'),
    cancel: document.getElementById('cancel-button'),
    message: document.getElementById('message'),
    list: document.getElementById('record-list'),
  };

  let editingId = null; // 編集中の記録 ID（登録モードは null）
  let busy = false;

  // ---------- 表示形式 ----------
  function pad2(n) {
    return String(n).padStart(2, '0');
  }
  function formatDuration(sec) {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${h}:${pad2(m)}:${pad2(s)}`;
  }
  function formatPace(sec) {
    if (sec >= 3600) return `${formatDuration(sec)}/km`;
    return `${Math.floor(sec / 60)}:${pad2(sec % 60)}/km`;
  }
  function todayInTokyo() {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tokyo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }

  // ---------- メッセージ ----------
  function showMessage(text, kind) {
    el.message.textContent = text;
    el.message.className = 'run-message' + (kind ? ` is-${kind}` : '');
  }
  function clearFieldErrors() {
    for (const f of FIELDS) document.getElementById(`err-${f}`).textContent = '';
  }
  function showFieldErrors(details) {
    for (const d of details || []) {
      const target = document.getElementById(`err-${d.field}`);
      if (target) target.textContent = d.issue;
    }
  }

  // ---------- 入力の読み取りと補助検証（サーバーでも必ず検証する） ----------
  function readInt(input) {
    const v = input.value.trim();
    if (v === '') return 0;
    return /^\d+$/.test(v) ? Number(v) : NaN;
  }
  function readForm() {
    const errors = [];
    const runDate = el.runDate.value;
    if (!runDate) errors.push({ field: 'runDate', issue: '日付を入力してください' });
    else if (runDate < '2000-01-01') errors.push({ field: 'runDate', issue: '日付は2000-01-01以降にしてください' });
    else if (runDate > todayInTokyo()) errors.push({ field: 'runDate', issue: '未来の日付は登録できません' });

    const distanceText = el.distanceKm.value.trim();
    if (distanceText === '') {
      errors.push({ field: 'distanceKm', issue: '距離を入力してください' });
    } else if (!/^\d{1,3}(\.\d{1,2})?$/.test(distanceText)) {
      errors.push({ field: 'distanceKm', issue: '距離は小数点以下2桁までの数値で入力してください' });
    } else if (Number(distanceText) < 0.01 || Number(distanceText) > 100) {
      errors.push({ field: 'distanceKm', issue: '距離は0.01〜100kmで入力してください' });
    }

    const h = readInt(el.hours);
    const m = readInt(el.minutes);
    const s = readInt(el.seconds);
    let durationSec = NaN;
    if ([h, m, s].some(Number.isNaN)) {
      errors.push({ field: 'durationSec', issue: '時・分・秒は整数で入力してください' });
    } else if (h > 23 || m > 59 || s > 59) {
      errors.push({ field: 'durationSec', issue: '時は0〜23、分と秒は0〜59で入力してください' });
    } else {
      durationSec = h * 3600 + m * 60 + s;
      if (durationSec < 1) errors.push({ field: 'durationSec', issue: '時間を入力してください（1秒以上）' });
    }

    const memo = el.memo.value.trim();
    if ([...memo].length > 200) errors.push({ field: 'memo', issue: 'メモは200文字以内で入力してください' });

    return { errors, body: { runDate, distanceKm: distanceText, durationSec, memo } };
  }

  function resetForm() {
    editingId = null;
    el.form.reset();
    el.runDate.value = todayInTokyo();
    el.formTitle.textContent = '記録の登録';
    el.submit.textContent = '登録';
    el.cancel.hidden = true;
    clearFieldErrors();
  }

  function startEdit(record) {
    editingId = record.id;
    el.runDate.value = record.runDate;
    el.distanceKm.value = record.distanceKm.toFixed(2);
    el.hours.value = String(Math.floor(record.durationSec / 3600));
    el.minutes.value = String(Math.floor((record.durationSec % 3600) / 60));
    el.seconds.value = String(record.durationSec % 60);
    el.memo.value = record.memo;
    el.formTitle.textContent = `記録の編集（${record.runDate}）`;
    el.submit.textContent = '保存';
    el.cancel.hidden = false;
    clearFieldErrors();
    showMessage('', '');
    el.form.scrollIntoView({ behavior: 'smooth' });
  }

  // ---------- 通信 ----------
  function writeHeaders(withJson) {
    const headers = { 'X-Run-Passcode': encodeURIComponent(el.passcode.value) };
    if (withJson) headers['Content-Type'] = 'application/json';
    return headers;
  }
  async function request(url, options) {
    let res;
    try {
      res = await fetch(url, options);
    } catch {
      return { ok: false, status: 0, body: { message: '通信に失敗しました。接続を確認してください' } };
    }
    let body = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { ok: res.ok, status: res.status, body: body || {} };
  }
  function errorText(result) {
    if (result.status === 401) return '合言葉が違います。上の欄に正しい合言葉を入力してください';
    if (result.status === 404) return '記録が見つかりません（すでに削除された可能性があります）';
    if (result.status === 503 && result.body.code === 'UNAVAILABLE') {
      return '保存に失敗しました。時間をおいて再度お試しください';
    }
    return result.body.message || '処理に失敗しました';
  }

  // ---------- 一覧 ----------
  function cell(text, className) {
    const td = document.createElement('td');
    td.textContent = text;
    if (className) td.className = className;
    return td;
  }
  function renderList(records) {
    el.list.textContent = '';
    if (records.length === 0) {
      const p = document.createElement('p');
      p.textContent = 'まだ記録がありません';
      el.list.appendChild(p);
      return;
    }
    const table = document.createElement('table');
    table.className = 'run-table';
    const head = document.createElement('tr');
    for (const h of ['日付', '距離', '時間', 'ペース', 'メモ', '']) {
      const th = document.createElement('th');
      th.textContent = h;
      head.appendChild(th);
    }
    table.appendChild(head);

    for (const r of records) {
      const tr = document.createElement('tr');
      tr.dataset.id = String(r.id);
      tr.appendChild(cell(r.runDate));
      tr.appendChild(cell(`${r.distanceKm.toFixed(2)}km`, 'num'));
      tr.appendChild(cell(formatDuration(r.durationSec), 'num'));
      tr.appendChild(cell(formatPace(r.paceSecPerKm), 'num'));
      tr.appendChild(cell(r.memo, 'memo'));

      const actions = document.createElement('td');
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.textContent = '編集';
      edit.addEventListener('click', () => startEdit(r));
      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '削除';
      del.addEventListener('click', () => removeRecord(r));
      actions.appendChild(edit);
      actions.appendChild(del);
      tr.appendChild(actions);
      table.appendChild(tr);
    }
    el.list.appendChild(table);
  }

  async function loadList() {
    const result = await request(API, { method: 'GET' });
    if (!result.ok) {
      el.list.textContent = '記録を読み込めませんでした';
      return;
    }
    renderList(result.body.data || []);
  }

  // ---------- 登録・編集・削除 ----------
  async function submitForm(event) {
    event.preventDefault();
    if (busy) return;
    clearFieldErrors();
    const { errors, body } = readForm();
    if (errors.length > 0) {
      showFieldErrors(errors);
      showMessage('入力内容を確認してください', 'error');
      return;
    }
    busy = true;
    el.submit.disabled = true;
    const isEdit = editingId !== null;
    const result = await request(isEdit ? `${API}/${editingId}` : API, {
      method: isEdit ? 'PUT' : 'POST',
      headers: writeHeaders(true),
      body: JSON.stringify(body),
    });
    busy = false;
    el.submit.disabled = false;

    if (result.ok) {
      resetForm();
      showMessage(isEdit ? '記録を更新しました' : '記録を登録しました', 'ok');
      await loadList();
      return;
    }
    if (result.status === 422) showFieldErrors(result.body.details);
    showMessage(errorText(result), 'error');
    if (result.status === 404) {
      resetForm();
      await loadList();
    }
  }

  async function removeRecord(record) {
    if (busy) return;
    if (!window.confirm(`${record.runDate} の記録（${record.distanceKm.toFixed(2)}km）を削除しますか？`)) return;
    busy = true;
    const result = await request(`${API}/${record.id}`, {
      method: 'DELETE',
      headers: writeHeaders(false),
    });
    busy = false;
    if (result.ok) {
      if (editingId === record.id) resetForm();
      showMessage('記録を削除しました', 'ok');
      await loadList();
      return;
    }
    showMessage(errorText(result), 'error');
    if (result.status === 404) {
      if (editingId === record.id) resetForm();
      await loadList();
    }
  }

  el.form.addEventListener('submit', submitForm);
  el.cancel.addEventListener('click', () => {
    resetForm();
    showMessage('編集をキャンセルしました', '');
  });

  resetForm();
  loadList();
})();
