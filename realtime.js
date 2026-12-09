// TEAMNOTE 실시간 갱신 (Supabase Realtime)
// - 같은 워크스페이스의 문서 생성·수정·삭제를 새로고침 없이 반영
// - 지금 같은 문서를 보고 있는 구성원 표시(presence)
// - 두 사람이 동시에 고치면 몰래 덮어쓰지 않고 어느 쪽을 남길지 묻기
let rtChannel = null, rtWs = null, rtEverSubscribed = false, presenceState = {}, memberNames = {};
let onlineSince = new Date().toISOString(), lastLocalEdit = 0, savingNow = false, deletingId = null;

let myDisplayName = '';   // TEAMNOTE에서 바꾼 내 이름 (없으면 카카오·Google 계정 이름)
function accountName() {
  const m = user?.user_metadata || {};
  return m.full_name || m.name || m.nickname || (user?.email || '').split('@')[0] || '사용자';
}
function myName() {
  if (myDisplayName) return myDisplayName;
  const m = user?.user_metadata || {};
  return m.full_name || m.name || m.nickname || (user?.email || '').split('@')[0] || '사용자';
}
async function loadMemberNames() {
  const { data } = await sb.rpc('workspace_member_list', { target_workspace: activeWs });
  memberNames = {};
  (data || []).forEach(m => { memberNames[m.user_id] = m.display_name; });
}
const whoName = id => (id && id === user?.id) ? '내가' : (memberNames[id] ? memberNames[id] + '님이' : '다른 구성원이');

function startRealtime() {
  if (!sb || !user || !activeWs) return;
  if (rtChannel && rtWs === activeWs) return;
  stopRealtime();
  rtWs = activeWs; rtEverSubscribed = false;
  const ws = activeWs, filter = 'workspace_id=eq.' + ws;
  // 실시간 연결에 실패해도 문서 작업은 계속 가능해야 하므로 오류를 삼킴
  try { connectChannel(ws, filter); } catch (e) { console.warn('실시간 연결 실패', e); rtChannel = null; rtWs = null; }
}
function connectChannel(ws, filter) {
  rtChannel = sb.channel('ws-' + ws, { config: { presence: { key: user.id } } })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notes', filter }, p => applyRemote(p.new))
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'notes', filter }, p => applyRemote(p.new))
    // 삭제 이벤트는 필터를 쓸 수 없어 전체를 받되, 내 목록에 있는 문서만 처리
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'notes' }, p => removeRemote(p.old && p.old.id))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'note_shares', filter }, () => onShareChange())
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'note_shares' }, () => onShareChange())
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'note_comments', filter }, p => onCommentChange('INSERT', p.new))
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'note_comments', filter }, p => onCommentChange('UPDATE', p.new))
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'note_comments' }, p => onCommentChange('DELETE', p.old))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'staff_projects', filter }, () => onStaffChange())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'staff_members', filter }, () => onStaffChange())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'staff_assignments', filter }, () => onStaffChange())
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'staff_assignments' }, () => onStaffChange())
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages', filter }, p => onChatMessage('INSERT', p.new))
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_messages', filter }, p => onChatMessage('UPDATE', p.new))
    .on('presence', { event: 'sync' }, () => { presenceState = rtChannel ? rtChannel.presenceState() : {}; renderPresence(); renderOnline(); })
    .subscribe(status => {
      if (status !== 'SUBSCRIBED') return;
      trackPresence();
      if (rtEverSubscribed) syncFromServer(); // 연결이 끊겼다 다시 붙으면 놓친 변경을 가져옴
      rtEverSubscribed = true;
    });
}
function stopRealtime() {
  try { if (rtChannel && sb) sb.removeChannel(rtChannel); } catch (e) {}
  rtChannel = null; rtWs = null; presenceState = {}; renderPresence(); renderOnline();
}
function trackPresence() {
  if (!rtChannel) return;
  // 어디를 보고 있는지(문서·채팅·인력운영)만 알림. 문서 제목은 보내지 않고, 받는 쪽이 볼 수 있는 문서만 제목을 표시
  const mode = (typeof chatMode !== 'undefined' && chatMode) ? 'chat' : (typeof staffMode !== 'undefined' && staffMode) ? 'staff' : 'doc';
  const r = rtChannel.track({ name: myName(), note: mode === 'doc' ? (selected || null) : null, mode, since: onlineSince });
  if (r && r.catch) r.catch(() => {});
}

// 지금 이 문서를 보고 있는 다른 구성원
function renderPresence() {
  const box = $('presence');
  if (!box) return;
  const seen = Object.entries(presenceState)
    .filter(([key]) => key !== user?.id)
    .map(([, metas]) => metas[metas.length - 1])
    .filter(m => m && selected && m.note === selected);
  const colors = ['#3977d5', '#0e8a7e', '#c2410c', '#7c3aed', '#be185d', '#15803d'];
  const color = s => colors[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % colors.length];
  box.innerHTML = seen.slice(0, 5).map(m => `<span class="avatar" style="background:${color(m.name || '?')}" title="${esc(m.name)}님이 보는 중">${esc((m.name || '?').slice(0, 1))}</span>`).join('')
    + (seen.length > 5 ? `<span class="avatar more">+${seen.length - 5}</span>` : '')
    + (seen.length ? `<span class="presence-label">${seen.length === 1 ? esc(seen[0].name) + '님이' : seen.length + '명이'} 함께 보는 중</span>` : '');
}

// 서버에서 온 문서 한 건을 화면에 반영
function applyRemote(row) {
  if (!row || row.workspace_id !== activeWs) return;
  const n = notes.find(x => x.id === row.id);
  if (!n) {
    if (row.id === deletingId) return;
    if (typeof notifyNewNote === 'function') notifyNewNote(row);
    notes.unshift({ ...row, is_starred: false, _base: row.updated_at });
    renderFolders(); renderList();
    return;
  }
  if (typeof notifyNewNote === 'function') notifyNewNote(row, n.title, n.is_shared);
  n.is_shared = row.is_shared; n.owner_id = row.owner_id;
  // 이미 갖고 있는 것보다 오래된 소식이면 무시
  if (Date.parse(row.updated_at) <= Date.parse(n.updated_at)) { renderList(); return; }
  const open = n.id === selected && !!ed;
  // 내용이 같으면(내 저장이 되돌아온 경우 포함) 기준 시각만 맞춤
  if (row.title === n.title && row.body === n.body && row.folder === n.folder) {
    n.updated_at = n._base = row.updated_at; n.updated_by = row.updated_by;
    if (open && $('noteEdited')) $('noteEdited').textContent = editedLabel(n);
    renderList(); return;
  }
  if (open && (timer || savingNow || Date.now() - lastLocalEdit < 1500)) { n._remote = row; showConflict(n); return; }
  Object.assign(n, { title: row.title, body: row.body, folder: row.folder, updated_at: row.updated_at, updated_by: row.updated_by, _base: row.updated_at });
  if (open) { refreshOpenNote(n); $('saveStatus').textContent = whoName(row.updated_by) + ' 방금 수정했습니다'; }
  renderFolders(); renderList();
}

function removeRemote(id) {
  if (!id || id === deletingId) return;
  const n = notes.find(x => x.id === id);
  if (!n) return;
  notes = notes.filter(x => x.id !== id);
  if (selected === id) { clearTimeout(timer); timer = null; selected = null; blank(); toast('다른 구성원이 이 문서를 삭제했습니다.'); }
  renderList();
}

// 열려 있는 문서를 커서 위치를 지키며 새 내용으로 바꿈
function refreshOpenNote(n) {
  const t = $('noteTitle');
  if (t) t.value = n.title || '';
  const f = $('noteFolder');
  if (f) {
    if (![...f.options].some(o => o.value === n.folder)) { const o = document.createElement('option'); o.value = o.textContent = n.folder; f.appendChild(o); }
    f.value = n.folder;
  }
  if (ed) {
    const { from, to } = ed.state.selection;
    ed.commands.setContent(toEditorHTML(n.body), false);
    const max = ed.state.doc.content.size;
    try { ed.commands.setTextSelection({ from: Math.min(from, max), to: Math.min(to, max) }); } catch (e) {}
  }
  const ed2 = $('noteEdited');
  if (ed2) ed2.textContent = editedLabel(n);
}
function editedLabel(n) {
  const who = n.updated_by && memberNames[n.updated_by];
  return (n.created_at ? '작성 ' + dayTime(n.created_at) + ' · ' : '') + '수정 ' + dayTime(n.updated_at) + (who ? ' · ' + who : '');
}

// 동시 수정 충돌 안내
function showConflict(n) {
  if (n.id !== selected || !n._remote) return;
  let bar = $('conflictBar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'conflictBar'; bar.className = 'conflict-bar'; bar.setAttribute('role', 'alert');
    $('editorWrap').prepend(bar);
  }
  bar.innerHTML = `<span><b>${esc(whoName(n._remote.updated_by))} 이 문서를 방금 수정했습니다.</b> 어느 내용을 남길까요?</span><div class="conflict-actions"><button class="secondary" id="cfKeep">내 내용으로 덮어쓰기</button><button id="cfLoad">최신 내용 불러오기</button></div>`;
  $('saveStatus').textContent = '동시 수정 확인 필요';
  $('cfLoad').onclick = () => {
    clearTimeout(timer); timer = null;
    const r = n._remote; n._remote = null;
    Object.assign(n, { title: r.title, body: r.body, folder: r.folder, updated_at: r.updated_at, updated_by: r.updated_by, _base: r.updated_at });
    bar.remove(); refreshOpenNote(n); renderFolders(); renderList();
    $('saveStatus').textContent = '최신 내용을 불러왔습니다';
  };
  $('cfKeep').onclick = () => {
    const r = n._remote; n._remote = null;
    n._base = r.updated_at; n.updated_at = r.updated_at;
    bar.remove(); queueSave();
  };
}

// 탭으로 돌아왔거나 다시 연결됐을 때 놓친 변경 가져오기
async function syncFromServer() {
  if (!sb || !activeWs) return;
  const ws = activeWs;
  const { data, error } = await sb.from('notes').select('*').eq('workspace_id', ws);
  if (error || !data || ws !== activeWs) return;
  const ids = new Set(data.map(r => r.id));
  notes.filter(n => n.workspace_id === ws && !ids.has(n.id)).map(n => n.id).forEach(removeRemote);
  data.forEach(applyRemote);
}

/* ---------- 접속 중인 사용자 ---------- */
// presence 키는 사용자 id. 같은 사람이 여러 탭으로 접속해도 한 명으로 셈
function onlineUsers() {
  return Object.entries(presenceState).map(([id, metas]) => ({ id, ...(metas[metas.length - 1] || {}) }))
    .sort((a, b) => (a.id === user?.id ? -1 : b.id === user?.id ? 1 : String(a.name).localeCompare(String(b.name), 'ko')));
}
const isOnline = id => !!(presenceState[id] && presenceState[id].length);
function whereLabel(o) {
  if (o.mode === 'chat') return '채팅 중';
  if (o.mode === 'staff') return '인력운영 보는 중';
  if (o.note) { const n = notes.find(x => x.id === o.note); return n ? `「${n.title || '제목 없음'}」 보는 중` : '문서 보는 중'; }
  return '문서 목록';
}
function renderOnline() {
  const nav = $('onlineNav'); if (!nav) return;
  if (!sb || !user) { nav.hidden = true; return; }
  const list = onlineUsers(), n = list.length || 1;
  nav.hidden = false;
  $('onlineCount').textContent = n;
  nav.setAttribute('aria-label', `접속 중 ${n}명, 목록 보기`);
  if ($('onlineList')) drawOnlineList();
  if (typeof chatMode !== 'undefined' && chatMode && typeof renderRoomList === 'function') renderRoomList();
}
function openOnline() {
  openModal(`<h3>접속 중인 구성원</h3><p class="muted">${esc(workspaces.find(w => w.id === activeWs)?.name || '')} 워크스페이스에 지금 접속한 사람입니다. 실시간으로 바뀝니다.</p><div id="onlineList"></div><div class="modal-actions"><button class="secondary" id="onClose">닫기</button></div>`);
  $('onClose').onclick = closeModal;
  drawOnlineList();
}
function drawOnlineList() {
  const box = $('onlineList'); if (!box) return;
  const list = onlineUsers();
  const offline = Object.keys(memberNames).filter(id => !isOnline(id) && id !== user?.id);
  box.innerHTML = (list.length ? list : [{ id: user?.id, name: myName(), mode: 'doc' }]).map(o => `<div class="member-row"><span class="online-dot" aria-hidden="true"></span><div class="member-who"><b>${esc(o.id === user?.id ? myName() + ' (나)' : (memberNames[o.id] || o.name || '구성원'))}</b><small>${esc(whereLabel(o))}</small></div>${o.id !== user?.id && typeof openChat === 'function' ? `<button class="secondary" data-dmto="${esc(o.id)}">1:1 대화</button>` : ''}</div>`).join('')
    + (offline.length ? `<h4>접속하지 않음 ${offline.length}명</h4><p class="muted">${offline.map(id => esc(memberNames[id])).join(', ')}</p>` : '');
  box.querySelectorAll('[data-dmto]').forEach(b => b.onclick = async () => {
    const { data, error } = await sb.rpc('get_dm_room', { target_workspace: activeWs, other_user: b.dataset.dmto });
    if (error) return toast('대화를 열 수 없습니다: ' + error.message);
    closeModal(); await openChat(true); await loadRooms(); renderRoomList(); openRoom(data);
  });
}
