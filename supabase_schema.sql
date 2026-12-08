-- TEAMNOTE v2.2: multi-workspace schema
-- Supabase SQL Editor에서 새 프로젝트에 전체 실행하세요.
create extension if not exists pgcrypto;

create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 100),
  description text not null default '',
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create table if not exists public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','admin','member','viewer')),
  joined_at timestamptz not null default now(),
  primary key(workspace_id,user_id)
);
create table if not exists public.notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null default '새 문서', body text not null default '',
  folder text not null default '업무', is_starred boolean not null default false,
  is_shared boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists notes_ws_updated_idx on public.notes(workspace_id,updated_at desc);
create index if not exists members_user_idx on public.workspace_members(user_id);

-- SECURITY DEFINER helper functions avoid recursive RLS lookups on membership table.
create or replace function public.is_workspace_member(target_workspace uuid)
returns boolean language sql stable security definer set search_path=public
as $$ select exists(select 1 from public.workspace_members where workspace_id=target_workspace and user_id=auth.uid()) $$;
create or replace function public.workspace_role(target_workspace uuid)
returns text language sql stable security definer set search_path=public
as $$ select role from public.workspace_members where workspace_id=target_workspace and user_id=auth.uid() limit 1 $$;
revoke all on function public.is_workspace_member(uuid) from public;
revoke all on function public.workspace_role(uuid) from public;
grant execute on function public.is_workspace_member(uuid) to authenticated;
grant execute on function public.workspace_role(uuid) to authenticated;

-- Create a workspace and make the caller its owner in one transaction.
create or replace function public.create_workspace(workspace_name text, workspace_description text default '')
returns uuid language plpgsql security definer set search_path=public
as $$ declare new_id uuid; begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if workspace_name is null or length(trim(workspace_name))=0 then raise exception 'Workspace name is required'; end if;
  insert into public.workspaces(name,description,created_by) values(trim(workspace_name),coalesce(workspace_description,''),auth.uid()) returning id into new_id;
  insert into public.workspace_members(workspace_id,user_id,role) values(new_id,auth.uid(),'owner');
  return new_id;
end $$;
revoke all on function public.create_workspace(text,text) from public;
grant execute on function public.create_workspace(text,text) to authenticated;

alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.notes enable row level security;

drop policy if exists "workspace_select_members" on public.workspaces;
create policy "workspace_select_members" on public.workspaces for select to authenticated using (public.is_workspace_member(id));
drop policy if exists "workspace_update_admins" on public.workspaces;
create policy "workspace_update_admins" on public.workspaces for update to authenticated using (public.workspace_role(id) in ('owner','admin')) with check (public.workspace_role(id) in ('owner','admin'));

drop policy if exists "members_select_memberships" on public.workspace_members;
create policy "members_select_memberships" on public.workspace_members for select to authenticated using (public.is_workspace_member(workspace_id));
drop policy if exists "admins_insert_members" on public.workspace_members;
create policy "admins_insert_members" on public.workspace_members for insert to authenticated with check (public.workspace_role(workspace_id) in ('owner','admin') and role <> 'owner');
drop policy if exists "admins_delete_members" on public.workspace_members;
create policy "admins_delete_members" on public.workspace_members for delete to authenticated using (public.workspace_role(workspace_id) in ('owner','admin') and role <> 'owner');

drop policy if exists "members_read_shared_notes" on public.notes;
create policy "members_read_shared_notes" on public.notes for select to authenticated using (
  public.is_workspace_member(workspace_id) and (is_shared=true or owner_id=auth.uid())
);
drop policy if exists "members_create_notes" on public.notes;
create policy "members_create_notes" on public.notes for insert to authenticated with check (
  owner_id=auth.uid() and public.workspace_role(workspace_id) in ('owner','admin','member')
);
drop policy if exists "members_update_notes" on public.notes;
create policy "members_update_notes" on public.notes for update to authenticated using (
  public.workspace_role(workspace_id) in ('owner','admin','member') and (owner_id=auth.uid() or is_shared=true)
) with check (
  public.workspace_role(workspace_id) in ('owner','admin','member') and (owner_id=auth.uid() or is_shared=true)
);
drop policy if exists "members_delete_own_notes" on public.notes;
create policy "members_delete_own_notes" on public.notes for delete to authenticated using (
  owner_id=auth.uid() or public.workspace_role(workspace_id) in ('owner','admin')
);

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

-- 초대 기능은 다음 버전에서 초대 토큰/만료/수락 절차를 별도로 추가하세요.
