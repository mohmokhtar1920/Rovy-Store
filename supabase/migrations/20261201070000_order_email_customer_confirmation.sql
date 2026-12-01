-- Customer order confirmation email.
-- Extends the existing order-email-notifications payload with the customer's
-- account email (auth.users) plus the discount and tracking fields the customer
-- confirmation needs. The edge function sends the store notification as before
-- and, for order_created, a confirmation email to the customer.

CREATE OR REPLACE FUNCTION public.notify_order_email()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_hook_secret text;
  v_event text;
  v_old_status text;
  v_order public.orders%rowtype;
  v_items jsonb;
  v_payload jsonb;
  v_customer_email text;
begin
  if tg_op = 'INSERT' then
    v_event := 'order_created';
    v_old_status := null;
  elsif tg_op = 'UPDATE' and old.status is distinct from new.status then
    if new.status not in ('shipped', 'cancelled') then
      return new;
    end if;
    v_event := 'order_status_changed';
    v_old_status := old.status;
  else
    return new;
  end if;

  -- Read the committed transaction's current order state. The INSERT trigger
  -- is deferred, so order lines and shipping fields are present by this point.
  select o.* into v_order
  from public.orders o
  where o.id = new.id;

  if not found then
    raise warning 'ROVY email skipped: order % no longer exists.', new.id;
    return new;
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'product_name', p.name,
        'quantity', oi.quantity,
        'price', oi.price,
        'size', oi.size,
        'color', oi.color
      ) order by oi.id
    ),
    '[]'::jsonb
  )
  into v_items
  from public.order_items oi
  left join public.products p on p.id = oi.product_id
  where oi.order_id = v_order.id;

  -- Customer account email; orders are placed by signed-in customers only.
  select u.email into v_customer_email
  from auth.users u
  where u.id = v_order.customer_user_id;

  select ds.decrypted_secret
    into v_hook_secret
  from vault.decrypted_secrets ds
  where ds.name = 'ROVY_EMAIL_HOOK_SECRET'
  limit 1;

  if v_hook_secret is null or length(v_hook_secret) < 32 then
    raise warning 'ROVY email notification skipped: hook secret is not configured in Vault.';
    return new;
  end if;

  v_payload := jsonb_build_object(
    'event', v_event,
    'old_status', v_old_status,
    'order', jsonb_build_object(
      'id', v_order.id,
      'customer_name', v_order.customer_name,
      'customer_phone', v_order.customer_phone,
      'customer_address', v_order.customer_address,
      'customer_email', v_customer_email,
      'total_price', v_order.total_price,
      'status', v_order.status,
      'governorate_name', v_order.governorate_name,
      'shipping_fee', v_order.shipping_fee,
      'discount_amount', v_order.discount_amount,
      'shipping_tracking_number', v_order.shipping_tracking_number,
      'created_at', v_order.created_at,
      'items', v_items
    )
  );

  perform net.http_post(
    url := 'https://bkjwfmjxmxgxgaxwrnsh.supabase.co/functions/v1/order-email-notifications',
    body := v_payload,
    params := '{}'::jsonb,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-email-hook-secret', v_hook_secret
    ),
    timeout_milliseconds := 10000
  );

  return new;
exception when others then
  raise warning 'ROVY order email enqueue failed: %', sqlerrm;
  return new;
end;
$function$;
