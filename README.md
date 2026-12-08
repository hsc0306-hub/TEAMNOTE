# TEAMNOTE v2.3 — 멀티 워크스페이스

## 데이터베이스 업데이트 방법
- **새 Supabase 프로젝트**: SQL Editor에서 `supabase_schema.sql` 하나만 실행
- **이미 쓰고 있는 프로젝트**: 새 버전이 나올 때마다 `supabase_update.sql` 전체를 실행 (v2.1~v2.3 누적, 여러 번 실행해도 안전)

## v2.3에서 바뀐 점 — 팀원 초대와 구성원 관리
- 사이드바 **구성원 · 초대**에서 구성원 목록(이름·이메일·역할) 확인
- 소유자·관리자가 **초대 링크** 생성 → 카카오톡·메일 등으로 전달 → 받은 사람이 링크를 열고 로그인/가입하면 자동 참여 (메일 서버 설정 불필요)
  - 초대 역할(관리자/편집자/보기 전용), 특정 이메일 전용, 유효 기간(1·7·30일), 한 번만 사용 설정
  - 만든 초대 목록에서 링크 다시 복사, 취소
- 역할 변경, 내보내기, 스스로 나가기
- 권한 규칙: 관리자 지정·변경은 소유자만, 관리자는 편집자·보기 전용만 초대·변경·내보내기, 소유자는 나가거나 내보낼 수 없음


## v2.2에서 바뀐 점
- 노션식 문서 편집기: 제목(H1~H3), 굵게·기울임·밑줄·취소선·형광펜, 링크, 글머리/번호 목록, 체크리스트, 인용, 코드 블록, 표, 구분선, 되돌리기
- 빈 줄에서 `/` 를 누르면 블록 메뉴, `# `·`- `·`1. `·`[ ] `·`> ` 처럼 입력하면 바로 서식 적용
- 링크는 Ctrl(맥은 Cmd)+클릭으로 새 탭에서 열기
- 즐겨찾기가 계정별로 따로 저장 (`note_stars` 테이블)
- 보기 전용(viewer) 구성원은 문서를 읽기만 가능
- 본문은 HTML로 저장되며, 예전 일반 텍스트 문서는 열 때 자동으로 문단으로 바뀜. 목록 미리보기와 검색은 글자만 대상으로 함

편집기 라이브러리(Tiptap)는 `vendor/tiptap.bundle.js`에 포함되어 있어 별도 설치가 필요 없습니다. 다시 빌드하려면 `editor-src` 폴더에서 `npm install && npm run build`를 실행하세요.


## v2.1에서 바뀐 점
- 입력 직후 다른 문서·워크스페이스로 이동하거나 창을 닫아도 마지막 입력이 저장되도록 수정
- 직접 추가한 폴더가 새로고침 후에도 유지되고, 문서의 폴더 선택 목록에도 표시되도록 수정 (이전에는 문서를 고치면 폴더가 '업무'로 바뀌던 문제)
- 데모 환영 문서에 `\n`이 글자로 보이던 문제 수정
- 로그아웃 버튼 추가(사이드바 하단, 워크스페이스 전환 창), 마지막으로 쓰던 워크스페이스 기억
- 공유 설정은 작성자나 관리자만 변경 가능, 관리자가 구성원을 'owner'로 추가할 수 없도록 권한 보완
- 앱 아이콘, 파비콘, 홈 화면 설치용 manifest 추가


## 이번 버전에서 바뀐 점
- 하나의 계정/브라우저에서 여러 워크스페이스를 전환
- 개인, 회사, 프로젝트 등 독립 공간 생성
- 워크스페이스별 문서 분리
- 문서 생성/수정/삭제, 검색, 폴더, 즐겨찾기, 공유 상태
- PC/모바일 반응형 화면
- 로컬 데모 데이터는 브라우저 localStorage에 저장
- Supabase 연결 시 사용자별 워크스페이스/문서 데이터 사용

## 즉시 실행 (데모)
1. ZIP 압축 해제
2. `index.html`을 Chrome 또는 Edge로 열기
3. 왼쪽 위 워크스페이스 이름을 눌러 공간 전환/새 공간 생성
4. 각 공간에서 별도로 문서 작성

데모 데이터는 현재 브라우저에만 저장되며 다른 기기나 팀원과 동기화되지 않습니다.

## Supabase 연결
1. Supabase 새 프로젝트 생성
2. SQL Editor에서 `supabase_schema.sql` 전체 실행
3. Project Settings > API에서 Project URL 및 anon/public key 복사
4. `index.html` 상단 `SUPABASE_URL`, `SUPABASE_ANON_KEY` 교체
5. Authentication > Providers에서 Email 활성화
6. `index.html`을 정적 호스팅에 배포

**절대 service_role 키를 브라우저 코드에 넣지 마세요.**

## 구현 범위와 주의
현재 v2는 멀티 워크스페이스 생성/전환과 공간별 문서 분리를 구현한 MVP입니다. 클라우드 사용 시 `create_workspace` RPC가 공간과 소유자 멤버십을 함께 생성합니다.

아직 완성되지 않은 팀 협업 기능: 실시간 갱신·공동 편집, 댓글, 첨부파일, 문서 버전 이력. 실제 운영 전 RLS와 권한 정책을 별도 테스트해야 합니다.

## 카카오 로그인 설정 (Supabase Auth)
1. Kakao Developers에서 앱을 생성하거나 기존 앱을 선택합니다.
2. 앱 > 플랫폼 키 > REST API 키에서 REST API 키를 확인합니다.
3. Supabase Dashboard > Authentication > Sign In / Providers > Kakao에서 Callback URL을 복사합니다.
4. Kakao Developers의 REST API 키 설정에서 Kakao Login Redirect URI에 위 Supabase Callback URL을 등록합니다.
5. Kakao Developers > 제품 설정 > 카카오 로그인 > 일반에서 카카오 로그인을 ON으로 설정합니다.
6. Kakao Developers > 제품 설정 > 카카오 로그인 > 보안에서 Client Secret을 활성화하고 값을 복사합니다.
7. Supabase > Authentication > Sign In / Providers > Kakao에서 Kakao를 ON으로 하고 Client ID(REST API 키)와 Client Secret을 입력해 저장합니다.
8. Supabase > Authentication > URL Configuration의 Redirect URLs에 GitHub Pages 주소(예: https://계정.github.io/TEAMNOTE/)를 등록합니다.
9. 배포한 TEAMNOTE의 로그인 화면에서 '카카오로 시작하기'를 눌러 테스트합니다.

카카오 이메일 동의 항목은 앱의 권한 상태에 따라 제공되지 않을 수 있습니다. 이메일을 받지 못하는 앱이라면 Supabase Kakao Provider의 이메일 없는 사용자 허용 옵션을 검토하세요. Client Secret은 Supabase 설정에만 입력하고 HTML/JavaScript에 넣지 마세요.

## 팀 협업 기능 다음 개발 단계
초대·구성원 관리는 v2.3에서 구현되었습니다. 다음 단계는 Supabase Realtime으로 같은 워크스페이스의 문서 목록과 열린 문서를 다른 접속자에게 바로 갱신하는 것입니다. 실시간 공동 편집(동시 커서/충돌 없는 편집)은 그다음 별도 단계로 진행합니다.
