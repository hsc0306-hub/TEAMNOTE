-- TEAMNOTE v2.2 업데이트 (이미 supabase_schema.sql을 실행한 프로젝트용)
-- Supabase SQL Editor에서 이 파일 전체를 한 번 실행하세요. v2.1 변경도 포함되어 있고, 여러 번 실행해도 안전합니다.
-- 1) 문서 수정 시 보호 규칙
--    - 작성자(owner_id)와 워크스페이스(workspace_id)는 바꿀 수 없음
--    - 공유 설정(is_shared)은 작성자 또는 워크스페이스 owner/admin만 변경 가능
create or replace function public.guard_note_update()
returns trigger language plpgsql security definer set search_path=public
as $$ begin
  if new.owner_id is distinct from old.owner_id then
    raise exception '문서 작성자는 변경할 수 없습니다.';
  end if;
  if new.workspace_id is distinct from old.workspace_id then
    raise exception '문서의 워크스페이스는 변경할 수 없습니다.';
  end if;
  if new.is_shared is distinct from old.is_shared
     and auth.uid() is not null
     and old.owner_id <> auth.uid()
     and coalesce(public.workspace_role(old.workspace_id),'') not in ('owner','admin') then
    raise exception '공유 설정은 작성자나 관리자만 바꿀 수 있습니다.';
  end if;
  return new;
end $$;
drop trigger if exists notes_guard_update on public.notes;
create trigger notes_guard_update before update on public.notes
  for each row execute function public.guard_note_update();

-- 2) 관리자가 구성원을 추가할 때 'owner' 역할은 줄 수 없음
drop policy if exists "admins_insert_members" on public.workspace_members;
create policy "admins_insert_members" on public.workspace_members for insert to authenticated
  with check (public.workspace_role(workspace_id) in ('owner','admin') and role <> 'owner');

-- 3) 즐겨찾기를 계정별로 저장 (v2.2)
create table if not exists public.note_stars (
  note_id uuid not null references public.notes(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key(note_id,user_id)
);
create index if not exists note_stars_user_idx on public.note_stars(user_id);
alter table public.note_stars enable row level security;
drop policy if exists "stars_select_own" on public.note_stars;
create policy "stars_select_own" on public.note_stars for select to authenticated using (user_id=auth.uid());
-- 내가 볼 수 있는 문서에만 별표 가능 (notes 테이블의 읽기 권한이 그대로 적용됨)
drop policy if exists "stars_insert_own" on public.note_stars;
create policy "stars_insert_own" on public.note_stars for insert to authenticated
  with check (user_id=auth.uid() and exists(select 1 from public.notes n where n.id=note_id));
drop policy if exists "stars_delete_own" on public.note_stars;
create policy "stars_delete_own" on public.note_stars for delete to authenticated using (user_id=auth.uid());

-- 기존 즐겨찾기(문서 단위 is_starred)는 문서 작성자의 즐겨찾기로 옮김. notes.is_starred 컬럼은 더 이상 쓰지 않음
insert into public.note_stars(note_id,user_id)
  select id, owner_id from public.notes where is_starred = true
  on conflict do nothing;
