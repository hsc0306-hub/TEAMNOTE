// TEAMNOTE 채팅: 워크스페이스 전체 대화방 + 1:1 대화
// 안 읽은 표시, 사진·파일, @멘션·#문서 링크, 수정·삭제, 실시간 수신
let chatMode = false, chatRooms = [], chatRoomId = null, chatMsgs = [], chatHasMore = false, chatUnread = {};
let chatRoomKinds = {}, chatPending = [], chatRefs = [], chatAc = null, chatReadTimer = null, chatLoadingOlder = false;
const CHAT_PAGE = 50;
const TOKEN_RE = /<@([\w-]{1,64})>|<#([\w-]{1,64})>/g;
const URL_RE = /https?:\/\/[^\s<>"']+/g;

/* ---------- 화면 전환 ---------- */
const __exitStaffOnly = exitStaff;
exitStaff = function () { __exitStaffOnly(); exitChat(); };   // 문서·폴더로 이동하면 채팅도 닫힘
function chatReady() {
  if (!sb) { toast('채팅은 Supabase에 연결된 클라우드 모드에서 쓸 수 있습니다.'); return false; }
  if (dbVersion !== null && dbVersion < REQUIRED_DB_VERSION) { return false; }
  return true;
}
async function openChat(reload) {
  if (!sb) return toast('채팅은 Supabase에 연결된 클라우드 모드에서 쓸 수 있습니다.');
  __exitStaffOnly();
  flushSave();
  if (commentsOpen) toggleComments(false);
  chatMode = true;
  document.querySelector('.app').classList.add('chat-mode');
  markChatNav();
  if (!chatReady()) { $('chat').innerHTML = ''; showDbBanner(true); return; }
  if (!reload && chatRooms.length && chatRooms[0].workspace_id === activeWs) { renderChat(); if (chatRoomId) openRoom(chatRoomId); return; }
  chatRoomId = null; chatMsgs = [];
  $('chat').innerHTML = '<p class="muted" style="padding:24px">불러오는 중...</p>';
  await loadRooms();
  renderChat();
  const ws = chatRooms.find(r => r.kind === 'workspace');
  if (ws) openRoom(ws.id);
}
function exitChat() {
  if (!chatMode) return;
  chatMode = false;
  document.querySelector('.app').classList.remove('chat-mode');
  hideAc();
  markChatNav();
}
function markChatNav() {
  $('chatNav').classList.toggle('active', chatMode);
  if (chatMode) document.querySelectorAll('.nav[data-view]').forEach(e => e.classList.remove('active'));
  else if (!staffMode) document.querySelectorAll('.nav[data-view]').forEach(e => e.classList.toggle('active', e.dataset.view === view));
}

/* ---------- 대화방 ---------- */
async function loadRooms() {
  const { data: wsRoom, error: e1 } = await sb.rpc('get_workspace_room', { target_workspace: activeWs });
  if (e1) { toast('채팅을 열 수 없습니다: ' + e1.message); chatRooms = []; return; }
  const [{ data: rooms }, { data: mems }] = await Promise.all([
    sb.from('chat_rooms').select('*').eq('workspace_id', activeWs),
    sb.from('chat_room_members').select('*'),
  ]);
  chatRooms = (rooms || []).map(r => {
    if (r.kind === 'workspace') return { ...r, name: '전체 대화방' };
    const other = (mems || []).find(m => m.room_id === r.id && m.user_id !== user.id)?.user_id;
    return { ...r, other, name: memberNames[other] || '알 수 없는 구성원' };
  }).sort((a, b) => (a.kind === 'workspace' ? -1 : b.kind === 'workspace' ? 1 : a.name.localeCompare(b.name, 'ko')));
  if (!chatRooms.some(r => r.id === wsRoom)) chatRooms.unshift({ id: wsRoom, kind: 'workspace', workspace_id: activeWs, name: '전체 대화방' });
  await loadChatUnread();
}
async function loadChatUnread() {
  chatUnread = {};
  if (!sb || dbVersion === null || dbVersion < REQUIRED_DB_VERSION) { updateChatBadge(); return; }
  const [{ data }, { data: kinds }] = await Promise.all([sb.rpc('chat_unread_counts', { target_workspace: activeWs }), sb.from('chat_rooms').select('id,kind').eq('workspace_id', activeWs)]);
  (data || []).forEach(r => { chatUnread[r.room_id] = { unread: r.unread, mentions: r.mentions }; });
  chatRoomKinds = {}; (kinds || []).forEach(r => { chatRoomKinds[r.id] = r.kind; });
  updateChatBadge();
}
function updateChatBadge() {
  const total = Object.values(chatUnread).reduce((s, x) => s + (x.unread || 0), 0);
  const mention = Object.values(chatUnread).some(x => x.mentions > 0);
  const b = $('chatBadge');
  if (b) { b.hidden = !total; b.textContent = total > 99 ? '99+' : total; b.classList.toggle('mention', mention); b.setAttribute('aria-label', `안 읽은 메시지 ${total}개`); }
  document.title = (total ? `(${total}) ` : '') + 'TEAMNOTE';
  if (chatMode) renderRoomList();
}

function renderChat() {
  const wsName = workspaces.find(w => w.id === activeWs)?.name || '';
  $('chat').innerHTML = `<div class="chat-wrap ${chatRoomId ? 'room-open' : ''}" id="chatWrap">
    <aside class="chat-rooms" aria-label="대화방 목록">
      <div class="chat-rooms-head"><h2>채팅</h2><p class="muted">${esc(wsName)}</p></div>
      <div id="chatRoomList"></div>
      <button class="secondary chat-newdm" id="chatNewDm">+ 새 1:1 대화</button>
    </aside>
    <section class="chat-main" aria-label="대화">
      <header class="chat-head"><button class="ghost chat-back" id="chatBack" aria-label="대화방 목록으로">← 목록</button><div><h3 id="chatTitle"></h3><small id="chatSub" class="muted"></small></div></header>
      <div class="chat-msgs" id="chatMsgs" role="log" aria-live="polite" tabindex="0"></div>
      <div class="chat-compose">
        <div class="chat-pending" id="chatPending"></div>
        <div class="chat-ac" id="chatAc" role="listbox" hidden></div>
        <div class="chat-input-row">
          <button class="ghost chat-attach" id="chatAttach" title="사진·파일 보내기" aria-label="사진·파일 보내기">＋</button>
          <label for="chatInput" class="sr-only">메시지</label>
          <textarea id="chatInput" rows="1" placeholder="메시지 입력 · @멘션 · #문서" title="Enter 보내기 · Shift+Enter 줄바꿈 · @이름으로 멘션 · #제목으로 문서 링크"></textarea>
          <button id="chatSend">보내기</button>
        </div>
      </div>
    </section></div>`;
  renderRoomList();
  $('chatNewDm').onclick = openNewDm;
  $('chatBack').onclick = () => { $('chatWrap').classList.remove('room-open'); };
  $('chatAttach').onclick = pickChatFiles;
  $('chatSend').onclick = sendChat;
  const input = $('chatInput');
  input.oninput = () => { autoGrow(input); updateAc(); };
  input.onkeydown = chatKey;
  input.onblur = () => setTimeout(hideAc, 150);
  input.onpaste = e => { const fs = [...(e.clipboardData?.files || [])]; if (fs.length) { e.preventDefault(); addPending(fs); } };
  const box = $('chatMsgs');
  box.ondragover = e => { e.preventDefault(); };
  box.ondrop = e => { const fs = [...(e.dataTransfer?.files || [])]; if (fs.length) { e.preventDefault(); addPending(fs); } };
  box.onscroll = () => { if (box.scrollTop < 40 && chatHasMore && !chatLoadingOlder) loadOlder(); };
}
function renderRoomList() {
  const list = $('chatRoomList'); if (!list) return;
  const item = r => {
    const u = chatUnread[r.id] || {}, n = u.unread || 0;
    return `<button class="chat-room ${r.id === chatRoomId ? 'on' : ''}" data-room="${esc(r.id)}">
      <span class="chat-room-icon ${r.kind}" aria-hidden="true">${r.kind === 'workspace' ? '#' : esc((r.name || '?').slice(0, 1))}</span>
      <span class="chat-room-name">${esc(r.name)}</span>${n ? `<span class="nav-badge ${u.mentions ? 'mention' : ''}" aria-label="안 읽은 메시지 ${n}개">${n > 99 ? '99+' : n}</span>` : ''}</button>`;
  };
  const ws = chatRooms.filter(r => r.kind === 'workspace'), dms = chatRooms.filter(r => r.kind === 'dm');
  list.innerHTML = ws.map(item).join('') + `<h4>1:1 대화</h4>` + (dms.length ? dms.map(item).join('') : '<p class="muted" style="padding:0 10px">아직 1:1 대화가 없습니다.</p>');
  list.querySelectorAll('[data-room]').forEach(b => b.onclick = () => openRoom(b.dataset.room));
}
async function openNewDm() {
  const ids = Object.keys(memberNames).filter(id => id !== user.id);
  openModal(`<h3>새 1:1 대화</h3><p>이 워크스페이스 구성원과 둘만 보는 대화를 시작합니다. 다른 사람(소유자·관리자 포함)은 볼 수 없어요.</p>
    ${ids.length ? ids.map(id => `<button class="io-item" data-dm="${esc(id)}"><b>${esc(memberNames[id])}</b></button>`).join('') : '<p class="muted">대화할 다른 구성원이 없습니다. 구성원 · 초대에서 먼저 초대하세요.</p>'}
    <div class="modal-actions"><button class="secondary" id="dmClose">닫기</button></div>`);
  $('dmClose').onclick = closeModal;
  document.querySelectorAll('[data-dm]').forEach(b => b.onclick = async () => {
    const { data, error } = await sb.rpc('get_dm_room', { target_workspace: activeWs, other_user: b.dataset.dm });
    if (error) return toast('대화를 열 수 없습니다: ' + error.message);
    closeModal();
    if (!chatRooms.some(r => r.id === data)) await loadRooms();
    renderRoomList(); openRoom(data);
  });
}

/* ---------- 메시지 ---------- */
async function openRoom(id) {
  const r = chatRooms.find(x => x.id === id); if (!r) return;
  chatRoomId = id; chatMsgs = []; chatRefs = []; chatPending = [];
  $('chatWrap')?.classList.add('room-open');
  $('chatTitle').textContent = r.kind === 'workspace' ? '# 전체 대화방' : r.name;
  $('chatSub').textContent = r.kind === 'workspace' ? `구성원 ${Object.keys(memberNames).length}명 모두` : '둘만 보는 1:1 대화';
  $('chatInput').value = ''; autoGrow($('chatInput')); renderPending();
  renderRoomList();
  $('chatMsgs').innerHTML = '<p class="muted" style="padding:16px">불러오는 중...</p>';
  const { data, error } = await sb.from('chat_messages').select('*').eq('room_id', id).order('created_at', { ascending: false }).limit(CHAT_PAGE);
  if (chatRoomId !== id) return;
  if (error) { $('chatMsgs').innerHTML = `<p class="muted" style="padding:16px">${esc(error.message)}</p>`; return; }
  chatMsgs = (data || []).reverse();
  chatHasMore = (data || []).length === CHAT_PAGE;
  renderMsgs(true);
  markRead();
  if (window.innerWidth > 680) $('chatInput').focus();
}
async function loadOlder() {
  if (!chatMsgs.length) return;
  chatLoadingOlder = true;
  const id = chatRoomId, box = $('chatMsgs'), before = box.scrollHeight;
  const { data } = await sb.from('chat_messages').select('*').eq('room_id', id).lt('created_at', chatMsgs[0].created_at).order('created_at', { ascending: false }).limit(CHAT_PAGE);
  chatLoadingOlder = false;
  if (chatRoomId !== id) return;
  chatMsgs = (data || []).reverse().concat(chatMsgs);
  chatHasMore = (data || []).length === CHAT_PAGE;
  renderMsgs(false);
  box.scrollTop = box.scrollHeight - before;
}
function markRead() {
  clearTimeout(chatReadTimer);
  chatReadTimer = setTimeout(async () => {
    if (!chatMode || !chatRoomId || document.visibilityState !== 'visible') return;
    const id = chatRoomId;
    const { error } = await sb.rpc('mark_room_read', { target_room: id });
    if (!error) { chatUnread[id] = { unread: 0, mentions: 0 }; updateChatBadge(); }
  }, 400);
}

const dayKey = v => new Date(v).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
const hm = v => new Date(v).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
// 본문: 글자는 모두 이스케이프, <@id> → @이름, <#id> → 문서 링크, 주소 → 링크
function renderBody(body) {
  let out = '', last = 0, m;
  const text = s => esc(s).replace(/https?:\/\/[^\s<>"']+/g, u => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(body))) {
    out += text(body.slice(last, m.index));
    if (m[1]) out += `<span class="mention ${m[1] === user?.id ? 'me' : ''}">@${esc(memberNames[m[1]] || '알 수 없음')}</span>`;
    else { const n = notes.find(x => x.id === m[2]); out += `<button class="doclink" data-note="${esc(m[2])}" title="문서 열기">#${esc(n ? (n.title || '제목 없음') : '볼 수 없는 문서')}</button>`; }
    last = m.index + m[0].length;
  }
  return out + text(body.slice(last));
}
// 편집할 때는 토큰을 읽기 쉬운 글자로 바꾸고, 보낼 때 다시 토큰으로
function tokensToText(body, refs) {
  return body.replace(TOKEN_RE, (t, uid, nid) => {
    const txt = uid ? '@' + (memberNames[uid] || '알 수 없음') : '#' + (notes.find(x => x.id === nid)?.title || '문서');
    refs.push({ text: txt, token: t });
    return txt;
  });
}
function textToTokens(text, refs) {
  let body = text;
  [...refs].sort((a, b) => b.text.length - a.text.length).forEach(r => { body = body.split(r.text).join(r.token); });
  const mentions = [...new Set([...body.matchAll(/<@([\w-]{1,64})>/g)].map(x => x[1]))];
  return { body, mentions };
}

function renderMsgs(toBottom) {
  const box = $('chatMsgs'); if (!box) return;
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  const myRole = workspaces.find(w => w.id === activeWs)?.role, admin = myRole === 'owner' || myRole === 'admin';
  const room = chatRooms.find(r => r.id === chatRoomId);
  let html = chatHasMore ? '<button class="ghost chat-more" id="chatMore">이전 메시지 더 보기</button>' : `<p class="chat-start muted">${room?.kind === 'dm' ? esc(room.name) + '님과의 1:1 대화를 시작했습니다.' : '전체 대화방의 시작입니다. 모든 구성원이 함께 봅니다.'}</p>`;
  let prevDay = '', prev = null;
  chatMsgs.forEach(m => {
    const d = dayKey(m.created_at);
    if (d !== prevDay) { html += `<div class="chat-day" role="separator"><span>${esc(d)}</span></div>`; prevDay = d; prev = null; }
    const mine = m.author_id === user.id, name = mine ? myName() : (memberNames[m.author_id] || '알 수 없음');
    const compact = prev && prev.author_id === m.author_id && new Date(m.created_at) - new Date(prev.created_at) < 5 * 60000 && !prev.deleted_at;
    const atts = (m.attachments || []).map(a => (a.type || '').startsWith('image/')
      ? `<button class="chat-img" data-open="${esc(a.path)}" title="${esc(a.name)} 크게 보기"><img data-src="${esc(a.path)}" alt="${esc(a.name)}"></button>`
      : `<button class="chat-file" data-dl="${esc(a.path)}"><b>${esc(a.name)}</b><small>${esc(fmtSize(a.size || 0))} · 받기</small></button>`).join('');
    const mentionMe = (m.mentions || []).includes(user.id) && !mine;
    html += `<article class="chat-msg ${compact ? 'compact' : ''} ${mine ? 'mine' : ''} ${mentionMe ? 'mention-me' : ''}" data-msg="${esc(m.id)}">
      ${compact ? `<time class="chat-ctime">${esc(hm(m.created_at))}</time>` : `<span class="chat-avatar" aria-hidden="true" style="background:${hashColor(name)}">${esc(name.slice(0, 1))}</span>`}
      <div class="chat-bubble">
        ${compact ? '' : `<header><b>${esc(name)}</b><time>${esc(hm(m.created_at))}</time></header>`}
        ${m.deleted_at ? '<p class="chat-deleted">삭제된 메시지입니다.</p>' : `${m.body ? `<div class="chat-text">${renderBody(m.body)}${m.edited_at ? ' <small class="muted">(수정됨)</small>' : ''}</div>` : ''}${atts ? `<div class="chat-atts">${atts}</div>` : ''}`}
      </div>
      ${!m.deleted_at && (mine || admin) ? `<div class="chat-actions">${mine && m.body ? `<button class="ghost" data-edit="${esc(m.id)}">수정</button>` : ''}<button class="ghost danger" data-del="${esc(m.id)}">삭제</button></div>` : ''}
    </article>`;
    prev = m;
  });
  if (!chatMsgs.length) html += '<p class="muted chat-empty">첫 메시지를 보내 보세요.</p>';
  box.innerHTML = html;
  if ($('chatMore')) $('chatMore').onclick = loadOlder;
  box.querySelectorAll('img[data-src]').forEach(img => signedUrl(img.dataset.src).then(u => { img.src = u; }).catch(() => { img.alt = '이미지를 불러올 수 없습니다'; }));
  box.querySelectorAll('[data-open]').forEach(b => b.onclick = async () => { try { window.open(await signedUrl(b.dataset.open), '_blank', 'noopener'); } catch (e) { toast('열 수 없습니다.'); } });
  box.querySelectorAll('[data-dl]').forEach(b => b.onclick = async () => { try { const a = document.createElement('a'); a.href = await signedUrl(b.dataset.dl, true); a.rel = 'noopener'; a.click(); } catch (e) { toast('받을 수 없습니다.'); } });
  box.querySelectorAll('.doclink').forEach(b => b.onclick = () => {
    const n = notes.find(x => x.id === b.dataset.note);
    if (!n) return toast('이 문서를 볼 수 없습니다. 다른 워크스페이스 문서이거나 비공개·삭제된 문서입니다.');
    exitStaff(); setView('all'); selectNote(n.id);
  });
  box.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => editMsg(b.dataset.edit));
  box.querySelectorAll('[data-del]').forEach(b => b.onclick = () => deleteMsg(b.dataset.del));
  if (toBottom || nearBottom) box.scrollTop = box.scrollHeight;
}

/* ---------- 보내기 ---------- */
function autoGrow(t) { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 160) + 'px'; }
function pickChatFiles() {
  const i = document.createElement('input');
  i.type = 'file'; i.multiple = true;
  i.onchange = () => addPending([...i.files]);
  i.click();
}
function addPending(files) {
  for (const f of files) {
    if (f.size > MAX_FILE) { toast(`${f.name}: 20MB 이하 파일만 보낼 수 있습니다.`); continue; }
    if (chatPending.length >= 10) { toast('한 번에 10개까지 보낼 수 있습니다.'); break; }
    chatPending.push(f);
  }
  renderPending();
}
function renderPending() {
  const box = $('chatPending'); if (!box) return;
  box.innerHTML = chatPending.map((f, i) => `<span class="chat-chip">${esc(f.name || '붙여넣은 이미지')} <small>${esc(fmtSize(f.size))}</small><button class="ghost" data-rmp="${i}" aria-label="${esc(f.name)} 빼기">×</button></span>`).join('');
  box.querySelectorAll('[data-rmp]').forEach(b => b.onclick = () => { chatPending.splice(+b.dataset.rmp, 1); renderPending(); });
}
async function sendChat() {
  const input = $('chatInput'), text = input.value.trim(), room = chatRoomId;
  if (!room || (!text && !chatPending.length)) return;
  const { body, mentions } = textToTokens(text, chatRefs);
  $('chatSend').disabled = true;
  const files = chatPending.slice(), attachments = [];
  for (const f of files) {
    const name = f.name || `이미지-${Date.now()}.png`;
    const path = `${activeWs}/chat-${room}/${crypto.randomUUID().slice(0, 8)}_${b64url(name.slice(0, 120))}`;
    const { error } = await sb.storage.from('attachments').upload(path, f, { contentType: f.type || 'application/octet-stream', upsert: false });
    if (error) { $('chatSend').disabled = false; return toast(`${name} 올리기 실패: ${error.message}`); }
    attachments.push({ path, name, size: f.size, type: f.type || '' });
  }
  const { data, error } = await sb.from('chat_messages').insert({ room_id: room, workspace_id: activeWs, body, mentions, attachments }).select().single();
  $('chatSend').disabled = false;
  if (error) return toast('보내지 못했습니다: ' + error.message);
  input.value = ''; autoGrow(input); chatRefs = []; chatPending = []; renderPending(); hideAc();
  if (chatRoomId === room && !chatMsgs.some(m => m.id === data.id)) { chatMsgs.push(data); renderMsgs(true); }
  input.focus();
}
function chatKey(e) {
  if (chatAc) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); chatAc.i = (chatAc.i + (e.key === 'ArrowDown' ? 1 : chatAc.items.length - 1)) % chatAc.items.length; drawAc(); return; }
    if (e.key === 'Enter' || e.key === 'Tab') { if (!e.isComposing && e.keyCode !== 229) { e.preventDefault(); pickAc(chatAc.i); return; } }
    if (e.key === 'Escape') { e.preventDefault(); hideAc(); return; }
  }
  // 한글 입력 중(조합 중) Enter는 글자 확정이므로 보내지 않음
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); sendChat(); }
}

/* ---------- @멘션 · #문서 자동완성 ---------- */
function updateAc() {
  const t = $('chatInput'), upto = t.value.slice(0, t.selectionStart);
  const m = upto.match(/(?:^|\s)([@#])([^\s@#]{0,30})$/);
  if (!m) return hideAc();
  const q = m[2].toLowerCase(), kind = m[1];
  let items;
  if (kind === '@') items = Object.entries(memberNames).filter(([id, n]) => id !== user.id && n.toLowerCase().includes(q)).map(([id, n]) => ({ label: n, text: '@' + n, token: `<@${id}>`, hint: '멘션' }));
  else items = notes.filter(n => n.workspace_id === activeWs && (n.title || '제목 없음').toLowerCase().includes(q)).slice(0, 30).map(n => ({ label: n.title || '제목 없음', text: '#' + (n.title || '제목 없음'), token: `<#${n.id}>`, hint: n.folder || '문서' }));
  items = items.slice(0, 8);
  if (!items.length) return hideAc();
  chatAc = { start: upto.length - m[2].length - 1, end: t.selectionStart, items, i: chatAc && chatAc.kind === kind ? Math.min(chatAc.i, items.length - 1) : 0, kind };
  drawAc();
}
function drawAc() {
  const box = $('chatAc'); if (!box || !chatAc) return;
  box.hidden = false;
  box.innerHTML = `<p class="chat-ac-title">${chatAc.kind === '@' ? '구성원 멘션' : '문서 링크'}</p>` + chatAc.items.map((it, i) => `<button type="button" role="option" aria-selected="${i === chatAc.i}" class="${i === chatAc.i ? 'on' : ''}" data-ac="${i}">${esc(it.label)}<small>${esc(it.hint)}</small></button>`).join('');
  box.querySelectorAll('[data-ac]').forEach(b => b.onmousedown = e => { e.preventDefault(); pickAc(+b.dataset.ac); });
}
function pickAc(i) {
  const t = $('chatInput'), it = chatAc.items[i], { start, end } = chatAc;
  t.value = t.value.slice(0, start) + it.text + ' ' + t.value.slice(end);
  const pos = start + it.text.length + 1;
  t.setSelectionRange(pos, pos);
  if (!chatRefs.some(r => r.text === it.text)) chatRefs.push({ text: it.text, token: it.token });
  hideAc(); autoGrow(t); t.focus();
}
function hideAc() { chatAc = null; const b = $('chatAc'); if (b) { b.hidden = true; b.innerHTML = ''; } }

/* ---------- 수정 · 삭제 ---------- */
function editMsg(id) {
  const m = chatMsgs.find(x => x.id === id); if (!m) return;
  const refs = [], text = tokensToText(m.body, refs);
  const el = document.querySelector(`[data-msg="${CSS.escape(id)}"] .chat-text`); if (!el) return;
  el.innerHTML = `<label class="sr-only" for="edit-${esc(id)}">메시지 수정</label><textarea class="chat-edit" id="edit-${esc(id)}">${esc(text)}</textarea><div class="chat-edit-actions"><button class="secondary" data-cancel>취소</button><button data-save>저장</button></div>`;
  const ta = el.querySelector('textarea'); autoGrow(ta); ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length);
  const save = async () => {
    const v = ta.value.trim();
    if (!v && !(m.attachments || []).length) return toast('내용을 입력하세요. 지우려면 삭제를 누르세요.');
    const { body, mentions } = textToTokens(v, refs);
    if (body === m.body) return renderMsgs(false);
    const { data, error } = await sb.from('chat_messages').update({ body, mentions }).eq('id', id).select().single();
    if (error) return toast('수정하지 못했습니다: ' + error.message);
    Object.assign(m, data); renderMsgs(false);
  };
  el.querySelector('[data-cancel]').onclick = () => renderMsgs(false);
  el.querySelector('[data-save]').onclick = save;
  ta.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); save(); } if (e.key === 'Escape') renderMsgs(false); };
  ta.oninput = () => autoGrow(ta);
}
async function deleteMsg(id) {
  const m = chatMsgs.find(x => x.id === id); if (!m) return;
  if (!confirm('이 메시지를 삭제할까요? 함께 보낸 사진·파일도 삭제됩니다.')) return;
  const paths = (m.attachments || []).map(a => a.path);
  if (paths.length) await sb.storage.from('attachments').remove(paths);   // 메시지가 남아 있을 때 지워야 권한 확인이 됨
  const { data, error } = await sb.from('chat_messages').update({ deleted_at: new Date().toISOString() }).eq('id', id).select().single();
  if (error) return toast('삭제하지 못했습니다: ' + error.message);
  Object.assign(m, data); renderMsgs(false);
}

/* ---------- 실시간 수신 ---------- */
function onChatMessage(type, row) {
  if (!row || row.workspace_id !== activeWs) return;
  const mine = row.author_id === user?.id;
  if (chatMode && row.room_id === chatRoomId) {
    const i = chatMsgs.findIndex(m => m.id === row.id);
    if (i >= 0) chatMsgs[i] = row; else if (type === 'INSERT') chatMsgs.push(row);
    renderMsgs(false);
    if (type === 'INSERT' && !mine) markRead();
    return;
  }
  if (type !== 'INSERT' || mine || row.deleted_at) return;
  const u = chatUnread[row.room_id] || { unread: 0, mentions: 0 };
  u.unread++; if ((row.mentions || []).includes(user.id)) u.mentions++;
  chatUnread[row.room_id] = u;
  const known = chatRooms.find(r => r.id === row.room_id);
  if (!known && chatMode) loadRooms().then(renderRoomList);
  updateChatBadge();
  const isDm = (known?.kind || chatRoomKinds[row.room_id] || 'dm') === 'dm';
  if ((row.mentions || []).includes(user.id) || isDm) {
    const refs = [], preview = tokensToText(row.body || '', refs).slice(0, 40) || '사진·파일';
    toast(`${memberNames[row.author_id] || '구성원'}${isDm ? ' (1:1)' : ' (멘션)'}: ${preview}`);
  }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && chatMode && chatRoomId) markRead(); });
