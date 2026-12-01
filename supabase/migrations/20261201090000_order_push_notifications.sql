-- ROVY STORE — web push notifications for new orders.
--
-- 1) public.push_subscriptions: one row per staff device (browser push
--    subscription). Rows are written only through the SECURITY DEFINER RPCs
--    below, never directly by the browser.
-- 2) staff_register_push_subscription / staff_remove_push_subscription:
--    called by the admin app after the staff member allows notifications.
-- 3) notify_order_push(): deferred trigger on orders INSERT that asks the
--    order-push-notifications edge function to notify owner / manager /
--    customer_service devices.
--
-- Nothing here changes existing tables or the existing order email trigger.
-- If the push function is down or misconfigured, the trigger only raises a
-- warning; placing an order is never blocked.

-- 1) Subscriptions ----------------------------------------------------------

create table if not exists public.push_subscriptions (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  user_agent text,
  platform text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  last_success_at timestamptz,
  last_error text,
  failure_count integer not null default 0,
  enabled boolean not null default true
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'push_subscriptions_endpoint_check' and conrelid = 'public.push_subscriptions'::regclass) then
    alter table public.push_subscriptions
      add constraint push_subscriptions_endpoint_check
      check (char_length(endpoint) between 20 and 2000);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'push_subscriptions_keys_check' and conrelid = 'public.push_subscriptions'::regclass) then
    alter table public.push_subscriptions
      add constraint push_subscriptions_keys_check
      check (char_length(p256dh) between 40 and 200 and char_length(auth) between 8 and 100);
  end if;
end $$;

-- A browser subscription is unique per device: a device that switches staff
-- accounts moves to the new account instead of receiving two copies.
create unique index if not exists push_subscriptions_endpoint_uidx
  on public.push_subscriptions (endpoint);
create index if not exists push_subscriptions_user_idx
  on public.push_subscriptions (user_id, created_at desc);

alter table public.push_subscriptions enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where tablename='push_subscriptions' and policyname='Staff read own push subscriptions') then
    create policy "Staff read own push subscriptions" on public.push_subscriptions
      for select to authenticated
      using (user_id = auth.uid());
  end if;
  if not exists (select 1 from pg_policies where tablename='push_subscriptions' and policyname='Owner reads all push subscriptions') then
    create policy "Owner reads all push subscriptions" on public.push_subscriptions
      for select to authenticated
      using (public.has_staff_role(array['owner']));
  end if;
end $$;

-- Writes go through the RPCs only.
revoke insert, update, delete on public.push_subscriptions from anon, authenticated;

-- 2) Staff RPCs ------------------------------------------------------------

create or replace function public.staff_register_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_user_agent text default null,
  p_platform text default null
)
returns json
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_id bigint;
  v_devices integer;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;
  if not public.has_staff_role(array['owner','manager','customer_service']) then
    raise exception 'Access denied';
  end if;
  if p_endpoint is null or char_length(p_endpoint) not between 20 and 2000 then
    raise exception 'Invalid push endpoint';
  end if;
  if p_p256dh is null or char_length(p_p256dh) not between 40 and 200
     or p_auth is null or char_length(p_auth) not between 8 and 100 then
    raise exception 'Invalid push keys';
  end if;

  -- Keep a device list per account small so a single account cannot fill the table.
  select count(*) into v_devices
  from public.push_subscriptions s
  where s.user_id = v_uid and s.endpoint <> p_endpoint;

  if v_devices >= 8 then
    raise exception 'Too many devices for this account';
  end if;

  insert into public.push_subscriptions
    (user_id, endpoint, p256dh, auth, user_agent, platform)
  values
    (v_uid, p_endpoint, p_p256dh, p_auth,
     left(coalesce(p_user_agent, ''), 300), left(coalesce(p_platform, ''), 40))
  on conflict (endpoint) do update
    set user_id = excluded.user_id,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        user_agent = excluded.user_agent,
        platform = excluded.platform,
        enabled = true,
        failure_count = 0,
        last_error = null,
        last_seen_at = now()
  returning id into v_id;

  return json_build_object('ok', true, 'id', v_id);
end;
$function$;

revoke all on function public.staff_register_push_subscription(text, text, text, text, text) from public;
revoke all on function public.staff_register_push_subscription(text, text, text, text, text) from anon;
grant execute on function public.staff_register_push_subscription(text, text, text, text, text) to authenticated;

create or replace function public.staff_remove_push_subscription(p_endpoint text)
returns json
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_deleted integer;
begin
  if v_uid is null then
    raise exception 'Authentication required';
  end if;

  delete from public.push_subscriptions s
  where s.user_id = v_uid and s.endpoint = p_endpoint;
  get diagnostics v_deleted = row_count;

  return json_build_object('ok', true, 'deleted', v_deleted);
end;
$function$;

revoke all on function public.staff_remove_push_subscription(text) from public;
revoke all on function public.staff_remove_push_subscription(text) from anon;
grant execute on function public.staff_remove_push_subscription(text) to authenticated;

-- Owner diagnostics: which devices are registered for which staff account.
create or replace function public.admin_list_push_subscriptions()
returns json
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_result json;
begin
  if auth.uid() is null or not public.has_staff_role(array['owner','manager']) then
    raise exception 'Access denied';
  end if;

  select coalesce(json_agg(row_to_json(t) order by t.created_at desc), '[]'::json)
  into v_result
  from (
    select s.id, s.user_id,
           coalesce(sp.full_name, '') as full_name,
           coalesce(u.email, '') as email,
           coalesce(sp.role, '') as role,
           s.platform, s.user_agent, s.enabled, s.failure_count,
           s.created_at, s.last_seen_at, s.last_success_at, s.last_error
    from public.push_subscriptions s
    left join public.staff_profiles sp on sp.user_id = s.user_id
    left join auth.users u on u.id = s.user_id
    order by s.created_at desc
    limit 200
  ) t;

  return v_result;
end;
$function$;

revoke all on function public.admin_list_push_subscriptions() from public;
revoke all on function public.admin_list_push_subscriptions() from anon;
grant execute on function public.admin_list_push_subscriptions() to authenticated;

-- 3) New-order trigger -----------------------------------------------------

create or replace function public.notify_order_push()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_secret text;
  v_items integer;
  v_payload jsonb;
begin
  -- Reuse the existing order email hook secret so no extra secret is needed.
  select ds.decrypted_secret into v_secret
  from vault.decrypted_secrets ds
  where ds.name = 'ROVY_PUSH_HOOK_SECRET'
  limit 1;

  if v_secret is null or length(v_secret) < 32 then
    select ds.decrypted_secret into v_secret
    from vault.decrypted_secrets ds
    where ds.name = 'ROVY_EMAIL_HOOK_SECRET'
    limit 1;
  end if;

  if v_secret is null or length(v_secret) < 32 then
    raise warning 'ROVY push skipped: hook secret is not configured in Vault.';
    return new;
  end if;

  select coalesce(sum(oi.quantity), 0)::integer into v_items
  from public.order_items oi
  where oi.order_id = new.id;

  v_payload := jsonb_build_object(
    'event', 'order_created',
    'order', jsonb_build_object(
      'id', new.id,
      'customer_name', new.customer_name,
      'total_price', new.total_price,
      'governorate_name', new.governorate_name,
      'item_count', v_items,
      'created_at', new.created_at
    )
  );

  perform net.http_post(
    url := 'https://bkjwfmjxmxgxgaxwrnsh.supabase.co/functions/v1/order-push-notifications',
    body := v_payload,
    params := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-push-hook-secret', v_secret
    ),
    timeout_milliseconds := 10000
  );

  return new;
exception when others then
  raise warning 'ROVY order push enqueue failed: %', sqlerrm;
  return new;
end;
$function$;

revoke all on function public.notify_order_push() from public;
revoke all on function public.notify_order_push() from anon;

-- Deferred so order lines exist when the function reads the order.
drop trigger if exists trg_notify_order_push on public.orders;
create constraint trigger trg_notify_order_push
  after insert on public.orders
  deferrable initially deferred
  for each row
  execute function public.notify_order_push();
