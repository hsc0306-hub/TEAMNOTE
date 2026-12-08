// TEAMNOTE 사원 목록 — 인력운영의 직원과 같은 데이터 (이름·부서·직위·직급·성별·입사일·퇴사일·프로필 사진)
const staffTab = () => localStorage.getItem('teamnote_staff_tab_' + activeWs) === 'people' ? 'people' : 'grid';
const setStaffTab = t => { localStorage.setItem('teamnote_staff_tab_' + activeWs, t); renderStaff(); };
let peopleFilter = { q: '', status: 'working', dept: '', sort: 'sort', dir: 1 };
const pad2 = n => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
const day10 = d => d ? String(d).slice(0, 10) : '';

/* ---------- 재직 상태 · 재직 기간 ---------- */
function staffStatus(m) {
  const t = todayStr(), hire = day10(m.hire_date), leave = day10(m.leave_date);
  if (leave && leave < t) return '퇴사';
  if (hire && hire > t) return '입사 예정';
  if (leave) return '퇴사 예정';
  return m.active ? '재직' : '인원 제외';
}
// 그 달에 재직했는지 (입사한 달·퇴사한 달 포함)
const offState = (m, ym) => (m.hire_date && ym < ymFromDate(m.hire_date)) ? 'before' : (m.leave_date && ym > ymFromDate(m.leave_date)) ? 'after' : '';
const employed = (m, ym) => !offState(m, ym);
function tenure(m) {
  const hire = day10(m.hire_date); if (!hire) return '';
  const end = day10(m.leave_date) && day10(m.leave_date) < todayStr() ? day10(m.leave_date) : todayStr();
  if (end < hire) return '';
  const [y1, m1, d1] = hire.split('-').map(Number), [y2, m2, d2] = end.split('-').map(Number);
  let months = (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0);
  if (months < 0) months = 0;
  const y = Math.floor(months / 12), mm = months % 12;
  return y ? `${y}년${mm ? ' ' + mm + '개월' : ''}` : `${mm}개월`;
}

/* ---------- 프로필 사진 ---------- */
const photoCache = {};
const initials = name => { const s = String(name || '').trim(); return /^[가-힣]{3,4}$/.test(s) ? s.slice(-2) : s.slice(0, 2).toUpperCase(); };
function avatarHtml(m, size) {
  const p = m.photo_path || '';
  return `<span class="st-ava" style="--s:${size}px;background:${hashColor(m.name || '')}" aria-hidden="true"><b>${esc(initials(m.name))}</b>${p ? `<img alt="" data-photo="${esc(p)}">` : ''}</span>`;
}
async function fillStaffPhotos(root) {
  const imgs = [...root.querySelectorAll('img[data-photo]')];
  if (!imgs.length) return;
  const need = [...new Set(imgs.map(i => i.dataset.photo).filter(p => !p.startsWith('data:') && !(photoCache[p]?.exp > Date.now())))];
  if (need.length && sb) {
    try {
      const { data } = await sb.storage.from('attachments').createSignedUrls(need, 3600);
      (data || []).forEach(r => { if (r.signedUrl && r.path) photoCache[r.path] = { url: r.signedUrl, exp: Date.now() + 50 * 60 * 1000 }; });
    } catch (e) {}
  }
  imgs.forEach(img => {
    const p = img.dataset.photo, url = p.startsWith('data:') ? p : photoCache[p]?.url;
    if (!url) { img.remove(); return; }
    img.onerror = () => img.remove();
    img.src = url;
  });
}
// 사진을 가운데 기준 정사각형 320px JPEG로 줄임 (휴대폰 사진도 가볍게)
function resizePhoto(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type)) return reject(new Error('이미지 파일을 골라 주세요.'));
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const S = 320, side = Math.min(img.naturalWidth, img.naturalHeight);
      const c = document.createElement('canvas'); c.width = c.height = S;
      const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, S, S);
      ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, S, S);
      URL.revokeObjectURL(url);
      c.toBlob(b => b ? resolve({ blob: b, dataUrl: c.toDataURL('image/jpeg', 0.86) }) : reject(new Error('사진을 처리하지 못했습니다.')), 'image/jpeg', 0.86);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('이 사진 형식은 열 수 없습니다. JPG나 PNG로 올려 주세요.')); };
    img.src = url;
  });
}
// pending: { blob, dataUrl } = 새 사진, 'remove' = 사진 지우기
async function saveStaffPhoto(m, pending) {
  if (!pending) return;
  const old = m.photo_path || '';
  if (!sb) { await ST.update('staff_members', m.id, { photo_path: pending === 'remove' ? '' : pending.dataUrl }); return; }
  let path = '';
  if (pending !== 'remove') {
    path = `${activeWs}/staff/${m.id}/${Date.now()}.jpg`;
    const { error } = await sb.storage.from('attachments').upload(path, pending.blob, { contentType: 'image/jpeg', upsert: false });
    if (error) throw new Error('사진을 올리지 못했습니다: ' + error.message);
  }
  await ST.update('staff_members', m.id, { photo_path: path });
  if (old && !old.startsWith('data:')) { await sb.storage.from('attachments').remove([old]); delete photoCache[old]; }
}
async function removeStaffPhotoFile(m) {
  if (sb && m.photo_path && !m.photo_path.startsWith('data:')) { try { await sb.storage.from('attachments').remove([m.photo_path]); } catch (e) {} }
}

/* ---------- 탭 ---------- */
const staffTabsHtml = () => `<div class="st-tabs" role="tablist">${[['grid', '월간 배정'], ['people', '사원 목록']].map(([k, l]) => `<button role="tab" class="${staffTab() === k ? 'on' : ''}" aria-selected="${staffTab() === k}" data-stab="${k}">${l}</button>`).join('')}</div>`;
const bindStaffTabs = box => box.querySelectorAll('[data-stab]').forEach(b => b.onclick = () => { if (staffTab() !== b.dataset.stab) setStaffTab(b.dataset.stab); });

/* ---------- 사원 목록 화면 ---------- */
const PEOPLE_COLS = [
  ['name', '이름'], ['department', '부서'], ['position_title', '직위'], ['job_grade', '직급', 'opt'], ['gender', '성별', 'opt'],
  ['hire_date', '입사일'], ['leave_date', '퇴사일', 'opt'], ['tenure', '근속', 'opt'], ['home', '기본 소속', 'opt'], ['status', '상태'],
];
function peopleValue(m, k) {
  if (k === 'home') return projById(m.home_project_id)?.name || '';
  if (k === 'status') return staffStatus(m);
  if (k === 'tenure') { const h = day10(m.hire_date); return h ? -new Date(h).getTime() : null; }
  if (k === 'hire_date' || k === 'leave_date') return day10(m[k]);
  return m[k] || '';
}
function peopleList() {
  const f = peopleFilter, q = f.q.trim().toLowerCase();
  let list = staffData.members.filter(m => {
    const st = staffStatus(m);
    if (f.status === 'working' && st === '퇴사') return false;
    if (f.status === 'left' && st !== '퇴사') return false;
    if (f.dept && (m.department || '') !== f.dept) return false;
    if (q && ![m.name, m.department, m.position_title, m.job_grade, m.duty, m.note, projById(m.home_project_id)?.name].some(v => String(v || '').toLowerCase().includes(q))) return false;
    return true;
  });
  if (f.sort === 'sort') return sortedMembers(list);
  return list.sort((a, b) => {
    const x = peopleValue(a, f.sort), y = peopleValue(b, f.sort);
    if (x === y) return a.name.localeCompare(b.name, 'ko');
    if (x === '' || x === null) return 1; if (y === '' || y === null) return -1;   // 빈 값은 항상 아래로
    return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'ko')) * f.dir;
  });
}
function renderPeople(box) {
  const edit = canEditStaff(), all = staffData.members;
  const depts = [...new Set(all.map(m => m.department).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));
  if (peopleFilter.dept && !depts.includes(peopleFilter.dept)) peopleFilter.dept = '';
  const working = all.filter(m => staffStatus(m) !== '퇴사').length;
  box.innerHTML = `<div class="st-wrap">
    <div class="st-head"><div><h2>인력운영</h2><p class="muted">${esc(workspaces.find(w => w.id === activeWs)?.name || '')} · 재직 ${working}명 · 퇴사 ${all.length - working}명</p>${staffTabsHtml()}</div>
      <div class="st-tools">
        <input type="search" id="pplQ" placeholder="이름·부서·직위 검색" value="${esc(peopleFilter.q)}" aria-label="사원 검색">
        <select id="pplStatus" aria-label="재직 상태">${[['working', '재직자'], ['left', '퇴사자'], ['all', '전체']].map(([k, l]) => `<option value="${k}" ${peopleFilter.status === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <select id="pplDept" aria-label="부서"><option value="">모든 부서</option>${depts.map(d => `<option ${peopleFilter.dept === d ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select>
        ${edit ? '<button id="pplAdd">+ 직원</button>' : ''}
        <button class="ghost" id="stMore">가져오기·내보내기</button>
      </div></div>
    ${all.length ? `<div class="st-scroll"><table class="st-table ppl-table"><thead><tr><th class="ppl-no">#</th>${PEOPLE_COLS.map(([k, l, c]) => `<th scope="col" class="${c || ''}"><button class="ppl-sort" data-sort="${k}" aria-label="${l}(으)로 정렬">${l}<i>${peopleFilter.sort === k ? (peopleFilter.dir > 0 ? '▲' : '▼') : ''}</i></button></th>`).join('')}</tr></thead><tbody id="pplBody"></tbody></table></div><p class="muted ppl-foot" id="pplFoot"></p>`
      : `<div class="st-empty"><b>아직 등록된 직원이 없습니다.</b><p>직원을 직접 추가하거나, 엑셀 사원 목록을 CSV로 저장해 <b>가져오기·내보내기 → 사원 목록 가져오기</b>로 한 번에 불러오세요.</p>${edit ? '<button id="pplAdd2">+ 직원 추가</button>' : ''}</div>`}
  </div>`;
  bindStaffTabs(box);
  $('stMore').onclick = openStaffIO;
  if ($('pplAdd')) $('pplAdd').onclick = () => openMemberModal(null);
  if ($('pplAdd2')) $('pplAdd2').onclick = () => openMemberModal(null);
  $('pplQ').oninput = e => { peopleFilter.q = e.target.value; drawPeopleRows(); };
  $('pplStatus').onchange = e => { peopleFilter.status = e.target.value; drawPeopleRows(); };
  $('pplDept').onchange = e => { peopleFilter.dept = e.target.value; drawPeopleRows(); };
  box.querySelectorAll('[data-sort]').forEach(b => b.onclick = () => {
    const k = b.dataset.sort;
    if (peopleFilter.sort === k) { if (peopleFilter.dir > 0) peopleFilter.dir = -1; else { peopleFilter.sort = 'sort'; peopleFilter.dir = 1; } }
    else { peopleFilter.sort = k; peopleFilter.dir = 1; }
    renderPeople(box);
  });
  drawPeopleRows();
}
function drawPeopleRows() {
  const body = $('pplBody'); if (!body) return;
  const list = peopleList();
  const stCls = { '재직': 'ok', '퇴사': 'left', '입사 예정': 'soon', '퇴사 예정': 'soon', '인원 제외': 'left' };
  body.innerHTML = list.length ? list.map((m, i) => {
    const st = staffStatus(m), hp = projById(m.home_project_id);
    return `<tr class="${st === '퇴사' ? 'inactive' : ''}" data-mem="${esc(m.id)}" tabindex="0" role="button" aria-label="${esc(m.name)} 정보 보기">
      <td class="num ppl-no">${i + 1}</td>
      <th scope="row" class="ppl-name">${avatarHtml(m, 32)}<span>${esc(m.name)}</span></th>
      <td>${esc(m.department || '')}</td><td>${esc(m.position_title || '')}</td><td class="opt">${esc(m.job_grade || '')}</td><td class="opt">${esc(m.gender || '')}</td>
      <td class="ppl-date">${esc(fmtDay(m.hire_date))}</td><td class="ppl-date opt">${esc(fmtDay(m.leave_date))}</td><td class="opt">${esc(tenure(m))}</td>
      <td class="opt">${hp ? `<span class="dot" style="background:${esc(hp.color)}"></span>${esc(hp.name)}` : ''}</td>
      <td><span class="ppl-st ${stCls[st] || ''}">${st}</span></td></tr>`;
  }).join('') : `<tr><td colspan="${PEOPLE_COLS.length + 1}" class="muted" style="padding:22px;text-align:center">조건에 맞는 직원이 없습니다.</td></tr>`;
  $('pplFoot').textContent = `${list.length}명 표시 · 행을 누르면 상세 정보를 보고${canEditStaff() ? ' 수정할 수 있습니다.' : ' 확인할 수 있습니다.'} 머리글을 누르면 정렬됩니다.`;
  body.querySelectorAll('tr[data-mem]').forEach(r => {
    r.onclick = () => openMemberModal(r.dataset.mem);
    r.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openMemberModal(r.dataset.mem); } };
  });
  fillStaffPhotos(body);
}

/* ---------- 사원 목록 엑셀(CSV) 내보내기 · 가져오기 ---------- */
const PEOPLE_CSV = ['이름', '부서', '직위', '직급', '성별', '입사일', '퇴사일', '기본 소속', '업무', '비고', '상태'];
function exportPeopleCsv() {
  const rows = [PEOPLE_CSV].concat(sortedMembers(staffData.members).map(m => [m.name, m.department, m.position_title, m.job_grade, m.gender, day10(m.hire_date), day10(m.leave_date), projById(m.home_project_id)?.name || '', m.duty, m.note, staffStatus(m)]));
  download(`사원목록_${todayStr()}.csv`, '﻿' + rows.map(r => r.map(v => csvCell(v ?? '')).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
}
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',' || ch === '\t') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}
function normDate(v) {
  const s = String(v || '').trim(); if (!s) return '';
  if (/^\d{5}$/.test(s)) { const d = new Date(Date.UTC(1899, 11, 30) + +s * 86400000); return d.toISOString().slice(0, 10); }   // 엑셀 날짜 숫자
  const m = s.match(/^(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/) || s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3], dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? `${y}-${pad2(mo)}-${pad2(d)}` : null;
}
const normGender = v => { const s = String(v || '').trim().toLowerCase(); return /^(남|남자|남성|m|male)$/.test(s) ? '남' : /^(여|여자|여성|f|female)$/.test(s) ? '여' : ''; };
async function readCsvFile(f) {
  const buf = await f.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, ''); }
  catch (e) { return new TextDecoder('euc-kr').decode(buf); }   // 한글 윈도우 엑셀의 CSV
}
function importPeopleCsv() {
  const i = document.createElement('input');
  i.type = 'file'; i.accept = '.csv,.txt,text/csv';
  i.onchange = async () => { const f = i.files[0]; if (f) await runPeopleImport(parseCsv(await readCsvFile(f))); };
  i.click();
}
async function runPeopleImport(rows) {
  if (!staffData.loaded || staffData.ws !== activeWs) await loadStaff();
  const hi = rows.findIndex(r => r.some(c => /^(이름|성명)$/.test(c.trim())));
  if (hi < 0) return toast('첫 줄(머리글)에 "이름" 칸이 있는 CSV 파일이어야 합니다.');
  const head = rows[hi].map(c => c.trim()), col = names => head.findIndex(h => names.includes(h));
  const C = { name: col(['이름', '성명']), department: col(['부서', '부서명']), position_title: col(['직위', '직책']), job_grade: col(['직급']), gender: col(['성별', '남/여']),
    hire_date: col(['입사일', '입사일자']), leave_date: col(['퇴사일', '퇴사일자']), home: col(['기본 소속', '기본소속', '소속']), duty: col(['업무']), note: col(['비고']) };
  const byName = new Map(staffData.members.map(m => [m.name, m])), pName = new Map(staffData.projects.map(p => [p.name, p.id]));
  const adds = [], updates = [], problems = [];
  rows.slice(hi + 1).forEach((r, n) => {
    const get = k => C[k] >= 0 ? String(r[C[k]] ?? '').trim() : undefined;
    const name = get('name'); if (!name) return;
    const row = {};
    ['department', 'position_title', 'job_grade', 'duty', 'note'].forEach(k => { const v = get(k); if (v !== undefined) row[k] = v.slice(0, { department: 50, position_title: 30, job_grade: 30, duty: 100, note: 200 }[k]); });
    if (C.gender >= 0) row.gender = normGender(get('gender'));
    for (const k of ['hire_date', 'leave_date']) if (C[k] >= 0) {
      const d = normDate(get(k));
      if (d === null) { problems.push(`${hi + n + 2}행 ${name}: ${k === 'hire_date' ? '입사일' : '퇴사일'} "${get(k)}"을(를) 읽을 수 없음`); continue; }
      row[k] = d || null;
    }
    if (row.hire_date && row.leave_date && row.leave_date < row.hire_date) { problems.push(`${hi + n + 2}행 ${name}: 퇴사일이 입사일보다 빠름`); delete row.leave_date; }
    if (C.home >= 0 && get('home')) { const pid = pName.get(get('home')); if (pid) row.home_project_id = pid; else problems.push(`${hi + n + 2}행 ${name}: 소속 프로젝트 "${get('home')}" 없음 (소속은 비워 둠)`); }
    const ex = byName.get(name);
    if (ex) updates.push([ex, row]); else if (!adds.some(a => a.name === name)) adds.push({ department: '', position_title: '', job_grade: '', gender: '', duty: '', note: '', hire_date: null, leave_date: null, home_project_id: null, name: name.slice(0, 50), active: true, sort: staffData.members.length + adds.length + 1, ...row });
  });
  if (!adds.length && !updates.length) return toast('가져올 직원이 없습니다.');
  if (!confirm(`사원 목록을 가져올까요?\n· 새 직원 ${adds.length}명 추가\n· 이미 있는 직원 ${updates.length}명 정보 갱신 (같은 이름 기준, 파일에 있는 칸만)${problems.length ? `\n\n확인이 필요한 ${problems.length}건 (해당 칸만 건너뜀):\n· ` + problems.slice(0, 8).join('\n· ') + (problems.length > 8 ? '\n· …' : '') : ''}`)) return;
  toast('가져오는 중...');
  let ok = 0, fail = 0;
  try { ok += (await ST.insert('staff_members', adds)).length; } catch (e) { fail += adds.length; toast('추가하지 못했습니다: ' + e.message); }
  for (const [m, row] of updates) { try { await ST.update('staff_members', m.id, row); ok++; } catch (e) { fail++; } }
  toast(`사원 목록을 가져왔습니다: ${ok}명${fail ? ` · 실패 ${fail}명` : ''}`);
  loadStaff();
}
