-- TEAMNOTE v2.4: multi-workspace schema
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
-- 마지막으로 수정한 사람 (v2.4)
alter table public.notes add column if not exists updated_by uuid default auth.uid() references auth.users(id) on delete set null;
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
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  new.updated_at := now();  -- 저장 시각은 서버 기준 (기기마다 시계가 달라도 순서가 꼬이지 않게)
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

-- 4) 초대 링크와 구성원 관리 (v2.3)
--    역할: owner(소유자) > admin(관리자) > member(편집자) > viewer(보기 전용)
--    - 관리자 지정·변경은 소유자만, 관리자는 편집자·보기 전용만 초대·변경·내보내기 가능
--    - 소유자가 아닌 구성원은 스스로 워크스페이스에서 나갈 수 있음
drop policy if exists "admins_insert_members" on public.workspace_members;
create policy "admins_insert_members" on public.workspace_members for insert to authenticated
  with check (role <> 'owner' and (public.workspace_role(workspace_id) = 'owner'
    or (public.workspace_role(workspace_id) = 'admin' and role in ('member','viewer'))));
drop policy if exists "admins_delete_members" on public.workspace_members;
create policy "admins_delete_members" on public.workspace_members for delete to authenticated
  using (role <> 'owner' and (user_id = auth.uid()
    or public.workspace_role(workspace_id) = 'owner'
    or (public.workspace_role(workspace_id) = 'admin' and role in ('member','viewer'))));

create table if not exists public.workspace_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  token uuid not null unique default gen_random_uuid(),
  role text not null default 'member' check (role in ('admin','member','viewer')),
  email text check (email is null or email = lower(email)),
  max_uses int check (max_uses is null or max_uses > 0),
  uses int not null default 0,
  expires_at timestamptz not null default now() + interval '7 days',
  created_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists invites_ws_idx on public.workspace_invites(workspace_id);
alter table public.workspace_invites enable row level security;
drop policy if exists "invites_select_admins" on public.workspace_invites;
create policy "invites_select_admins" on public.workspace_invites for select to authenticated
  using (public.workspace_role(workspace_id) in ('owner','admin'));
drop policy if exists "invites_insert_admins" on public.workspace_invites;
create policy "invites_insert_admins" on public.workspace_invites for insert to authenticated
  with check (created_by = auth.uid() and uses = 0 and (public.workspace_role(workspace_id) = 'owner'
    or (public.workspace_role(workspace_id) = 'admin' and role in ('member','viewer'))));
drop policy if exists "invites_delete_admins" on public.workspace_invites;
create policy "invites_delete_admins" on public.workspace_invites for delete to authenticated
  using (public.workspace_role(workspace_id) in ('owner','admin'));

-- 초대 링크를 연 사람에게 보여줄 정보 (로그인 전에도 조회 가능, 워크스페이스 이름과 역할만 공개)
create or replace function public.get_invite_info(invite_token uuid)
returns table(workspace_name text, role text, status text)
language plpgsql stable security definer set search_path=public
as $$ declare inv public.workspace_invites%rowtype; begin
  select * into inv from public.workspace_invites i where i.token = invite_token;
  if not found then return query select null::text, null::text, 'not_found'::text; return; end if;
  return query select w.name, inv.role,
    case when inv.expires_at < now() then 'expired'
         when inv.max_uses is not null and inv.uses >= inv.max_uses then 'used_up'
         else 'ok' end
    from public.workspaces w where w.id = inv.workspace_id;
end $$;

-- 로그인한 사용자가 초대를 수락해 구성원이 됨
create or replace function public.accept_invite(invite_token uuid)
returns uuid language plpgsql security definer set search_path=public
as $$ declare inv public.workspace_invites%rowtype; my_email text; begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  select * into inv from public.workspace_invites i where i.token = invite_token for update;
  if not found then raise exception '초대 링크를 찾을 수 없습니다. 취소되었을 수 있습니다.'; end if;
  if exists (select 1 from public.workspace_members m where m.workspace_id = inv.workspace_id and m.user_id = auth.uid()) then
    return inv.workspace_id;
  end if;
  if inv.expires_at < now() then raise exception '초대 링크가 만료되었습니다.'; end if;
  if inv.max_uses is not null and inv.uses >= inv.max_uses then raise exception '이미 사용된 초대 링크입니다.'; end if;
  if inv.email is not null then
    select lower(u.email) into my_email from auth.users u where u.id = auth.uid();
    if my_email is distinct from inv.email then raise exception '다른 이메일 계정 전용 초대입니다. 초대받은 이메일로 로그인해 주세요.'; end if;
  end if;
  insert into public.workspace_members(workspace_id, user_id, role) values (inv.workspace_id, auth.uid(), inv.role);
  update public.workspace_invites set uses = uses + 1 where id = inv.id;
  return inv.workspace_id;
end $$;

-- 구성원 목록 (이름·이메일 포함, 같은 워크스페이스 구성원만 조회 가능)
create or replace function public.workspace_member_list(target_workspace uuid)
returns table(user_id uuid, role text, joined_at timestamptz, email text, display_name text)
language sql stable security definer set search_path=public
as $$ select m.user_id, m.role, m.joined_at, u.email::text,
    coalesce(nullif(u.raw_user_meta_data->>'full_name',''), nullif(u.raw_user_meta_data->>'name',''),
             nullif(u.raw_user_meta_data->>'nickname',''), nullif(split_part(u.email,'@',1),''), '사용자')
  from public.workspace_members m join auth.users u on u.id = m.user_id
  where m.workspace_id = target_workspace and public.is_workspace_member(target_workspace)
  order by case m.role when 'owner' then 0 when 'admin' then 1 when 'member' then 2 else 3 end, m.joined_at $$;

-- 구성원 역할 변경
create or replace function public.set_member_role(target_workspace uuid, target_user uuid, new_role text)
returns void language plpgsql security definer set search_path=public
as $$ declare my_role text := coalesce(public.workspace_role(target_workspace), ''); cur text; begin
  if new_role not in ('admin','member','viewer') then raise exception '잘못된 역할입니다.'; end if;
  if my_role not in ('owner','admin') then raise exception '역할을 바꿀 권한이 없습니다.'; end if;
  if target_user = auth.uid() then raise exception '내 역할은 바꿀 수 없습니다.'; end if;
  select m.role into cur from public.workspace_members m where m.workspace_id = target_workspace and m.user_id = target_user;
  if cur is null then raise exception '구성원을 찾을 수 없습니다.'; end if;
  if cur = 'owner' then raise exception '소유자의 역할은 바꿀 수 없습니다.'; end if;
  if my_role = 'admin' and (cur = 'admin' or new_role = 'admin') then raise exception '관리자 지정·변경은 소유자만 할 수 있습니다.'; end if;
  update public.workspace_members set role = new_role where workspace_id = target_workspace and user_id = target_user;
end $$;

revoke all on function public.get_invite_info(uuid) from public;
revoke all on function public.accept_invite(uuid) from public;
revoke all on function public.workspace_member_list(uuid) from public;
revoke all on function public.set_member_role(uuid, uuid, text) from public;
grant execute on function public.get_invite_info(uuid) to anon, authenticated;
grant execute on function public.accept_invite(uuid) to authenticated;
grant execute on function public.workspace_member_list(uuid) to authenticated;
grant execute on function public.set_member_role(uuid, uuid, text) to authenticated;

-- 5) 실시간 갱신 (v2.4): notes 변경을 Supabase Realtime으로 전달 (읽기 권한(RLS)이 그대로 적용됨)
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notes') then
    alter publication supabase_realtime add table public.notes;
  end if;
end $$;
