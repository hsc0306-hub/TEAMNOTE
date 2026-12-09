// TEAMNOTE 부가 기능: DB 업데이트 확인, 버전 기록, 댓글, 사진·파일 첨부
const REQUIRED_DB_VERSION = 17;
let dbVersion = null, commentsOpen = false, commentList = [], commentCounts = {}, showResolved = false, pendingQuote = '';
const signedCache = {};
const curNote = () => notes.find(n => n.id === selected);
const canEditNow = () => { const n = typeof curNote === 'function' ? curNote() : null; return n && typeof canEditNote === 'function' ? canEditNote(n) : !(sb && workspaces.find(w => w.id === activeWs)?.role === 'viewer'); };
const fmtTime = v => new Date(v).toLocaleString('ko-KR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/* ---------- DB 업데이트 확인 ---------- */
async function checkDbVersion() {
  if (!sb) return;
  const { data, error } = await sb.rpc('teamnote_schema_version');
  dbVersion = error ? 0 : data;
  if (dbVersion < REQUIRED_DB_VERSION) showDbBanner();
}
function needDb() {
  if (sb && dbVersion !== null && dbVersion < REQUIRED_DB_VERSION) { showDbBanner(true); return true; }
  return false;
}
function showDbBanner(flash) {
  let b = $('dbBanner');
  const host = staffMode ? $('staffing') : (typeof chatMode !== 'undefined' && chatMode) ? $('chat') : document.querySelector('main.editor');
  if (b && b.parentNode !== host) { b.remove(); b = null; }
  if (!b) {
    b = document.createElement('div');
    b.id = 'dbBanner'; b.className = 'db-banner'; b.setAttribute('role', 'alert');
    host.prepend(b);
  }
  b.innerHTML = `<div><b>데이터베이스 업데이트가 필요합니다.</b> 즐겨찾기·초대·댓글·버전 기록·첨부·인력운영·채팅은 업데이트 후 사용할 수 있어요.
    <ol><li><a href="https://supabase.com/dashboard" target="_blank" rel="noopener">Supabase 대시보드</a>에서 TEAMNOTE 프로젝트를 엽니다.</li>
    <li>왼쪽 메뉴 <b>SQL Editor</b> → <b>New query</b>를 누릅니다.</li>
    <li><a href="${esc(UPDATE_SQL_URL)}" target="_blank" rel="noopener">supabase_update.sql</a> 내용을 전부 복사해 붙여넣고 <b>Run</b>을 누릅니다.</li>
    <li>이 화면을 새로고침합니다.</li></ol></div><button class="ghost" id="dbBannerClose" aria-label="안내 닫기">닫기</button>`;
  $('dbBannerClose').onclick = () => b.remove();
  if (flash) { b.classList.remove('flash'); void b.offsetWidth; b.classList.add('flash'); b.scrollIntoView({ block: 'nearest' }); }
}

/* ---------- 버전 기록 ---------- */
let verEditor = null;
async function openHistory() {
  if (!sb) return toast('버전 기록은 클라우드 모드에서 쓸 수 있습니다.');
  if (needDb()) return;
  const n = curNote(); if (!n) return;
  await flushSave();
  openModal('<h3>버전 기록</h3><p>불러오는 중...</p>');
  const { data, error } = await sb.from('note_versions').select('id,title,body,folder,edited_by,edited_at,created_at').eq('note_id', n.id).order('created_at', { ascending: false }).limit(100);
  if (error) { openModal(`<h3>버전 기록</h3><p>${esc(error.message)}</p><div class="modal-actions"><button class="secondary" id="vClose">닫기</button></div>`); $('vClose').onclick = closeModal; return; }
  const list = data || [];
  const who = id => memberNames[id] || (id === user?.id ? myName() : '알 수 없음');
  openModal(`<h3>버전 기록 · ${esc(n.title || '제목 없음')}</h3>
    <p>문서가 바뀌기 전 내용이 자동으로 보관됩니다. 같은 사람이 계속 고치면 10분마다, 다른 사람이 고치면 바로 보관돼요.</p>
    ${list.length ? `<div class="ver-list" role="listbox" aria-label="버전 목록">${list.map((v, i) => `<button type="button" class="ver-item" data-v="${i}"><b>${esc(fmtTime(v.edited_at))}</b><span>${esc(who(v.edited_by))} · ${esc(plainText(v.body).replace(/\s+/g, ' ').trim().slice(0, 40) || '(빈 문서)')}</span></button>`).join('')}</div>
    <div class="ver-preview-head" id="verHead">버전을 고르면 내용을 미리 볼 수 있어요.</div><div class="ver-preview" id="verPreview"></div>` : '<p class="muted">아직 보관된 이전 버전이 없습니다. 문서를 고치면 여기에 쌓여요.</p>'}
    <div class="modal-actions"><button class="secondary" id="vClose">닫기</button>${list.length ? '<button id="vRestore" disabled>이 버전으로 되돌리기</button>' : ''}</div>`);
  $('modal').classList.add('wide');
  let pick = null;
  $('vClose').onclick = () => { destroyVer(); closeModal(); };
  document.querySelectorAll('.ver-item').forEach(b => b.onclick = () => {
    document.querySelectorAll('.ver-item').forEach(x => x.classList.toggle('on', x === b));
    pick = list[+b.dataset.v];
    $('verHead').innerHTML = `<b>${esc(pick.title || '제목 없음')}</b> · ${esc(fmtTime(pick.edited_at))} · ${esc(who(pick.edited_by))}`;
    destroyVer();
    verEditor = new window.Tiptap.Editor({ element: $('verPreview'), editable: false, content: toEditorHTML(pick.body), extensions: buildExtensions('') });
    if ($('vRestore')) $('vRestore').disabled = !canEditNow();
  });
  if ($('vRestore')) $('vRestore').onclick = async () => {
    if (!pick || !confirm('이 버전으로 되돌릴까요? 지금 내용도 기록에 남아서 다시 되돌릴 수 있어요.')) return;
    const { data: rows, error: e } = await sb.rpc('restore_note_version', { version_id: pick.id });
    if (e || !rows || !rows[0]) return toast('되돌리지 못했습니다: ' + (e ? e.message : '알 수 없는 오류'));
    const r = rows[0], cur = notes.find(x => x.id === r.id);
    if (cur) {
      clearTimeout(timer); timer = null; cur._remote = null;
      Object.assign(cur, { title: r.title, body: r.body, folder: r.folder, updated_at: r.updated_at, updated_by: r.updated_by, _base: r.updated_at });
      if (cur.id === selected) refreshOpenNote(cur);
      renderFolders(); renderList();
    }
    destroyVer(); closeModal(); toast('선택한 버전으로 되돌렸습니다.');
  };
}
function destroyVer() { if (verEditor) { verEditor.destroy(); verEditor = null; } }

/* ---------- 댓글 ---------- */
async function loadCommentCounts() {
  commentCounts = {};
  if (!sb || dbVersion < REQUIRED_DB_VERSION) return;
  const { data } = await sb.from('note_comments').select('note_id').eq('workspace_id', activeWs).eq('resolved', false);
  (data || []).forEach(r => { commentCounts[r.note_id] = (commentCounts[r.note_id] || 0) + 1; });
}
function updateCommentButton() {
  const b = $('commentBtn'); if (!b) return;
  const c = commentCounts[selected] || 0;
  b.textContent = c ? `댓글 ${c}` : '댓글';
  b.setAttribute('aria-expanded', commentsOpen ? 'true' : 'false');
}
async function toggleComments(force) {
  if (!sb) return toast('댓글은 클라우드 모드에서 쓸 수 있습니다.');
  if (needDb()) return;
  commentsOpen = force !== undefined ? force : !commentsOpen;
  $('commentsPanel').classList.toggle('open', commentsOpen);
  document.body.classList.toggle('comments-open', commentsOpen);
  if (commentsOpen) {
    pendingQuote = '';
    if (ed) { const { from, to, empty } = ed.state.selection; if (!empty) pendingQuote = ed.state.doc.textBetween(from, to, ' ').trim().slice(0, 300); }
    await loadComments();
    setTimeout(() => $('commentInput') && $('commentInput').focus(), 50);
  }
  updateCommentButton();
}
async function loadComments() {
  if (!commentsOpen) return;
  const id = selected;
  if (!id) { commentList = []; renderComments(); return; }
  $('commentList').innerHTML = '<p class="muted">불러오는 중...</p>';
  const { data, error } = await sb.from('note_comments').select('*').eq('note_id', id).order('created_at', { ascending: true });
  if (id !== selected) return;
  if (error) { $('commentList').innerHTML = `<p class="muted">${esc(error.message)}</p>`; return; }
  commentList = data || [];
  renderComments();
}
function renderComments() {
  const panel = $('commentsPanel'); if (!panel) return;
  const n = curNote();
  $('commentsTitle').textContent = n ? `댓글 · ${n.title || '제목 없음'}` : '댓글';
  const open = commentList.filter(c => !c.resolved), done = commentList.filter(c => c.resolved);
  const myRole = workspaces.find(w => w.id === activeWs)?.role;
  const item = c => {
    const mine = c.author_id === user?.id, admin = myRole === 'owner' || myRole === 'admin';
    const name = mine ? myName() + ' (나)' : (memberNames[c.author_id] || '알 수 없음');
    return `<article class="comment ${c.resolved ? 'resolved' : ''}" data-c="${esc(c.id)}">
      <header><b>${esc(name)}</b><time>${esc(fmtTime(c.created_at))}</time></header>
      ${c.quote ? `<blockquote>${esc(c.quote)}</blockquote>` : ''}
      <p>${esc(c.body)}</p>
      <footer><button class="ghost" data-resolve="${esc(c.id)}">${c.resolved ? '다시 열기' : '해결'}</button>${mine || admin ? `<button class="ghost danger" data-del="${esc(c.id)}">삭제</button>` : ''}</footer></article>`;
  };
  $('commentList').innerHTML = (open.length ? open.map(item).join('') : '<p class="muted">아직 댓글이 없습니다. 문장을 선택한 뒤 댓글을 누르면 그 문장을 인용할 수 있어요.</p>')
    + (done.length ? `<button class="ghost show-resolved" id="toggleResolved">${showResolved ? '해결된 댓글 숨기기' : `해결된 댓글 ${done.length}개 보기`}</button>${showResolved ? done.map(item).join('') : ''}` : '');
  $('commentQuote').style.display = pendingQuote ? 'flex' : 'none';
  $('commentQuoteText').textContent = pendingQuote;
  if ($('toggleResolved')) $('toggleResolved').onclick = () => { showResolved = !showResolved; renderComments(); };
  document.querySelectorAll('[data-resolve]').forEach(b => b.onclick = async () => {
    const c = commentList.find(x => x.id === b.dataset.resolve); if (!c) return;
    const { error } = await sb.from('note_comments').update({ resolved: !c.resolved }).eq('id', c.id);
    if (error) return toast(error.message);
    c.resolved = !c.resolved; recount(); renderComments();
  });
  document.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    if (!confirm('이 댓글을 삭제할까요?')) return;
    const { data, error } = await sb.from('note_comments').delete().eq('id', b.dataset.del).select('id');
    if (error || !data?.length) return toast(error ? error.message : '삭제할 권한이 없습니다.');
    commentList = commentList.filter(x => x.id !== b.dataset.del); recount(); renderComments();
  });
}
function recount() {
  if (selected) commentCounts[selected] = commentList.filter(c => !c.resolved).length;
  updateCommentButton(); renderList();
}
async function postComment() {
  const input = $('commentInput'), body = input.value.trim(), n = curNote();
  if (!body || !n) return;
  $('commentSend').disabled = true;
  const { data, error } = await sb.from('note_comments').insert({ note_id: n.id, workspace_id: n.workspace_id, body, quote: pendingQuote || null }).select().single();
  $('commentSend').disabled = false;
  if (error) return toast('댓글을 올리지 못했습니다: ' + error.message);
  input.value = ''; pendingQuote = '';
  if (!commentList.some(c => c.id === data.id)) commentList.push(data);
  recount(); renderComments();
  $('commentList').scrollTop = $('commentList').scrollHeight;
}
// 실시간으로 들어온 댓글 변경
function onCommentChange(type, row) {
  if (!row) return;
  if (type === 'INSERT' && typeof notifyComment === 'function') notifyComment(row);
  if (type === 'DELETE') {
    const had = commentList.some(c => c.id === row.id);
    commentList = commentList.filter(c => c.id !== row.id);
    if (had) { recount(); renderComments(); } else loadCommentCounts().then(() => { updateCommentButton(); renderList(); });
    return;
  }
  if (row.workspace_id !== activeWs) return;
  if (row.note_id === selected) {
    const i = commentList.findIndex(c => c.id === row.id);
    if (i >= 0) commentList[i] = row; else commentList.push(row);
    recount(); if (commentsOpen) renderComments();
  } else {
    loadCommentCounts().then(() => renderList());
  }
  if (type === 'INSERT' && row.author_id !== user?.id) {
    const n = notes.find(x => x.id === row.note_id);
    toast(`${memberNames[row.author_id] || '구성원'}님이 「${n?.title || '문서'}」에 댓글을 남겼습니다.`);
  }
}
function setupCommentsPanel() {
  const p = document.createElement('aside');
  p.id = 'commentsPanel'; p.className = 'comments-panel'; p.setAttribute('aria-label', '댓글');
  p.innerHTML = `<div class="cp-head"><h3 id="commentsTitle">댓글</h3><button class="ghost" id="commentsClose" aria-label="댓글 닫기">닫기</button></div>
    <div class="cp-list" id="commentList"></div>
    <div class="cp-compose"><div class="cp-quote" id="commentQuote"><span id="commentQuoteText"></span><button class="ghost" id="quoteClear" aria-label="인용 빼기">×</button></div>
    <label for="commentInput" class="sr-only">댓글 입력</label><textarea id="commentInput" rows="3" placeholder="댓글을 입력하세요 (Ctrl+Enter로 등록)"></textarea>
    <div class="modal-actions" style="margin-top:6px"><button id="commentSend">등록</button></div></div>`;
  document.body.appendChild(p);
  $('commentsClose').onclick = () => toggleComments(false);
  $('commentSend').onclick = postComment;
  $('quoteClear').onclick = () => { pendingQuote = ''; renderComments(); };
  $('commentInput').onkeydown = e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); postComment(); } };
}

/* ---------- 사진·파일 첨부 ---------- */
const MAX_FILE = 20 * 1024 * 1024;
const b64url = s => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = s => { try { const b = atob(s.replace(/-/g, '+').replace(/_/g, '/')); return new TextDecoder().decode(Uint8Array.from(b, c => c.charCodeAt(0))); } catch (e) { return s; } };
// 저장소 경로에는 한글을 쓸 수 없어 원래 파일 이름을 인코딩해 넣음: <워크스페이스>/<문서>/<임의8자>_<인코딩된 이름>
const fileKey = (n, name) => `${n.workspace_id}/${n.id}/${crypto.randomUUID().slice(0, 8)}_${b64url(name.slice(0, 120))}`;
const fileName = key => { const last = key.split('/').pop(); const i = last.indexOf('_'); return i > 0 ? unb64url(last.slice(i + 1)) : last; };
const fmtSize = b => b < 1024 ? b + 'B' : b < 1048576 ? (b / 1024).toFixed(0) + 'KB' : (b / 1048576).toFixed(1) + 'MB';

async function signedUrl(path, download) {
  const k = path + (download ? '|d' : '');
  const c = signedCache[k];
  if (c && c.exp > Date.now()) return c.url;
  const { data, error } = await sb.storage.from('attachments').createSignedUrl(path, 3600, download ? { download: fileName(path) } : undefined);
  if (error) throw error;
  signedCache[k] = { url: data.signedUrl, exp: Date.now() + 50 * 60 * 1000 };
  return data.signedUrl;
}
// 본문 이미지(sb://경로)를 볼 때마다 서명된 임시 주소로 바꿔 보여줌
function setImgSrc(img, src) {
  if (!src) return;
  if (src.startsWith('sb://attachments/')) {
    img.classList.add('loading');
    signedUrl(src.slice('sb://attachments/'.length)).then(u => { img.src = u; img.classList.remove('loading'); })
      .catch(() => { img.alt = '이미지를 불러올 수 없습니다'; img.classList.remove('loading'); img.classList.add('broken'); });
  } else img.src = src;
}

function pickFiles() {
  if (!sb) return toast('첨부는 클라우드 모드에서 쓸 수 있습니다.');
  if (needDb()) return;
  const i = document.createElement('input');
  i.type = 'file'; i.multiple = true;
  i.onchange = () => uploadFiles([...i.files]);
  i.click();
}
async function uploadFiles(files, pos) {
  const n = curNote();
  if (!n || !files.length) return false;
  if (!sb) { toast('첨부는 클라우드 모드에서 쓸 수 있습니다.'); return true; }
  if (needDb()) return true;
  if (!canEditNow()) { toast('이 문서를 수정할 권한이 없어 파일을 첨부할 수 없습니다.'); return true; }
  const noteId = n.id;
  for (const f of files) {
    if (f.size > MAX_FILE) { toast(`${f.name}: 20MB 이하 파일만 올릴 수 있습니다.`); continue; }
    toast(`${f.name} 올리는 중...`);
    const key = fileKey(n, f.name || 'file');
    const { error } = await sb.storage.from('attachments').upload(key, f, { contentType: f.type || 'application/octet-stream', upsert: false });
    if (error) { toast(`${f.name} 올리기 실패: ${error.message}`); continue; }
    if (f.type.startsWith('image/') && ed && selected === noteId) {
      const chain = ed.chain().focus();
      (pos != null ? chain.insertContentAt(pos, { type: 'image', attrs: { src: 'sb://attachments/' + key, alt: f.name } }) : chain.setImage({ src: 'sb://attachments/' + key, alt: f.name })).run();
    }
    toast(`${f.name} 첨부 완료`);
  }
  if (selected === noteId) loadAttachments();
  return true;
}
async function loadAttachments() {
  const box = $('attachments'), n = curNote();
  if (!box) return;
  if (!sb || !n || dbVersion < REQUIRED_DB_VERSION) { box.innerHTML = ''; return; }
  const noteId = n.id;
  const { data, error } = await sb.storage.from('attachments').list(`${n.workspace_id}/${n.id}`, { limit: 200, sortBy: { column: 'created_at', order: 'desc' } });
  if (selected !== noteId || !$('attachments')) return;
  const files = (data || []).filter(f => f.name && f.id !== null);
  if (error || !files.length) { box.innerHTML = ''; return; }
  const edit = canEditNow();
  box.innerHTML = `<h4>첨부파일 ${files.length}</h4><ul>${files.map(f => {
    const path = `${n.workspace_id}/${n.id}/${f.name}`;
    return `<li><span class="att-name">${esc(fileName(path))}</span><small>${esc(fmtSize(f.metadata?.size || 0))}</small><button class="ghost" data-dl="${esc(path)}">받기</button>${edit ? `<button class="ghost danger" data-rm="${esc(path)}">삭제</button>` : ''}</li>`;
  }).join('')}</ul>`;
  box.querySelectorAll('[data-dl]').forEach(b => b.onclick = async () => {
    try { const u = await signedUrl(b.dataset.dl, true); const a = document.createElement('a'); a.href = u; a.rel = 'noopener'; a.click(); } catch (e) { toast('파일을 받을 수 없습니다: ' + e.message); }
  });
  box.querySelectorAll('[data-rm]').forEach(b => b.onclick = async () => {
    if (!confirm(`${fileName(b.dataset.rm)} 파일을 삭제할까요? 본문에 넣은 사진이면 본문에서도 보이지 않게 됩니다.`)) return;
    const { error: e } = await sb.storage.from('attachments').remove([b.dataset.rm]);
    if (e) return toast(e.message);
    toast('삭제했습니다.'); loadAttachments();
  });
}
// 문서를 지울 때 첨부파일도 정리
async function removeNoteFiles(n) {
  if (!sb || !n || dbVersion < REQUIRED_DB_VERSION) return;
  try {
    const dir = `${n.workspace_id}/${n.id}`;
    const { data } = await sb.storage.from('attachments').list(dir, { limit: 1000 });
    const paths = (data || []).filter(f => f.name).map(f => `${dir}/${f.name}`);
    if (paths.length) await sb.storage.from('attachments').remove(paths);
  } catch (e) {}
}

/* ---------- 끌어다 놓기로 첨부 ---------- */
// 파일을 끌고 있는지
const dragHasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
// 놓는 영역에 안내 표시: dragover가 멈추면 잠시 뒤 자동으로 사라짐
function dropZone(el, label, onDrop) {
  if (!el || el.dataset.dropZone) return;
  el.dataset.dropZone = '1';
  el.classList.add('drop-zone');
  el.setAttribute('data-drop-label', label);
  let t = null;
  el.addEventListener('dragover', e => {
    if (!dragHasFiles(e)) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
    el.classList.add('drag-over'); clearTimeout(t); t = setTimeout(() => el.classList.remove('drag-over'), 200);
  });
  el.addEventListener('drop', e => {
    el.classList.remove('drag-over');
    if (!dragHasFiles(e) || e.defaultPrevented) return;   // 본문 편집기가 직접 처리한 경우는 건너뜀
    e.preventDefault();
    const files = [...(e.dataTransfer.files || [])];
    if (files.length) onDrop(files, e);
  });
}
// 놓을 수 없는 곳에 파일을 떨어뜨려 브라우저가 그 파일을 열고 앱을 떠나는 것을 막음
window.addEventListener('dragover', e => { if (dragHasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', e => {
  if (!dragHasFiles(e) || e.defaultPrevented) return;
  e.preventDefault();
  if (!e.target.closest || !e.target.closest('.drop-zone')) toast('파일은 문서 본문이나 채팅 화면에 놓아 주세요.');
});
