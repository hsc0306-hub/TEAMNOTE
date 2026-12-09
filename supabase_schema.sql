-- TEAMNOTE v2.12: multi-workspace schema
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

-- 6) 문서 버전 기록 (v2.5)
--    문서가 바뀔 때 바뀌기 전 내용을 보관. 같은 사람이 계속 고치면 10분에 한 번, 다른 사람이 고치면 바로 보관
create table if not exists public.note_versions (
  id uuid primary key default gen_random_uuid(),
  note_id uuid not null references public.notes(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text not null default '',
  body text not null default '',
  folder text not null default '',
  edited_by uuid references auth.users(id) on delete set null,
  edited_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists note_versions_note_idx on public.note_versions(note_id, created_at desc);
alter table public.note_versions enable row level security;
drop policy if exists "versions_select_readers" on public.note_versions;
create policy "versions_select_readers" on public.note_versions for select to authenticated
  using (exists (select 1 from public.notes n where n.id = note_id));

create or replace function public.snapshot_note_version()
returns trigger language plpgsql security definer set search_path=public
as $$ declare last_at timestamptz; begin
  if new.title is not distinct from old.title and new.body is not distinct from old.body and new.folder is not distinct from old.folder then
    return new;
  end if;
  select v.created_at into last_at from public.note_versions v
    where v.note_id = old.id order by v.created_at desc limit 1;
  -- 처음이거나, 마지막 보관 후 10분이 지났거나, 지금 고치는 사람이 직전 작성자와 다르면 보관
  if last_at is null or last_at < now() - interval '10 minutes' or new.updated_by is distinct from old.updated_by then
    insert into public.note_versions(note_id, workspace_id, title, body, folder, edited_by, edited_at)
      values (old.id, old.workspace_id, old.title, old.body, old.folder, old.updated_by, old.updated_at);
    -- 문서당 최근 200개만 보관
    delete from public.note_versions where id in (
      select v.id from public.note_versions v where v.note_id = old.id order by v.created_at desc offset 200);
  end if;
  return new;
end $$;
drop trigger if exists notes_snapshot_version on public.notes;
create trigger notes_snapshot_version after update on public.notes
  for each row execute function public.snapshot_note_version();

-- 예전 버전으로 되돌리기 (되돌리기 직전 내용도 기록에 남김)
create or replace function public.restore_note_version(version_id uuid)
returns setof public.notes language plpgsql security definer set search_path=public
as $$ declare v public.note_versions%rowtype; n public.notes%rowtype; begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  select * into v from public.note_versions where id = version_id;
  if not found then raise exception '버전을 찾을 수 없습니다.'; end if;
  select * into n from public.notes where id = v.note_id for update;
  if coalesce(public.workspace_role(n.workspace_id), '') not in ('owner','admin','member')
     or not (n.is_shared or n.owner_id = auth.uid()) then
    raise exception '이 문서를 되돌릴 권한이 없습니다.';
  end if;
  insert into public.note_versions(note_id, workspace_id, title, body, folder, edited_by, edited_at)
    values (n.id, n.workspace_id, n.title, n.body, n.folder, n.updated_by, n.updated_at);
  return query update public.notes set title = v.title, body = v.body, folder = v.folder
    where id = n.id returning *;
end $$;
revoke all on function public.restore_note_version(uuid) from public;
grant execute on function public.restore_note_version(uuid) to authenticated;

-- 7) 댓글 (v2.5): 문서를 볼 수 있는 구성원은 누구나 댓글·해결 가능, 내용 수정은 작성자만, 삭제는 작성자나 관리자
create table if not exists public.note_comments (
  id uuid primary key default gen_random_uuid(),
  note_id uuid not null references public.notes(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  author_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 4000),
  quote text check (quote is null or char_length(quote) <= 500),
  resolved boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists note_comments_note_idx on public.note_comments(note_id, created_at);
create index if not exists note_comments_ws_idx on public.note_comments(workspace_id);
alter table public.note_comments enable row level security;
drop policy if exists "comments_select_readers" on public.note_comments;
create policy "comments_select_readers" on public.note_comments for select to authenticated
  using (exists (select 1 from public.notes n where n.id = note_id));
drop policy if exists "comments_insert_readers" on public.note_comments;
create policy "comments_insert_readers" on public.note_comments for insert to authenticated
  with check (author_id = auth.uid() and resolved = false
    and exists (select 1 from public.notes n where n.id = note_id and n.workspace_id = note_comments.workspace_id));
drop policy if exists "comments_update_readers" on public.note_comments;
create policy "comments_update_readers" on public.note_comments for update to authenticated
  using (exists (select 1 from public.notes n where n.id = note_id))
  with check (exists (select 1 from public.notes n where n.id = note_id));
drop policy if exists "comments_delete_author_admin" on public.note_comments;
create policy "comments_delete_author_admin" on public.note_comments for delete to authenticated
  using (author_id = auth.uid() or public.workspace_role(workspace_id) in ('owner','admin'));

create or replace function public.guard_comment_update()
returns trigger language plpgsql set search_path=public
as $$ begin
  if new.note_id <> old.note_id or new.workspace_id <> old.workspace_id or new.author_id <> old.author_id
     or new.created_at <> old.created_at or new.quote is distinct from old.quote then
    raise exception '댓글의 작성 정보는 바꿀 수 없습니다.';
  end if;
  if new.body <> old.body and auth.uid() is not null and old.author_id <> auth.uid() then
    raise exception '댓글 내용은 작성자만 고칠 수 있습니다.';
  end if;
  return new;
end $$;
drop trigger if exists comments_guard_update on public.note_comments;
create trigger comments_guard_update before update on public.note_comments
  for each row execute function public.guard_comment_update();

-- 8) 사진·파일 첨부 (v2.5): 비공개 저장소, 경로는 워크스페이스id/문서id/파일
--    문서를 볼 수 있으면 열람, 편집 권한(소유자·관리자·편집자)이 있으면 올리기·삭제
create or replace function public.try_uuid(t text)
returns uuid language plpgsql immutable
as $$ begin return t::uuid; exception when others then return null; end $$;

insert into storage.buckets (id, name, public, file_size_limit)
  values ('attachments', 'attachments', false, 20971520)
  on conflict (id) do nothing;

drop policy if exists "teamnote_attach_select" on storage.objects;
create policy "teamnote_attach_select" on storage.objects for select to authenticated
  using (bucket_id = 'attachments'
    and exists (select 1 from public.notes n where n.id = public.try_uuid((storage.foldername(objects.name))[2])
                and n.workspace_id = public.try_uuid((storage.foldername(objects.name))[1])));
drop policy if exists "teamnote_attach_insert" on storage.objects;
create policy "teamnote_attach_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'attachments'
    and public.workspace_role(public.try_uuid((storage.foldername(objects.name))[1])) in ('owner','admin','member')
    and exists (select 1 from public.notes n where n.id = public.try_uuid((storage.foldername(objects.name))[2])
                and n.workspace_id = public.try_uuid((storage.foldername(objects.name))[1])));
drop policy if exists "teamnote_attach_delete" on storage.objects;
create policy "teamnote_attach_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'attachments'
    and public.workspace_role(public.try_uuid((storage.foldername(objects.name))[1])) in ('owner','admin','member')
    and exists (select 1 from public.notes n where n.id = public.try_uuid((storage.foldername(objects.name))[2])
                and n.workspace_id = public.try_uuid((storage.foldername(objects.name))[1])));

-- 댓글도 실시간으로 전달
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'note_comments') then
    alter publication supabase_realtime add table public.note_comments;
  end if;
end $$;

-- 9) 인력운영 (v2.6): 프로젝트 · 직원 · 월별 배정
--    워크스페이스 구성원은 열람, 소유자·관리자·편집자는 수정
create table if not exists public.staff_projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  category text not null default '',
  start_date date,
  end_date date,
  period_note text not null default '',
  color text not null default '#3977d5' check (color ~ '^#[0-9a-fA-F]{6}$'),
  sort int not null default 0,
  created_at timestamptz not null default now(),
  unique (workspace_id, name)
);
create table if not exists public.staff_members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 50),
  home_project_id uuid references public.staff_projects(id) on delete set null,
  duty text not null default '',
  note text not null default '',
  active boolean not null default true,
  sort int not null default 0,
  created_at timestamptz not null default now()
);
-- 배정: 프로젝트를 고르거나(project_id), 휴가·지원 같은 이름만 적을 수 있음(label). 월 단위(매월 1일로 저장)
create table if not exists public.staff_assignments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  member_id uuid not null references public.staff_members(id) on delete cascade,
  project_id uuid references public.staff_projects(id) on delete set null,
  label text not null default '',
  start_month date not null,
  end_month date not null,
  status text not null default '확정' check (status in ('확정','예정')),
  note text not null default '',
  created_at timestamptz not null default now(),
  check (end_month >= start_month),
  check (project_id is not null or char_length(label) > 0)
);
create index if not exists staff_projects_ws_idx on public.staff_projects(workspace_id);
create index if not exists staff_members_ws_idx on public.staff_members(workspace_id);
create index if not exists staff_assignments_ws_idx on public.staff_assignments(workspace_id);
create index if not exists staff_assignments_member_idx on public.staff_assignments(member_id);

-- 다른 워크스페이스의 직원·프로젝트를 섞어 연결하지 못하게 확인
create or replace function public.staff_check_workspace()
returns trigger language plpgsql security definer set search_path=public
as $$ begin
  if tg_table_name = 'staff_members' then
    if new.home_project_id is not null
       and not exists (select 1 from public.staff_projects p where p.id = new.home_project_id and p.workspace_id = new.workspace_id) then
      raise exception '같은 워크스페이스의 프로젝트만 소속으로 지정할 수 있습니다.';
    end if;
  end if;
  if tg_table_name = 'staff_assignments' then
    if not exists (select 1 from public.staff_members m where m.id = new.member_id and m.workspace_id = new.workspace_id) then
      raise exception '같은 워크스페이스의 직원만 배정할 수 있습니다.';
    end if;
    if new.project_id is not null and not exists (select 1 from public.staff_projects p where p.id = new.project_id and p.workspace_id = new.workspace_id) then
      raise exception '같은 워크스페이스의 프로젝트만 배정할 수 있습니다.';
    end if;
    new.start_month := date_trunc('month', new.start_month)::date;
    new.end_month := date_trunc('month', new.end_month)::date;
  end if;
  return new;
end $$;
drop trigger if exists staff_members_check on public.staff_members;
create trigger staff_members_check before insert or update on public.staff_members
  for each row execute function public.staff_check_workspace();
drop trigger if exists staff_assignments_check on public.staff_assignments;
create trigger staff_assignments_check before insert or update on public.staff_assignments
  for each row execute function public.staff_check_workspace();

do $$ declare t text; begin
  foreach t in array array['staff_projects','staff_members','staff_assignments'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "staff_select_members" on public.%I', t);
    execute format('create policy "staff_select_members" on public.%I for select to authenticated using (public.is_workspace_member(workspace_id))', t);
    execute format('drop policy if exists "staff_insert_editors" on public.%I', t);
    execute format('create policy "staff_insert_editors" on public.%I for insert to authenticated with check (public.workspace_role(workspace_id) in (''owner'',''admin'',''member''))', t);
    execute format('drop policy if exists "staff_update_editors" on public.%I', t);
    execute format('create policy "staff_update_editors" on public.%I for update to authenticated using (public.workspace_role(workspace_id) in (''owner'',''admin'',''member'')) with check (public.workspace_role(workspace_id) in (''owner'',''admin'',''member''))', t);
    execute format('drop policy if exists "staff_delete_editors" on public.%I', t);
    execute format('create policy "staff_delete_editors" on public.%I for delete to authenticated using (public.workspace_role(workspace_id) in (''owner'',''admin'',''member''))', t);
    if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
       and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- 10) Data API 접근 권한 (v2.7)
--     Supabase는 2026-10-30부터 기존 프로젝트에서도 새로 만든 테이블을 앱(Data API)에 자동으로 열어주지 않음.
--     로그인한 사용자(authenticated)에게만 테이블을 열고, 실제로 무엇을 보고 고칠 수 있는지는 위의 RLS 정책이 정함.
grant select, insert, update, delete on table
  public.workspaces, public.workspace_members, public.notes, public.note_stars, public.workspace_invites,
  public.note_comments, public.staff_projects, public.staff_members, public.staff_assignments
  to authenticated;
grant select on table public.note_versions to authenticated;  -- 버전은 자동 보관·되돌리기 함수로만 추가
grant execute on function public.try_uuid(text) to authenticated;  -- 첨부 저장소 권한 검사에 사용

-- 11) 워크스페이스 삭제 (v2.8): 소유자만, 이름을 정확히 입력해야 삭제. 문서·구성원·댓글·기록·초대·인력운영이 함께 삭제됨
--     (첨부파일은 앱이 삭제 전에 저장소에서 먼저 지움)
create or replace function public.delete_workspace(target_workspace uuid, confirm_name text)
returns void language plpgsql security definer set search_path=public
as $$ declare ws_name text; begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  select w.name into ws_name from public.workspaces w where w.id = target_workspace;
  if ws_name is null then raise exception '워크스페이스를 찾을 수 없습니다.'; end if;
  if coalesce(public.workspace_role(target_workspace), '') <> 'owner' then
    raise exception '워크스페이스는 소유자만 삭제할 수 있습니다.';
  end if;
  if confirm_name is distinct from ws_name then raise exception '워크스페이스 이름이 일치하지 않습니다.'; end if;
  delete from public.workspaces where id = target_workspace;
end $$;
revoke all on function public.delete_workspace(uuid, text) from public;
grant execute on function public.delete_workspace(uuid, text) to authenticated;

-- 12) 채팅 (v2.9): 워크스페이스 전체 대화방 + 1:1 대화
--     전체 대화방은 구성원 모두, 1:1 대화는 당사자 두 사람만 볼 수 있음 (소유자·관리자도 남의 1:1은 못 봄)
create table if not exists public.chat_rooms (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in ('workspace','dm')),
  dm_key text,
  created_at timestamptz not null default now(),
  check ((kind = 'dm') = (dm_key is not null))
);
create unique index if not exists chat_rooms_ws_room on public.chat_rooms(workspace_id) where kind = 'workspace';
create unique index if not exists chat_rooms_dm_key on public.chat_rooms(workspace_id, dm_key) where kind = 'dm';
create table if not exists public.chat_room_members (
  room_id uuid not null references public.chat_rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (room_id, user_id)
);
create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.chat_rooms(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  author_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  body text not null default '' check (char_length(body) <= 4000),
  attachments jsonb not null default '[]'::jsonb check (jsonb_typeof(attachments) = 'array' and jsonb_array_length(attachments) <= 10),
  mentions uuid[] not null default '{}',
  edited_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists chat_messages_room_idx on public.chat_messages(room_id, created_at desc);
create index if not exists chat_messages_ws_idx on public.chat_messages(workspace_id);
create table if not exists public.chat_reads (
  room_id uuid not null references public.chat_rooms(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (room_id, user_id)
);

-- 이 대화방을 볼 수 있는가: 워크스페이스 구성원이고, 1:1이면 당사자
create or replace function public.can_access_room(target_room uuid)
returns boolean language sql stable security definer set search_path=public
as $$ select exists (
  select 1 from public.chat_rooms r
  where r.id = target_room and public.is_workspace_member(r.workspace_id)
    and (r.kind = 'workspace' or exists (select 1 from public.chat_room_members cm where cm.room_id = r.id and cm.user_id = auth.uid()))
) $$;

alter table public.chat_rooms enable row level security;
alter table public.chat_room_members enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_reads enable row level security;
drop policy if exists "chat_rooms_select" on public.chat_rooms;
create policy "chat_rooms_select" on public.chat_rooms for select to authenticated using (public.can_access_room(id));
drop policy if exists "chat_room_members_select" on public.chat_room_members;
create policy "chat_room_members_select" on public.chat_room_members for select to authenticated using (public.can_access_room(room_id));
drop policy if exists "chat_messages_select" on public.chat_messages;
create policy "chat_messages_select" on public.chat_messages for select to authenticated using (public.can_access_room(room_id));
drop policy if exists "chat_messages_insert" on public.chat_messages;
create policy "chat_messages_insert" on public.chat_messages for insert to authenticated
  with check (author_id = auth.uid() and deleted_at is null and edited_at is null and public.can_access_room(room_id));
drop policy if exists "chat_messages_update" on public.chat_messages;
create policy "chat_messages_update" on public.chat_messages for update to authenticated
  using (public.can_access_room(room_id) and (author_id = auth.uid() or public.workspace_role(workspace_id) in ('owner','admin')))
  with check (public.can_access_room(room_id));
drop policy if exists "chat_reads_own" on public.chat_reads;
create policy "chat_reads_own" on public.chat_reads for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and public.can_access_room(room_id));

-- 메시지 저장 전 확인: 대화방과 워크스페이스 일치, 빈 메시지 금지 / 수정·삭제 규칙
create or replace function public.guard_chat_message()
returns trigger language plpgsql security definer set search_path=public
as $$ begin
  if tg_op = 'INSERT' then
    if not exists (select 1 from public.chat_rooms r where r.id = new.room_id and r.workspace_id = new.workspace_id) then
      raise exception '대화방과 워크스페이스가 맞지 않습니다.';
    end if;
    new.body := btrim(new.body);
    if new.body = '' and jsonb_array_length(new.attachments) = 0 then raise exception '빈 메시지는 보낼 수 없습니다.'; end if;
    new.created_at := now();
    return new;
  end if;
  if new.room_id <> old.room_id or new.workspace_id <> old.workspace_id or new.author_id <> old.author_id or new.created_at <> old.created_at then
    raise exception '메시지의 작성 정보는 바꿀 수 없습니다.';
  end if;
  if old.deleted_at is not null then raise exception '삭제된 메시지는 고칠 수 없습니다.'; end if;
  if new.deleted_at is not null then
    -- 삭제: 내용·첨부·멘션을 비우고 흔적만 남김 (작성자 또는 소유자·관리자)
    new.deleted_at := now(); new.body := ''; new.attachments := '[]'::jsonb; new.mentions := '{}';
    return new;
  end if;
  if auth.uid() is not null and old.author_id <> auth.uid() then raise exception '메시지는 작성자만 고칠 수 있습니다.'; end if;
  new.body := btrim(new.body);
  if new.body = '' and jsonb_array_length(new.attachments) = 0 then raise exception '빈 메시지로 고칠 수 없습니다.'; end if;
  if new.body is distinct from old.body or new.attachments is distinct from old.attachments then new.edited_at := now(); else new.edited_at := old.edited_at; end if;
  return new;
end $$;
drop trigger if exists chat_messages_guard on public.chat_messages;
create trigger chat_messages_guard before insert or update on public.chat_messages
  for each row execute function public.guard_chat_message();

-- 대화방 열기: 전체 대화방은 없으면 만들고, 1:1은 두 사람 사이에 하나만
create or replace function public.get_workspace_room(target_workspace uuid)
returns uuid language plpgsql security definer set search_path=public
as $$ declare rid uuid; begin
  if not public.is_workspace_member(target_workspace) then raise exception '워크스페이스 구성원이 아닙니다.'; end if;
  select id into rid from public.chat_rooms where workspace_id = target_workspace and kind = 'workspace';
  if rid is null then
    insert into public.chat_rooms(workspace_id, kind) values (target_workspace, 'workspace')
      on conflict do nothing returning id into rid;
    if rid is null then select id into rid from public.chat_rooms where workspace_id = target_workspace and kind = 'workspace'; end if;
  end if;
  return rid;
end $$;
create or replace function public.get_dm_room(target_workspace uuid, other_user uuid)
returns uuid language plpgsql security definer set search_path=public
as $$ declare rid uuid; k text; begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  if other_user = auth.uid() then raise exception '나와의 1:1 대화는 만들 수 없습니다.'; end if;
  if not public.is_workspace_member(target_workspace)
     or not exists (select 1 from public.workspace_members m where m.workspace_id = target_workspace and m.user_id = other_user) then
    raise exception '같은 워크스페이스 구성원과만 대화할 수 있습니다.';
  end if;
  k := least(auth.uid()::text, other_user::text) || ':' || greatest(auth.uid()::text, other_user::text);
  select id into rid from public.chat_rooms where workspace_id = target_workspace and kind = 'dm' and dm_key = k;
  if rid is null then
    insert into public.chat_rooms(workspace_id, kind, dm_key) values (target_workspace, 'dm', k)
      on conflict do nothing returning id into rid;
    if rid is null then select id into rid from public.chat_rooms where workspace_id = target_workspace and kind = 'dm' and dm_key = k; end if;
    insert into public.chat_room_members(room_id, user_id) values (rid, auth.uid()), (rid, other_user) on conflict do nothing;
  end if;
  return rid;
end $$;
-- 안 읽은 메시지 수와 나를 멘션한 수 (처음 들어온 사람은 가입 이후 메시지만)
create or replace function public.chat_unread_counts(target_workspace uuid)
returns table(room_id uuid, unread int, mentions int)
language sql stable security definer set search_path=public
as $$ select r.id,
    count(m.id)::int,
    (count(m.id) filter (where auth.uid() = any(m.mentions)))::int
  from public.chat_rooms r
  left join public.chat_reads cr on cr.room_id = r.id and cr.user_id = auth.uid()
  left join public.workspace_members wm on wm.workspace_id = r.workspace_id and wm.user_id = auth.uid()
  left join public.chat_messages m on m.room_id = r.id and m.deleted_at is null and m.author_id <> auth.uid()
    and m.created_at > coalesce(cr.last_read_at, wm.joined_at, '-infinity'::timestamptz)
  where r.workspace_id = target_workspace and public.can_access_room(r.id)
  group by r.id $$;
create or replace function public.mark_room_read(target_room uuid)
returns void language plpgsql security definer set search_path=public
as $$ begin
  if not public.can_access_room(target_room) then raise exception '대화방에 접근할 수 없습니다.'; end if;
  insert into public.chat_reads(room_id, user_id, last_read_at) values (target_room, auth.uid(), now())
    on conflict (room_id, user_id) do update set last_read_at = excluded.last_read_at;
end $$;
revoke all on function public.can_access_room(uuid) from public;
revoke all on function public.get_workspace_room(uuid) from public;
revoke all on function public.get_dm_room(uuid, uuid) from public;
revoke all on function public.chat_unread_counts(uuid) from public;
revoke all on function public.mark_room_read(uuid) from public;
grant execute on function public.can_access_room(uuid) to authenticated;
grant execute on function public.get_workspace_room(uuid) to authenticated;
grant execute on function public.get_dm_room(uuid, uuid) to authenticated;
grant execute on function public.chat_unread_counts(uuid) to authenticated;
grant execute on function public.mark_room_read(uuid) to authenticated;
grant select on table public.chat_rooms, public.chat_room_members to authenticated;
grant select, insert, update on table public.chat_messages to authenticated;
grant select, insert, update, delete on table public.chat_reads to authenticated;

-- 채팅 사진·파일: 저장소 경로 <워크스페이스>/chat-<대화방>/<파일>. 대화방 참여자만 보고 올림,
--                삭제는 그 파일을 보낸 사람이나 소유자·관리자
create or replace function public.chat_file_room(object_name text)
returns uuid language sql immutable
as $$ select case when (storage.foldername(object_name))[2] like 'chat-%'
  then public.try_uuid(substr((storage.foldername(object_name))[2], 6)) end $$;
grant execute on function public.chat_file_room(text) to authenticated;
-- 파일 경로는 objects.name 으로 명확히 (대화방 name 컬럼과 헷갈리지 않게)
drop policy if exists "teamnote_chat_files_select" on storage.objects;
create policy "teamnote_chat_files_select" on storage.objects for select to authenticated
  using (bucket_id = 'attachments' and public.can_access_room(public.chat_file_room(objects.name))
    and exists (select 1 from public.chat_rooms r where r.id = public.chat_file_room(objects.name) and r.workspace_id = public.try_uuid((storage.foldername(objects.name))[1])));
drop policy if exists "teamnote_chat_files_insert" on storage.objects;
create policy "teamnote_chat_files_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'attachments' and public.can_access_room(public.chat_file_room(objects.name))
    and exists (select 1 from public.chat_rooms r where r.id = public.chat_file_room(objects.name) and r.workspace_id = public.try_uuid((storage.foldername(objects.name))[1])));
drop policy if exists "teamnote_chat_files_delete" on storage.objects;
create policy "teamnote_chat_files_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'attachments' and public.can_access_room(public.chat_file_room(objects.name))
    and exists (select 1 from public.chat_messages m where m.room_id = public.chat_file_room(objects.name)
      and m.attachments @> jsonb_build_array(jsonb_build_object('path', objects.name))
      and (m.author_id = auth.uid() or public.workspace_role(m.workspace_id) in ('owner','admin'))));

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chat_messages') then
    alter publication supabase_realtime add table public.chat_messages;
  end if;
end $$;

-- 13) 그룹 대화 (v2.10): 여러 구성원이 함께하는 대화방. 참여자만 볼 수 있음
alter table public.chat_rooms add column if not exists name text check (name is null or char_length(name) between 1 and 50);
alter table public.chat_rooms add column if not exists created_by uuid references auth.users(id) on delete set null;
alter table public.chat_rooms drop constraint if exists chat_rooms_kind_check;
alter table public.chat_rooms add constraint chat_rooms_kind_check check (kind in ('workspace','dm','group'));
alter table public.chat_rooms drop constraint if exists chat_rooms_group_name_check;
alter table public.chat_rooms add constraint chat_rooms_group_name_check check (kind <> 'group' or name is not null);

create or replace function public.create_group_room(target_workspace uuid, room_name text, member_ids uuid[])
returns uuid language plpgsql security definer set search_path=public
as $$ declare rid uuid; ids uuid[]; begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  if not public.is_workspace_member(target_workspace) then raise exception '워크스페이스 구성원이 아닙니다.'; end if;
  room_name := btrim(coalesce(room_name, ''));
  if char_length(room_name) not between 1 and 50 then raise exception '대화방 이름은 1~50자로 입력하세요.'; end if;
  ids := array(select distinct x from unnest(coalesce(member_ids, '{}') || auth.uid()) x);
  if array_length(ids, 1) < 3 then raise exception '그룹 대화는 나를 포함해 3명 이상이어야 합니다. 두 사람은 1:1 대화를 이용하세요.'; end if;
  if array_length(ids, 1) > 100 then raise exception '그룹 대화는 100명까지 만들 수 있습니다.'; end if;
  if exists (select 1 from unnest(ids) x where not exists (select 1 from public.workspace_members m where m.workspace_id = target_workspace and m.user_id = x)) then
    raise exception '같은 워크스페이스 구성원만 초대할 수 있습니다.';
  end if;
  insert into public.chat_rooms(workspace_id, kind, name, created_by) values (target_workspace, 'group', room_name, auth.uid()) returning id into rid;
  insert into public.chat_room_members(room_id, user_id) select rid, x from unnest(ids) x;
  return rid;
end $$;

-- 그룹 참여자 추가 · 이름 변경 · 나가기 (그룹 참여자만)
create or replace function public.add_group_members(target_room uuid, member_ids uuid[])
returns void language plpgsql security definer set search_path=public
as $$ declare ws uuid; begin
  select workspace_id into ws from public.chat_rooms where id = target_room and kind = 'group';
  if ws is null or not public.can_access_room(target_room) then raise exception '그룹 대화방 참여자만 초대할 수 있습니다.'; end if;
  if exists (select 1 from unnest(coalesce(member_ids, '{}')) x where not exists (select 1 from public.workspace_members m where m.workspace_id = ws and m.user_id = x)) then
    raise exception '같은 워크스페이스 구성원만 초대할 수 있습니다.';
  end if;
  insert into public.chat_room_members(room_id, user_id) select target_room, x from unnest(member_ids) x on conflict do nothing;
  if (select count(*) from public.chat_room_members where room_id = target_room) > 100 then raise exception '그룹 대화는 100명까지입니다.'; end if;
end $$;
create or replace function public.rename_group_room(target_room uuid, room_name text)
returns void language plpgsql security definer set search_path=public
as $$ begin
  if not exists (select 1 from public.chat_rooms where id = target_room and kind = 'group') or not public.can_access_room(target_room) then
    raise exception '그룹 대화방 참여자만 이름을 바꿀 수 있습니다.';
  end if;
  room_name := btrim(coalesce(room_name, ''));
  if char_length(room_name) not between 1 and 50 then raise exception '대화방 이름은 1~50자로 입력하세요.'; end if;
  update public.chat_rooms set name = room_name where id = target_room;
end $$;
create or replace function public.leave_group_room(target_room uuid)
returns void language plpgsql security definer set search_path=public
as $$ begin
  if not exists (select 1 from public.chat_rooms where id = target_room and kind = 'group') then raise exception '그룹 대화방이 아닙니다.'; end if;
  delete from public.chat_room_members where room_id = target_room and user_id = auth.uid();
  delete from public.chat_reads where room_id = target_room and user_id = auth.uid();
  -- 마지막 사람이 나가면 대화방과 메시지를 정리
  if not exists (select 1 from public.chat_room_members where room_id = target_room) then
    delete from public.chat_rooms where id = target_room;
  end if;
end $$;
revoke all on function public.create_group_room(uuid, text, uuid[]) from public;
revoke all on function public.add_group_members(uuid, uuid[]) from public;
revoke all on function public.rename_group_room(uuid, text) from public;
revoke all on function public.leave_group_room(uuid) from public;
grant execute on function public.create_group_room(uuid, text, uuid[]) to authenticated;
grant execute on function public.add_group_members(uuid, uuid[]) to authenticated;
grant execute on function public.rename_group_room(uuid, text) to authenticated;
grant execute on function public.leave_group_room(uuid) to authenticated;

-- 14) 대화방 나가기 (v2.11): 1:1·그룹 모두 나갈 수 있음
--     1:1을 나갔다가 다시 대화하면 다시 들어온 뒤의 메시지만 보임 (visible_from)
alter table public.chat_room_members add column if not exists visible_from timestamptz not null default '-infinity';

create or replace function public.can_see_chat_message(target_room uuid, sent_at timestamptz)
returns boolean language sql stable security definer set search_path=public
as $$ select public.can_access_room(target_room) and exists (
  select 1 from public.chat_rooms r where r.id = target_room and (r.kind = 'workspace' or exists (
    select 1 from public.chat_room_members cm where cm.room_id = r.id and cm.user_id = auth.uid() and cm.visible_from <= sent_at))) $$;
revoke all on function public.can_see_chat_message(uuid, timestamptz) from public;
grant execute on function public.can_see_chat_message(uuid, timestamptz) to authenticated;
drop policy if exists "chat_messages_select" on public.chat_messages;
create policy "chat_messages_select" on public.chat_messages for select to authenticated
  using (public.can_see_chat_message(room_id, created_at));

create or replace function public.leave_chat_room(target_room uuid)
returns void language plpgsql security definer set search_path=public
as $$ begin
  if not exists (select 1 from public.chat_rooms where id = target_room and kind in ('dm','group')) then
    raise exception '전체 대화방은 나갈 수 없습니다. 워크스페이스에서 나가려면 구성원 · 초대에서 나가기를 이용하세요.';
  end if;
  delete from public.chat_room_members where room_id = target_room and user_id = auth.uid();
  delete from public.chat_reads where room_id = target_room and user_id = auth.uid();
  -- 마지막 사람이 나가면 대화방과 메시지를 정리
  if not exists (select 1 from public.chat_room_members where room_id = target_room) then
    delete from public.chat_rooms where id = target_room;
  end if;
end $$;
create or replace function public.leave_group_room(target_room uuid)
returns void language sql security definer set search_path=public
as $$ select public.leave_chat_room(target_room) $$;
revoke all on function public.leave_chat_room(uuid) from public;
grant execute on function public.leave_chat_room(uuid) to authenticated;

-- 1:1 다시 열기: 나간 사람은 지금부터 보이도록 다시 참여
create or replace function public.get_dm_room(target_workspace uuid, other_user uuid)
returns uuid language plpgsql security definer set search_path=public
as $$ declare rid uuid; k text; begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  if other_user = auth.uid() then raise exception '나와의 1:1 대화는 만들 수 없습니다.'; end if;
  if not public.is_workspace_member(target_workspace)
     or not exists (select 1 from public.workspace_members m where m.workspace_id = target_workspace and m.user_id = other_user) then
    raise exception '같은 워크스페이스 구성원과만 대화할 수 있습니다.';
  end if;
  k := least(auth.uid()::text, other_user::text) || ':' || greatest(auth.uid()::text, other_user::text);
  select id into rid from public.chat_rooms where workspace_id = target_workspace and kind = 'dm' and dm_key = k;
  if rid is null then
    insert into public.chat_rooms(workspace_id, kind, dm_key) values (target_workspace, 'dm', k)
      on conflict do nothing returning id into rid;
    if rid is null then select id into rid from public.chat_rooms where workspace_id = target_workspace and kind = 'dm' and dm_key = k; end if;
    insert into public.chat_room_members(room_id, user_id) values (rid, auth.uid()), (rid, other_user) on conflict do nothing;
  else
    insert into public.chat_room_members(room_id, user_id, visible_from) values (rid, auth.uid(), now()), (rid, other_user, now()) on conflict do nothing;
  end if;
  return rid;
end $$;

-- 안 읽은 수: 다시 들어온 뒤 메시지만
create or replace function public.chat_unread_counts(target_workspace uuid)
returns table(room_id uuid, unread int, mentions int)
language sql stable security definer set search_path=public
as $$ select r.id,
    count(m.id)::int,
    (count(m.id) filter (where auth.uid() = any(m.mentions)))::int
  from public.chat_rooms r
  left join public.chat_reads cr on cr.room_id = r.id and cr.user_id = auth.uid()
  left join public.workspace_members wm on wm.workspace_id = r.workspace_id and wm.user_id = auth.uid()
  left join public.chat_room_members cm on cm.room_id = r.id and cm.user_id = auth.uid()
  left join public.chat_messages m on m.room_id = r.id and m.deleted_at is null and m.author_id <> auth.uid()
    and m.created_at > coalesce(cr.last_read_at, greatest(wm.joined_at, cm.visible_from), '-infinity'::timestamptz)
    and m.created_at >= coalesce(cm.visible_from, '-infinity'::timestamptz)
  where r.workspace_id = target_workspace and public.can_access_room(r.id)
  group by r.id $$;

-- 15) 알림 (v2.12)
--   notification_prefs : 사람마다 받을 알림 종류 (기본은 모두 켬)
--   push_subscriptions : 기기별 푸시 구독 (앱을 닫아도 오는 알림)
--   push_outbox        : 보낼 알림 대기열. 받는 사람은 DB가 계산하고, 발송 함수(teamnote-push)가 꺼내서 보냄
create table if not exists public.notification_prefs (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  chat_dm boolean not null default true,
  chat_mention boolean not null default true,
  chat_group boolean not null default true,
  new_note boolean not null default true,
  note_comment boolean not null default true,
  updated_at timestamptz not null default now()
);
alter table public.notification_prefs enable row level security;
drop policy if exists "notif_prefs_own" on public.notification_prefs;
create policy "notif_prefs_own" on public.notification_prefs for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update on table public.notification_prefs to authenticated;

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint text not null unique check (endpoint like 'https://%' and char_length(endpoint) <= 1000),
  p256dh text not null check (char_length(p256dh) <= 200),
  auth text not null check (char_length(auth) <= 100),
  user_agent text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions(user_id);
alter table public.push_subscriptions enable row level security;
drop policy if exists "push_subs_own_select" on public.push_subscriptions;
create policy "push_subs_own_select" on public.push_subscriptions for select to authenticated using (user_id = auth.uid());
grant select on table public.push_subscriptions to authenticated;

create table if not exists public.push_outbox (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  body text not null default '',
  url text not null default './',
  tag text not null default '',
  status text not null default 'pending' check (status in ('pending','sending')),
  attempts int not null default 0,
  created_at timestamptz not null default now()
);
alter table public.push_outbox enable row level security;   -- 정책 없음: 앱에서는 볼 수 없고 발송 함수(service_role)만 다룸

-- 발송 함수 주소와 푸시 키(VAPID)는 앱에 노출되지 않는 별도 스키마에 보관
create schema if not exists teamnote_private;
revoke all on schema teamnote_private from public;
create table if not exists teamnote_private.settings (key text primary key, value text not null);
revoke all on table teamnote_private.settings from public;
-- 이 프로젝트의 발송 함수 주소 (다른 Supabase 프로젝트에 설치하면 주소를 바꾸세요)
insert into teamnote_private.settings(key, value) values
  ('push_function_url', 'https://ngsaedckdxotsruizccd.supabase.co/functions/v1/teamnote-push'),
  ('vapid_subject', 'https://hsc0306-hub.github.io/TEAMNOTE/')
  on conflict (key) do nothing;

-- 발송 함수를 DB에서 바로 부르기 위한 확장 (없으면 알림이 대기열에 쌓였다가 다음 호출 때 나감)
do $$ begin
  create extension if not exists pg_net with schema extensions;
exception when others then
  raise notice 'pg_net 확장을 켜지 못했습니다: %', sqlerrm;
end $$;

-- 도우미: 표시 이름, 알림 설정, 구독 여부, 대기열 넣기, 발송 함수 깨우기
create or replace function public.teamnote_display_name(target_user uuid)
returns text language sql stable security definer set search_path=public
as $$ select coalesce(nullif(u.raw_user_meta_data->>'full_name',''), nullif(u.raw_user_meta_data->>'name',''),
    nullif(u.raw_user_meta_data->>'nickname',''), nullif(split_part(u.email,'@',1),''), '구성원')
  from auth.users u where u.id = target_user $$;
create or replace function public.teamnote_pref(target_user uuid, kind text)
returns boolean language sql stable security definer set search_path=public
as $$ select coalesce((select case kind
    when 'chat_dm' then p.chat_dm when 'chat_mention' then p.chat_mention when 'chat_group' then p.chat_group
    when 'new_note' then p.new_note when 'note_comment' then p.note_comment end
  from public.notification_prefs p where p.user_id = target_user), true) $$;
create or replace function public.teamnote_enqueue_push(target_user uuid, p_title text, p_body text, p_url text, p_tag text)
returns boolean language plpgsql security definer set search_path=public
as $$ begin
  if not exists (select 1 from public.push_subscriptions s where s.user_id = target_user) then return false; end if;
  insert into public.push_outbox(user_id, title, body, url, tag)
    values (target_user, left(p_title, 80), left(coalesce(p_body, ''), 180), p_url, left(coalesce(p_tag, ''), 60));
  return true;
end $$;
create or replace function public.teamnote_kick_push()
returns void language plpgsql security definer set search_path=public
as $$ declare u text; begin
  select value into u from teamnote_private.settings where key = 'push_function_url';
  if u is null or u = '' then return; end if;
  begin
    perform net.http_post(url := u, body := '{}'::jsonb, headers := '{"Content-Type":"application/json"}'::jsonb, timeout_milliseconds := 5000);
  exception when others then null;   -- 확장이 없거나 일시 오류여도 글·메시지 저장은 그대로 진행
  end;
end $$;
-- 채팅 미리보기: <@id> → @이름, <#id> → #문서, 첨부만 있으면 안내 문구
create or replace function public.teamnote_chat_preview(p_body text, p_attachments jsonb)
returns text language plpgsql stable security definer set search_path=public
as $$ declare b text := coalesce(p_body, ''); m text; begin
  for m in select distinct (regexp_matches(b, '<@([0-9a-f-]{36})>', 'g'))[1] loop
    b := replace(b, '<@' || m || '>', '@' || coalesce(public.teamnote_display_name(m::uuid), '구성원'));
  end loop;
  b := regexp_replace(b, '<#[0-9a-f-]{36}>', '#문서', 'g');
  b := btrim(regexp_replace(b, '\s+', ' ', 'g'));
  if b = '' and jsonb_array_length(coalesce(p_attachments, '[]'::jsonb)) > 0 then b := '사진·파일을 보냈습니다'; end if;
  return left(b, 160);
end $$;

-- 채팅: 1:1·그룹은 참여자에게, 전체 대화방은 멘션된 사람에게
create or replace function public.teamnote_push_chat()
returns trigger language plpgsql security definer set search_path=public
as $$ declare r public.chat_rooms%rowtype; who text; ws_name text; preview text; link text; uid uuid; mentioned boolean; queued boolean := false; begin
  select * into r from public.chat_rooms where id = new.room_id;
  if r.id is null then return null; end if;
  who := public.teamnote_display_name(new.author_id);
  select name into ws_name from public.workspaces where id = new.workspace_id;
  preview := public.teamnote_chat_preview(new.body, new.attachments);
  link := '?open=chat:' || new.room_id || '&ws=' || new.workspace_id;
  if r.kind in ('dm','group') then
    for uid in select cm.user_id from public.chat_room_members cm
        join public.workspace_members wm on wm.workspace_id = r.workspace_id and wm.user_id = cm.user_id
        where cm.room_id = r.id and cm.user_id <> new.author_id loop
      mentioned := uid = any(new.mentions);
      if (r.kind = 'dm' and public.teamnote_pref(uid, 'chat_dm'))
         or (r.kind = 'group' and public.teamnote_pref(uid, 'chat_group'))
         or (mentioned and public.teamnote_pref(uid, 'chat_mention')) then
        if r.kind = 'dm' then
          queued := public.teamnote_enqueue_push(uid, who, preview, link, 'chat-' || r.id) or queued;
        else
          queued := public.teamnote_enqueue_push(uid, r.name, who || (case when mentioned then '님이 멘션: ' else ': ' end) || preview, link, 'chat-' || r.id) or queued;
        end if;
      end if;
    end loop;
  else
    for uid in select distinct x from unnest(new.mentions) x
        where x <> new.author_id and exists (select 1 from public.workspace_members wm where wm.workspace_id = r.workspace_id and wm.user_id = x) loop
      if public.teamnote_pref(uid, 'chat_mention') then
        queued := public.teamnote_enqueue_push(uid, coalesce(ws_name, 'TEAMNOTE') || ' · 전체 대화방', who || '님이 멘션: ' || preview, link, 'chat-' || r.id) or queued;
      end if;
    end loop;
  end if;
  if queued then perform public.teamnote_kick_push(); end if;
  return null;
end $$;
drop trigger if exists chat_messages_push on public.chat_messages;
create trigger chat_messages_push after insert on public.chat_messages
  for each row execute function public.teamnote_push_chat();

-- 새 글: 공유 문서에 처음으로 제목이 붙을 때(또는 공유로 바뀔 때) 작성자를 뺀 구성원에게
create or replace function public.teamnote_push_note()
returns trigger language plpgsql security definer set search_path=public
as $$ declare ws_name text; who text; uid uuid; queued boolean := false; real_new boolean; real_old boolean; begin
  real_new := new.is_shared and btrim(coalesce(new.title, '')) not in ('', '새 문서', '제목 없음');
  if not real_new then return null; end if;
  if tg_op = 'UPDATE' then
    real_old := old.is_shared and btrim(coalesce(old.title, '')) not in ('', '새 문서', '제목 없음');
    if real_old then return null; end if;   -- 이미 알린 글은 다시 알리지 않음
  end if;
  select name into ws_name from public.workspaces where id = new.workspace_id;
  who := public.teamnote_display_name(new.owner_id);
  for uid in select wm.user_id from public.workspace_members wm where wm.workspace_id = new.workspace_id and wm.user_id <> new.owner_id loop
    if public.teamnote_pref(uid, 'new_note') then
      queued := public.teamnote_enqueue_push(uid, coalesce(ws_name, 'TEAMNOTE') || ' · 새 글', who || ': ' || btrim(new.title),
        '?open=note:' || new.id || '&ws=' || new.workspace_id, 'note-' || new.id) or queued;
    end if;
  end loop;
  if queued then perform public.teamnote_kick_push(); end if;
  return null;
end $$;
drop trigger if exists notes_push on public.notes;
create trigger notes_push after insert or update of title, is_shared on public.notes
  for each row execute function public.teamnote_push_note();

-- 내 글에 댓글: 글쓴이에게
create or replace function public.teamnote_push_comment()
returns trigger language plpgsql security definer set search_path=public
as $$ declare n public.notes%rowtype; begin
  select * into n from public.notes where id = new.note_id;
  if n.id is null or n.owner_id = new.author_id or not public.teamnote_pref(n.owner_id, 'note_comment') then return null; end if;
  if public.teamnote_enqueue_push(n.owner_id, '내 글에 새 댓글',
       public.teamnote_display_name(new.author_id) || ' · 「' || left(coalesce(nullif(btrim(n.title), ''), '제목 없음'), 30) || '」: ' || btrim(new.body),
       '?open=note:' || n.id || '&ws=' || n.workspace_id, 'comment-' || n.id) then
    perform public.teamnote_kick_push();
  end if;
  return null;
end $$;
drop trigger if exists note_comments_push on public.note_comments;
create trigger note_comments_push after insert on public.note_comments
  for each row execute function public.teamnote_push_comment();

-- 앱에서 부르는 함수: 이 기기 구독 저장·삭제, 공개 키 받기, 테스트 알림
create or replace function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text)
returns void language plpgsql security definer set search_path=public
as $$ begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  -- 같은 기기에서 다른 계정으로 바꿔 로그인하면 이전 계정 구독은 지움 (남의 알림이 오지 않게)
  delete from public.push_subscriptions where endpoint = p_endpoint;
  insert into public.push_subscriptions(user_id, endpoint, p256dh, auth, user_agent)
    values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(coalesce(p_user_agent, ''), 200));
end $$;
create or replace function public.remove_push_subscription(p_endpoint text)
returns void language sql security definer set search_path=public
as $$ delete from public.push_subscriptions where endpoint = p_endpoint and user_id = auth.uid() $$;
create or replace function public.get_push_public_key()
returns text language sql stable security definer set search_path=public
as $$ select value from teamnote_private.settings where key = 'vapid_public' $$;
create or replace function public.send_test_push()
returns int language plpgsql security definer set search_path=public
as $$ declare n int; begin
  select count(*) into n from public.push_subscriptions where user_id = auth.uid();
  if n > 0 then
    perform public.teamnote_enqueue_push(auth.uid(), 'TEAMNOTE 테스트 알림', '알림이 잘 도착했습니다. 이 기기에서 푸시를 받을 수 있어요.', './', 'test');
    perform public.teamnote_kick_push();
  end if;
  return n;
end $$;

-- 발송 함수(service_role)만 부르는 함수: 키 보관, 대기열 꺼내기·정리, 구독 조회·삭제
create or replace function public.push_settings_get()
returns table(key text, value text) language sql stable security definer set search_path=public
as $$ select s.key, s.value from teamnote_private.settings s $$;
create or replace function public.push_settings_init(p_key text, p_value text)
returns void language sql security definer set search_path=public
as $$ insert into teamnote_private.settings(key, value) values (p_key, p_value) on conflict (key) do nothing $$;
create or replace function public.push_claim(max_rows int)
returns setof public.push_outbox language plpgsql security definer set search_path=public
as $$ begin
  delete from public.push_outbox where created_at < now() - interval '2 days';
  return query update public.push_outbox o set status = 'sending', attempts = o.attempts + 1
    where o.id in (select x.id from public.push_outbox x
      where x.status = 'pending' or (x.status = 'sending' and x.attempts < 3 and x.created_at < now() - interval '2 minutes')
      order by x.id limit greatest(1, least(max_rows, 500)) for update skip locked)
    returning o.*;
end $$;
create or replace function public.push_done(ids bigint[])
returns void language sql security definer set search_path=public
as $$ delete from public.push_outbox where id = any(ids) $$;
create or replace function public.push_subscriptions_for(uids uuid[])
returns setof public.push_subscriptions language sql stable security definer set search_path=public
as $$ select * from public.push_subscriptions where user_id = any(uids) $$;
create or replace function public.push_drop_subscription(target_endpoint text)
returns void language sql security definer set search_path=public
as $$ delete from public.push_subscriptions where endpoint = target_endpoint $$;

do $$ declare f text; begin
  foreach f in array array[
    'teamnote_display_name(uuid)','teamnote_pref(uuid, text)','teamnote_enqueue_push(uuid, text, text, text, text)','teamnote_kick_push()',
    'teamnote_chat_preview(text, jsonb)','save_push_subscription(text, text, text, text)','remove_push_subscription(text)',
    'get_push_public_key()','send_test_push()','push_settings_get()','push_settings_init(text, text)','push_claim(int)',
    'push_done(bigint[])','push_subscriptions_for(uuid[])','push_drop_subscription(text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
  end loop;
  foreach f in array array['save_push_subscription(text, text, text, text)','remove_push_subscription(text)','get_push_public_key()','send_test_push()'] loop
    execute 'grant execute on function public.' || f || ' to authenticated';
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    foreach f in array array['push_settings_get()','push_settings_init(text, text)','push_claim(int)','push_done(bigint[])','push_subscriptions_for(uuid[])','push_drop_subscription(text)'] loop
      execute 'grant execute on function public.' || f || ' to service_role';
    end loop;
  end if;
end $$;

-- 16) 사원 목록 (v2.13): 인력운영 직원에 부서·직위·직급·입사일·퇴사일·성별·프로필 사진
alter table public.staff_members add column if not exists department text not null default '';
alter table public.staff_members add column if not exists position_title text not null default '';
alter table public.staff_members add column if not exists job_grade text not null default '';
alter table public.staff_members add column if not exists gender text not null default '';
alter table public.staff_members add column if not exists hire_date date;
alter table public.staff_members add column if not exists leave_date date;
alter table public.staff_members add column if not exists photo_path text not null default '';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'staff_members_hr_check') then
    alter table public.staff_members add constraint staff_members_hr_check check (
      gender in ('', '남', '여')
      and char_length(department) <= 50 and char_length(position_title) <= 30 and char_length(job_grade) <= 30
      and (hire_date is null or leave_date is null or leave_date >= hire_date)
      -- 사진은 저장소의 <워크스페이스>/staff/<직원>/ 아래에만 둘 수 있음
      and (photo_path = '' or photo_path like workspace_id::text || '/staff/' || id::text || '/%'));
  end if;
end $$;

-- 프로필 사진 저장소 권한: 워크스페이스 구성원은 보기, 편집자(소유자·관리자·멤버)는 올리기·지우기
drop policy if exists "teamnote_staff_photo_select" on storage.objects;
create policy "teamnote_staff_photo_select" on storage.objects for select to authenticated
  using (bucket_id = 'attachments' and (storage.foldername(objects.name))[2] = 'staff'
    and public.is_workspace_member(public.try_uuid((storage.foldername(objects.name))[1]))
    and exists (select 1 from public.staff_members m where m.id = public.try_uuid((storage.foldername(objects.name))[3])
                and m.workspace_id = public.try_uuid((storage.foldername(objects.name))[1])));
drop policy if exists "teamnote_staff_photo_insert" on storage.objects;
create policy "teamnote_staff_photo_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'attachments' and (storage.foldername(objects.name))[2] = 'staff'
    and public.workspace_role(public.try_uuid((storage.foldername(objects.name))[1])) in ('owner','admin','member')
    and exists (select 1 from public.staff_members m where m.id = public.try_uuid((storage.foldername(objects.name))[3])
                and m.workspace_id = public.try_uuid((storage.foldername(objects.name))[1])));
drop policy if exists "teamnote_staff_photo_delete" on storage.objects;
create policy "teamnote_staff_photo_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'attachments' and (storage.foldername(objects.name))[2] = 'staff'
    and public.workspace_role(public.try_uuid((storage.foldername(objects.name))[1])) in ('owner','admin','member'));

-- 17) 프로젝트 사용여부 (v2.16): 기본값 사용, 미사용 프로젝트는 직원별 월간 배정에서 숨김
alter table public.staff_projects add column if not exists in_use boolean not null default true;

-- 18) 알림 내용 숨기기 (v2.17): 켜면 푸시에 보낸 사람·내용 대신 "새 메시지가 있습니다." 같은 문구만 보냄
alter table public.notification_prefs add column if not exists hide_content boolean not null default false;
create or replace function public.teamnote_enqueue_push(target_user uuid, p_title text, p_body text, p_url text, p_tag text)
returns boolean language plpgsql security definer set search_path=public
as $$ declare hide boolean; t text := p_title; b text := p_body; begin
  if not exists (select 1 from public.push_subscriptions s where s.user_id = target_user) then return false; end if;
  select np.hide_content into hide from public.notification_prefs np where np.user_id = target_user;
  if coalesce(hide, false) and coalesce(p_tag, '') <> 'test' then
    t := 'TEAMNOTE';
    b := case split_part(coalesce(p_tag, ''), '-', 1)
           when 'chat' then '새 메시지가 있습니다.'
           when 'note' then '새 글이 올라왔습니다.'
           when 'comment' then '내 글에 새 댓글이 달렸습니다.'
           else '새 알림이 있습니다.' end;
  end if;
  insert into public.push_outbox(user_id, title, body, url, tag)
    values (target_user, left(t, 80), left(coalesce(b, ''), 180), p_url, left(coalesce(p_tag, ''), 60));
  return true;
end $$;
revoke all on function public.teamnote_enqueue_push(uuid, text, text, text, text) from public, anon, authenticated;

-- 19) 내 이름 바꾸기 (v2.18): 카카오·Google에서 가져온 이름 대신 TEAMNOTE에서 쓸 이름
--     (로그인할 때마다 카카오·Google이 계정 정보를 덮어쓰므로 별도 표에 보관)
create table if not exists public.user_profiles (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 30 and display_name = btrim(display_name)),
  updated_at timestamptz not null default now()
);
alter table public.user_profiles enable row level security;
drop policy if exists "user_profiles_own" on public.user_profiles;
create policy "user_profiles_own" on public.user_profiles for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.user_profiles to authenticated;

-- 이름 정하기: 앞뒤 공백·연속 공백 정리, 비우면 계정 이름으로 되돌림. 바뀐 이름을 돌려줌
create or replace function public.set_my_display_name(new_name text)
returns text language plpgsql security definer set search_path=public
as $$ declare n text := btrim(regexp_replace(coalesce(new_name, ''), '\s+', ' ', 'g')); begin
  if auth.uid() is null then raise exception '로그인이 필요합니다.'; end if;
  if char_length(n) > 30 then raise exception '이름은 30자까지 쓸 수 있습니다.'; end if;
  if n = '' then delete from public.user_profiles where user_id = auth.uid();
  else
    insert into public.user_profiles(user_id, display_name, updated_at) values (auth.uid(), n, now())
      on conflict (user_id) do update set display_name = excluded.display_name, updated_at = now();
  end if;
  return public.teamnote_display_name(auth.uid());
end $$;

-- 이름을 쓰는 곳(구성원 목록·채팅·알림)이 바꾼 이름을 먼저 쓰도록
create or replace function public.teamnote_display_name(target_user uuid)
returns text language sql stable security definer set search_path=public
as $$ select coalesce((select p.display_name from public.user_profiles p where p.user_id = target_user),
    nullif(u.raw_user_meta_data->>'full_name',''), nullif(u.raw_user_meta_data->>'name',''),
    nullif(u.raw_user_meta_data->>'nickname',''), nullif(split_part(u.email,'@',1),''), '구성원')
  from auth.users u where u.id = target_user $$;
create or replace function public.workspace_member_list(target_workspace uuid)
returns table(user_id uuid, role text, joined_at timestamptz, email text, display_name text)
language sql stable security definer set search_path=public
as $$ select m.user_id, m.role, m.joined_at, u.email::text,
    coalesce(p.display_name, nullif(u.raw_user_meta_data->>'full_name',''), nullif(u.raw_user_meta_data->>'name',''),
             nullif(u.raw_user_meta_data->>'nickname',''), nullif(split_part(u.email,'@',1),''), '사용자')
  from public.workspace_members m join auth.users u on u.id = m.user_id
  left join public.user_profiles p on p.user_id = m.user_id
  where m.workspace_id = target_workspace and public.is_workspace_member(target_workspace)
  order by case m.role when 'owner' then 0 when 'admin' then 1 when 'member' then 2 else 3 end, m.joined_at $$;
revoke all on function public.set_my_display_name(text) from public, anon;
grant execute on function public.set_my_display_name(text) to authenticated;
revoke all on function public.teamnote_display_name(uuid) from public, anon, authenticated;
revoke all on function public.workspace_member_list(uuid) from public, anon;
grant execute on function public.workspace_member_list(uuid) to authenticated;

-- 20) 개인 폴더 · 사람별 공유 (v2.20)
--     - '개인' 폴더(와 그 하위 폴더)의 문서는 항상 비공개: 작성자와 공유받은 사람만 볼 수 있음
--     - 비공개 문서는 사람을 골라 공유하고, 사람마다 보기·편집 권한을 줄 수 있음
create or replace function public.is_personal_folder(f text)
returns boolean language sql immutable set search_path=public
as $$ select coalesce(f, '') = '개인' or coalesce(f, '') like '개인/%' $$;

create table if not exists public.note_shares (
  note_id uuid not null references public.notes(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  can_edit boolean not null default false,
  shared_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (note_id, user_id)
);
create index if not exists note_shares_user_idx on public.note_shares(user_id);
create index if not exists note_shares_ws_idx on public.note_shares(workspace_id);

-- 권한 확인용 함수 (표끼리 서로 권한을 확인하다 무한히 도는 것을 막기 위해 SECURITY DEFINER)
create or replace function public.note_share_level(target_note uuid)
returns text language sql stable security definer set search_path=public
as $$ select case when s.can_edit then 'edit' else 'view' end from public.note_shares s
  where s.note_id = target_note and s.user_id = auth.uid() $$;
create or replace function public.note_owner(target_note uuid)
returns uuid language sql stable security definer set search_path=public
as $$ select owner_id from public.notes where id = target_note $$;
create or replace function public.can_edit_note(target_note uuid)
returns boolean language sql stable security definer set search_path=public
as $$ select exists (select 1 from public.notes n where n.id = target_note
  and public.workspace_role(n.workspace_id) in ('owner','admin','member')
  and (n.owner_id = auth.uid() or n.is_shared or public.note_share_level(n.id) = 'edit')) $$;

drop policy if exists "members_read_shared_notes" on public.notes;
create policy "members_read_shared_notes" on public.notes for select to authenticated using (
  public.is_workspace_member(workspace_id)
  and (is_shared = true or owner_id = auth.uid() or public.note_share_level(id) is not null)
);
drop policy if exists "members_update_notes" on public.notes;
create policy "members_update_notes" on public.notes for update to authenticated using (
  public.workspace_role(workspace_id) in ('owner','admin','member')
  and (owner_id = auth.uid() or is_shared = true or public.note_share_level(id) = 'edit')
) with check (
  public.workspace_role(workspace_id) in ('owner','admin','member')
  and (owner_id = auth.uid() or is_shared = true or public.note_share_level(id) = 'edit')
);

-- 문서 수정 보호 규칙 (1번 규칙 + 개인 폴더 규칙)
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
  if new.folder is distinct from old.folder and auth.uid() is not null and old.owner_id <> auth.uid() then
    if public.is_personal_folder(new.folder) then
      raise exception '다른 사람의 문서는 개인 폴더로 옮길 수 없습니다.';
    end if;
    if not old.is_shared then
      raise exception '공유받은 문서의 폴더는 작성자만 바꿀 수 있습니다.';
    end if;
  end if;
  if public.is_personal_folder(new.folder) then new.is_shared := false; end if;
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  new.updated_at := now();  -- 저장 시각은 서버 기준 (기기마다 시계가 달라도 순서가 꼬이지 않게)
  return new;
end $$;
create or replace function public.notes_personal_insert()
returns trigger language plpgsql set search_path=public
as $$ begin
  if public.is_personal_folder(new.folder) then new.is_shared := false; end if;
  return new;
end $$;
drop trigger if exists notes_personal_insert on public.notes;
create trigger notes_personal_insert before insert on public.notes
  for each row execute function public.notes_personal_insert();
-- 이미 개인 폴더에 있는 문서는 비공개로 (작성자만 보게)
update public.notes set is_shared = false where is_shared and public.is_personal_folder(folder);

-- 공유 대상: 문서 작성자만 정하고 바꿀 수 있음. 공유받은 사람은 자기 공유를 볼 수 있고 스스로 빠질 수 있음
alter table public.note_shares enable row level security;
drop policy if exists "note_shares_select" on public.note_shares;
create policy "note_shares_select" on public.note_shares for select to authenticated
  using (user_id = auth.uid() or public.note_owner(note_id) = auth.uid());
drop policy if exists "note_shares_insert" on public.note_shares;
create policy "note_shares_insert" on public.note_shares for insert to authenticated
  with check (public.note_owner(note_id) = auth.uid() and user_id <> auth.uid()
    and workspace_id = (select n.workspace_id from public.notes n where n.id = note_id)
    and exists (select 1 from public.workspace_members m where m.workspace_id = note_shares.workspace_id and m.user_id = note_shares.user_id));
drop policy if exists "note_shares_update" on public.note_shares;
create policy "note_shares_update" on public.note_shares for update to authenticated
  using (public.note_owner(note_id) = auth.uid())
  with check (public.note_owner(note_id) = auth.uid() and user_id <> auth.uid());
drop policy if exists "note_shares_delete" on public.note_shares;
create policy "note_shares_delete" on public.note_shares for delete to authenticated
  using (public.note_owner(note_id) = auth.uid() or user_id = auth.uid());
grant select, insert, update, delete on public.note_shares to authenticated;
create or replace function public.note_shares_lock()
returns trigger language plpgsql set search_path=public
as $$ begin
  if new.note_id <> old.note_id or new.user_id <> old.user_id or new.workspace_id <> old.workspace_id then
    raise exception '공유 대상은 바꿀 수 없습니다. 삭제 후 다시 추가해 주세요.';
  end if;
  return new;
end $$;
drop trigger if exists note_shares_lock on public.note_shares;
create trigger note_shares_lock before update on public.note_shares
  for each row execute function public.note_shares_lock();

-- 첨부 파일 올리기·지우기는 문서를 수정할 수 있는 사람만
drop policy if exists "teamnote_attach_insert" on storage.objects;
create policy "teamnote_attach_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'attachments'
    and public.workspace_role(public.try_uuid((storage.foldername(objects.name))[1])) in ('owner','admin','member')
    and public.can_edit_note(public.try_uuid((storage.foldername(objects.name))[2]))
    and exists (select 1 from public.notes n where n.id = public.try_uuid((storage.foldername(objects.name))[2])
                and n.workspace_id = public.try_uuid((storage.foldername(objects.name))[1])));
drop policy if exists "teamnote_attach_delete" on storage.objects;
create policy "teamnote_attach_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'attachments'
    and public.workspace_role(public.try_uuid((storage.foldername(objects.name))[1])) in ('owner','admin','member')
    and public.can_edit_note(public.try_uuid((storage.foldername(objects.name))[2]))
    and exists (select 1 from public.notes n where n.id = public.try_uuid((storage.foldername(objects.name))[2])
                and n.workspace_id = public.try_uuid((storage.foldername(objects.name))[1])));

-- 공유받으면 알림 (알림 설정의 '새 글' 항목을 따름)
create or replace function public.note_shares_push()
returns trigger language plpgsql security definer set search_path=public
as $$ declare n record; begin
  select id, workspace_id, owner_id, title into n from public.notes where id = new.note_id;
  if n.id is null or not public.teamnote_pref(new.user_id, 'new_note') then return new; end if;
  if public.teamnote_enqueue_push(new.user_id,
       public.teamnote_display_name(n.owner_id) || '님이 문서를 공유했습니다',
       '「' || left(coalesce(nullif(btrim(n.title), ''), '제목 없음'), 60) || '」' || case when new.can_edit then ' · 편집 가능' else ' · 보기' end,
       '?open=note:' || n.id || '&ws=' || n.workspace_id, 'note-' || n.id) then
    perform public.teamnote_kick_push();
  end if;
  return new;
exception when others then return new;   -- 알림 실패가 공유를 막지 않게
end $$;
drop trigger if exists note_shares_push on public.note_shares;
create trigger note_shares_push after insert on public.note_shares
  for each row execute function public.note_shares_push();

revoke all on function public.note_share_level(uuid) from public, anon;
revoke all on function public.note_owner(uuid) from public, anon;
revoke all on function public.can_edit_note(uuid) from public, anon;
grant execute on function public.note_share_level(uuid) to authenticated;
grant execute on function public.note_owner(uuid) to authenticated;
grant execute on function public.can_edit_note(uuid) to authenticated;
revoke all on function public.note_shares_push() from public, anon, authenticated;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'note_shares') then
    alter publication supabase_realtime add table public.note_shares;
  end if;
end $$;

-- 21) 투입 비율 · 문서 삭제 권한 (v2.21)
--     - 배정마다 투입 비율(1~100%). 비워 두면 1명(100%)으로 셈
alter table public.staff_assignments add column if not exists ratio smallint;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'staff_assignments_ratio_check') then
    alter table public.staff_assignments add constraint staff_assignments_ratio_check check (ratio is null or ratio between 1 and 100);
  end if;
end $$;
--     - 관리자는 '공유된' 문서만 지울 수 있음. 다른 사람의 비공개·개인 폴더 문서는 작성자만 삭제
drop policy if exists "members_delete_own_notes" on public.notes;
create policy "members_delete_own_notes" on public.notes for delete to authenticated using (
  owner_id = auth.uid()
  or (is_shared = true and public.workspace_role(workspace_id) in ('owner','admin'))
);

-- 화면이 DB 업데이트 여부를 확인하는 번호 (앱의 REQUIRED_DB_VERSION과 맞아야 함)
create or replace function public.teamnote_schema_version()
returns int language sql immutable as $$ select 18 $$;
grant execute on function public.teamnote_schema_version() to anon, authenticated;
