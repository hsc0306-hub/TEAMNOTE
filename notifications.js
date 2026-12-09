// TEAMNOTE 알림
// 1단계: 앱이 열려 있을 때(다른 창을 보거나 창을 내려 둬도) PC·폰 알림창에 표시
// 2단계: 앱을 닫아도 오는 푸시 — 이 기기를 구독하면 서버(teamnote-push)가 보냄
const NOTIF_DEFAULT = { chat_dm: true, chat_mention: true, chat_group: true, new_note: true, note_comment: true };
const NOTIF_LABEL = {
  chat_dm: '1:1 대화 메시지', chat_mention: '나를 @멘션한 메시지', chat_group: '그룹 대화 메시지',
  new_note: '새 글이 올라왔을 때', note_comment: '내 글에 댓글이 달렸을 때',
};
// 보낸 사람·내용 숨기기 (잠금 화면 등에서 내용이 보이지 않게)
const HIDE_TEXT = { chat: '새 메시지가 있습니다.', note: '새 글이 올라왔습니다.', comment: '내 글에 새 댓글이 달렸습니다.' };
const hiddenBody = tag => HIDE_TEXT[String(tag || '').split('-')[0]] || '새 알림이 있습니다.';
let notifPrefs = { ...NOTIF_DEFAULT, hide_content: false }, swReg = null, pushSub = null;

const notifSupported = () => 'Notification' in window;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && window.isSecureContext;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
const b64ToBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));

/* ---------- 서비스 워커 · 구독 상태 ---------- */
async function setupServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
  try {
    swReg = await navigator.serviceWorker.register('sw.js');
    navigator.serviceWorker.addEventListener('message', e => {
      if (e.data?.type === 'open') openDeepLink(e.data.url);
    });
    if (swReg.pushManager) pushSub = await swReg.pushManager.getSubscription();
  } catch (e) { console.warn('서비스 워커 등록 실패', e); }
}
// 로그인할 때마다 이 기기 구독을 현재 계정으로 맞춤 (같은 기기에서 계정을 바꿔도 남의 알림이 오지 않게)
async function syncPushSubscription() {
  if (!sb || !user || !pushSub || dbVersion === null || dbVersion < REQUIRED_DB_VERSION) return;
  const j = pushSub.toJSON();
  await sb.rpc('save_push_subscription', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_user_agent: navigator.userAgent.slice(0, 200) });
}
async function loadNotifPrefs() {
  notifPrefs = { ...NOTIF_DEFAULT, hide_content: false };
  if (!sb || !user || dbVersion === null || dbVersion < REQUIRED_DB_VERSION) return;
  const { data } = await sb.from('notification_prefs').select('*').eq('user_id', user.id).maybeSingle();
  if (data) [...Object.keys(NOTIF_DEFAULT), 'hide_content'].forEach(k => { if (typeof data[k] === 'boolean') notifPrefs[k] = data[k]; });
}

/* ---------- 1단계: 앱이 열려 있을 때 알림 ---------- */
// 이 기기에 푸시가 켜져 있으면 서버 푸시가 같은 알림을 보내므로 여기서는 건너뜀(중복 방지)
async function systemNotify({ title, body, tag, url }) {
  if (!notifSupported() || Notification.permission !== 'granted' || pushSub) return false;
  if (document.visibilityState === 'visible' && document.hasFocus()) return false;   // 보고 있을 땐 화면 안 알림만
  if (notifPrefs.hide_content) { title = 'TEAMNOTE'; body = hiddenBody(tag); }
  const opts = { body, tag, renotify: !!tag, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: { url } };
  try {
    if (swReg) { await swReg.showNotification(title, opts); return true; }
    const n = new Notification(title, opts);
    n.onclick = () => { window.focus(); openDeepLink(url); n.close(); };
    return true;
  } catch (e) { return false; }
}
// 채팅 메시지 알림 판단 (전체 대화방은 멘션만)
function notifyChat(row, roomKind, roomName) {
  const mentioned = (row.mentions || []).includes(user.id);
  const ok = (roomKind === 'dm' && notifPrefs.chat_dm) || (roomKind === 'group' && notifPrefs.chat_group) || (mentioned && notifPrefs.chat_mention);
  if (!ok) return;
  if (chatMode && chatRoomId === row.room_id && document.visibilityState === 'visible' && document.hasFocus()) return;
  const who = memberNames[row.author_id] || '구성원', refs = [];
  const preview = (tokensToText(row.body || '', refs).replace(/\s+/g, ' ').trim() || '사진·파일을 보냈습니다').slice(0, 120);
  const wsName = workspaces.find(w => w.id === activeWs)?.name || 'TEAMNOTE';
  const title = roomKind === 'dm' ? who : roomKind === 'group' ? (roomName || '그룹 대화') : `${wsName} · 전체 대화방`;
  const body = roomKind === 'dm' ? preview : `${who}${mentioned ? '님이 멘션' : ''}: ${preview}`;
  systemNotify({ title, body, tag: 'chat-' + row.room_id, url: `?open=chat:${row.room_id}&ws=${row.workspace_id}` });
}
const realTitle = t => !['', '새 문서', '제목 없음'].includes(String(t || '').trim());
// 새 글: 공유 문서에 처음으로 제목이 붙었을 때
function notifyNewNote(row, prevTitle, prevShared) {
  if (!notifPrefs.new_note || !row || row.owner_id === user.id || !row.is_shared || !realTitle(row.title)) return;
  if (prevTitle !== undefined && realTitle(prevTitle) && prevShared) return;
  const wsName = workspaces.find(w => w.id === row.workspace_id)?.name || 'TEAMNOTE';
  systemNotify({ title: `${wsName} · 새 글`, body: `${memberNames[row.owner_id] || '구성원'}: ${row.title.trim()}`, tag: 'note-' + row.id, url: `?open=note:${row.id}&ws=${row.workspace_id}` });
}
function notifyComment(row) {
  if (!notifPrefs.note_comment || !row || row.author_id === user.id) return;
  const n = notes.find(x => x.id === row.note_id);
  if (!n || n.owner_id !== user.id) return;
  systemNotify({ title: '내 글에 새 댓글', body: `${memberNames[row.author_id] || '구성원'} · 「${(n.title || '제목 없음').slice(0, 30)}」: ${row.body}`.slice(0, 160), tag: 'comment-' + n.id, url: `?open=note:${n.id}&ws=${n.workspace_id}` });
}

/* ---------- 알림을 눌렀을 때 해당 대화·문서 열기 ---------- */
async function openDeepLink(url) {
  let p;
  try { p = new URL(url, location.href).searchParams; } catch (e) { return; }
  const open = p.get('open'), ws = p.get('ws');
  if (!open || !sb || !user) return;
  if (ws && ws !== activeWs) {
    if (!workspaces.some(w => w.id === ws)) return toast('이 알림의 워크스페이스에 더 이상 참여하고 있지 않습니다.');
    await switchWorkspace(ws);
  }
  const [kind, id] = open.split(':');
  if (kind === 'chat') {
    await openChat(false);
    if (!chatRooms.some(r => r.id === id)) await loadRooms();
    if (chatRooms.some(r => r.id === id)) { renderRoomList(); openRoom(id); } else toast('이 대화방에 더 이상 참여하고 있지 않습니다.');
  } else if (kind === 'note') {
    exitStaff(); setView('all');
    if (notes.some(n => n.id === id)) selectNote(id); else toast('이 문서를 볼 수 없습니다. 삭제되었거나 비공개로 바뀌었을 수 있습니다.');
  }
}
// 주소에 ?open=… 이 붙어 열렸으면(알림을 눌러 새 창으로 열린 경우) 처리 후 주소 정리
async function handleLaunchLink() {
  const p = new URLSearchParams(location.search);
  if (!p.get('open')) return;
  const url = location.href;
  p.delete('open'); p.delete('ws');
  const q = p.toString();
  history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash);
  await openDeepLink(url);
}

/* ---------- 2단계: 이 기기에서 푸시 켜기·끄기 ---------- */
async function getPushPublicKey() {
  const { data } = await sb.rpc('get_push_public_key');
  if (data) return data;
  // 발송 함수가 아직 한 번도 실행되지 않았으면 키를 만들게 한 번 부름
  try {
    const r = await fetch(SUPABASE_URL + '/functions/v1/teamnote-push?init=1', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY } });
    if (r.ok) return (await r.json()).publicKey || null;
  } catch (e) {}
  return null;
}
async function enablePush() {
  if (!pushSupported()) return toast('이 브라우저에서는 푸시를 받을 수 없습니다.');
  if (needDb()) return;
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { drawNotifSettings(); return toast('알림이 허용되지 않았습니다. 브라우저 설정에서 TEAMNOTE 알림을 허용해 주세요.'); }
  if (!swReg) await setupServiceWorker();
  if (!swReg) return toast('알림 기능을 준비하지 못했습니다. 새로고침 후 다시 시도해 주세요.');
  const pub = await getPushPublicKey();
  if (!pub) return toast('푸시 발송 함수(teamnote-push)가 아직 설치되지 않았습니다. README의 설치 안내를 따라 주세요.');
  try {
    let sub = await swReg.pushManager.getSubscription();
    // 다른 키로 만든 예전 구독이면 새로 만듦
    if (sub && sub.options?.applicationServerKey) {
      const cur = new Uint8Array(sub.options.applicationServerKey), want = b64ToBytes(pub);
      if (cur.length !== want.length || cur.some((b, i) => b !== want[i])) { await sub.unsubscribe(); sub = null; }
    }
    if (!sub) sub = await swReg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(pub) });
    pushSub = sub;
    await syncPushSubscription();
    toast('이 기기에서 푸시 알림을 받습니다. 테스트 알림으로 확인해 보세요.');
  } catch (e) { toast('푸시를 켜지 못했습니다: ' + (e.message || e)); }
  drawNotifSettings();
}
async function disablePush(silent) {
  if (!pushSub) return;
  const endpoint = pushSub.endpoint;
  try { await pushSub.unsubscribe(); } catch (e) {}
  pushSub = null;
  if (sb && user) await sb.rpc('remove_push_subscription', { p_endpoint: endpoint });
  if (!silent) { toast('이 기기의 푸시 알림을 껐습니다.'); drawNotifSettings(); }
}
async function sendTestPush() {
  const { data, error } = await sb.rpc('send_test_push');
  if (error) return toast('테스트 알림을 보내지 못했습니다: ' + error.message);
  toast(data ? `테스트 알림을 보냈습니다 (기기 ${data}대). 몇 초 안에 도착해요.` : '푸시를 켠 기기가 없습니다.');
}

/* ---------- 알림 설정 창 ---------- */
function openNotifSettings() {
  if (sb && needDb()) return;
  openModal('<div id="notifSettings"></div>');
  $('modal').classList.add('wide');
  drawNotifSettings();
}
function drawNotifSettings() {
  const box = $('notifSettings'); if (!box) return;
  const perm = notifSupported() ? Notification.permission : 'unsupported';
  const permLine = perm === 'granted' ? '<span class="ok-badge">허용됨</span>'
    : perm === 'denied' ? '<span class="no-badge">차단됨</span> 브라우저 주소창의 자물쇠(사이트 설정)에서 알림을 허용으로 바꿔 주세요.'
    : perm === 'unsupported' ? '<span class="no-badge">지원 안 됨</span> 이 브라우저는 알림을 지원하지 않습니다.'
    : '<button id="nAllow">알림 허용</button>';
  let pushBlock;
  if (!sb) pushBlock = '<p class="muted">푸시 알림은 로그인한 클라우드 모드에서 쓸 수 있습니다.</p>';
  else if (isIOS() && !isStandalone()) pushBlock = `<p class="muted">아이폰·아이패드는 <b>홈 화면에 추가한 TEAMNOTE 앱</b>에서만 푸시를 받을 수 있어요 (iOS 16.4 이상).<br>사파리 아래쪽 <b>공유</b> 버튼 → <b>홈 화면에 추가</b> → 홈 화면의 TEAMNOTE를 열고 여기서 켜 주세요.</p>`;
  else if (!pushSupported()) pushBlock = '<p class="muted">이 브라우저에서는 푸시를 받을 수 없습니다. 크롬·엣지·사파리 최신 버전을 사용해 주세요.</p>';
  else pushBlock = pushSub
    ? '<p><span class="ok-badge">켜짐</span> 이 기기는 앱을 닫아도 알림을 받습니다.</p><div class="modal-actions" style="justify-content:flex-start;margin-top:6px"><button class="secondary" id="nTest">테스트 알림 보내기</button><button class="ghost danger" id="nPushOff">이 기기 푸시 끄기</button></div>'
    : '<p class="muted">켜면 TEAMNOTE를 닫아도 휴대폰·PC 알림창으로 알려 드려요.</p><div class="modal-actions" style="justify-content:flex-start;margin-top:6px"><button id="nPushOn">이 기기에서 푸시 받기</button></div>';
  box.innerHTML = `<h3>알림 설정</h3>
    <h4>이 기기 알림 권한</h4><p>${permLine}</p>
    <p class="muted">TEAMNOTE를 열어 둔 동안에는 다른 창에서 일하거나 창을 내려 둬도 알림창으로 알려 드려요.</p>
    <h4>앱을 닫아도 받기 (푸시)</h4>${pushBlock}
    <h4>알림 받을 항목</h4>
    <div class="notif-prefs">${Object.keys(NOTIF_DEFAULT).map(k => `<label class="check"><input type="checkbox" data-pref="${k}" ${notifPrefs[k] ? 'checked' : ''} ${sb ? '' : 'disabled'}> ${NOTIF_LABEL[k]}</label>`).join('')}</div>
    <p class="muted">전체 대화방은 나를 멘션한 메시지만 알려 드려요. 설정은 내 계정의 모든 기기에 적용됩니다.</p>
    <h4>알림 내용</h4>
    <div class="notif-prefs"><label class="check"><input type="checkbox" data-pref="hide_content" ${notifPrefs.hide_content ? 'checked' : ''} ${sb ? '' : 'disabled'}> 보낸 사람과 내용 숨기기</label></div>
    <p class="muted" id="nHidePreview">${notifPrefs.hide_content ? '알림에는 <b>TEAMNOTE · 새 메시지가 있습니다.</b>처럼만 표시되고, 누르면 해당 대화·문서가 열립니다.' : '끄면 <b>보낸 사람: 메시지 내용</b>이 알림에 함께 보입니다. 잠금 화면에서 내용이 보이지 않게 하려면 켜 주세요.'}</p>
    <div class="modal-actions"><button class="secondary" id="nClose">닫기</button></div>`;
  $('nClose').onclick = closeModal;
  if ($('nAllow')) $('nAllow').onclick = async () => { await Notification.requestPermission(); drawNotifSettings(); };
  if ($('nPushOn')) $('nPushOn').onclick = enablePush;
  if ($('nPushOff')) $('nPushOff').onclick = () => disablePush(false);
  if ($('nTest')) $('nTest').onclick = sendTestPush;
  box.querySelectorAll('[data-pref]').forEach(c => c.onchange = async () => {
    notifPrefs[c.dataset.pref] = c.checked;
    const { error } = await sb.from('notification_prefs').upsert({ user_id: user.id, ...Object.fromEntries([...Object.keys(NOTIF_DEFAULT), 'hide_content'].map(k => [k, notifPrefs[k]])), updated_at: new Date().toISOString() });
    if (error) { toast('저장하지 못했습니다: ' + error.message); c.checked = !c.checked; notifPrefs[c.dataset.pref] = c.checked; }
    else if (c.dataset.pref === 'hide_content') drawNotifSettings();
  });
}
