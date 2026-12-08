# TEAMNOTE v2 — 멀티 워크스페이스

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

아직 완성되지 않은 팀 협업 기능: 이메일 초대/초대 수락, 역할별 관리 UI, 실시간 공동 편집, 댓글, 첨부파일, 문서 버전 이력. 공유 토글은 DB에 저장되지만 실제 구성원 초대/공유 링크 발급 기능은 다음 단계입니다. 실제 운영 전 RLS와 권한 정책을 별도 테스트해야 합니다.
