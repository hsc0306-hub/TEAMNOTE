-- TEAMNOTE v2.1 권한 보완 (이미 supabase_schema.sql을 실행한 프로젝트용)
-- Supabase SQL Editor에서 이 파일 전체를 한 번 실행하세요. 여러 번 실행해도 안전합니다.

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
