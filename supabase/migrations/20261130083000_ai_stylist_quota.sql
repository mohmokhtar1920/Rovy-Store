-- ROVY STORE — DB-backed abuse guard for the AI stylist edge function.
-- Replaces the function's in-memory rate limit (which reset on every cold start
-- and was per-isolate) with a persistent per-IP quota: 6 requests/minute and
-- 40 requests/day. Only the edge function's service key can call it.

create table if not exists public.ai_stylist_rate_limits (
  ip_hash text primary key,
  window_start timestamptz not null default now(),
  window_count int not null default 0,
  day_start date not null default current_date,
  day_count int not null default 0
);

alter table public.ai_stylist_rate_limits enable row level security;
-- no RLS policies: the table is not readable or writable through PostgREST;
-- only the security definer function below (service role) touches it.

create or replace function public.consume_ai_stylist_quota(p_ip_hash text)
returns boolean
language plpgsql
security definer
set search_path to ''
as $fn$
declare
  v_window int;
  v_day int;
  v_minute_limit constant int := 6;
  v_day_limit constant int := 40;
begin
  if p_ip_hash is null or btrim(p_ip_hash) = '' then
    return false;
  end if;

  insert into public.ai_stylist_rate_limits as t
    (ip_hash, window_start, window_count, day_start, day_count)
  values (p_ip_hash, now(), 1, current_date, 1)
  on conflict (ip_hash) do update set
    window_count = case
      when t.window_start < now() - interval '1 minute' then 1
      else t.window_count + 1
    end,
    window_start = case
      when t.window_start < now() - interval '1 minute' then now()
      else t.window_start
    end,
    day_count = case
      when t.day_start < current_date then 1
      else t.day_count + 1
    end,
    day_start = case
      when t.day_start < current_date then current_date
      else t.day_start
    end
  returning window_count, day_count into v_window, v_day;

  -- occasional cleanup of rows that no longer affect any window
  if random() < 0.02 then
    delete from public.ai_stylist_rate_limits
    where day_start < current_date
      and window_start < now() - interval '1 minute';
  end if;

  return v_window <= v_minute_limit and v_day <= v_day_limit;
end
$fn$;

revoke all on function public.consume_ai_stylist_quota(text) from public;
revoke all on function public.consume_ai_stylist_quota(text) from anon;
revoke all on function public.consume_ai_stylist_quota(text) from authenticated;
