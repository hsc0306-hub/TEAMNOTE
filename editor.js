// TEAMNOTE 문서 편집기 (Tiptap 기반)
// - 상단 서식 도구막대, 마크다운 단축 입력(# , - , [ ] 등), "/" 블록 메뉴
// - 문서 본문은 HTML로 저장. 예전 일반 텍스트 문서는 열 때 자동으로 문단으로 변환
let ed = null, slash = null, slashIdx = 0;

function isRich(h) { return /^\s*<(p|h[1-6]|ul|ol|blockquote|pre|table|hr|div)[\s>\/]/i.test(h || ''); }
function plainText(h) {
  h = h || '';
  if (!isRich(h)) return h;
  const d = new DOMParser().parseFromString(h.replace(/<\/(p|h[1-6]|li|blockquote|pre|td|th)>/gi, ' $&'), 'text/html');
  return d.body.textContent || '';
}
function toEditorHTML(b) {
  if (!b) return '';
  if (isRich(b)) return b;
  return b.split('\n').map(l => '<p>' + esc(l) + '</p>').join('');
}

const TOOLS = [
  { id: 'p', label: '본문', title: '본문', run: e => e.chain().focus().setParagraph().run(), on: e => e.isActive('paragraph') },
  { id: 'h1', label: 'H1', title: '제목 1', run: e => e.chain().focus().toggleHeading({ level: 1 }).run(), on: e => e.isActive('heading', { level: 1 }) },
  { id: 'h2', label: 'H2', title: '제목 2', run: e => e.chain().focus().toggleHeading({ level: 2 }).run(), on: e => e.isActive('heading', { level: 2 }) },
  { id: 'h3', label: 'H3', title: '제목 3', run: e => e.chain().focus().toggleHeading({ level: 3 }).run(), on: e => e.isActive('heading', { level: 3 }) },
  { sep: true },
  { id: 'b', label: '<b>B</b>', title: '굵게 (Ctrl+B)', run: e => e.chain().focus().toggleBold().run(), on: e => e.isActive('bold') },
  { id: 'i', label: '<i>I</i>', title: '기울임 (Ctrl+I)', run: e => e.chain().focus().toggleItalic().run(), on: e => e.isActive('italic') },
  { id: 'u', label: '<u>U</u>', title: '밑줄 (Ctrl+U)', run: e => e.chain().focus().toggleUnderline().run(), on: e => e.isActive('underline') },
  { id: 's', label: '<s>S</s>', title: '취소선', run: e => e.chain().focus().toggleStrike().run(), on: e => e.isActive('strike') },
  { id: 'hl', label: '형광', title: '형광펜', run: e => e.chain().focus().toggleHighlight().run(), on: e => e.isActive('highlight') },
  { id: 'link', label: '링크', title: '링크 (Ctrl+클릭으로 열기)', run: setLink, on: e => e.isActive('link') },
  { sep: true },
  { id: 'ul', label: '• 목록', title: '글머리 목록', run: e => e.chain().focus().toggleBulletList().run(), on: e => e.isActive('bulletList') },
  { id: 'ol', label: '1. 목록', title: '번호 목록', run: e => e.chain().focus().toggleOrderedList().run(), on: e => e.isActive('orderedList') },
  { id: 'task', label: '☑ 체크', title: '체크리스트', run: e => e.chain().focus().toggleTaskList().run(), on: e => e.isActive('taskList') },
  { id: 'quote', label: '인용', title: '인용', run: e => e.chain().focus().toggleBlockquote().run(), on: e => e.isActive('blockquote') },
  { id: 'code', label: '코드', title: '코드 블록', run: e => e.chain().focus().toggleCodeBlock().run(), on: e => e.isActive('codeBlock') },
  { id: 'table', label: '표', title: '표 넣기', run: e => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(), on: () => false },
  { id: 'hr', label: '구분선', title: '구분선', run: e => e.chain().focus().setHorizontalRule().run(), on: () => false },
  { id: 'file', label: '첨부', title: '사진·파일 첨부 (붙여넣기·끌어놓기도 가능)', run: () => pickFiles(), on: () => false },
  { sep: true },
  { id: 'undo', label: '↶', title: '되돌리기 (Ctrl+Z)', run: e => e.chain().focus().undo().run(), on: () => false },
  { id: 'redo', label: '↷', title: '다시 실행 (Ctrl+Shift+Z)', run: e => e.chain().focus().redo().run(), on: () => false },
];
const TABLE_TOOLS = [
  { id: 'row', label: '+ 행', title: '아래에 행 추가', run: e => e.chain().focus().addRowAfter().run() },
  { id: 'col', label: '+ 열', title: '오른쪽에 열 추가', run: e => e.chain().focus().addColumnAfter().run() },
  { id: 'drow', label: '− 행', title: '행 삭제', run: e => e.chain().focus().deleteRow().run() },
  { id: 'dcol', label: '− 열', title: '열 삭제', run: e => e.chain().focus().deleteColumn().run() },
  { id: 'dtbl', label: '표 삭제', title: '표 삭제', run: e => e.chain().focus().deleteTable().run() },
];
const SLASH_ITEMS = [
  { label: '본문', hint: '일반 텍스트', keys: 'text p 본문 텍스트', run: e => e.chain().focus().setParagraph().run() },
  { label: '제목 1', hint: '큰 제목', keys: 'h1 heading 제목1 제목 1', run: e => e.chain().focus().setHeading({ level: 1 }).run() },
  { label: '제목 2', hint: '중간 제목', keys: 'h2 heading 제목2 제목 2', run: e => e.chain().focus().setHeading({ level: 2 }).run() },
  { label: '제목 3', hint: '작은 제목', keys: 'h3 heading 제목3 제목 3', run: e => e.chain().focus().setHeading({ level: 3 }).run() },
  { label: '글머리 목록', hint: '• 항목', keys: 'ul bullet list 목록 글머리', run: e => e.chain().focus().toggleBulletList().run() },
  { label: '번호 목록', hint: '1. 항목', keys: 'ol number list 목록 번호', run: e => e.chain().focus().toggleOrderedList().run() },
  { label: '체크리스트', hint: '할 일 체크', keys: 'todo task check 체크 할일 할 일', run: e => e.chain().focus().toggleTaskList().run() },
  { label: '인용', hint: '인용문', keys: 'quote 인용', run: e => e.chain().focus().toggleBlockquote().run() },
  { label: '코드 블록', hint: '코드 붙여넣기', keys: 'code 코드', run: e => e.chain().focus().toggleCodeBlock().run() },
  { label: '표', hint: '3×3 표', keys: 'table 표 테이블', run: e => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { label: '구분선', hint: '가로줄', keys: 'hr divider line 구분선 줄', run: e => e.chain().focus().setHorizontalRule().run() },
  { label: '사진·파일', hint: '첨부하기', keys: 'image file photo 사진 파일 첨부 이미지', run: () => pickFiles() },
];

function setLink(e) {
  const prev = e.getAttributes('link').href || '';
  const url = window.prompt('링크 주소를 입력하세요 (비우면 링크 제거)', prev);
  if (url === null) return;
  if (url.trim() === '') { e.chain().focus().extendMarkRange('link').unsetLink().run(); return; }
  const href = /^(https?:|mailto:|tel:)/i.test(url.trim()) ? url.trim() : 'https://' + url.trim();
  e.chain().focus().extendMarkRange('link').setLink({ href }).run();
}

function renderToolbar(editable) {
  const bar = $('edToolbar');
  if (!bar) return;
  if (!editable) { bar.style.display = 'none'; return; }
  const btn = t => t.sep ? '<span class="sep" aria-hidden="true"></span>'
    : `<button type="button" data-tool="${t.id}" title="${esc(t.title)}" aria-label="${esc(t.title)}">${t.label}</button>`;
  bar.innerHTML = TOOLS.map(btn).join('') + '<span class="tbl"><span class="sep" aria-hidden="true"></span>' + TABLE_TOOLS.map(btn).join('') + '</span>';
  bar.querySelectorAll('button').forEach(b => {
    b.onmousedown = ev => ev.preventDefault(); // 편집기 선택 영역 유지
    b.onclick = () => { const t = TOOLS.find(x => x.id === b.dataset.tool) || TABLE_TOOLS.find(x => x.id === b.dataset.tool); if (ed && t) t.run(ed); };
  });
}
function updateToolbar() {
  const bar = $('edToolbar');
  if (!bar || !ed) return;
  TOOLS.forEach(t => { if (t.sep) return; const b = bar.querySelector(`[data-tool="${t.id}"]`); if (b) b.classList.toggle('on', !!t.on(ed)); });
  bar.classList.toggle('in-table', ed.isActive('table'));
}

// "/" 블록 메뉴
function checkSlash() {
  if (!ed || !ed.isEditable) return hideSlash();
  const { $from, empty } = ed.state.selection;
  if (!empty || $from.parent.type.name === 'codeBlock') return hideSlash();
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼');
  const m = before.match(/(?:^|\s)\/([^\s\/]*)$/);
  if (!m) return hideSlash();
  const q = m[1].toLowerCase();
  const items = SLASH_ITEMS.filter(i => !q || i.label.toLowerCase().includes(q) || i.keys.toLowerCase().includes(q));
  if (!items.length) return hideSlash();
  const changed = !slash || slash.query !== q;
  slash = { from: $from.pos - m[1].length - 1, to: $from.pos, query: q, items };
  if (changed) slashIdx = 0;
  drawSlash();
}
function drawSlash() {
  const menu = $('slashMenu');
  if (!menu || !slash) return;
  menu.innerHTML = slash.items.map((it, i) => `<button type="button" role="option" aria-selected="${i === slashIdx}" class="${i === slashIdx ? 'on' : ''}" data-i="${i}">${esc(it.label)}<small>${esc(it.hint)}</small></button>`).join('');
  menu.querySelectorAll('button').forEach(b => { b.onmousedown = ev => { ev.preventDefault(); pickSlash(+b.dataset.i); }; });
  const c = ed.view.coordsAtPos(slash.from);
  menu.style.display = 'block';
  const h = menu.offsetHeight, w = menu.offsetWidth;
  menu.style.left = Math.max(8, Math.min(c.left, window.innerWidth - w - 8)) + 'px';
  menu.style.top = (c.bottom + 6 + h > window.innerHeight ? Math.max(8, c.top - h - 6) : c.bottom + 6) + 'px';
  const on = menu.querySelector('.on'); if (on) on.scrollIntoView({ block: 'nearest' });
}
function hideSlash() { slash = null; const m = $('slashMenu'); if (m) m.style.display = 'none'; }
function pickSlash(i) {
  if (!slash || !ed) return;
  const it = slash.items[i], { from, to } = slash;
  hideSlash();
  ed.chain().focus().deleteRange({ from, to }).run();
  it.run(ed);
}
function slashKey(ev) {
  if (!slash) return false;
  if (ev.key === 'ArrowDown') { slashIdx = (slashIdx + 1) % slash.items.length; drawSlash(); return true; }
  if (ev.key === 'ArrowUp') { slashIdx = (slashIdx - 1 + slash.items.length) % slash.items.length; drawSlash(); return true; }
  if (ev.key === 'Enter' || ev.key === 'Tab') { pickSlash(slashIdx); return true; }
  if (ev.key === 'Escape') { hideSlash(); return true; }
  return false;
}

// 편집기와 버전 미리보기가 함께 쓰는 확장 목록
function buildExtensions(placeholder) {
  const T = window.Tiptap;
  // 비공개 저장소 사진은 sb://경로로 저장하고, 보여줄 때만 임시 주소로 바꿈
  const PrivateImage = T.Image.extend({
    addNodeView() {
      return ({ node }) => {
        const img = document.createElement('img');
        img.alt = node.attrs.alt || '';
        setImgSrc(img, node.attrs.src);
        return { dom: img, update: nn => { if (nn.type.name !== 'image') return false; if (nn.attrs.src !== node.attrs.src) setImgSrc(img, nn.attrs.src); node = nn; return true; } };
      };
    },
  }).configure({ allowBase64: false });
  const list = [
    T.StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
    T.Underline, T.Highlight,
    T.Link.configure({ openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' } }),
    T.TaskList, T.TaskItem.configure({ nested: true }),
    T.Table.configure({ resizable: false }), T.TableRow, T.TableHeader, T.TableCell,
    PrivateImage,
  ];
  if (placeholder) list.push(T.Placeholder.configure({ placeholder }));
  return list;
}

function destroyEditor() { hideSlash(); if (ed) { ed.destroy(); ed = null; } }
function mountEditor(note, editable) {
  destroyEditor();
  const host = $('noteBody'), T = window.Tiptap;
  if (!T) {
    host.innerHTML = `<p style="color:#b42318">편집기를 불러오지 못했습니다. 새로고침해 주세요.</p><div style="white-space:pre-wrap">${esc(plainText(note.body))}</div>`;
    renderToolbar(false);
    return;
  }
  ed = new T.Editor({
    element: host,
    editable,
    content: toEditorHTML(note.body),
    extensions: buildExtensions('내용을 입력하거나 / 를 눌러 제목·체크리스트·표를 넣어보세요'),
    editorProps: {
      handleKeyDown: (view, ev) => slashKey(ev),
      // 사진·파일을 붙여넣거나 끌어놓으면 바로 첨부
      handlePaste: (view, ev) => {
        const files = [...(ev.clipboardData?.files || [])];
        if (!files.length || !view.editable) return false;
        uploadFiles(files); return true;
      },
      handleDrop: (view, ev, slice, moved) => {
        const files = [...(ev.dataTransfer?.files || [])];
        if (moved || !files.length || !view.editable) return false;
        const p = view.posAtCoords({ left: ev.clientX, top: ev.clientY });
        uploadFiles(files, p ? p.pos : null); return true;
      },
      handleClick: (view, pos, ev) => {
        const a = ev.target.closest && ev.target.closest('a[href]');
        if (a && (ev.ctrlKey || ev.metaKey || !ed.isEditable)) { window.open(a.href, '_blank', 'noopener'); return true; }
        return false;
      },
    },
    onUpdate: () => { queueSave(); checkSlash(); },
    onSelectionUpdate: () => { checkSlash(); updateToolbar(); },
    onTransaction: updateToolbar,
    onBlur: () => setTimeout(() => { if (ed && !ed.isFocused) hideSlash(); }, 150),
  });
  renderToolbar(editable);
  updateToolbar();
}
