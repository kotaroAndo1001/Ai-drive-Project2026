// チャット V2（パスワード付きルーム）のブラウザ処理（docs/chat/v2/02_design.md）
// 描画は textContent のみ。パスワードは保存しない（再入室情報だけを sessionStorage に置く）。
(() => {
  const ACK_TIMEOUT_MS = 8000;
  const LIST_REFRESH_MS = 10000;
  const SEAT_KEY = 'chatV2.seat';
  const $ = (id) => document.getElementById(id);

  const statusEl = $('status');
  const views = {
    list: $('list-view'),
    password: $('password-view'),
    full: $('full-view'),
    room: $('room-view'),
  };
  const roomListEl = $('room-list');
  const messageListEl = $('message-list');
  const sendButton = $('send-button');

  function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.className = 'status' + (kind ? ' ' + kind : '');
  }

  function show(name) {
    Object.entries(views).forEach(([key, el]) => {
      el.hidden = key !== name;
    });
    view = name;
    if (name === 'list') refreshRooms();
  }

  // ---- 再入室情報（タブ単位） ----
  function loadSeat() {
    try {
      const raw = sessionStorage.getItem(SEAT_KEY);
      const v = raw ? JSON.parse(raw) : null;
      return v && typeof v.seatId === 'string' && typeof v.token === 'string' ? v : null;
    } catch {
      return null;
    }
  }
  function saveSeat(v) {
    try { sessionStorage.setItem(SEAT_KEY, JSON.stringify(v)); } catch { /* 保存できなくても動作は続ける */ }
  }
  function clearSeat() {
    try { sessionStorage.removeItem(SEAT_KEY); } catch { /* noop */ }
  }

  if (typeof io !== 'function') {
    setStatus('リアルタイム通信を利用できません（この環境ではチャットサーバーが動いていません）。', 'error');
    return;
  }

  // ---- 状態 ----
  let view = 'list';
  let currentRoomId = null; // 入室中の部屋
  let pendingRoomId = null; // 入室処理中の部屋
  let target = null; // パスワード入力・満席再試行の対象 {id, name}
  let retryPassword = ''; // 満席の再試行にだけ使い、入室・一覧へ戻ると消す
  let generation = 0; // 入室操作ごとに進め、古い応答を無視する
  let buffered = [];
  let sending = false;
  let messages = [];
  const shownIds = new Set();

  const socket = io({ transports: ['websocket'] });

  function updateSendState() {
    sendButton.disabled = !(socket.connected && currentRoomId !== null) || sending;
  }

  // ---- ルーム一覧・作成 ----
  async function refreshRooms() {
    $('list-error').textContent = '';
    try {
      const res = await fetch('/api/chat/v2/rooms', { headers: { Accept: 'application/json' } });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json || json.status !== 'success') throw new Error(json?.message || '一覧を取得できません');
      renderRooms(json.data);
    } catch (err) {
      $('list-error').textContent = 'ルーム一覧を取得できませんでした。「更新」で再試行してください。';
    }
  }

  function renderRooms(data) {
    roomListEl.textContent = '';
    $('room-count').textContent = `（${data.rooms.length} / ${data.maxRooms} 部屋）`;
    if (data.rooms.length === 0) {
      const li = document.createElement('li');
      li.className = 'muted';
      li.textContent = 'ルームがありません。下のフォームから作成できます。';
      roomListEl.appendChild(li);
    }
    data.rooms.forEach((room) => {
      const li = document.createElement('li');
      const info = document.createElement('div');
      const name = document.createElement('div');
      name.className = 'room-name';
      name.textContent = room.name;
      const meta = document.createElement('div');
      meta.className = 'muted';
      meta.textContent = `参加 ${room.occupied} / ${room.capacity} 人`;
      info.appendChild(name);
      info.appendChild(meta);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = room.occupied >= room.capacity ? '満席' : '入室';
      btn.addEventListener('click', () => openPassword({ id: room.id, name: room.name }));
      li.appendChild(info);
      li.appendChild(btn);
      roomListEl.appendChild(li);
    });
    $('create-button').disabled = data.rooms.length >= data.maxRooms;
    if (data.rooms.length >= data.maxRooms) {
      $('create-error').textContent = `作成できるルームの上限（${data.maxRooms}部屋）に達しています。`;
    } else if ($('create-error').dataset.limit === '1') {
      $('create-error').textContent = '';
    }
    $('create-error').dataset.limit = data.rooms.length >= data.maxRooms ? '1' : '';
  }

  $('refresh-button').addEventListener('click', refreshRooms);
  setInterval(() => {
    if (view === 'list' && !document.hidden) refreshRooms();
  }, LIST_REFRESH_MS);

  $('create-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('create-error');
    errEl.textContent = '';
    const name = $('create-name').value;
    const password = $('create-password').value;
    if (!name.trim()) { errEl.textContent = 'ルーム名を入力してください'; return; }
    if (!password.trim()) { errEl.textContent = 'パスワードを入力してください'; return; }
    $('create-button').disabled = true;
    try {
      const res = await fetch('/api/chat/v2/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, password }),
      });
      const json = await res.json().catch(() => null);
      if (res.status === 201) {
        $('create-name').value = '';
        $('create-password').value = '';
        setStatus(`ルーム「${json.data.name}」を作成しました。一覧から入室してください。`, 'ok');
      } else {
        const details = Array.isArray(json?.details) ? json.details.map((d) => d.issue).join(' / ') : '';
        errEl.textContent = details || json?.message || '作成できませんでした。';
      }
    } catch {
      errEl.textContent = '通信に失敗しました。時間をおいて再試行してください。';
    } finally {
      $('create-button').disabled = false;
      refreshRooms();
    }
  });

  // ---- パスワード入力・入室 ----
  function openPassword(room, message) {
    target = room;
    retryPassword = '';
    $('password-room-name').textContent = room.name;
    $('join-password').value = '';
    $('join-error').textContent = message || '';
    show('password');
    $('join-password').focus();
  }

  $('password-back').addEventListener('click', backToList);
  $('full-back').addEventListener('click', backToList);

  $('join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const password = $('join-password').value;
    if (!password) { $('join-error').textContent = 'パスワードを入力してください'; return; }
    join(target, password);
  });

  $('full-retry').addEventListener('click', () => {
    if (target && retryPassword) join(target, retryPassword);
    else if (target) openPassword(target);
  });

  function beginJoin(roomId) {
    generation += 1;
    pendingRoomId = roomId;
    buffered = [];
    return generation;
  }

  function join(room, password) {
    if (!socket.connected) {
      $('join-error').textContent = 'サーバーに接続していません。接続を待ってから再試行してください。';
      return;
    }
    const gen = beginJoin(room.id);
    $('join-button').disabled = true;
    setStatus('入室しています…');
    const stored = loadSeat();
    socket.timeout(ACK_TIMEOUT_MS).emit('v2:join',
      { roomId: room.id, password, seat: stored ? { seatId: stored.seatId, token: stored.token } : undefined },
      (err, res) => {
        $('join-button').disabled = false;
        if (gen !== generation) return; // 古い入室操作の応答は使わない
        pendingRoomId = null;
        if (err) { $('join-error').textContent = '入室の応答がありませんでした。再試行してください。'; setStatus('入室できませんでした', 'error'); return; }
        if (!res || res.ok !== true) {
          if (res?.code === 'ROOM_FULL') {
            clearSeat();
            retryPassword = password;
            $('full-message').textContent = res.message;
            show('full');
            setStatus('満席のため入室できません', 'warn');
            return;
          }
          if (res?.code === 'ROOM_NOT_FOUND') {
            backToList();
            setStatus(res.message, 'error');
            return;
          }
          retryPassword = '';
          $('join-error').textContent = res?.message || '入室できませんでした。';
          setStatus('入室できませんでした', 'error');
          if (view !== 'password' && target) openPassword(target, res?.message);
          return;
        }
        retryPassword = '';
        $('join-password').value = '';
        enterRoom(res);
      });
  }

  function rejoin(stored) {
    const gen = beginJoin(stored.roomId);
    setStatus('同じルームに再入室しています…');
    socket.timeout(ACK_TIMEOUT_MS).emit('v2:rejoin', { seatId: stored.seatId, token: stored.token }, (err, res) => {
      if (gen !== generation) return;
      pendingRoomId = null;
      if (err) { setStatus('再入室の応答がありませんでした。再接続を待っています…', 'warn'); return; }
      if (!res || res.ok !== true) {
        clearSeat();
        currentRoomId = null;
        updateSendState();
        if (res?.code === 'SEAT_EXPIRED') {
          openPassword({ id: stored.roomId, name: stored.roomName }, res.message);
          setStatus('入室情報の期限が切れました', 'warn');
        } else {
          backToList();
          setStatus(res?.message || '再入室できませんでした。', 'error');
        }
        return;
      }
      enterRoom(res);
    });
  }

  function enterRoom(res) {
    currentRoomId = res.room.id;
    target = { id: res.room.id, name: res.room.name };
    saveSeat({ seatId: res.seat.seatId, token: res.seat.token, roomId: res.room.id, roomName: res.room.name });
    $('room-title').textContent = res.room.name;
    $('room-occupancy').textContent = res.capacity ? `（${res.occupied} / ${res.capacity} 人）` : `（${res.occupied} 人）`;
    const history = Array.isArray(res.messages) ? res.messages : [];
    replaceAll(history.concat(buffered.filter((m) => m.roomId === currentRoomId)));
    buffered = [];
    $('send-error').textContent = '';
    show('room');
    setStatus(`「${res.room.name}」に入室中`, 'ok');
    updateSendState();
  }

  function resetRoomState() {
    generation += 1;
    currentRoomId = null;
    pendingRoomId = null;
    buffered = [];
    messages = [];
    shownIds.clear();
    messageListEl.textContent = '';
    updateSendState();
  }

  function backToList() {
    retryPassword = '';
    resetRoomState();
    show('list');
    setStatus(socket.connected ? '接続中' : '接続していません', socket.connected ? '' : 'warn');
  }

  $('leave-button').addEventListener('click', () => {
    clearSeat();
    if (socket.connected) socket.timeout(ACK_TIMEOUT_MS).emit('v2:leave', () => {});
    backToList();
  });

  // ---- 投稿一覧 ----
  const compare = (a, b) => (Date.parse(a.createdAt) - Date.parse(b.createdAt)) || (a.id - b.id);
  const isValid = (m) => m && typeof m.id === 'number' && typeof m.roomId === 'number' &&
    typeof m.username === 'string' && typeof m.comment === 'string' && typeof m.createdAt === 'string';

  function buildItem(m) {
    const li = document.createElement('li');
    const meta = document.createElement('div');
    meta.className = 'muted';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = m.username;
    const time = document.createElement('time');
    time.dateTime = m.createdAt;
    time.textContent = new Date(m.createdAt).toLocaleString('ja-JP');
    meta.appendChild(name);
    meta.appendChild(time);
    const body = document.createElement('div');
    body.className = 'body';
    body.textContent = m.comment;
    li.appendChild(meta);
    li.appendChild(body);
    return li;
  }

  function renderAll() {
    messageListEl.textContent = '';
    if (messages.length === 0) {
      const li = document.createElement('li');
      li.className = 'muted';
      li.textContent = 'まだ投稿がありません';
      messageListEl.appendChild(li);
      return;
    }
    messages.forEach((m) => messageListEl.appendChild(buildItem(m)));
    messageListEl.scrollTop = messageListEl.scrollHeight;
  }

  function replaceAll(list) {
    messages = [];
    shownIds.clear();
    list.filter(isValid).forEach((m) => {
      if (shownIds.has(m.id)) return;
      shownIds.add(m.id);
      messages.push(m);
    });
    messages.sort(compare);
    renderAll();
  }

  function addMessage(m) {
    if (!isValid(m) || shownIds.has(m.id)) return;
    shownIds.add(m.id);
    const last = messages[messages.length - 1];
    messages.push(m);
    if (!last || compare(last, m) > 0) {
      messages.sort(compare);
      renderAll();
      return;
    }
    messageListEl.appendChild(buildItem(m));
    messageListEl.scrollTop = messageListEl.scrollHeight;
  }

  // ---- Socket.IO（リスナーは1回だけ登録） ----
  socket.on('connect', () => {
    const stored = loadSeat();
    if (stored) {
      rejoin(stored);
    } else {
      setStatus('接続中', '');
      updateSendState();
    }
  });

  socket.on('disconnect', () => {
    sending = false;
    generation += 1; // 切断前の応答は使わない
    pendingRoomId = null;
    const wasInRoom = view === 'room';
    currentRoomId = null;
    updateSendState();
    setStatus(wasInRoom ? '接続が切れました。再接続して同じルームに戻ります…' : '接続が切れました。再接続しています…', 'warn');
  });

  socket.on('connect_error', () => {
    setStatus('サーバーに接続できません。自動で再試行しています…', 'error');
    updateSendState();
  });

  socket.on('v2:message', (m) => {
    if (!isValid(m)) return;
    if (pendingRoomId !== null) {
      if (m.roomId === pendingRoomId) buffered.push(m);
      return;
    }
    if (currentRoomId === null || m.roomId !== currentRoomId) return; // 別の部屋・移動前の部屋のデータは表示しない
    addMessage(m);
  });

  socket.on('v2:revoked', (info) => {
    clearSeat();
    backToList();
    setStatus((info && info.message) || '入室の資格が失われました。一覧から入り直してください。', 'warn');
  });

  // ---- 投稿 ----
  $('send-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const errEl = $('send-error');
    errEl.textContent = '';
    if (!socket.connected || currentRoomId === null) {
      errEl.textContent = '接続・入室していないため送信できません。再接続をお待ちください。';
      return;
    }
    const username = $('username').value;
    const comment = $('comment').value;
    const u = Array.from(username.trim()).length;
    const c = Array.from(comment.trim()).length;
    if (u === 0) { errEl.textContent = 'ユーザー名を入力してください'; return; }
    if (u > 50) { errEl.textContent = 'ユーザー名は50文字以内で入力してください'; return; }
    if (c === 0) { errEl.textContent = 'コメントを入力してください'; return; }
    if (c > 500) { errEl.textContent = 'コメントは500文字以内で入力してください'; return; }

    sending = true;
    updateSendState();
    const roomAtSend = currentRoomId;
    socket.timeout(ACK_TIMEOUT_MS).emit('v2:send', { username, comment }, (err, res) => {
      sending = false;
      updateSendState();
      if (roomAtSend !== currentRoomId) return;
      if (err) { errEl.textContent = '保存できたか確認できません。一覧を確認してから再送してください。'; return; }
      if (!res || res.ok !== true) {
        const details = Array.isArray(res?.details) ? res.details.map((d) => d.issue).join(' / ') : '';
        errEl.textContent = details || res?.message || '送信できませんでした。';
        if (res?.code === 'NOT_JOINED') {
          const stored = loadSeat();
          if (stored) rejoin(stored);
        }
        return;
      }
      $('comment').value = '';
      // 一覧への追加は v2:message の受信時に行う（二重表示を防ぐ）
    });
  });

  show('list');
})();
