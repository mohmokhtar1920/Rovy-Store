# Order push notifications (admin app)

A staff member with the owner, manager or customer service role gets a phone or
laptop notification the moment a new order is placed, even when the admin app
is closed. Shipping staff are not notified.

Who receives is decided at send time, from `staff_profiles`, not from the
device table. A staff account that is deactivated, or moved to another role
(shipping, or removed from the staff list), stops receiving on the very next
order even though its old device row still exists. Its rows are simply never
selected again; they can be deleted with `staff_remove_push_subscription`.

The lock-screen notification is deliberately generic:

- Title: `طلب جديد #1042`
- Body: `افتح لوحة الإدارة لعرض تفاصيل الطلب`

The customer name, city and total are shown only inside the signed-in admin
app: in the orders page, and in a small banner at the top of the dashboard when
the app is already open. Tapping the notification opens
`/admin/?page=orders&order=1042`, which lands on the orders page after sign-in.

To put the details back on the lock screen, set `LOCK_SCREEN_DETAILS = true` at
the top of the edge function.

Nothing about the existing order email changes: emails keep going to the store
address, push runs alongside them.

## How it works

1. **Admin app** (`admin/admin-push.js` + `admin/admin-sw.js`): a bell in the
   top bar. Tapping it asks for notification permission and creates a browser
   push subscription, then saves it through the
   `staff_register_push_subscription` RPC.
2. **Database** (`supabase/migrations/20261201090000_order_push_notifications.sql`):
   `push_subscriptions` holds one row per staff device. A deferred trigger on
   `orders` insert posts the new order to the edge function through `pg_net`,
   using the existing Vault secret `ROVY_EMAIL_HOOK_SECRET`.
3. **Edge function** (`supabase/functions/order-push-notifications`): loads the
   devices of owner/manager/customer service staff and sends an encrypted
   Web Push message signed with VAPID. Devices the push service reports as
   gone are deleted; repeated failures disable a row after 8 attempts.

## Files

Added:

- `supabase/migrations/20261201090000_order_push_notifications.sql`
- `supabase/functions/order-push-notifications/index.ts`
- `admin/admin-push.js`
- `scripts/push-setup.mjs`
- `docs/push-notifications.md`

Changed:

- `admin/admin-sw.js` — handles `push`, `notificationclick`,
  `pushsubscriptionchange` (cache version bumped to `rovy-admin-v2`).
- `admin/index.html` — one script tag plus a read-only bridge
  (`window.rovyAdmin`) so `admin-push.js` reuses the existing Supabase client.
  The service worker registration now also covers preview deployments
  (`*.rovy-store.pages.dev`).
- `supabase/config.toml` — `order-push-notifications` with `verify_jwt = false`
  (the function checks the hook secret or the staff token itself).
- `.gitignore` — `.env.push`.

## Deploying

Run from the repo root, once:

```bash
node scripts/push-setup.mjs                                   # creates VAPID keys in .env.push, writes the public key into admin/admin-push.js
supabase secrets set --env-file .env.push                     # VAPID keys for the function
supabase functions deploy order-push-notifications --no-verify-jwt
supabase db push                                              # applies the migration
```

Then deploy the site (Cloudflare Pages) with the new `admin/` files.

What changes in production:

- one new table (`push_subscriptions`) with RLS: staff read their own rows,
  owners and managers can list all; writes only through the RPCs;
- four new functions (`staff_register_push_subscription`,
  `staff_remove_push_subscription`, `admin_list_push_subscriptions`,
  `notify_order_push`);
- one new deferred trigger on `orders` insert;
- one new edge function;
- three new function secrets (`VAPID_PUBLIC_JWK`, `VAPID_PRIVATE_JWK`,
  `VAPID_SUBJECT`). No new hook secret: the function reuses
  `ROVY_EMAIL_HOOK_SECRET` from Vault.

No existing table, policy or trigger is altered. If the function is down, the
trigger only raises a warning and the order still goes through.

## Testing after deploy

1. Open `https://rovy-store.pages.dev/admin/` on the device, sign in with a
   staff account, tap the bell, allow notifications.
2. Tap **إرسال إشعار تجريبي**. The notification should arrive within a few
   seconds. The response of the function reports `sent`.
3. Place a real test order (or insert one into `orders`), confirm the push
   arrives on every registered device, then delete the test order.
4. `select * from public.admin_list_push_subscriptions();` as the owner shows
   the registered devices, their last success and failure count.

## Platform support

| Device | Works | Notes |
| --- | --- | --- |
| iPhone / iPad, iOS 16.4+ | yes | only from the app added to the Home Screen (not a Safari tab, not Private mode) |
| Android, Chrome | yes | install not required, but the installed app is more reliable |
| Windows / macOS, Chrome, Edge, Firefox | yes | plain browser tab is enough |
| macOS Safari 16.4+ | yes | if the prompt does not appear, add the site to the Dock (File → Add to Dock) |
| iOS below 16.4 | no | Web Push is not available |

iOS never shows an automatic install or notification prompt; the staff member
has to add the admin page to the Home Screen first, then tap the bell.

## Limits and cost

- Free tier: the push service (FCM/APNs/Mozilla) is free, the edge function
  stays well inside the Supabase free invocation allowance at store volume,
  and the table is a few kilobytes per device.
- One account can register up to 8 devices.
- A device that switches staff accounts moves to the new account instead of
  receiving two copies.
- A deactivated or reassigned staff account stops receiving immediately (checked
  at send time). Its device rows stay until someone removes them; there is no
  management screen yet, only `admin_list_push_subscriptions` to list them and
  `staff_remove_push_subscription` to remove one.

## Security and privacy

- The push payload is encrypted end to end between the function and the
  device; the push service only sees ciphertext.
- The lock screen shows only the order number. Customer name, city, total and
  item count stay inside the app: the service worker passes them to an open
  admin tab, and the orders page shows them after sign-in. No phone number,
  address or email is ever sent in the payload.
- The hook secret is compared in constant time; the function accepts either
  that secret (new order) or a signed-in staff token (test only). A staff token
  cannot fake an order notification, and a hook secret cannot send test
  notifications.
- CORS is limited to the store's two origins.

## Rollback

```bash
supabase functions delete order-push-notifications
```

and drop the trigger, or apply:

```sql
drop trigger if exists trg_notify_order_push on public.orders;
```

The table and RPCs can stay; without the trigger nothing is sent. Reverting the
`admin/` files removes the bell.
