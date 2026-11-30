-- ROVY STORE — product reviews
-- Verified buyers only (delivered order), one review per product per order,
-- moderation (pending -> approved/rejected) with an optional store reply,
-- public view shows approved reviews only with first name + initial.

-- 1) Columns
alter table public.reviews
  add column if not exists order_id bigint references public.orders(id) on delete set null,
  add column if not exists status text,
  add column if not exists moderated_by uuid,
  add column if not exists moderated_at timestamptz,
  add column if not exists admin_reply text,
  add column if not exists admin_reply_at timestamptz,
  add column if not exists admin_reply_by uuid,
  add column if not exists updated_at timestamptz not null default now();

update public.reviews set status = 'approved' where status is null;
alter table public.reviews alter column status set default 'pending';
alter table public.reviews alter column status set not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'reviews_status_check' and conrelid = 'public.reviews'::regclass) then
    alter table public.reviews add constraint reviews_status_check check (status in ('pending','approved','rejected'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reviews_rating_check' and conrelid = 'public.reviews'::regclass) then
    alter table public.reviews add constraint reviews_rating_check check (rating between 1 and 5);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reviews_comment_len_check' and conrelid = 'public.reviews'::regclass) then
    alter table public.reviews add constraint reviews_comment_len_check check (comment is null or char_length(comment) <= 1000);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'reviews_reply_len_check' and conrelid = 'public.reviews'::regclass) then
    alter table public.reviews add constraint reviews_reply_len_check check (admin_reply is null or char_length(admin_reply) <= 1000);
  end if;
end $$;

create unique index if not exists reviews_one_per_product_per_order
  on public.reviews (customer_user_id, product_id, order_id)
  where customer_user_id is not null and order_id is not null;
-- the earlier rule (one review per customer per product, ever) is replaced by one per order
drop index if exists public.reviews_one_per_customer_product_uidx;

create index if not exists reviews_product_status_idx on public.reviews (product_id, status, created_at desc);
create index if not exists reviews_status_idx on public.reviews (status, created_at desc);
create index if not exists reviews_order_idx on public.reviews (order_id);

-- 2) Author snapshot: name comes from the order, status always starts pending
create or replace function public.reviews_before_insert()
returns trigger
language plpgsql
security definer
set search_path to ''
as $fn$
declare
  v_name text;
begin
  new.customer_user_id := (select auth.uid());
  new.status := 'pending';
  new.created_at := now();
  new.updated_at := now();
  new.moderated_by := null;
  new.moderated_at := null;
  new.admin_reply := null;
  new.admin_reply_at := null;
  new.admin_reply_by := null;

  select o.customer_name into v_name
  from public.orders o
  where o.id = new.order_id
    and o.customer_user_id = (select auth.uid());

  if v_name is null or btrim(v_name) = '' then
    raise exception 'REVIEW_ORDER_REQUIRED';
  end if;

  new.customer_name := btrim(v_name);
  return new;
end
$fn$;

drop trigger if exists reviews_before_insert on public.reviews;
create trigger reviews_before_insert
  before insert on public.reviews
  for each row execute function public.reviews_before_insert();

-- 3) RLS: customers see and add only their own; nobody edits; staff moderate via RPC
alter table public.reviews enable row level security;

grant select on public.reviews to authenticated;

drop policy if exists "Public can read reviews" on public.reviews;
drop policy if exists "Customers can read own reviews" on public.reviews;
create policy "Customers can read own reviews"
  on public.reviews for select to authenticated
  using (customer_user_id = (select auth.uid()));

drop policy if exists "Verified customers can insert product reviews" on public.reviews;
create policy "Verified customers can insert product reviews"
  on public.reviews for insert to authenticated
  with check (
    customer_user_id = (select auth.uid())
    and status = 'pending'
    and rating between 1 and 5
    and (comment is null or char_length(comment) <= 1000)
    and order_id is not null
    and exists (
      select 1 from public.orders o
      where o.id = reviews.order_id
        and o.customer_user_id = (select auth.uid())
        and o.status = 'delivered'
    )
    and exists (
      select 1 from public.order_items oi
      where oi.order_id = reviews.order_id
        and oi.product_id = reviews.product_id
    )
    and exists (
      select 1 from public.products p
      where p.id = reviews.product_id and p.is_active = true
    )
  );

-- 4) Public views (approved only, first name + initial, store reply)
create or replace view public.reviews_public as
select
  r.id,
  r.product_id,
  case
    when r.customer_name is null or btrim(r.customer_name) = '' then 'عميل'
    when strpos(btrim(r.customer_name), ' ') = 0 then btrim(r.customer_name)
    else split_part(btrim(r.customer_name), ' ', 1) || ' ' || left(split_part(btrim(r.customer_name), ' ', 2), 1) || '.'
  end as customer_name,
  r.rating,
  r.comment,
  r.created_at,
  true as verified_purchase,
  r.admin_reply,
  r.admin_reply_at
from public.reviews r
where r.status = 'approved' and r.product_id is not null;

grant select on public.reviews_public to anon, authenticated;

create or replace view public.product_review_stats as
select
  r.product_id,
  round(avg(r.rating)::numeric, 1) as avg_rating,
  count(*)::int as review_count
from public.reviews r
where r.status = 'approved' and r.product_id is not null
group by r.product_id;

grant select on public.product_review_stats to anon, authenticated;

-- 5) Customer eligibility
create or replace function public.customer_reviewable_orders(p_product_id bigint)
returns table (order_id bigint, order_created_at timestamptz)
language sql
stable
security definer
set search_path to ''
as $fn$
  select distinct o.id, o.created_at
  from public.orders o
  join public.order_items oi on oi.order_id = o.id
  where o.customer_user_id = (select auth.uid())
    and o.status = 'delivered'
    and oi.product_id = p_product_id
    and not exists (
      select 1 from public.reviews r
      where r.customer_user_id = (select auth.uid())
        and r.product_id = p_product_id
        and r.order_id = o.id
    )
  order by o.created_at desc;
$fn$;

revoke all on function public.customer_reviewable_orders(bigint) from public;
grant execute on function public.customer_reviewable_orders(bigint) to authenticated;

create or replace function public.customer_can_review_product(p_product_id bigint)
returns boolean
language sql
stable
security definer
set search_path to ''
as $fn$
  select
    (select auth.uid()) is not null
    and exists (
      select 1
      from public.orders o
      join public.order_items oi on oi.order_id = o.id
      where o.customer_user_id = (select auth.uid())
        and o.status = 'delivered'
        and oi.product_id = p_product_id
        and not exists (
          select 1 from public.reviews r
          where r.customer_user_id = (select auth.uid())
            and r.product_id = p_product_id
            and r.order_id = o.id
        )
    );
$fn$;

-- 6) Staff moderation
create or replace function public.admin_list_reviews(p_status text default null)
returns json
language plpgsql
stable
security definer
set search_path to ''
as $fn$
declare
  v json;
begin
  if auth.uid() is null or not public.has_staff_role(array['owner','manager','customer_service']) then
    raise exception 'Access denied';
  end if;

  select coalesce(json_agg(row_to_json(t) order by t.created_at desc), '[]'::json) into v
  from (
    select
      r.id, r.product_id, p.name as product_name, r.order_id, r.rating, r.comment,
      r.status, r.created_at, r.customer_name, r.admin_reply, r.admin_reply_at, r.moderated_at
    from public.reviews r
    left join public.products p on p.id = r.product_id
    where p_status is null or r.status = p_status
    limit 500
  ) t;

  return v;
end
$fn$;

create or replace function public.admin_moderate_review(p_review_id bigint, p_action text)
returns json
language plpgsql
security definer
set search_path to ''
as $fn$
declare
  v_status text;
begin
  if auth.uid() is null or not public.has_staff_role(array['owner','manager']) then
    raise exception 'Access denied';
  end if;
  if p_action not in ('approve','reject') then
    raise exception 'Invalid action';
  end if;

  v_status := case p_action when 'approve' then 'approved' else 'rejected' end;

  update public.reviews
  set status = v_status, moderated_by = auth.uid(), moderated_at = now(), updated_at = now()
  where id = p_review_id;

  if not found then
    raise exception 'Review not found';
  end if;

  return json_build_object('success', true, 'id', p_review_id, 'status', v_status);
end
$fn$;

create or replace function public.admin_reply_review(p_review_id bigint, p_reply text)
returns json
language plpgsql
security definer
set search_path to ''
as $fn$
declare
  v_reply text;
begin
  if auth.uid() is null or not public.has_staff_role(array['owner','manager']) then
    raise exception 'Access denied';
  end if;

  v_reply := btrim(coalesce(p_reply, ''));
  if v_reply = '' then
    raise exception 'Reply is empty';
  end if;
  if char_length(v_reply) > 1000 then
    raise exception 'Reply is too long';
  end if;

  update public.reviews
  set admin_reply = v_reply, admin_reply_at = now(), admin_reply_by = auth.uid(), updated_at = now()
  where id = p_review_id and status = 'approved';

  if not found then
    raise exception 'Approved review not found';
  end if;

  return json_build_object('success', true, 'id', p_review_id);
end
$fn$;

revoke all on function public.admin_list_reviews(text) from public;
revoke all on function public.admin_moderate_review(bigint, text) from public;
revoke all on function public.admin_reply_review(bigint, text) from public;
grant execute on function public.admin_list_reviews(text) to authenticated;
grant execute on function public.admin_moderate_review(bigint, text) to authenticated;
grant execute on function public.admin_reply_review(bigint, text) to authenticated;
