-- Run in the restored project's SQL Editor. Keeps existing accounts, notes and user records.
begin;

create table if not exists public.auth_users (
  username text primary key,
  user_id text not null unique,
  password_hash text not null,
  created_at timestamptz default now()
);
alter table public.auth_users add column if not exists created_at timestamptz default now();
create unique index if not exists offer_auth_username_uidx on public.auth_users(username);

create table if not exists public.user_data (
  id bigint generated always as identity primary key,
  user_id text not null unique,
  username text,
  data jsonb default '{}'::jsonb,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.community_notes (
  id bigint primary key,
  author text default '',
  title text default '',
  content text default '',
  category text default '其他',
  cover text default '',
  date text default '',
  likes integer default 0,
  comments jsonb default '[]'::jsonb,
  created_at timestamptz default now()
);

alter table public.auth_users enable row level security;
alter table public.user_data enable row level security;
alter table public.community_notes enable row level security;
revoke all on public.auth_users, public.user_data, public.community_notes from anon, authenticated, public;
grant select, insert, update on public.auth_users, public.user_data to service_role;
grant select, insert, update, delete on public.community_notes to service_role;

create or replace function public.offer_save_field(account_id text, account_name text, field_name text, field_value jsonb)
returns void language sql set search_path = ''
as $$
  insert into public.user_data as existing (user_id, username, data)
  values (account_id, account_name, jsonb_build_object(field_name, field_value))
  on conflict (user_id) do update
    set data = coalesce(existing.data, '{}'::jsonb) || excluded.data, updated_at = now();
$$;

create or replace function public.offer_apply_note(account_id text, account_name text, note_id bigint, operation text, payload jsonb)
returns setof public.community_notes language plpgsql set search_path = ''
as $$
declare
  note_row public.community_notes%rowtype;
  liked jsonb;
  wants_like boolean;
begin
  if operation = 'publish' then
    return query
      insert into public.community_notes (id, author, title, content, category, cover, date, likes, comments)
      values (note_id, account_name, payload->>'title', payload->>'content', payload->>'category',
        payload->>'cover', to_char(now() at time zone 'Asia/Shanghai', 'YYYY-MM-DD'), 0, '[]'::jsonb)
      returning *;
    return;
  end if;

  select * into note_row from public.community_notes where id = note_id for update;
  if not found then return; end if;

  if operation = 'edit' and note_row.author = account_name then
    return query update public.community_notes
      set title = payload->>'title', content = payload->>'content', category = payload->>'category', cover = payload->>'cover'
      where id = note_id returning *;
  elsif operation = 'delete' and note_row.author = account_name then
    return query delete from public.community_notes where id = note_id returning *;
  elsif operation = 'comment' then
    return query update public.community_notes
      set comments = coalesce(comments, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'id', gen_random_uuid(), 'author', account_name, 'content', payload #>> '{}',
        'time', to_char(now() at time zone 'Asia/Shanghai', 'YYYY-MM-DD HH24:MI:SS')))
      where id = note_id returning *;
  elsif operation = 'like' then
    if jsonb_typeof(payload) <> 'boolean' or payload is null then return; end if;
    wants_like := (payload #>> '{}')::boolean;
    insert into public.user_data (user_id, username, data)
      values (account_id, account_name, '{}'::jsonb) on conflict (user_id) do nothing;
    select coalesce(nullif(data->'likedNotes', 'null'::jsonb), nullif(data->'liked_notes', 'null'::jsonb), '[]'::jsonb)
      into liked from public.user_data where user_id = account_id for update;
    if jsonb_typeof(liked) <> 'array' then liked := '[]'::jsonb; end if;
    if (liked @> jsonb_build_array(note_id)) = wants_like then
      return next note_row;
      return;
    end if;
    if wants_like then
      liked := liked || jsonb_build_array(note_id);
    else
      select coalesce(jsonb_agg(item), '[]'::jsonb)
        into liked from jsonb_array_elements(liked) item where item <> to_jsonb(note_id);
    end if;
    perform public.offer_save_field(account_id, account_name, 'likedNotes', liked);
    return query update public.community_notes
      set likes = greatest(0, coalesce(likes, 0) + case when wants_like then 1 else -1 end)
      where id = note_id returning *;
  end if;
end;
$$;

revoke all on function public.offer_save_field(text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.offer_apply_note(text, text, bigint, text, jsonb) from public, anon, authenticated;
grant execute on function public.offer_save_field(text, text, text, jsonb) to service_role;
grant execute on function public.offer_apply_note(text, text, bigint, text, jsonb) to service_role;

-- The maintenance probe may read this one health marker and no business data.
create table if not exists public.offer_health_marker (id integer primary key);
insert into public.offer_health_marker (id) values (1) on conflict do nothing;
alter table public.offer_health_marker enable row level security;
revoke all on public.offer_health_marker from public, anon, authenticated;
create or replace function public.offer_health()
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.offer_health_marker where id = 1); $$;
revoke all on function public.offer_health() from public, authenticated;
grant execute on function public.offer_health() to anon, service_role;

commit;
notify pgrst, 'reload schema';
