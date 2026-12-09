// TEAMNOTE 문서 공유 — 개인 폴더(본인만), 사람별 공유(보기·편집), 작성일·수정일
let noteShares = [];   // 내가 공유받은 것 + 내 문서를 다른 사람에게 공유한 것
const isPersonalFolder = f => { const s = String(f || ''); return s === '개인' || s.startsWith('개인/'); };
const sharingReady = () => !!sb && dbVersion !== null && dbVersion >= 17;
const myRole = () => workspaces.find(w => w.id === activeWs)?.role;
const isMine = n => !sb || n.owner_id === user?.id;
const myShare = n => noteShares.find(s => s.note_id === n.id && s.user_id === user?.id);
const sharesOf = id => noteShares.filter(s => s.note_id === id && s.user_id !== user?.id);
// 다른 사람의 비공개 문서인데 나에게 공유된 것
const sharedToMe = n => !!sb && !isMine(n) && !n.is_shared && !!myShare(n);

async function loadShares() {
  noteShares = [];
  if (!sharingReady()) return;
  const { data } = await sb.from('note_shares').select('*').eq('workspace_id', activeWs);
  noteShares = data || [];
}
function canEditNote(n) {
  if (!sb) return true;
  if (!n || myRole() === 'viewer') return false;
  return isMine(n) || n.is_shared || !!myShare(n)?.can_edit;
}
// 목록에 보이는 공유 상태
function shareLabel(n) {
  if (!sb) return isPersonalFolder(n.folder) ? '개인' : n.is_shared ? '공유' : '비공개';
  if (sharedToMe(n)) return `공유받음 · ${myShare(n).can_edit ? '편집' : '보기'}`;
  if (n.is_shared) return '전체 공유';
  const k = sharesOf(n.id).length;
  if (k) return `${k}명 공유`;
  return isPersonalFolder(n.folder) ? '개인' : '비공개';
}

/* ---------- 작성일 · 수정일 ---------- */
const pad = v => String(v).padStart(2, '0');
function dayTime(v) {
  if (!v) return '';
  const d = new Date(v);
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function shortDay(v) {
  if (!v) return '';
  const d = new Date(v), now = new Date();
  return d.getFullYear() === now.getFullYear() ? `${d.getMonth() + 1}.${d.getDate()}` : `${String(d.getFullYear()).slice(2)}.${d.getMonth() + 1}.${d.getDate()}`;
}
function noteDates(n) {
  return [n.created_at ? `작성 ${shortDay(n.created_at)}` : '', n.updated_at ? `수정 ${shortDay(n.updated_at)}` : ''].filter(Boolean).join(' · ');
}
const shareTagClass = n => sharedToMe(n) ? 'in' : n.is_shared ? 'all' : 'priv';
function paintShareTag(n) {
  const t = $('noteShareTag'); if (!t || !n || n.id !== selected) return;
  t.textContent = shareLabel(n); t.className = 'share-tag ' + shareTagClass(n);
}

/* ---------- 공유 설정 창 ---------- */
async function openShareDialog() {
  const n = notes.find(x => x.id === selected); if (!n) return;
  if (!sb) return localShareDialog(n);
  if (!sharingReady()) { if (needDb()) return; }
  const admin = ['owner', 'admin'].includes(myRole());
  if (!isMine(n)) {
    if (sharedToMe(n)) return sharedInfoDialog(n);
    if (!admin) return toast('공유 설정은 작성자나 관리자만 바꿀 수 있습니다.');
    return adminShareDialog(n);
  }
  const { data: members } = await sb.rpc('workspace_member_list', { target_workspace: activeWs });
  const others = (members || []).filter(m => m.user_id !== user.id);
  const cur = Object.fromEntries(sharesOf(n.id).map(s => [s.user_id, s.can_edit ? 'edit' : 'view']));
  const personal = isPersonalFolder(n.folder);
  const roleName = { owner: '소유자', admin: '관리자', member: '멤버', viewer: '보기 전용' };
  openModal(`<h3>문서 공유</h3>
    <p class="muted" style="margin-top:-4px">「${esc(n.title || '제목 없음')}」 · ${esc(fmtFolder(n.folder))}</p>
    <h4>워크스페이스 전체</h4>
    <label class="check share-all"><input type="checkbox" id="shAll" ${n.is_shared ? 'checked' : ''} ${personal ? 'disabled' : ''}> 모든 구성원에게 공유 (누구나 보고 편집)</label>
    ${personal ? '<p class="muted" style="font-size:12px">개인 폴더 문서는 나만 볼 수 있습니다. 아래에서 사람을 골라 공유하세요. 전체 공유하려면 다른 폴더로 옮겨 주세요.</p>' : ''}
    <h4>사람별 공유 <small class="muted" id="shCount"></small></h4>
    <div class="share-list" id="shList">${others.length ? others.map(m => {
      const v = cur[m.user_id] || '', viewer = m.role === 'viewer';
      return `<div class="share-row"><div class="member-who"><b>${esc(m.display_name)}</b><small>${esc(m.email || '')} · ${roleName[m.role] || m.role}</small></div>
        <select data-uid="${esc(m.user_id)}" aria-label="${esc(m.display_name)} 공유 권한"><option value="">공유 안 함</option><option value="view" ${v === 'view' ? 'selected' : ''}>보기</option>${viewer ? '' : `<option value="edit" ${v === 'edit' ? 'selected' : ''}>편집</option>`}</select></div>`;
    }).join('') : '<p class="muted">이 워크스페이스에 다른 구성원이 없습니다. 먼저 구성원을 초대해 주세요.</p>'}</div>
    <p class="muted" style="font-size:12px">보기: 읽기와 댓글만 · 편집: 내용 수정과 첨부까지. 폴더 이동·삭제·공유 설정은 작성자만 할 수 있습니다. 보기 전용 구성원에게는 보기만 줄 수 있습니다.</p>
    <div class="modal-actions"><button class="secondary" id="shCancel">취소</button><button id="shSave">저장</button></div>`);
  $('modal').classList.add('wide');
  const sync = () => {
    const all = $('shAll').checked;
    $('shList').classList.toggle('dim', all);
    $('shList').querySelectorAll('select').forEach(s => s.disabled = all);
    const k = [...$('shList').querySelectorAll('select')].filter(s => s.value).length;
    $('shCount').textContent = all ? '· 전체 공유 중에는 모든 구성원이 보고 편집합니다' : k ? `· ${k}명` : '';
  };
  $('shAll').onchange = sync;
  $('shList').querySelectorAll('select').forEach(s => s.onchange = sync);
  sync();
  $('shCancel').onclick = closeModal;
  $('shSave').onclick = async () => {
    $('shSave').disabled = true;
    const want = Object.fromEntries([...$('shList').querySelectorAll('select')].map(s => [s.dataset.uid, s.value]));
    const adds = [], ups = [], dels = [];
    Object.entries(want).forEach(([uid, v]) => {
      if (!v && cur[uid]) dels.push(uid);
      else if (v && !cur[uid]) adds.push({ note_id: n.id, user_id: uid, workspace_id: activeWs, can_edit: v === 'edit' });
      else if (v && cur[uid] !== v) ups.push([uid, v === 'edit']);
    });
    try {
      if (adds.length) { const { error } = await sb.from('note_shares').insert(adds); if (error) throw error; }
      for (const [uid, ce] of ups) { const { error } = await sb.from('note_shares').update({ can_edit: ce }).eq('note_id', n.id).eq('user_id', uid); if (error) throw error; }
      if (dels.length) { const { error } = await sb.from('note_shares').delete().eq('note_id', n.id).in('user_id', dels); if (error) throw error; }
      const all = $('shAll').checked && !personal;
      if (all !== !!n.is_shared) {
        const { data, error } = await sb.from('notes').update({ is_shared: all }).eq('id', n.id).select('is_shared,updated_at,updated_by');
        if (error) throw error;
        if (data?.[0]) { n.is_shared = data[0].is_shared; n.updated_at = n._base = data[0].updated_at; n.updated_by = data[0].updated_by; }
      }
    } catch (e) { $('shSave').disabled = false; return toast('공유 설정을 저장하지 못했습니다: ' + e.message); }
    await loadShares();
    closeModal(); selectNote(n.id);
    const k = sharesOf(n.id).length;
    toast(n.is_shared ? '모든 구성원에게 공유했습니다.' : k ? `${k}명에게 공유했습니다.` : '나만 볼 수 있는 문서로 설정했습니다.');
  };
}
function sharedInfoDialog(n) {
  const s = myShare(n);
  openModal(`<h3>공유받은 문서</h3>
    <p>「${esc(n.title || '제목 없음')}」</p>
    <p class="muted">작성자: <b>${esc(memberNames[n.owner_id] || '구성원')}</b> · 내 권한: <b>${s.can_edit ? '편집' : '보기'}</b>${myRole() === 'viewer' && s.can_edit ? ' (보기 전용 구성원이라 보기만 가능)' : ''}<br>공유받은 날: ${esc(dayTime(s.created_at))}</p>
    <div class="modal-actions"><button class="ghost danger" id="shLeave" style="margin-right:auto">공유 목록에서 빠지기</button><button class="secondary" id="shClose">닫기</button></div>`);
  $('shClose').onclick = closeModal;
  $('shLeave').onclick = async () => {
    if (!confirm('이 문서를 더 이상 보지 않을까요? 다시 보려면 작성자가 다시 공유해야 합니다.')) return;
    const { error } = await sb.from('note_shares').delete().eq('note_id', n.id).eq('user_id', user.id);
    if (error) return toast('빠지지 못했습니다: ' + error.message);
    closeModal(); noteShares = noteShares.filter(x => !(x.note_id === n.id && x.user_id === user.id));
    notes = notes.filter(x => x.id !== n.id); selected = null; blank(); renderFolders(); renderList();
    toast('공유 목록에서 빠졌습니다.');
  };
}
// 관리자: 다른 사람 문서의 전체 공유만 끄고 켤 수 있음 (사람별 공유는 작성자만)
function adminShareDialog(n) {
  const personal = isPersonalFolder(n.folder);
  openModal(`<h3>문서 공유 설정</h3><p class="muted">관리자는 전체 공유만 바꿀 수 있습니다. 사람별 공유는 작성자(${esc(memberNames[n.owner_id] || '구성원')})가 정합니다.</p>
    <label class="check"><input type="checkbox" id="shAll" ${n.is_shared ? 'checked' : ''} ${personal ? 'disabled' : ''}> 모든 구성원에게 공유</label>
    <div class="modal-actions"><button class="secondary" id="shCancel">취소</button><button id="shSave">저장</button></div>`);
  $('shCancel').onclick = closeModal;
  $('shSave').onclick = async () => {
    const all = $('shAll').checked;
    const { error } = await sb.from('notes').update({ is_shared: all }).eq('id', n.id);
    if (error) return toast(error.message);
    n.is_shared = all; closeModal(); selectNote(n.id); toast('공유 설정을 저장했습니다.');
  };
}
function localShareDialog(n) {
  openModal(`<h3>문서 공유 설정</h3><p class="muted">로컬 데모 모드에서는 이 기기에만 저장됩니다. 사람별 공유는 클라우드 모드에서 쓸 수 있습니다.</p>
    <label class="check"><input type="checkbox" id="shAll" ${n.is_shared ? 'checked' : ''} ${isPersonalFolder(n.folder) ? 'disabled' : ''}> 워크스페이스 구성원에게 공유</label>
    <div class="modal-actions"><button class="secondary" id="shCancel">취소</button><button id="shSave">저장</button></div>`);
  $('shCancel').onclick = closeModal;
  $('shSave').onclick = () => { n.is_shared = $('shAll').checked && !isPersonalFolder(n.folder); saveLocal(); closeModal(); selectNote(n.id); toast('공유 설정을 저장했습니다.'); };
}

/* ---------- 실시간: 공유가 바뀌면 문서 목록을 다시 맞춤 ---------- */
let shareSyncTimer = null;
function onShareChange() {
  clearTimeout(shareSyncTimer);
  shareSyncTimer = setTimeout(async () => {
    await loadShares();
    if (typeof syncFromServer === 'function') await syncFromServer();
    renderFolders(); renderList();
    paintShareTag(notes.find(n => n.id === selected));
  }, 300);
}
