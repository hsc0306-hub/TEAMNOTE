// TEAMNOTE 구성원 관리와 초대 링크
// 흐름: 관리자가 초대 링크 생성 → 링크를 받은 사람이 열고 로그인/가입 → 자동으로 워크스페이스 참여
const INVITE_KEY = 'teamnote_pending_invite';
const ROLE_LABEL = { owner: '소유자', admin: '관리자', member: '편집자', viewer: '보기 전용' };
const ROLE_HINT = { admin: '구성원 초대·관리 가능', member: '문서 작성·편집', viewer: '읽기만 가능' };
const INVITE_STATUS = { expired: '초대 링크가 만료되었습니다. 초대한 사람에게 새 링크를 요청하세요.', used_up: '이미 사용된 초대 링크입니다.', not_found: '초대 링크를 찾을 수 없습니다. 취소되었을 수 있습니다.' };
let lastInviteLink = '';

// 주소의 ?invite=… 를 보관(로그인·가입·카카오 이동을 거쳐도 유지)하고 주소창에서는 지움
function captureInviteFromUrl() {
  const p = new URLSearchParams(location.search), t = p.get('invite');
  if (!t) return;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t)) localStorage.setItem(INVITE_KEY, t.toLowerCase());
  p.delete('invite');
  const q = p.toString();
  history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash);
}
const pendingInvite = () => localStorage.getItem(INVITE_KEY);

async function showInviteBanner() {
  const t = pendingInvite(), el = $('inviteBanner');
  if (!t || !sb || !el) return;
  const { data, error } = await sb.rpc('get_invite_info', { invite_token: t });
  const r = data && data[0];
  el.style.display = 'block';
  if (error || !r) { el.textContent = '초대 정보를 확인하지 못했습니다. 로그인 후 다시 시도됩니다.'; return; }
  if (r.status !== 'ok') { el.classList.add('warn'); el.textContent = INVITE_STATUS[r.status] || '사용할 수 없는 초대입니다.'; localStorage.removeItem(INVITE_KEY); return; }
  el.innerHTML = `<b>${esc(r.workspace_name)}</b> 워크스페이스에 <b>${esc(ROLE_LABEL[r.role] || r.role)}</b>(으)로 초대받았습니다.<br>로그인하거나 가입하면 바로 참여됩니다.`;
}

// 로그인된 상태에서 보관된 초대를 수락. 참여한 워크스페이스 id를 돌려줌
async function acceptPendingInvite() {
  const t = pendingInvite();
  if (!t || !sb) return null;
  localStorage.removeItem(INVITE_KEY);
  const { data, error } = await sb.rpc('accept_invite', { invite_token: t });
  if (error) { toast('초대 참여 실패: ' + error.message); return null; }
  return data;
}

function inviteLink(token) { return location.origin + location.pathname + '?invite=' + token; }
function fmtDate(v) { return new Date(v).toLocaleString('ko-KR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); }

async function openMembers() {
  if (!sb) return toast('구성원·초대는 Supabase에 연결된 클라우드 모드에서 쓸 수 있습니다.');
  if (needDb()) return;
  const ws = workspaces.find(w => w.id === activeWs), my = ws?.role, manage = my === 'owner' || my === 'admin';
  openModal('<h3>구성원</h3><p>불러오는 중...</p>');
  const [mem, inv] = await Promise.all([
    sb.rpc('workspace_member_list', { target_workspace: activeWs }),
    manage ? sb.from('workspace_invites').select('*').eq('workspace_id', activeWs).order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
  ]);
  if (mem.error) {
    openModal(`<h3>구성원</h3><p>구성원 정보를 불러오지 못했습니다: ${esc(mem.error.message)}</p><p>Supabase SQL Editor에서 <b>supabase_update.sql</b>을 실행했는지 확인해 주세요.</p><div class="modal-actions"><button class="secondary" id="mClose">닫기</button></div>`);
    $('mClose').onclick = closeModal; return;
  }
  const members = mem.data || [], invites = (inv.data || []);
  const assignable = my === 'owner' ? ['admin', 'member', 'viewer'] : ['member', 'viewer'];
  const canManage = m => manage && m.user_id !== user.id && m.role !== 'owner' && (my === 'owner' || m.role !== 'admin');
  const rows = members.map(m => {
    const me = m.user_id === user.id;
    const role = canManage(m)
      ? `<select class="role-select" data-role="${esc(m.user_id)}" aria-label="${esc(m.display_name)} 역할">${assignable.map(r => `<option value="${r}" ${r === m.role ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('')}</select>`
      : `<span class="role-tag">${esc(ROLE_LABEL[m.role] || m.role)}</span>`;
    const act = canManage(m) ? `<button class="ghost danger" data-remove="${esc(m.user_id)}" data-name="${esc(m.display_name)}">내보내기</button>`
      : (me && m.role !== 'owner' ? `<button class="ghost danger" id="leaveWs">나가기</button>` : '');
    return `<div class="member-row"><div class="member-who"><b>${typeof isOnline === 'function' && isOnline(m.user_id) ? '<span class="online-dot" title="접속 중" aria-label="접속 중"></span>' : ''}${esc(m.display_name)}${me ? ' (나)' : ''}</b><small>${esc(m.email || '이메일 없음')}</small></div>${role}${act}</div>`;
  }).join('');
  const now = Date.now();
  const invRows = invites.map(i => {
    const dead = new Date(i.expires_at) < now || (i.max_uses && i.uses >= i.max_uses);
    return `<div class="member-row ${dead ? 'dead' : ''}"><div class="member-who"><b>${esc(ROLE_LABEL[i.role])} · ${esc(i.email || '링크를 받은 누구나')}</b><small>${dead ? '사용 불가' : '만료 ' + fmtDate(i.expires_at)} · 사용 ${i.uses}${i.max_uses ? '/' + i.max_uses : ''}회</small></div>${dead ? '' : `<button class="secondary" data-copy="${esc(i.token)}">링크 복사</button>`}<button class="ghost danger" data-revoke="${esc(i.id)}">${dead ? '삭제' : '취소'}</button></div>`;
  }).join('');
  const inviteForm = manage ? `
    <h4>초대 링크 만들기</h4>
    <div class="invite-form">
      <label>역할<select id="invRole">${assignable.map(r => `<option value="${r}" ${r === 'member' ? 'selected' : ''}>${ROLE_LABEL[r]} — ${ROLE_HINT[r]}</option>`).join('')}</select></label>
      <label>이메일 제한 (선택)<input id="invEmail" type="email" placeholder="비우면 링크를 받은 누구나 참여"></label>
      <label>유효 기간<select id="invDays"><option value="1">1일</option><option value="7" selected>7일</option><option value="30">30일</option></select></label>
      <label class="check"><input type="checkbox" id="invOnce" checked> 한 번만 사용</label>
    </div>
    <div class="modal-actions" style="margin-top:4px"><button id="invCreate">초대 링크 만들기</button></div>
    <div id="invResult" class="invite-result" style="display:${lastInviteLink ? 'block' : 'none'}"><input id="invLink" readonly value="${esc(lastInviteLink)}" aria-label="초대 링크"><div class="modal-actions" style="margin-top:6px"><button class="secondary" id="invShare">공유</button><button id="invCopy">복사</button></div></div>
    ${invites.length ? `<h4>만든 초대 (${invites.length})</h4>${invRows}` : ''}` : '<p class="muted">초대와 역할 변경은 소유자·관리자만 할 수 있습니다.</p>';
  openModal(`<h3>${esc(ws?.name || '워크스페이스')} 구성원 ${members.length}명</h3>${rows}${inviteForm}<div class="modal-actions"><button class="secondary" id="mClose">닫기</button></div>`);
  $('modal').classList.add('wide');
  $('mClose').onclick = () => { lastInviteLink = ''; closeModal(); };
  document.querySelectorAll('[data-role]').forEach(s => s.onchange = async () => {
    const { error } = await sb.rpc('set_member_role', { target_workspace: activeWs, target_user: s.dataset.role, new_role: s.value });
    toast(error ? '역할 변경 실패: ' + error.message : '역할을 바꿨습니다.'); openMembers();
  });
  document.querySelectorAll('[data-remove]').forEach(b => b.onclick = async () => {
    if (!confirm(`${b.dataset.name} 님을 이 워크스페이스에서 내보낼까요? 이 공간의 문서를 더 이상 볼 수 없게 됩니다.`)) return;
    const { data, error } = await sb.from('workspace_members').delete().eq('workspace_id', activeWs).eq('user_id', b.dataset.remove).select();
    toast(error ? error.message : (data && data.length ? '내보냈습니다.' : '권한이 없어 내보내지 못했습니다.')); openMembers();
  });
  if ($('leaveWs')) $('leaveWs').onclick = async () => {
    if (!confirm('이 워크스페이스에서 나갈까요? 다시 들어오려면 새 초대가 필요합니다.')) return;
    await flushSave();
    const { data, error } = await sb.from('workspace_members').delete().eq('workspace_id', activeWs).eq('user_id', user.id).select();
    if (error || !data?.length) return toast(error ? error.message : '나가지 못했습니다.');
    localStorage.removeItem(ACTIVE_KEY); location.reload();
  };
  document.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copyText(inviteLink(b.dataset.copy)));
  document.querySelectorAll('[data-revoke]').forEach(b => b.onclick = async () => {
    const { error } = await sb.from('workspace_invites').delete().eq('id', b.dataset.revoke);
    toast(error ? error.message : '초대를 취소했습니다. 이 링크로는 더 이상 참여할 수 없습니다.'); openMembers();
  });
  if (!manage) return;
  $('invCreate').onclick = async () => {
    const email = $('invEmail').value.trim().toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast('이메일 형식을 확인해 주세요.');
    $('invCreate').disabled = true;
    const { data, error } = await sb.from('workspace_invites').insert({
      workspace_id: activeWs, role: $('invRole').value, email: email || null,
      expires_at: new Date(Date.now() + +$('invDays').value * 864e5).toISOString(),
      max_uses: $('invOnce').checked ? 1 : null,
    }).select().single();
    if (error) { $('invCreate').disabled = false; return toast('초대 링크를 만들지 못했습니다: ' + error.message); }
    lastInviteLink = inviteLink(data.token);
    await openMembers();
    copyText(lastInviteLink);
  };
  if ($('invCopy')) $('invCopy').onclick = () => copyText($('invLink').value);
  if ($('invShare')) {
    if (!navigator.share) $('invShare').style.display = 'none';
    $('invShare').onclick = () => navigator.share({ title: 'TEAMNOTE 초대', text: `${ws?.name || ''} 워크스페이스에 초대합니다.`, url: $('invLink').value }).catch(() => {});
  }
}

function copyText(t) {
  const done = () => toast('초대 링크를 복사했습니다. 카카오톡·메일 등으로 보내세요.');
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(t).then(done).catch(fallback); else fallback();
  function fallback() { const i = $('invLink'); if (i) { i.value = t; i.select(); } toast('링크를 선택했습니다. 길게 눌러(Ctrl+C) 복사하세요.'); }
}

/* ---------- 워크스페이스 삭제 (소유자만) ---------- */
async function removeWorkspaceFiles(wsId) {
  // 저장소 경로: <워크스페이스>/<문서>/<파일>. 볼 수 있는 문서의 첨부를 모두 지움
  if (!sb) return 0;
  let removed = 0;
  try {
    const { data: dirs } = await sb.storage.from('attachments').list(wsId, { limit: 1000 });
    for (const d of (dirs || []).filter(x => x.name)) {
      const dir = `${wsId}/${d.name}`;
      const { data: files } = await sb.storage.from('attachments').list(dir, { limit: 1000 });
      const paths = (files || []).filter(f => f.name && f.id !== null).map(f => `${dir}/${f.name}`);
      if (paths.length) { const { error } = await sb.storage.from('attachments').remove(paths); if (!error) removed += paths.length; }
    }
    // 인력운영 프로필 사진: <워크스페이스>/staff/<직원>/<파일>
    const { data: people } = await sb.storage.from('attachments').list(`${wsId}/staff`, { limit: 1000 });
    for (const d of (people || []).filter(x => x.name && x.id === null)) {
      const dir = `${wsId}/staff/${d.name}`;
      const { data: files } = await sb.storage.from('attachments').list(dir, { limit: 1000 });
      const paths = (files || []).filter(f => f.name && f.id !== null).map(f => `${dir}/${f.name}`);
      if (paths.length) { const { error } = await sb.storage.from('attachments').remove(paths); if (!error) removed += paths.length; }
    }
  } catch (e) {}
  return removed;
}
function openDeleteWorkspace() {
  const ws = workspaces.find(w => w.id === activeWs);
  if (!ws) return;
  if (sb && ws.role !== 'owner') return toast('워크스페이스는 소유자만 삭제할 수 있습니다. 구성원은 구성원 · 초대에서 나가기를 이용하세요.');
  if (sb && needDb()) return;
  if (!sb && workspaces.length < 2) return toast('데모 모드에서는 마지막 워크스페이스를 삭제할 수 없습니다.');
  const docs = notes.filter(n => n.workspace_id === ws.id).length;
  openModal(`<h3>워크스페이스 삭제</h3>
    <p><b>${esc(ws.name)}</b> 워크스페이스와 그 안의 모든 내용이 <b>영구히 삭제</b>되며 되돌릴 수 없습니다.</p>
    <ul class="del-list"><li>문서 ${docs}개${sb ? '와 댓글·버전 기록·첨부파일' : ''}</li>${sb ? '<li>구성원 연결과 초대 링크 (다른 구성원도 더 이상 볼 수 없음)</li>' : ''}<li>인력운영 데이터 (프로젝트·직원·배정)</li></ul>
    <p>필요한 내용이 있다면 먼저 인력운영 <b>백업 받기</b>나 문서 복사를 해 두세요.</p>
    <label>확인을 위해 워크스페이스 이름 <b>${esc(ws.name)}</b>을(를) 입력하세요<input id="delWsName" autocomplete="off" aria-describedby="delWsHint"></label>
    <small id="delWsHint" class="muted">이름이 정확히 같아야 삭제 버튼이 켜집니다.</small>
    <div class="modal-actions"><button class="secondary" id="delWsCancel">취소</button><button class="danger-fill" id="delWsGo" disabled>영구 삭제</button></div>`);
  $('delWsCancel').onclick = closeModal;
  $('delWsName').oninput = () => { $('delWsGo').disabled = $('delWsName').value !== ws.name; };
  $('delWsName').focus();
  $('delWsGo').onclick = async () => {
    if ($('delWsName').value !== ws.name) return;
    $('delWsGo').disabled = true; $('delWsGo').textContent = '삭제 중...';
    await flushSave();
    const wsId = ws.id;
    if (sb) {
      const files = await removeWorkspaceFiles(wsId);
      const { error } = await sb.rpc('delete_workspace', { target_workspace: wsId, confirm_name: ws.name });
      if (error) { $('delWsGo').disabled = false; $('delWsGo').textContent = '영구 삭제'; return toast('삭제하지 못했습니다: ' + error.message); }
      if (typeof stopRealtime === 'function') stopRealtime();
      localStorage.removeItem(ACTIVE_KEY);
      activeWs = null; selected = null; view = 'all';
      await loadCloud();
      toast(`${ws.name} 워크스페이스를 삭제했습니다.${files ? ` (첨부파일 ${files}개 정리)` : ''}`);
    } else {
      workspaces = workspaces.filter(w => w.id !== wsId);
      notes = notes.filter(n => n.workspace_id !== wsId);
      activeWs = workspaces[0].id; selected = null; view = 'all';
      saveLocal();
      toast(`${ws.name} 워크스페이스를 삭제했습니다.`);
    }
    // 이 워크스페이스에만 쓰던 브라우저 저장값 정리
    ['teamnote_staff_' + wsId, 'teamnote_staff_view_' + wsId].forEach(k => localStorage.removeItem(k));
    try { const f = JSON.parse(localStorage.getItem(FOLDER_KEY) || '{}'); delete f[wsId]; localStorage.setItem(FOLDER_KEY, JSON.stringify(f)); } catch (e) {}
    closeModal();
    if (typeof exitStaff === 'function') exitStaff();
    renderAll();
  };
}

/* ---------- 워크스페이스 이름·설명 변경 (소유자·관리자) ---------- */
function openRenameWorkspace() {
  const ws = workspaces.find(w => w.id === activeWs);
  if (!ws) return;
  if (sb && !['owner', 'admin'].includes(ws.role)) return toast('워크스페이스 이름은 소유자나 관리자만 바꿀 수 있습니다.');
  openModal(`<h3>워크스페이스 이름·설명 변경</h3>
    <p>바꾼 이름은 이 워크스페이스의 모든 구성원에게 보입니다.</p>
    <label>이름<input id="rnName" value="${esc(ws.name)}" maxlength="100" autocomplete="off"></label>
    <label>설명 (선택)<input id="rnDesc" value="${esc(ws.description || '')}" maxlength="200" autocomplete="off"></label>
    <div class="modal-actions"><button class="secondary" id="rnCancel">취소</button><button id="rnSave">저장</button></div>`);
  $('rnCancel').onclick = closeModal;
  $('rnName').focus(); $('rnName').select();
  const save = async () => {
    const name = $('rnName').value.trim(), description = $('rnDesc').value.trim();
    if (!name) return toast('이름을 입력하세요.');
    if (name === ws.name && description === (ws.description || '')) return closeModal();
    $('rnSave').disabled = true;
    if (sb) {
      const { data, error } = await sb.from('workspaces').update({ name, description }).eq('id', ws.id).select('id');
      if (error || !data?.length) { $('rnSave').disabled = false; return toast('바꾸지 못했습니다: ' + (error ? error.message : '권한이 없습니다.')); }
    }
    ws.name = name; ws.description = description;
    if (!sb) saveLocal();
    closeModal(); renderWorkspace();
    if (typeof staffMode !== 'undefined' && staffMode) renderStaff(); else if (selected) selectNote(selected);
    toast('워크스페이스 이름을 바꿨습니다.');
  };
  $('rnSave').onclick = save;
  ['rnName', 'rnDesc'].forEach(id => $(id).onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
}

/* ---------- 내 이름 바꾸기 ---------- */
function renderProfileBtn() {
  const b = $('profileBtn'); if (!b || !user) return;
  b.innerHTML = `👤 ${esc(myName())} <span style="opacity:.7">· 이름 바꾸기</span>`;
}
async function loadMyProfile() {
  myDisplayName = '';
  if (sb && user && dbVersion !== null && dbVersion >= REQUIRED_DB_VERSION) {
    const { data } = await sb.from('user_profiles').select('display_name').eq('user_id', user.id).maybeSingle();
    myDisplayName = data?.display_name || '';
  }
  renderProfileBtn();
}
function openMyProfile() {
  if (needDb()) return;
  const provider = user?.app_metadata?.provider, via = { kakao: '카카오', google: 'Google', email: '이메일' }[provider] || provider || '';
  openModal(`<h3>내 이름</h3>
    <p class="muted">구성원 목록·채팅·알림·접속 중 목록에 보이는 이름입니다. 모든 워크스페이스에 함께 적용됩니다.</p>
    <div class="invite-form">
      <label>이름<input id="myNameInput" value="${esc(myName())}" maxlength="30" autocomplete="name"></label>
      <label>로그인 계정<input value="${esc((user?.email || '') + (via ? ' (' + via + ')' : ''))}" readonly></label>
    </div>
    <p class="muted" style="font-size:12px">비워 두고 저장하면 ${via && via !== '이메일' ? via + ' ' : ''}계정 이름(${esc(accountName())})으로 돌아갑니다.</p>
    <div class="modal-actions"><button class="secondary" id="myNameCancel">취소</button><button id="myNameSave">저장</button></div>`);
  const inp = $('myNameInput'); inp.focus(); inp.select();
  $('myNameCancel').onclick = closeModal;
  const save = async () => {
    const v = inp.value.replace(/\s+/g, ' ').trim();
    if (v.length > 30) return toast('이름은 30자까지 쓸 수 있습니다.');
    $('myNameSave').disabled = true;
    const { data, error } = await sb.rpc('set_my_display_name', { new_name: v });
    if (error) { $('myNameSave').disabled = false; return toast('바꾸지 못했습니다: ' + error.message); }
    myDisplayName = v ? data : '';
    closeModal(); renderProfileBtn();
    toast(`이름을 "${data}"(으)로 바꿨습니다.`);
    try { await loadMemberNames(); } catch (e) {}
    if (typeof trackPresence === 'function') trackPresence();
    renderAll();
  };
  $('myNameSave').onclick = save;
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
}
