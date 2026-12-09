// TEAMNOTE 인력운영: 프로젝트 · 직원 · 월별 배정
// 입력은 배정 목록(누가/어디에/언제부터 언제까지), 화면은 엑셀 인력운영표처럼 자동으로 만들어짐
let staffMode = false, staffData = { projects: [], members: [], assignments: [] }, staffLoading = false, staffReloadTimer = null;
const STAFF_TABLES = ['staff_projects', 'staff_members', 'staff_assignments'];
const STAFF_CATEGORIES = ['사무실상주', '비상주유지보수', '상주유지보수', '프로젝트', '휴가·기타'];
const STAFF_PALETTE = ['#3977d5', '#0e8a7e', '#c2410c', '#7c3aed', '#be185d', '#15803d', '#b45309', '#0369a1', '#9333ea', '#dc2626', '#4d7c0f', '#0f766e'];

/* ---------- 월 계산 ---------- */
const ymOf = d => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`; };
const ymFromDate = s => String(s).slice(0, 7);
const ymToDate = ym => ym + '-01';
const ymAdd = (ym, n) => { const [y, m] = ym.split('-').map(Number); const t = y * 12 + (m - 1) + n; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}`; };
const ymLabel = ym => `${+ym.slice(5)}월`;
const ymLong = ym => `${ym.slice(0, 4)}년 ${+ym.slice(5)}월`;
const staffView = () => {
  let v = {};
  try { v = JSON.parse(localStorage.getItem('teamnote_staff_view_' + activeWs) || '{}'); } catch (e) {}
  return { start: v.start || ymAdd(ymOf(new Date()), -1), len: v.len || 14 };
};
const saveStaffView = v => localStorage.setItem('teamnote_staff_view_' + activeWs, JSON.stringify(v));
const canEditStaff = () => !(sb && workspaces.find(w => w.id === activeWs)?.role === 'viewer');

/* ---------- 저장소: 클라우드(Supabase) 또는 데모(이 브라우저) ---------- */
const staffLocalKey = () => 'teamnote_staff_' + activeWs;
function staffLocal() {
  try { const d = JSON.parse(localStorage.getItem(staffLocalKey()) || 'null'); if (d) return d; } catch (e) {}
  return { staff_projects: [], staff_members: [], staff_assignments: [] };
}
const saveStaffLocal = d => localStorage.setItem(staffLocalKey(), JSON.stringify(d));
const ST = {
  async load() {
    if (sb) {
      const rs = await Promise.all(STAFF_TABLES.map(t => sb.from(t).select('*').eq('workspace_id', activeWs)));
      const bad = rs.find(r => r.error); if (bad) throw bad.error;
      return { projects: rs[0].data || [], members: rs[1].data || [], assignments: rs[2].data || [] };
    }
    const d = staffLocal();
    return { projects: d.staff_projects, members: d.staff_members, assignments: d.staff_assignments };
  },
  async insert(t, rows) {
    rows = [].concat(rows).map(r => ({ ...r, workspace_id: activeWs }));
    if (!rows.length) return [];
    if (sb) { const { data, error } = await sb.from(t).insert(rows).select(); if (error) throw error; return data || []; }
    const d = staffLocal(), out = rows.map(r => ({ id: crypto.randomUUID(), created_at: new Date().toISOString(), ...r }));
    d[t].push(...out); saveStaffLocal(d); return out;
  },
  async update(t, id, patch) {
    if (sb) { const { data, error } = await sb.from(t).update(patch).eq('id', id).select('id'); if (error) throw error; if (!data?.length) throw new Error('수정할 권한이 없습니다.'); return; }
    const d = staffLocal(), r = d[t].find(x => x.id === id); if (r) Object.assign(r, patch); saveStaffLocal(d);
  },
  async remove(t, id) {
    if (sb) { const { error } = await sb.from(t).delete().eq('id', id); if (error) throw error; return; }
    const d = staffLocal();
    d[t] = d[t].filter(r => r.id !== id);
    if (t === 'staff_members') d.staff_assignments = d.staff_assignments.filter(a => a.member_id !== id);
    if (t === 'staff_projects') {
      d.staff_assignments.forEach(a => { if (a.project_id === id) a.project_id = null; });
      d.staff_members.forEach(m => { if (m.home_project_id === id) m.home_project_id = null; });
    }
    saveStaffLocal(d);
  },
};

/* ---------- 화면 전환 ---------- */
function openStaffing() {
  if (typeof exitChat === 'function') exitChat();
  if (sb && dbVersion !== null && dbVersion < REQUIRED_DB_VERSION) { staffMode = true; document.querySelector('.app').classList.add('staff-mode'); markStaffNav(); $('staffing').innerHTML = ''; showDbBanner(true); return; }
  flushSave();
  staffMode = true;
  document.querySelector('.app').classList.add('staff-mode');
  if (commentsOpen) toggleComments(false);
  markStaffNav();
  loadStaff();
}
function exitStaff() {
  if (!staffMode) return;
  staffMode = false;
  document.querySelector('.app').classList.remove('staff-mode');
  markStaffNav();
}
function markStaffNav() {
  if (typeof trackPresence === 'function') trackPresence();
  $('staffNav').classList.toggle('active', staffMode);
  if (staffMode) document.querySelectorAll('.nav[data-view]').forEach(e => e.classList.remove('active'));
  else document.querySelectorAll('.nav[data-view]').forEach(e => e.classList.toggle('active', e.dataset.view === view));
}
async function loadStaff() {
  if (!staffMode) return;
  const box = $('staffing');
  if (!staffData.loaded) box.innerHTML = '<p class="muted" style="padding:24px">불러오는 중...</p>';
  staffLoading = true;
  try { staffData = { ...(await ST.load()), loaded: true, ws: activeWs }; }
  catch (e) { box.innerHTML = `<div class="st-wrap"><h2>인력운영</h2><p>불러오지 못했습니다: ${esc(e.message)}</p></div>`; staffLoading = false; return; }
  staffLoading = false;
  renderStaff();
}
// 다른 사람이 고친 내용이 실시간으로 오면 잠시 모았다가 다시 그림
function onStaffChange() {
  if (!staffMode) return;
  clearTimeout(staffReloadTimer);
  staffReloadTimer = setTimeout(() => { if (!document.querySelector('.modal-back[style*="flex"]')) loadStaff(); else staffReloadTimer = setTimeout(onStaffChange, 1500); }, 400);
}

/* ---------- 계산 ---------- */
const projById = id => staffData.projects.find(p => p.id === id);
const memById = id => staffData.members.find(m => m.id === id);
const asgName = a => (a.project_id && projById(a.project_id)?.name) || a.label || '(이름 없음)';
function hashColor(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return STAFF_PALETTE[h % STAFF_PALETTE.length]; }
const asgColor = a => (a.project_id && projById(a.project_id)?.color) || hashColor(a.label || '');
const covers = (a, ym) => ymFromDate(a.start_month) <= ym && ym <= ymFromDate(a.end_month);
const memberAsg = (mid, ym) => staffData.assignments.filter(a => a.member_id === mid && covers(a, ym)).sort((x, y) => String(x.start_month).localeCompare(String(y.start_month)));
const sortedProjects = () => [...staffData.projects].sort((a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name, 'ko'));
const sortedMembers = list => [...list].sort((a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name, 'ko'));
const fmtDay = d => d ? String(d).slice(0, 10).replace(/-/g, '.') : '';
const projPeriod = p => [(p.start_date || p.end_date) ? `${fmtDay(p.start_date)} ~ ${fmtDay(p.end_date)}`.replace(/^ ~ /, '~ ') : '', p.period_note || ''].filter(Boolean).join(' ');

// 기본 소속 프로젝트의 그 달 상태: in(기간 안) · open(기간 정보 없음) · out(기간 밖) · none(소속 없음)
function homeState(m, ym) {
  const p = m.home_project_id && projById(m.home_project_id);
  if (!p) return 'none';
  if (!p.start_date && !p.end_date) return 'open';
  if (p.start_date && ym < ymFromDate(p.start_date)) return 'out';
  if (p.end_date && ym > ymFromDate(p.end_date)) return 'out';
  return 'in';
}
// 그 달에 이 직원이 실제로 일하는 곳(배정이 없으면 기본 소속, 소속 프로젝트 기간 밖이면 미배정)
// 투입 비율: 비워 두면 1명(100%)
const asgWeight = a => a.ratio ? a.ratio / 100 : 1;
const fmtMM = v => { const r = Math.round(v * 100) / 100; return Number.isInteger(r) ? String(r) : r.toFixed(2).replace(/0$/, ''); };
// 같은 달 투입 합계(%) — 비율을 하나라도 적은 달만 계산 (비율을 안 적은 배정은 100%로 봄)
function monthTotal(m, ym) {
  const as = memberAsg(m.id, ym);
  return as.some(a => a.ratio) ? as.reduce((t, a) => t + (a.ratio || 100), 0) : 0;
}
function effective(m, ym) {
  const as = memberAsg(m.id, ym);
  if (as.length) return as.map(a => ({ key: a.project_id ? 'p:' + a.project_id : 'l:' + a.label, name: asgName(a), w: asgWeight(a) }));
  const st = homeState(m, ym);
  if (st === 'in' || st === 'open') return [{ key: 'p:' + m.home_project_id, name: projById(m.home_project_id).name }];
  return [{ key: 'none', name: '미배정' }];
}

/* ---------- 필터 · 열 너비 ---------- */
let staffFilter = { q: '', proj: '', cat: '', dept: '' };
const STAFF_COLS_KEY = 'teamnote_staff_cols';
const staffCols = () => { let c = {}; try { c = JSON.parse(localStorage.getItem(STAFF_COLS_KEY) || '{}'); } catch (e) {} return { period: 170, pnote: 220, memo: 190, showNote: true, showUnused: false, ...c }; };
const saveStaffCols = c => { try { localStorage.setItem(STAFF_COLS_KEY, JSON.stringify(c)); } catch (e) {} };
const projDates = p => (p.start_date || p.end_date) ? `${fmtDay(p.start_date)} ~ ${fmtDay(p.end_date)}`.replace(/^ ~ /, '~ ') : '';
const staffFiltered = () => !!(staffFilter.q.trim() || staffFilter.proj || staffFilter.cat || staffFilter.dept);
// 열 머리글 오른쪽 끝을 끌어 너비 조절 (더블클릭하면 기본 너비)
function bindColResize(box) {
  const DEF = { period: 170, pnote: 220, memo: 190 };
  box.querySelectorAll('.col-grip').forEach(g => {
    const key = g.dataset.col;
    g.onpointerdown = e => {
      e.preventDefault(); e.stopPropagation();
      const th = g.parentElement, startX = e.clientX, startW = th.getBoundingClientRect().width;
      g.setPointerCapture(e.pointerId); document.body.classList.add('col-resizing');
      const move = ev => { const w = Math.max(60, Math.min(700, Math.round(startW + ev.clientX - startX))); box.style.setProperty('--w-' + key, w + 'px'); };
      const up = ev => {
        g.releasePointerCapture(e.pointerId); document.body.classList.remove('col-resizing');
        g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up);
        const w = parseInt(getComputedStyle(box).getPropertyValue('--w-' + key)) || startW;
        saveStaffCols({ ...staffCols(), [key]: w });
      };
      g.addEventListener('pointermove', move); g.addEventListener('pointerup', up);
    };
    g.ondblclick = e => { e.stopPropagation(); box.style.setProperty('--w-' + key, DEF[key] + 'px'); saveStaffCols({ ...staffCols(), [key]: DEF[key] }); };
    g.onkeydown = e => {   // 키보드로도 조절 (← →)
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const w = Math.max(60, Math.min(700, (parseInt(getComputedStyle(box).getPropertyValue('--w-' + key)) || DEF[key]) + (e.key === 'ArrowRight' ? 20 : -20)));
      box.style.setProperty('--w-' + key, w + 'px'); saveStaffCols({ ...staffCols(), [key]: w });
    };
  });
}
const grip = (key, label) => `<span class="col-grip" data-col="${key}" role="separator" aria-orientation="vertical" tabindex="0" aria-label="${label} 열 너비 조절 (← →, 더블클릭하면 기본 너비)" title="끌어서 너비 조절 · 더블클릭하면 기본 너비"></span>`;

/* ---------- 그리기 ---------- */
function renderStaff() {
  const box = $('staffing');
  if (!box || !staffMode) return;
  if (staffTab() === 'people') return renderPeople(box);
  const v = staffView(), months = Array.from({ length: v.len }, (_, i) => ymAdd(v.start, i)), nowYm = ymOf(new Date());
  const edit = canEditStaff(), allProjects = sortedProjects(), active0 = staffData.members.filter(m => m.active);
  const F = staffFilter, q = F.q.trim().toLowerCase(), cols = staffCols();
  const has = (...vals) => vals.some(x => String(x || '').toLowerCase().includes(q));
  const projPass = p => (!F.cat || (p.category || '') === F.cat) && (!F.proj || p.id === F.proj);
  // 직원: 부서·검색어(이름·직위·업무·비고·기본 소속·그 기간 배정 이름)·프로젝트(기본 소속이거나 그 기간에 배정)
  const memberPass = m => (!F.dept || (m.department || '') === F.dept)
    && (!q || has(m.name, m.position_title, m.department, m.duty, m.note, projById(m.home_project_id)?.name)
        || months.some(ym => memberAsg(m.id, ym).some(a => has(asgName(a)))))
    && (!F.proj || m.home_project_id === F.proj || months.some(ym => memberAsg(m.id, ym).some(a => a.project_id === F.proj)))
    && (!F.cat || (projById(m.home_project_id)?.category || '') === F.cat || months.some(ym => memberAsg(m.id, ym).some(a => (projById(a.project_id)?.category || '') === F.cat)));
  const active = active0.filter(memberPass);
  const linked = p => active.some(m => m.home_project_id === p.id || months.some(ym => memberAsg(m.id, ym).some(a => a.project_id === p.id)));
  const projects = allProjects.filter(p => projPass(p) && (!(q || F.dept) || (q && has(p.name, p.period_note)) || linked(p)));
  const years = []; months.forEach(ym => { const y = ym.slice(0, 4); const last = years[years.length - 1]; if (last && last.y === y) last.n++; else years.push({ y, n: 1 }); });
  const monthHead = (extra) => `<tr>${extra}${years.map(y => `<th colspan="${y.n}" class="st-year">${y.y}년</th>`).join('')}</tr>`;
  const monthRow = (extra) => `<tr>${extra}${months.map(ym => `<th class="st-month ${ym === nowYm ? 'now' : ''}" scope="col">${ymLabel(ym)}</th>`).join('')}</tr>`;

  // 프로젝트별 인원 (그 달 실제 투입 기준)
  const counts = {}, labelRows = {};
  active.forEach(m => months.forEach(ym => employed(m, ym) && effective(m, ym).forEach(e => {
    counts[e.key] = counts[e.key] || {}; counts[e.key][ym] = (counts[e.key][ym] || 0) + (e.w ?? 1);
    if (e.key.startsWith('l:') || e.key === 'none') labelRows[e.key] = e.name;
  })));
  const homeCount = pid => active.filter(m => m.home_project_id === pid && employed(m, nowYm)).length;
  const sumRow = (key, nameCell, cat, period, pnote, home) => `<tr>${nameCell}<td>${esc(cat)}</td><td class="st-period" title="${esc(period)}">${esc(period)}</td>${cols.showNote ? `<td class="st-pnote" title="${esc(pnote)}">${esc(pnote)}</td>` : ''}<td class="num">${home}</td>${months.map(ym => `<td class="num ${ym === nowYm ? 'now' : ''}">${counts[key]?.[ym] ? fmtMM(counts[key][ym]) : ''}</td>`).join('')}</tr>`;
  const sumProjects = cols.showUnused ? projects : projects.filter(projInUse), hiddenSum = projects.length - sumProjects.length;
  const sumBody = sumProjects.map(p => sumRow('p:' + p.id, `<th scope="row"><button class="st-link" data-proj="${esc(p.id)}"><span class="dot" style="background:${esc(p.color)}"></span>${esc(p.name)}</button>${projInUse(p) ? '' : '<span class="st-unused">미사용</span>'}</th>`, p.category, projDates(p), p.period_note || '', homeCount(p.id) || ''))
    .concat(Object.entries(labelRows).map(([k, n]) => sumRow(k, `<th scope="row"><span class="dot" style="background:${k === 'none' ? '#98a2b3' : hashColor(n)}"></span>${esc(n)}</th>`, k === 'none' ? '소속 없음·프로젝트 기간 밖' : '직접 입력', '', '', ''))).join('');
  const total = `<tr class="st-total"><th scope="row">합계${staffFiltered() ? ' <small>(필터)</small>' : ''}</th><td></td><td></td>${cols.showNote ? '<td></td>' : ''}<td class="num">${active.filter(m => employed(m, nowYm)).length}</td>${months.map(ym => `<td class="num ${ym === nowYm ? 'now' : ''}">${active.filter(m => employed(m, ym)).length}</td>`).join('')}</tr>`;

  // 직원별 월간 배정 (기본 소속별로 묶음)
  const shown = staffData.members.filter(m => months.some(ym => employed(m, ym)) && memberPass(m));
  const hiddenProj = allProjects.filter(p => !projInUse(p));
  let groups;
  if (F.proj && projById(F.proj)) {   // 프로젝트를 고르면 그 프로젝트 소속 + 그 기간에 배정된 직원을 한 묶음으로
    groups = [{ p: projById(F.proj), list: sortedMembers(shown) }].filter(g => g.list.length);
  } else {
    groups = allProjects.filter(p => projInUse(p) && projPass(p)).map(p => ({ p, list: sortedMembers(shown.filter(m => m.home_project_id === p.id)) })).filter(g => g.list.length);
    const orphans = sortedMembers(shown.filter(m => !m.home_project_id || !projById(m.home_project_id) || (F.cat && (projById(m.home_project_id)?.category || '') !== F.cat)));
    if (orphans.length) groups.push({ p: null, list: orphans, label: F.cat ? '다른 소속 (이 구분에 배정됨)' : '' });
  }
  const shownCount = groups.reduce((a, g) => a + g.list.length, 0);
  const gcols = 3 + months.length;
  // 한 직원의 배정을 겹치지 않는 줄(lane)로 나눔: 기간이 겹치면 프로젝트마다 한 줄씩
  const memberLanes = m => {
    const first = months[0], last = months[months.length - 1];
    const list = staffData.assignments.filter(a => a.member_id === m.id && ymFromDate(a.start_month) <= last && ymFromDate(a.end_month) >= first)
      .sort((x, y) => String(x.start_month).localeCompare(String(y.start_month)) || String(y.end_month).localeCompare(String(x.end_month)));
    const lanes = [];
    list.forEach(a => {
      const s = ymFromDate(a.start_month), lane = lanes.find(l => l.end < s);
      if (lane) { lane.items.push(a); lane.end = ymFromDate(a.end_month); } else lanes.push({ items: [a], end: ymFromDate(a.end_month) });
    });
    return lanes.length ? lanes.map(l => l.items) : [[]];
  };
  const laneCells = (m, items, li) => {
    let cells = '', k = 0;
    const at = ym => items.find(a => ymFromDate(a.start_month) <= ym && ymFromDate(a.end_month) >= ym);
    const freeMonth = ym => !offState(m, ym) && !memberAsg(m.id, ym).length;   // 그 달 배정이 하나도 없음 → 기본 소속 표시
    const addCell = edit ? 'tabindex="0" role="button"' : '';
    while (k < months.length) {
      const ym = months[k], off = offState(m, ym);
      if (off) {   // 입사 전·퇴사 후
        let span = 1;
        while (k + span < months.length && offState(m, months[k + span]) === off) span++;
        const txt = off === 'before' ? '입사 전' : '퇴사';
        cells += `<td colspan="${span}" class="st-off" title="${esc(m.name)} ${txt}"><span>${txt}</span></td>`;
        k += span; continue;
      }
      const a = at(ym);
      if (a) {
        let span = 1;
        while (k + span < months.length && !offState(m, months[k + span]) && at(months[k + span]) === a) span++;
        const spanMonths = months.slice(k, k + span), nowIn = spanMonths.includes(nowYm);
        const overs = spanMonths.filter(x => monthTotal(m, x) > 100);
        const plan = a.status === '예정', c = asgColor(a), pct = a.ratio ? ` ${a.ratio}%` : '';
        const title = `${asgName(a)}${pct} (${ymLong(ymFromDate(a.start_month))}~${ymLong(ymFromDate(a.end_month))}, ${a.status})${a.note ? ' - ' + a.note : ''}`
          + (overs.length ? `\n⚠ 투입 합계가 100%를 넘는 달: ${overs.map(x => `${ymLabel(x)} ${monthTotal(m, x)}%`).join(', ')}` : '');
        cells += `<td colspan="${span}" class="st-cell asg ${plan ? 'plan' : ''} ${nowIn ? 'now-in' : ''} ${overs.length ? 'over' : ''}" style="--c:${esc(c)}" data-m="${esc(m.id)}" data-ym="${ym}" title="${esc(title)}" ${addCell} aria-label="${esc(m.name)} ${ymLong(ym)}부터 ${span}개월 ${esc(asgName(a) + pct)}${plan ? ' (예정)' : ''}${overs.length ? ', 투입 합계 100% 초과' : ''}"><span>${overs.length ? '<b class="over-mark" aria-hidden="true">⚠</b>' : ''}${esc(asgName(a))}${pct ? `<i class="pct">${pct}</i>` : ''}${plan ? ' <em>예정</em>' : ''}</span></td>`;
        k += span; continue;
      }
      if (li === 0 && freeMonth(ym)) {   // 기본 소속 (첫 줄에만)
        const hp = projById(m.home_project_id), st = homeState(m, ym);
        const prev = months[k - 1], next = months[k + 1];
        const prevSt = prev && freeMonth(prev) ? homeState(m, prev) : '', nextSt = next && freeMonth(next) ? homeState(m, next) : '';
        const first = st === 'in' && prevSt !== 'in', lastIn = st === 'in' && nextSt !== 'in';
        const what = st === 'in' ? `${hp.name} (소속 프로젝트 기간)` : st === 'out' ? '미배정 (소속 프로젝트 기간 밖)' : st === 'none' ? '미배정 (소속 없음)' : '기본 소속';
        cells += `<td class="st-cell home ${st === 'in' ? 'home-in' : st === 'out' || st === 'none' ? 'home-out' : ''} ${first ? 'run-first' : ''} ${lastIn ? 'run-last' : ''} ${ym === nowYm ? 'now' : ''}" ${st === 'in' ? `style="--c:${esc(hp.color)}"` : ''} title="${esc(what)}" data-m="${esc(m.id)}" data-ym="${ym}" ${addCell} aria-label="${esc(m.name)} ${ymLong(ym)} ${esc(what)}${edit ? ', 배정 추가' : ''}">${first ? `<span class="home-label">${esc(hp.name)}</span>` : ''}</td>`;
      } else {
        cells += `<td class="st-cell blank ${ym === nowYm ? 'now' : ''}" data-m="${esc(m.id)}" data-ym="${ym}" ${addCell} aria-label="${esc(m.name)} ${ymLong(ym)}${edit ? ', 배정 추가' : ''}"></td>`;
      }
      k += 1;
    }
    return cells;
  };
  const memberRow = (m, i) => {
    const lanes = memberLanes(m), L = lanes.length, rs = L > 1 ? ` rowspan="${L}"` : '';
    const memo = [m.duty, m.note].filter(Boolean).join(' · ');
    const head = `<td class="num st-no"${rs}>${i + 1}</td><th scope="row" class="st-name"${rs}><button class="st-link st-who" data-mem="${esc(m.id)}">${avatarHtml(m, 22)}<span>${esc(m.name)}${m.position_title ? ` <small>${esc(m.position_title)}</small>` : ''}${m.active ? '' : ' <small>(인원 제외)</small>'}${L > 1 ? ` <small class="lane-n" title="기간이 겹치는 배정이 ${L}줄로 나뉘어 있습니다">${L}줄</small>` : ''}</span></button></th><td class="st-memo"${rs} title="${esc(memo)}">${esc(memo)}</td>`;
    return lanes.map((items, li) => `<tr class="${m.active ? '' : 'inactive'} ${li ? 'lane-next' : ''} ${L > 1 ? 'multi' : ''}">${li ? '' : head}${laneCells(m, items, li)}</tr>`).join('');
  };
  const gridBody = groups.map(g => `<tr class="st-group"><th colspan="${gcols}" scope="rowgroup"><span class="st-gwrap">${g.p ? `<button class="st-link" data-proj="${esc(g.p.id)}"><span class="dot" style="background:${esc(g.p.color)}"></span>${esc(g.p.name)}</button><span class="st-gmeta">${esc(projPeriod(g.p))} · ${g.list.filter(m => m.active && employed(m, nowYm)).length}명</span>` : `<span class="dot" style="background:#98a2b3"></span>${esc(g.label || '소속 없음')}<span class="st-gmeta">${g.list.length}명</span>`}</span></th></tr>${g.list.map(memberRow).join('')}`).join('');

  const empty = !staffData.members.length && !staffData.projects.length;
  box.innerHTML = `<div class="st-wrap">
    <div class="st-head"><div><h2>인력운영</h2><p class="muted">${esc(workspaces.find(w => w.id === activeWs)?.name || '')} · 직원 ${active.filter(m => employed(m, nowYm)).length}명 · 프로젝트 ${projects.filter(projInUse).length}개${projects.some(p => !projInUse(p)) ? ` (미사용 ${projects.filter(p => !projInUse(p)).length}개)` : ''}</p>${staffTabsHtml()}</div>
      <div class="st-tools">
        <label>시작 <input type="month" id="stStart" value="${v.start}"></label>
        <label>기간 <select id="stLen">${[6, 12, 14, 18, 24].map(n => `<option value="${n}" ${n === v.len ? 'selected' : ''}>${n}개월</option>`).join('')}</select></label>
        ${edit ? '<button class="secondary" id="stAddProject">+ 프로젝트</button><button id="stAddMember">+ 직원</button>' : ''}
        <button class="ghost" id="stMore" aria-haspopup="true">가져오기·내보내기</button>
      </div></div>
    ${empty ? '' : `<div class="st-filter" role="search" aria-label="인력운영 필터">
      <input type="search" id="sfQ" placeholder="직원·프로젝트·업무 검색" value="${esc(F.q)}" aria-label="검색">
      <select id="sfProj" aria-label="프로젝트"><option value="">모든 프로젝트</option>${allProjects.filter(p => projInUse(p) || p.id === F.proj).map(p => `<option value="${esc(p.id)}" ${p.id === F.proj ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
      <select id="sfCat" aria-label="구분"><option value="">모든 구분</option>${[...new Set(allProjects.map(p => p.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko')).map(c => `<option ${c === F.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
      <select id="sfDept" aria-label="부서"><option value="">모든 부서</option>${[...new Set(staffData.members.map(m => m.department).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko')).map(d => `<option ${d === F.dept ? 'selected' : ''}>${esc(d)}</option>`).join('')}</select>
      <label class="check sf-note"><input type="checkbox" id="sfUnused" ${cols.showUnused ? 'checked' : ''}> 미사용 프로젝트 보기</label>
      <label class="check sf-note sf-note2"><input type="checkbox" id="sfNote" ${cols.showNote ? 'checked' : ''}> 기간 메모 열</label>
      ${staffFiltered() ? `<span class="sf-count">직원 ${shownCount}명 · 프로젝트 ${projects.length}개</span><button class="ghost" id="sfReset">필터 지우기</button>` : ''}
    </div>`}
    ${empty ? `<div class="st-empty"><b>아직 인력운영 데이터가 없습니다.</b><p>엑셀에서 변환한 파일을 <b>가져오기</b>로 불러오거나, 프로젝트와 직원을 직접 추가하세요.</p>${edit ? '<button id="stImport2">파일 가져오기</button>' : ''}</div>` : `
    <section class="st-sum-wrap" aria-labelledby="stSumTitle"><h3 id="stSumTitle">프로젝트별 인원 <small>달마다 실제로 일하는 곳 기준 · 투입 비율 반영(M/M, 50%는 0.5)${hiddenSum ? ` · 미사용 프로젝트 ${hiddenSum}개 숨김` : ''}</small></h3>
      <div class="st-scroll"><table class="st-table st-sum"><thead>${monthHead(`<th colspan="${cols.showNote ? 5 : 4}"></th>`)}${monthRow(`<th scope="col">프로젝트</th><th scope="col">구분</th><th scope="col" class="st-period rs">기간${grip('period', '기간')}</th>${cols.showNote ? `<th scope="col" class="st-pnote rs">기간 메모${grip('pnote', '기간 메모')}</th>` : ''}<th scope="col">소속</th>`)}</thead><tbody>${sumBody}${total}</tbody></table></div></section>
    <section aria-labelledby="stGridTitle"><h3 id="stGridTitle">직원별 월간 배정 <small>${hiddenProj.length ? `사용 중인 프로젝트만 표시 (미사용 ${hiddenProj.length}개 숨김) · ` : ''}${edit ? '칸을 누르면 그 달의 배정을 추가·수정합니다. 프로젝트 기간은 프로젝트 이름을 눌러 정합니다.' : '프로젝트 기간에 맞춰 표시됩니다.'}</small></h3>
      <div class="st-legend"><span><i class="lg asg"></i>확정 배정</span><span><i class="lg plan"></i>예정 배정</span><span><i class="lg home-in"></i>소속 프로젝트 기간</span><span><i class="lg home"></i>기본 소속(기간 정보 없음)</span><span><i class="lg home-out"></i>미배정(기간 밖·소속 없음)</span><span><i class="lg off"></i>입사 전·퇴사</span><span><i class="lg now"></i>이번 달</span></div>
      <div class="st-scroll"><table class="st-table st-grid"><thead>${monthHead('<th class="st-no"></th><th class="st-name"></th><th></th>')}${monthRow('<th scope="col" class="st-no">#</th><th scope="col" class="st-name">직원</th><th scope="col" class="st-memo rs">업무·비고' + grip('memo', '업무·비고') + '</th>')}</thead><tbody>${gridBody}</tbody></table></div></section>`}
  </div>`;

  bindStaffTabs(box);
  fillStaffPhotos(box);
  ['period', 'pnote', 'memo'].forEach(k => box.style.setProperty('--w-' + k, cols[k] + 'px'));
  bindColResize(box);
  if ($('sfQ')) {
    let qt = null;
    $('sfQ').oninput = e => { clearTimeout(qt); qt = setTimeout(() => { staffFilter.q = e.target.value; const pos = e.target.selectionStart; renderStaff(); const i = $('sfQ'); if (i) { i.focus(); try { i.setSelectionRange(pos, pos); } catch (er) {} } }, 250); };
    $('sfProj').onchange = e => { staffFilter.proj = e.target.value; renderStaff(); };
    $('sfCat').onchange = e => { staffFilter.cat = e.target.value; renderStaff(); };
    $('sfDept').onchange = e => { staffFilter.dept = e.target.value; renderStaff(); };
    $('sfNote').onchange = e => { saveStaffCols({ ...staffCols(), showNote: e.target.checked }); renderStaff(); };
    $('sfUnused').onchange = e => { saveStaffCols({ ...staffCols(), showUnused: e.target.checked }); renderStaff(); };
    if ($('sfReset')) $('sfReset').onclick = () => { staffFilter = { q: '', proj: '', cat: '', dept: '' }; renderStaff(); };
  }
  $('stStart').onchange = e => { if (e.target.value) { saveStaffView({ ...v, start: e.target.value }); renderStaff(); } };
  $('stLen').onchange = e => { saveStaffView({ ...v, len: +e.target.value }); renderStaff(); };
  if ($('stAddProject')) $('stAddProject').onclick = () => openProjectModal(null);
  if ($('stAddMember')) $('stAddMember').onclick = () => openMemberModal(null);
  $('stMore').onclick = openStaffIO;
  if ($('stImport2')) $('stImport2').onclick = importStaff;
  box.querySelectorAll('[data-proj]').forEach(b => b.onclick = () => openProjectModal(b.dataset.proj));
  box.querySelectorAll('[data-mem]').forEach(b => b.onclick = () => openMemberModal(b.dataset.mem));
  if (edit) box.querySelectorAll('.st-cell').forEach(c => {
    c.onclick = () => openAssignModal(c.dataset.m, c.dataset.ym);
    c.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAssignModal(c.dataset.m, c.dataset.ym); } };
  });
  const nowCell = box.querySelector('.st-grid th.st-month.now');
  // 이번 달이 화면 밖에 있을 때만 옆으로 넘김 (업무·비고 열이 가려지지 않게)
  if (nowCell) { const sc = nowCell.closest('.st-scroll'); if (nowCell.offsetLeft + nowCell.offsetWidth > sc.clientWidth - 24) sc.scrollLeft = Math.max(0, nowCell.offsetLeft - 360); }
}

/* ---------- 배정 편집 ---------- */
const projInUse = p => !!p && p.in_use !== false;
function projectOptions(selectedId, withCustom) {
  // 새로 고를 때는 사용 중인 프로젝트만 (이미 골라 둔 미사용 프로젝트는 그대로 보여 줌)
  return sortedProjects().filter(p => projInUse(p) || p.id === selectedId).map(p => `<option value="${esc(p.id)}" ${p.id === selectedId ? 'selected' : ''}>${esc(p.name)}${projInUse(p) ? '' : ' (미사용)'}</option>`).join('')
    + (withCustom ? `<option value="__custom" ${selectedId === '__custom' ? 'selected' : ''}>직접 입력 (휴가·지원 등)</option>` : '');
}
function openAssignModal(memberId, ym, editId) {
  const m = memById(memberId); if (!m) return;
  const here = memberAsg(m.id, ym), a = editId ? staffData.assignments.find(x => x.id === editId) : null;
  const projVal = a ? (a.project_id || '__custom') : (sortedProjects().find(p => p.id !== m.home_project_id && projInUse(p))?.id || '__custom');
  openModal(`<h3>${esc(m.name)} · ${esc(ymLong(ym))}</h3>
    <p>기본 소속: <b>${esc(projById(m.home_project_id)?.name || '없음')}</b>${here.length ? ' · 이 달의 배정 ' + here.length + '건' : ' · 이 달은 기본 소속 업무'}</p>
    ${here.filter(x => x.id !== editId).map(x => `<div class="member-row"><div class="member-who"><b><span class="dot" style="background:${esc(asgColor(x))}"></span>${esc(asgName(x))}${x.ratio ? ' ' + x.ratio + '%' : ''}${x.status === '예정' ? ' (예정)' : ''}</b><small>${esc(ymLong(ymFromDate(x.start_month)))} ~ ${esc(ymLong(ymFromDate(x.end_month)))}${x.note ? ' · ' + esc(x.note) : ''}</small></div><button class="secondary" data-edit="${esc(x.id)}">수정</button><button class="ghost danger" data-delasg="${esc(x.id)}">삭제</button></div>`).join('')}
    ${monthTotal(m, ym) > 100 ? `<p class="over-note">⚠ ${esc(ymLong(ym))} 투입 합계가 <b>${monthTotal(m, ym)}%</b>입니다. 비율을 나눠 합계를 100%로 맞춰 주세요.</p>` : here.length > 1 && !here.some(x => x.ratio) ? '<p class="muted" style="font-size:12px">이 달은 배정이 여러 건이라 프로젝트마다 1명으로 세어집니다. 시간을 나눠 일한다면 투입 비율(예: 50%)을 넣어 주세요.</p>' : ''}
    <h4>${a ? '배정 수정' : '새 배정 추가'}</h4>
    <div class="invite-form">
      <label>프로젝트<select id="aProj">${projectOptions(projVal, true)}</select></label>
      <label id="aLabelWrap" style="display:${projVal === '__custom' ? 'block' : 'none'}">이름 (예: 출산휴가, 지원)<input id="aLabel" value="${esc(a && !a.project_id ? a.label : '')}" maxlength="60"></label>
      <label>시작 월<input type="month" id="aStart" value="${esc(a ? ymFromDate(a.start_month) : ym)}"></label>
      <label>종료 월<input type="month" id="aEnd" value="${esc(a ? ymFromDate(a.end_month) : ym)}"></label>
      <label>투입 비율(%)<input type="number" id="aRatio" min="1" max="100" step="5" inputmode="numeric" placeholder="비우면 100% (1명)" value="${a?.ratio ?? ''}"></label>
      <label>상태<select id="aStatus"><option ${!a || a.status === '확정' ? 'selected' : ''}>확정</option><option ${a?.status === '예정' ? 'selected' : ''}>예정</option></select></label>
      <label>비고<input id="aNote" value="${esc(a?.note || '')}" maxlength="200"></label>
    </div>
    <div class="modal-actions">${a ? `<button class="ghost danger" id="aDelete" style="margin-right:auto">이 배정 삭제</button>` : ''}<button class="secondary" id="aCancel">취소</button><button id="aSave">${a ? '저장' : '추가'}</button></div>`);
  $('modal').classList.add('wide');
  $('aProj').onchange = () => { $('aLabelWrap').style.display = $('aProj').value === '__custom' ? 'block' : 'none'; };
  $('aCancel').onclick = closeModal;
  document.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => openAssignModal(memberId, ym, b.dataset.edit));
  document.querySelectorAll('[data-delasg]').forEach(b => b.onclick = () => deleteAssignment(b.dataset.delasg, memberId, ym));
  if ($('aDelete')) $('aDelete').onclick = () => deleteAssignment(a.id);
  $('aSave').onclick = async () => {
    const pid = $('aProj').value, custom = pid === '__custom', label = custom ? $('aLabel').value.trim() : (projById(pid)?.name || '');
    const s = $('aStart').value, e = $('aEnd').value;
    if (custom && !label) return toast('이름을 입력하세요. 예: 출산휴가');
    if (!s || !e) return toast('시작 월과 종료 월을 고르세요.');
    if (e < s) return toast('종료 월이 시작 월보다 빠를 수 없습니다.');
    const rv = $('aRatio').value.trim(), ratio = rv === '' ? null : Math.round(+rv);
    if (ratio !== null && !(ratio >= 1 && ratio <= 100)) return toast('투입 비율은 1~100 사이로 입력하세요. 100%면 비워 두셔도 됩니다.');
    const row = { member_id: m.id, project_id: custom ? null : pid, label, start_month: ymToDate(s), end_month: ymToDate(e), status: $('aStatus').value, note: $('aNote').value.trim(), ratio: ratio === 100 ? null : ratio };
    $('aSave').disabled = true;
    try { if (a) await ST.update('staff_assignments', a.id, row); else await ST.insert('staff_assignments', row); }
    catch (err) { $('aSave').disabled = false; return toast('저장하지 못했습니다: ' + err.message); }
    closeModal(); toast(a ? '배정을 수정했습니다.' : '배정을 추가했습니다.'); loadStaff();
  };
}
async function deleteAssignment(id, memberId, ym) {
  const a = staffData.assignments.find(x => x.id === id); if (!a) return;
  if (!confirm(`${asgName(a)} 배정(${ymLong(ymFromDate(a.start_month))} ~ ${ymLong(ymFromDate(a.end_month))})을 삭제할까요?`)) return;
  try { await ST.remove('staff_assignments', id); } catch (e) { return toast('삭제하지 못했습니다: ' + e.message); }
  toast('배정을 삭제했습니다.');
  await loadStaff();
  if (memberId && memberAsg(memberId, ym).length) openAssignModal(memberId, ym); else closeModal();
}

/* ---------- 직원 편집 ---------- */
function openMemberModal(id) {
  const m = id ? memById(id) : null, edit = canEditStaff(), ro = edit ? '' : 'readonly', dis = edit ? '' : 'disabled';
  const all = m ? staffData.assignments.filter(a => a.member_id === m.id).sort((x, y) => String(x.start_month).localeCompare(String(y.start_month))) : [];
  const uniq = k => [...new Set(staffData.members.map(x => x[k]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko')).map(v => `<option value="${esc(v)}">`).join('');
  let pendingPhoto = null;
  openModal(`<div class="mm-head">
      <div class="mm-photo" id="mPhotoBox">${avatarHtml(m || { name: '' }, 84)}</div>
      <div><h3>${m ? esc(m.name) : '직원 추가'}</h3>${m ? `<p class="muted">${esc([m.department, m.position_title, m.job_grade].filter(Boolean).join(' · '))}${tenure(m) ? ` · 근속 ${esc(tenure(m))}` : ''} · <b>${staffStatus(m)}</b></p>` : ''}
        ${edit ? `<div class="mm-photo-actions"><button class="secondary" id="mPhotoPick">${m?.photo_path ? '사진 바꾸기' : '사진 올리기'}</button><button class="ghost" id="mPhotoDel" ${m?.photo_path ? '' : 'hidden'}>사진 삭제</button><input type="file" id="mPhotoFile" accept="image/*" hidden></div>` : ''}</div>
    </div>
    <div class="invite-form">
      <label>이름<input id="mName" value="${esc(m?.name || '')}" maxlength="50" ${ro}></label>
      <label>성별<select id="mGender" ${dis}>${['', '남', '여'].map(g => `<option value="${g}" ${(m?.gender || '') === g ? 'selected' : ''}>${g || '선택 안 함'}</option>`).join('')}</select></label>
      <label>부서<input id="mDept" list="dlDept" value="${esc(m?.department || '')}" maxlength="50" ${ro}></label>
      <label>직위<input id="mPos" list="dlPos" value="${esc(m?.position_title || '')}" maxlength="30" placeholder="예: 과장" ${ro}></label>
      <label>직급<input id="mGrade" list="dlGrade" value="${esc(m?.job_grade || '')}" maxlength="30" placeholder="예: 4급" ${ro}></label>
      <label>입사일<input id="mHire" type="date" value="${esc(day10(m?.hire_date))}" ${ro}></label>
      <label>퇴사일<input id="mLeave" type="date" value="${esc(day10(m?.leave_date))}" ${ro}></label>
      <label>기본 소속<select id="mHome" ${dis}><option value="">없음</option>${projectOptions(m?.home_project_id)}</select></label>
      <label>업무<input id="mDuty" value="${esc(m?.duty || '')}" maxlength="100" ${ro}></label>
      <label>비고<input id="mNote" value="${esc(m?.note || '')}" maxlength="200" ${ro}></label>
      <label>순서<input id="mSort" type="number" value="${m?.sort ?? (staffData.members.length + 1)}" ${ro}></label>
      <label class="check"><input type="checkbox" id="mActive" ${!m || m.active ? 'checked' : ''} ${dis}> 인력운영 인원에 포함 (재직 기간 동안)</label>
    </div>
    <datalist id="dlDept">${uniq('department')}</datalist><datalist id="dlPos">${uniq('position_title')}</datalist><datalist id="dlGrade">${uniq('job_grade')}</datalist>
    <p class="muted" style="font-size:12px">월간 배정표에는 입사한 달부터 퇴사한 달까지만 표시되고, 그 밖의 달은 '입사 전'·'퇴사'로 나옵니다.</p>
    ${m ? `<h4>배정 ${all.length}건</h4>${all.length ? all.map(a => `<div class="member-row"><div class="member-who"><b><span class="dot" style="background:${esc(asgColor(a))}"></span>${esc(asgName(a))}${a.ratio ? ' ' + a.ratio + '%' : ''}${a.status === '예정' ? ' (예정)' : ''}</b><small>${esc(ymLong(ymFromDate(a.start_month)))} ~ ${esc(ymLong(ymFromDate(a.end_month)))}${a.note ? ' · ' + esc(a.note) : ''}</small></div>${edit ? `<button class="secondary" data-open="${esc(a.id)}">수정</button>` : ''}</div>`).join('') : '<p class="muted">배정이 없으면 기본 소속 업무로 표시됩니다.</p>'}` : ''}
    <div class="modal-actions">${m && edit ? '<button class="ghost danger" id="mDelete" style="margin-right:auto">직원 삭제</button>' : ''}<button class="secondary" id="mCancel">${edit ? '취소' : '닫기'}</button>${edit ? `<button id="mSave">${m ? '저장' : '추가'}</button>` : ''}</div>`);
  $('modal').classList.add('wide');
  fillStaffPhotos($('mPhotoBox'));
  $('mCancel').onclick = closeModal;
  const showPhoto = () => {
    const shown = pendingPhoto === 'remove' ? '' : pendingPhoto ? pendingPhoto.dataUrl : (m?.photo_path || '');
    $('mPhotoBox').innerHTML = avatarHtml({ name: $('mName').value || m?.name || '', photo_path: shown }, 84);
    fillStaffPhotos($('mPhotoBox'));
    if ($('mPhotoDel')) $('mPhotoDel').hidden = !shown;
  };
  if ($('mPhotoPick')) {
    $('mPhotoPick').onclick = () => $('mPhotoFile').click();
    $('mPhotoFile').onchange = async e => {
      const f = e.target.files[0]; e.target.value = '';
      if (!f) return;
      try { pendingPhoto = await resizePhoto(f); showPhoto(); } catch (err) { toast(err.message); }
    };
    $('mPhotoDel').onclick = () => { pendingPhoto = m?.photo_path ? 'remove' : null; showPhoto(); };
    dropZone($('mPhotoBox'), '사진을 놓으세요', async files => { try { pendingPhoto = await resizePhoto(files[0]); showPhoto(); } catch (err) { toast(err.message); } });
  }
  document.querySelectorAll('[data-open]').forEach(b => b.onclick = () => { const a = staffData.assignments.find(x => x.id === b.dataset.open); openAssignModal(m.id, ymFromDate(a.start_month), a.id); });
  if ($('mDelete')) $('mDelete').onclick = async () => {
    if (!confirm(`${m.name} 님을 삭제할까요? 배정 ${all.length}건과 프로필 사진도 함께 삭제됩니다.\n퇴사한 직원은 삭제하지 말고 퇴사일을 입력하면 기록이 남습니다.`)) return;
    try { await removeStaffPhotoFile(m); await ST.remove('staff_members', m.id); } catch (e) { return toast('삭제하지 못했습니다: ' + e.message); }
    closeModal(); toast('삭제했습니다.'); loadStaff();
  };
  if ($('mSave')) $('mSave').onclick = async () => {
    const name = $('mName').value.trim(); if (!name) return toast('이름을 입력하세요.');
    const hire = $('mHire').value || null, leave = $('mLeave').value || null;
    if (hire && leave && leave < hire) return toast('퇴사일이 입사일보다 빠릅니다.');
    const row = { name, gender: $('mGender').value, department: $('mDept').value.trim(), position_title: $('mPos').value.trim(), job_grade: $('mGrade').value.trim(),
      hire_date: hire, leave_date: leave, home_project_id: $('mHome').value || null, duty: $('mDuty').value.trim(), note: $('mNote').value.trim(), sort: +$('mSort').value || 0, active: $('mActive').checked };
    $('mSave').disabled = true;
    try {
      let target = m;
      if (m) await ST.update('staff_members', m.id, row); else target = (await ST.insert('staff_members', { ...row, photo_path: '' }))[0];
      if (pendingPhoto && target) {
        try { await saveStaffPhoto(target, pendingPhoto); }
        catch (e) { closeModal(); loadStaff(); return toast('정보는 저장했지만 ' + e.message); }
      }
    } catch (e) { $('mSave').disabled = false; return toast('저장하지 못했습니다: ' + e.message); }
    closeModal(); toast(m ? '저장했습니다.' : '직원을 추가했습니다.'); loadStaff();
  };
}

/* ---------- 프로젝트 편집 ---------- */
function openProjectModal(id) {
  const p = id ? projById(id) : null, edit = canEditStaff();
  const color = p?.color || STAFF_PALETTE[staffData.projects.length % STAFF_PALETTE.length];
  const homeN = p ? staffData.members.filter(m => m.home_project_id === p.id).length : 0, asgN = p ? staffData.assignments.filter(a => a.project_id === p.id).length : 0;
  openModal(`<h3>${p ? esc(p.name) : '프로젝트 추가'}</h3>
    <div class="invite-form">
      <label>이름<input id="pName" value="${esc(p?.name || '')}" maxlength="100" ${edit ? '' : 'readonly'}></label>
      <label>구분<select id="pCat" ${edit ? '' : 'disabled'}>${STAFF_CATEGORIES.concat(p && p.category && !STAFF_CATEGORIES.includes(p.category) ? [p.category] : []).map(c => `<option ${c === (p?.category || '프로젝트') ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label>시작일<input type="date" id="pStart" value="${esc(p?.start_date || '')}" ${edit ? '' : 'readonly'}></label>
      <label>종료일<input type="date" id="pEnd" value="${esc(p?.end_date || '')}" ${edit ? '' : 'readonly'}></label>
      <label>기간 메모<input id="pNote" value="${esc(p?.period_note || '')}" placeholder="예: 안정화 2027.01.31까지" maxlength="200" ${edit ? '' : 'readonly'}></label>
      <label>사용여부<select id="pUse" ${edit ? '' : 'disabled'}><option value="1" ${projInUse(p) || !p ? 'selected' : ''}>사용</option><option value="0" ${p && !projInUse(p) ? 'selected' : ''}>미사용</option></select></label>
      <label>순서<input id="pSort" type="number" value="${p?.sort ?? (staffData.projects.length + 1)}" ${edit ? '' : 'readonly'}></label>
      <label>색<span class="st-colors">${STAFF_PALETTE.map(c => `<button type="button" class="swatch ${c === color ? 'on' : ''}" data-color="${c}" style="background:${c}" aria-label="색 ${c}" ${edit ? '' : 'disabled'}></button>`).join('')}</span></label>
    </div>
    ${p ? `<p class="muted">기본 소속 직원 ${homeN}명 · 배정 ${asgN}건</p>` : ''}
    <p class="muted" style="font-size:12px">미사용으로 바꾸면 직원별 월간 배정에서 이 프로젝트 소속 직원이 숨겨지고, 새 배정을 고를 때 목록에 나오지 않습니다. 기록은 지워지지 않으며, 프로젝트별 인원 표에서 이름을 눌러 다시 사용으로 바꿀 수 있습니다.</p>
    <div class="modal-actions">${p && edit ? '<button class="ghost danger" id="pDelete" style="margin-right:auto">프로젝트 삭제</button>' : ''}<button class="secondary" id="pCancel">${edit ? '취소' : '닫기'}</button>${edit ? `<button id="pSave">${p ? '저장' : '추가'}</button>` : ''}</div>`);
  $('modal').classList.add('wide');
  let pick = color;
  document.querySelectorAll('.swatch').forEach(b => b.onclick = () => { pick = b.dataset.color; document.querySelectorAll('.swatch').forEach(x => x.classList.toggle('on', x === b)); });
  $('pCancel').onclick = closeModal;
  if ($('pDelete')) $('pDelete').onclick = async () => {
    if (!confirm(`${p.name} 프로젝트를 삭제할까요? 소속 직원 ${homeN}명은 '소속 없음'이 되고, 배정 ${asgN}건은 이름만 남습니다.`)) return;
    try { await ST.remove('staff_projects', p.id); } catch (e) { return toast('삭제하지 못했습니다: ' + e.message); }
    closeModal(); toast('삭제했습니다.'); loadStaff();
  };
  if ($('pSave')) $('pSave').onclick = async () => {
    const name = $('pName').value.trim(); if (!name) return toast('이름을 입력하세요.');
    if (staffData.projects.some(x => x.name === name && x.id !== p?.id)) return toast('같은 이름의 프로젝트가 이미 있습니다.');
    const s = $('pStart').value || null, e = $('pEnd').value || null;
    if (s && e && e < s) return toast('종료일이 시작일보다 빠를 수 없습니다.');
    const row = { name, category: $('pCat').value, start_date: s, end_date: e, period_note: $('pNote').value.trim(), sort: +$('pSort').value || 0, color: pick, in_use: $('pUse').value === '1' };
    $('pSave').disabled = true;
    try {
      if (p) {
        await ST.update('staff_projects', p.id, row);
        // 이름을 바꾸면 배정에 남겨 둔 이름도 맞춤
        if (p.name !== name) for (const a of staffData.assignments.filter(a => a.project_id === p.id)) await ST.update('staff_assignments', a.id, { label: name });
      } else await ST.insert('staff_projects', row);
    } catch (err) { $('pSave').disabled = false; return toast('저장하지 못했습니다: ' + err.message); }
    closeModal(); toast(p ? '저장했습니다.' : '프로젝트를 추가했습니다.'); loadStaff();
  };
}

/* ---------- 가져오기 · 내보내기 ---------- */
function openStaffIO() {
  const edit = canEditStaff();
  openModal(`<h3>가져오기 · 내보내기</h3>
    <div class="io-list">
      ${edit ? `<button class="io-item" id="ioImport"><b>파일 가져오기 (JSON)</b><span>엑셀에서 변환한 파일이나 백업 파일을 불러옵니다. 같은 이름의 프로젝트·직원은 건너뛰고, 이미 있는 배정은 중복으로 넣지 않습니다.</span></button>` : ''}
      ${edit ? `<button class="io-item" id="ioPplImport"><b>사원 목록 가져오기 (엑셀 CSV)</b><span>엑셀에서 "CSV"로 저장한 사원 목록을 불러옵니다. 첫 줄 머리글에 이름·부서·직위·직급·성별·입사일·퇴사일·기본 소속·업무·비고 중 있는 칸만 읽고, 같은 이름은 정보를 갱신합니다.</span></button>` : ''}
      <button class="io-item" id="ioPplCsv"><b>사원 목록 내보내기 (CSV)</b><span>사원 목록 전체를 엑셀에서 열 수 있는 파일로 받습니다. 이 파일을 고쳐서 다시 가져올 수도 있습니다.</span></button>
      <button class="io-item" id="ioCsv"><b>월간 배정표 내보내기 (CSV)</b><span>지금 보이는 기간의 직원별 월간 배정표를 엑셀에서 열 수 있는 파일로 받습니다.</span></button>
      <button class="io-item" id="ioJson"><b>백업 받기 (JSON)</b><span>프로젝트·직원·배정 전체를 파일로 받습니다. 다른 워크스페이스로 옮길 때도 씁니다.</span></button>
    </div>
    <div class="modal-actions"><button class="secondary" id="ioClose">닫기</button></div>`);
  $('ioClose').onclick = closeModal;
  if ($('ioImport')) $('ioImport').onclick = () => { closeModal(); importStaff(); };
  $('ioCsv').onclick = () => { exportStaffCsv(); closeModal(); };
  $('ioPplCsv').onclick = () => { exportPeopleCsv(); closeModal(); };
  if ($('ioPplImport')) $('ioPplImport').onclick = () => { closeModal(); importPeopleCsv(); };
  $('ioJson').onclick = () => { exportStaffJson(); closeModal(); };
}
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const csvCell = s => /[",\n]/.test(String(s)) ? `"${String(s).replace(/"/g, '""')}"` : String(s);
function exportStaffCsv() {
  const v = staffView(), months = Array.from({ length: v.len }, (_, i) => ymAdd(v.start, i));
  const rows = [['기본 소속', '직원', '업무', '비고', '재직', ...months.map(ymLong)]];
  sortedProjects().map(p => p.id).concat([null]).forEach(pid => {
    sortedMembers(staffData.members.filter(m => pid ? m.home_project_id === pid : (!m.home_project_id || !projById(m.home_project_id)))).forEach(m => {
      rows.push([pid ? projById(pid).name : '소속 없음', m.name, m.duty, m.note, m.active ? 'Y' : 'N', ...months.map(ym => { const as = memberAsg(m.id, ym); if (as.length) return as.map(a => asgName(a) + (a.ratio ? ` ${a.ratio}%` : '') + (a.status === '예정' ? '(예정)' : '')).join(' / '); const st = homeState(m, ym); return st === 'in' ? projById(m.home_project_id).name : st === 'out' || st === 'none' ? '미배정' : ''; })]);
    });
  });
  download(`인력운영_${v.start}.csv`, '﻿' + rows.map(r => r.map(csvCell).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
}
function exportStaffJson() {
  const projects = sortedProjects().map(p => ({ name: p.name, category: p.category, start_date: p.start_date, end_date: p.end_date, period_note: p.period_note, color: p.color, sort: p.sort, in_use: projInUse(p) }));
  const members = sortedMembers(staffData.members).map(m => ({ name: m.name, home: projById(m.home_project_id)?.name || '', duty: m.duty, note: m.note, active: m.active, sort: m.sort, department: m.department || '', position_title: m.position_title || '', job_grade: m.job_grade || '', gender: m.gender || '', hire_date: day10(m.hire_date) || null, leave_date: day10(m.leave_date) || null }));
  const assignments = staffData.assignments.map(a => ({ member: memById(a.member_id)?.name, project: a.project_id ? projById(a.project_id)?.name : null, label: a.label, start: ymFromDate(a.start_month), end: ymFromDate(a.end_month), status: a.status, note: a.note , ratio: a.ratio || null}));
  download(`인력운영_백업_${ymOf(new Date())}.json`, JSON.stringify({ format: 'teamnote-staffing', version: 1, projects, members, assignments }, null, 1), 'application/json');
}
function importStaff() {
  const i = document.createElement('input');
  i.type = 'file'; i.accept = '.json,application/json';
  i.onchange = async () => {
    const f = i.files[0]; if (!f) return;
    let d;
    try { d = JSON.parse(await f.text()); } catch (e) { return toast('파일을 읽을 수 없습니다. JSON 파일인지 확인하세요.'); }
    if (d.format !== 'teamnote-staffing' || !Array.isArray(d.projects) || !Array.isArray(d.members) || !Array.isArray(d.assignments)) return toast('TEAMNOTE 인력운영 파일이 아닙니다.');
    await runImport(d);
  };
  i.click();
}
async function runImport(d) {
  if (!staffData.loaded || staffData.ws !== activeWs) await loadStaff();
  const pName = new Map(staffData.projects.map(p => [p.name, p.id])), mName = new Map(staffData.members.map(m => [m.name, m.id]));
  const newP = d.projects.filter(p => p.name && !pName.has(p.name)), newM = d.members.filter(m => m.name && !mName.has(m.name));
  if (!confirm(`가져올까요?\n· 프로젝트 ${newP.length}개 추가 (이미 있는 ${d.projects.length - newP.length}개는 건너뜀)\n· 직원 ${newM.length}명 추가 (이미 있는 ${d.members.length - newM.length}명은 건너뜀)\n· 배정 최대 ${d.assignments.length}건 (중복 제외)`)) return;
  const ok = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') ? s : null;
  try {
    toast('가져오는 중...');
    const ps = await ST.insert('staff_projects', newP.map((p, i) => ({ name: String(p.name).slice(0, 100), category: p.category || '', start_date: ok(p.start_date), end_date: ok(p.end_date), period_note: p.period_note || '', color: /^#[0-9a-fA-F]{6}$/.test(p.color || '') ? p.color : STAFF_PALETTE[i % STAFF_PALETTE.length], sort: +p.sort || 0, in_use: p.in_use !== false })));
    ps.forEach(p => pName.set(p.name, p.id));
    const ms = await ST.insert('staff_members', newM.map(m => ({ name: String(m.name).slice(0, 50), home_project_id: pName.get(m.home) || null, duty: m.duty || '', note: m.note || '', active: m.active !== false, sort: +m.sort || 0, department: String(m.department || '').slice(0, 50), position_title: String(m.position_title || '').slice(0, 30), job_grade: String(m.job_grade || '').slice(0, 30), gender: ['남', '여'].includes(m.gender) ? m.gender : '', hire_date: ok(m.hire_date), leave_date: ok(m.hire_date) && ok(m.leave_date) && m.leave_date < m.hire_date ? null : ok(m.leave_date) })));
    ms.forEach(m => mName.set(m.name, m.id));
    const seen = new Set(staffData.assignments.map(a => [a.member_id, asgName(a), ymFromDate(a.start_month), ymFromDate(a.end_month)].join('|')));
    const rows = [];
    d.assignments.forEach(a => {
      const mid = mName.get(a.member), pid = a.project ? pName.get(a.project) : null, label = a.label || a.project || '';
      if (!mid || !/^\d{4}-\d{2}$/.test(a.start || '') || !/^\d{4}-\d{2}$/.test(a.end || '') || a.end < a.start || (!pid && !label)) return;
      const key = [mid, label, a.start, a.end].join('|'); if (seen.has(key)) return; seen.add(key);
      rows.push({ member_id: mid, project_id: pid, label, start_month: ymToDate(a.start), end_month: ymToDate(a.end), status: a.status === '예정' ? '예정' : '확정', note: a.note || '', ratio: +a.ratio >= 1 && +a.ratio <= 99 ? Math.round(+a.ratio) : null });
    });
    await ST.insert('staff_assignments', rows);
    toast(`가져왔습니다: 프로젝트 ${ps.length}, 직원 ${ms.length}, 배정 ${rows.length}`);
  } catch (e) { toast('가져오는 중 오류: ' + e.message); }
  loadStaff();
}
