-- ROVY STORE — editable home-page media slots + staff attendance sessions
-- 1) site_media_settings: extra editable media blocks on the storefront
--    (the hero uses the existing site_hero_settings table; new blocks like the
--    manifesto section "الأناقة في التفاصيل" use this table, keyed by slot name).
-- 2) staff_sessions: sign-in / sign-out / last-seen log for dashboard staff only.

-- 1) Site media slots -------------------------------------------------------
create table if not exists public.site_media_settings (
  key text primary key,
  media_type text not null default 'image',
  media_url text,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'site_media_settings_type_check' and conrelid = 'public.site_media_settings'::regclass) then
    alter table public.site_media_settings add constraint site_media_settings_type_check check (media_type in ('image','video'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'site_media_settings_url_len_check' and conrelid = 'public.site_media_settings'::regclass) then
    alter table public.site_media_settings add constraint site_media_settings_url_len_check check (media_url is null or char_length(media_url) <= 1000);
  end if;
end $$;

alter table public.site_media_settings enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where tablename='site_media_settings' and policyname='Public can view site media settings') then
    create policy "Public can view site media settings" on public.site_media_settings
      for select to anon, authenticated using (true);
  end if;
  if not exists (select 1 from pg_policies where tablename='site_media_settings' and policyname='Store owner manages site media settings') then
    create policy "Store owner manages site media settings" on public.site_media_settings
      for all to authenticated
      using (public.has_staff_role(array['owner']))
      with check (public.has_staff_role(array['owner']));
  end if;
end $$;

-- 2) Staff attendance sessions ---------------------------------------------
create table if not exists public.staff_sessions (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  login_at timestamptz not null default now(),
  logout_at timestamptz,
  last_seen_at timestamptz not null default now(),
  user_agent text
);

-- one open (not signed-out) session per staff user at a time
create unique index if not exists staff_sessions_open_uidx
  on public.staff_sessions (user_id) where logout_at is null;
create index if not exists staff_sessions_login_idx on public.staff_sessions (login_at desc);
create index if not exists staff_sessions_user_idx on public.staff_sessions (user_id, login_at desc);

alter table public.staff_sessions enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where tablename='staff_sessions' and policyname='Staff record own sessions') then
    create policy "Staff record own sessions" on public.staff_sessions
      for insert to authenticated
      with check (user_id = auth.uid() and public.has_staff_role(array['owner','manager','customer_service','shipping']));
  end if;
  if not exists (select 1 from pg_policies where tablename='staff_sessions' and policyname='Staff update own sessions') then
    create policy "Staff update own sessions" on public.staff_sessions
      for update to authenticated
      using (user_id = auth.uid())
      with check (user_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where tablename='staff_sessions' and policyname='Staff read own sessions') then
    create policy "Staff read own sessions" on public.staff_sessions
      for select to authenticated
      using (user_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where tablename='staff_sessions' and policyname='Managers read all staff sessions') then
    create policy "Managers read all staff sessions" on public.staff_sessions
      for select to authenticated
      using (public.has_staff_role(array['owner','manager']));
  end if;
end $$;

-- Dashboard view for owner/manager: sessions with staff names and emails.
create or replace function public.admin_list_staff_sessions(p_from timestamptz default null, p_to timestamptz default null)
returns json
language plpgsql
security definer
set search_path to ''
as $function$
declare v_result json;
begin
  if auth.uid() is null or not public.has_staff_role(array['owner','manager']) then
    raise exception 'Access denied';
  end if;
  select coalesce(json_agg(row_to_json(t) order by t.login_at desc), '[]'::json)
  into v_result
  from (
    select s.id, s.user_id, coalesce(sp.full_name,'') as full_name,
           coalesce(u.email,'') as email, coalesce(sp.role,'') as role,
           s.login_at, s.logout_at, s.last_seen_at
    from public.staff_sessions s
    left join public.staff_profiles sp on sp.user_id = s.user_id
    left join auth.users u on u.id = s.user_id
    where (p_from is null or s.login_at >= p_from)
      and (p_to is null or s.login_at < p_to)
    order by s.login_at desc
    limit 500
  ) t;
  return v_result;
end;
$function$;

revoke all on function public.admin_list_staff_sessions(timestamptz, timestamptz) from public;
revoke all on function public.admin_list_staff_sessions(timestamptz, timestamptz) from anon;
grant execute on function public.admin_list_staff_sessions(timestamptz, timestamptz) to authenticated;
