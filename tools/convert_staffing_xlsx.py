# 인력운용 엑셀(202612-인력운용 양식) → TEAMNOTE 인력운영 가져오기 JSON
# 사용법: pip install openpyxl && python3 tools/convert_staffing_xlsx.py 인력운용.xlsx 결과.json
# 양식 가정: 2~9행 C열 프로젝트(그룹)·F열 기간, 12행 월 머리글(G열=2026년 11월부터 14개월),
#           13행부터 B열 순번·C열 이름·D열 업무·F열 비고, 순번 없는 행은 그룹 머리글.
#           월 머리글 시작이 다르면 아래 MONTHS 의 2026·10(11월) 값을 고치세요.
import openpyxl, re, json, sys
src, out = sys.argv[1], sys.argv[2]
wb = openpyxl.load_workbook(src); ws = wb.active
MONTHS = {c: f"{2026 + (c - 7 + 10) // 12}-{(c - 7 + 10) % 12 + 1:02d}" for c in range(7, 21)}  # G=2026-11 … T=2027-12
norm = lambda s: re.sub(r'\s+', ' ', str(s)).strip() if s is not None else ''
PALETTE = ['#3977d5', '#0e8a7e', '#c2410c', '#7c3aed', '#be185d', '#15803d', '#b45309', '#0369a1', '#9333ea', '#dc2626', '#4d7c0f', '#0f766e', '#a16207', '#1d4ed8', '#db2777']

def parse_period(t):
    t = norm(t)
    ds = re.findall(r'(\d{4})[.\-](\d{2})[.\-](\d{2})', t)
    ds = [f"{y}-{m}-{d}" for y, m, d in ds]
    if '~' in t and len(ds) >= 2: return ds[0], ds[1]
    if len(ds) == 1: return None, ds[0]
    return None, None

# 위쪽 요약표: 프로젝트(=그룹) 8개
groups = []
for r in range(2, 10):
    name = norm(ws.cell(r, 3).value)
    if name: groups.append({'name': name, 'period': norm(ws.cell(r, 6).value)})
cat = {'사무실상주': '사무실상주', '비상주유지보수': '비상주유지보수', '상주유지보수': '상주유지보수'}
projects = []
for i, g in enumerate(groups):
    s, e = parse_period(g['period'])
    # 날짜로 옮긴 앞부분을 빼고 남은 설명만 메모로 (예: "(2개월) / 안정화 2026.12.17 ~ 2027.01.31")
    rest = re.sub(r'^\s*(\d{4}[.\-]\d{2}[.\-]\d{2})?\s*~?\s*(\d{4}[.\-]\d{2}[.\-]\d{2})?\s*', '', g['period']).strip()
    projects.append({'name': g['name'], 'category': cat.get(g['name'], '프로젝트'), 'start_date': s, 'end_date': e,
                     'period_note': rest, 'color': PALETTE[i % len(PALETTE)], 'sort': i + 1})

# 아래 표: 그룹 머리글 행(B 비어 있고 C에 글자) 순서대로 위쪽 프로젝트와 대응
LABEL_MAP = {'화재': '화재보험협회', '대한산업평가': '대한산업 평가', '대한산업추가고도화': '대한산업 추가고도화'}
EXTRA_PROJECTS = ['조폐공사', '대한산업', '대한산업 추가고도화', '대한산업 평가', '한국학', '한국학 학사행정연동', '내부유지보수']
merged = {}
for m in ws.merged_cells.ranges:
    if m.min_row == m.max_row and m.min_row >= 13:
        merged[(m.min_row, m.min_col)] = m.max_col
members, assignments, gi, current = [], [], 0, groups[0]['name']
headers_seen = []
for r in range(13, ws.max_row + 1):
    b, c = ws.cell(r, 2).value, norm(ws.cell(r, 3).value)
    if not c: continue
    if b is None:  # 그룹 머리글
        gi += 1; current = groups[gi]['name']; headers_seen.append((c, current)); continue
    m = {'name': c, 'home': current, 'duty': norm(ws.cell(r, 4).value), 'note': norm(ws.cell(r, 6).value), 'sort': len([x for x in members if x['home'] == current]) + 1}
    members.append(m)
    cells = {}
    for col in range(7, 21):
        v = norm(ws.cell(r, col).value)
        if v:
            end = merged.get((r, col), col)
            for cc in range(col, end + 1): cells[cc] = v
    run = None
    for col in range(7, 22):
        v = cells.get(col)
        v = LABEL_MAP.get(v.replace(' ', ''), LABEL_MAP.get(v, v)) if v else None
        if run and v == run['label'] and col <= 20:
            run['end'] = MONTHS[col]; continue
        if run and run['label'] != current:  # 기본 소속과 같은 이름은 따로 배정하지 않음
            assignments.append({'member': m['name'], 'project': run['label'] if run['label'] in [p['name'] for p in projects] + EXTRA_PROJECTS else None,
                                'label': run['label'], 'start': run['start'], 'end': run['end'], 'status': '확정', 'note': ''})
        run = {'label': v, 'start': MONTHS[col], 'end': MONTHS[col]} if v and col <= 20 else None
for i, n in enumerate(EXTRA_PROJECTS):
    projects.append({'name': n, 'category': '프로젝트', 'start_date': None, 'end_date': None, 'period_note': '',
                     'color': PALETTE[(len(groups) + i) % len(PALETTE)], 'sort': len(groups) + i + 1})
used = {a['project'] for a in assignments} | {m['home'] for m in members}
projects = [p for p in projects if p['name'] in used]
data = {'format': 'teamnote-staffing', 'version': 1, 'source': '202612-인력운용', 'projects': projects, 'members': members, 'assignments': assignments}
json.dump(data, open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print('그룹 대응:', headers_seen)
print('프로젝트', len(projects), [p['name'] for p in projects])
print('직원', len(members), '| 그룹별:', {g['name']: sum(1 for m in members if m['home'] == g['name']) for g in groups})
print('배정', len(assignments))
for a in assignments: print('  ', a['member'], a['label'], a['start'], '~', a['end'], '(프로젝트)' if a['project'] else '(이름만)')
