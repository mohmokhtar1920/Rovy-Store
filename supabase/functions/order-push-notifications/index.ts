// ROVY STORE — new-order web push notifications for staff devices.
//
// Two ways in:
//   1. Database trigger (pg_net): POST with header x-push-hook-secret.
//      Body: { "event": "order_created", "order": { ... } }
//      Sends to every registered device of owner / manager / customer_service.
//   2. Signed-in staff member (admin app, "send test" button): POST with
//      "Authorization: Bearer <supabase access token>". Body: { "event": "test" }
//      Sends only to that member's own devices.
//
// Deploy with verify_jwt = false (the secret or the staff token is checked here).

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import * as webpush from "jsr:@negrel/webpush@0.5.0";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const VAPID_PUBLIC_JWK = Deno.env.get("VAPID_PUBLIC_JWK") ?? "";
const VAPID_PRIVATE_JWK = Deno.env.get("VAPID_PRIVATE_JWK") ?? "";
const VAPID_SUBJECT = Deno.env.get("VAPID_SUBJECT") ?? "mailto:rovystore2@gmail.com";

const HOOK_SECRET = Deno.env.get("PUSH_HOOK_SECRET") ??
  Deno.env.get("EMAIL_HOOK_SECRET") ?? "";

const NOTIFY_ROLES = ["owner", "manager", "customer_service"];
/* Lock screen shows only the order number. Customer name, city and total are
   kept for the signed-in admin app. Flip to true to put them on the lock screen. */
const LOCK_SCREEN_DETAILS = false;
const ADMIN_URL = "https://rovy-store.pages.dev/admin/";
const ALLOWED_ORIGINS = new Set([
  "https://rovy-store.pages.dev",
  "https://mohmokhtar1920.github.io",
]);
const MAX_FAILURES = 8;
const SEND_CONCURRENCY = 20;

type Subscription = {
  id: number;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};

type PushPayload = {
  title: string;
  body: string;
  url: string;
  tag: string;
  order?: { id: string; customer: string; total: string; governorate: string; items: number };
};

function corsHeaders(origin: string | null): HeadersInit {
  const allow = origin && ALLOWED_ORIGINS.has(origin) ? origin : "https://rovy-store.pages.dev";
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Vary": "Origin",
  };
}

function jsonResponse(body: unknown, status = 200, origin: string | null = null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders(origin) },
  });
}

/** Length-safe comparison, so a wrong secret cannot be found byte by byte. */
function secretMatches(given: string | null, expected: string): boolean {
  if (!given || !expected) return false;
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

function money(value: unknown): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  return n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + " ج.م";
}

function clean(value: unknown, max = 80): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function orderPayload(order: Record<string, unknown>): PushPayload {
  const id = clean(order.id, 20);
  const name = clean(order.customer_name, 40) || "عميل";
  const total = money(order.total_price);
  const governorate = clean(order.governorate_name, 30);
  const items = Number(order.item_count);
  const itemCount = Number.isFinite(items) && items > 0 ? items : 0;

  const details = [name, total, governorate, itemCount ? itemCount + " قطعة" : ""]
    .filter(Boolean)
    .join(" · ");

  return {
    title: "طلب جديد #" + id,
    body: LOCK_SCREEN_DETAILS ? details : "افتح لوحة الإدارة لعرض تفاصيل الطلب",
    url: ADMIN_URL + "?page=orders&order=" + encodeURIComponent(id),
    tag: "rovy-order-" + id,
    order: { id, customer: name, total, governorate, items: itemCount },
  };
}

function testPayload(): PushPayload {
  return {
    title: "إشعار تجريبي — ROVY STORE",
    body: "الإشعارات شغالة على الجهاز ده. أي طلب جديد هيوصلك هنا.",
    url: ADMIN_URL + "?page=orders",
    tag: "rovy-push-test",
  };
}

async function rest(path: string, init: RequestInit = {}): Promise<Response> {
  return await fetch(SUPABASE_URL + "/rest/v1/" + path, {
    ...init,
    headers: {
      apikey: SERVICE_ROLE_KEY,
      Authorization: "Bearer " + SERVICE_ROLE_KEY,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

/** Staff who may receive order pushes right now.
 *  Role and active flag are read at send time, so a deactivated account or one
 *  moved to another role stops receiving on the next order without touching the
 *  devices table. `is_active` is compared as "not false" so a null never
 *  silently mutes a working account. */
async function loadStaffUserIds(): Promise<Set<string>> {
  const query = "staff_profiles?select=user_id,role,is_active&role=in.(" + NOTIFY_ROLES.join(",") + ")&limit=500";
  const res = await rest(query);
  if (!res.ok) throw new Error("staff lookup failed: " + res.status + " " + (await res.text()).slice(0, 200));
  const rows = await res.json() as Array<{ user_id: string; role: string; is_active?: boolean | null }>;
  return new Set(
    rows
      .filter((row) => row.is_active !== false)
      .map((row) => row.user_id),
  );
}

async function loadSubscriptions(userIds: Set<string> | null): Promise<Subscription[]> {
  const query = "push_subscriptions?select=id,user_id,endpoint,p256dh,auth&enabled=eq.true&limit=1000";
  const res = await rest(query);
  if (!res.ok) throw new Error("subscription lookup failed: " + res.status + " " + (await res.text()).slice(0, 200));
  const rows = await res.json() as Subscription[];
  if (!userIds) return rows;
  return rows.filter((row) => userIds.has(row.user_id));
}

async function dropSubscription(id: number): Promise<void> {
  await rest("push_subscriptions?id=eq." + id, { method: "DELETE", headers: { Prefer: "return=minimal" } });
}

async function markFailure(row: Subscription, message: string): Promise<void> {
  const current = await rest("push_subscriptions?select=failure_count&id=eq." + row.id);
  let failures = 1;
  if (current.ok) {
    const rows = await current.json() as Array<{ failure_count: number }>;
    failures = Number(rows[0]?.failure_count ?? 0) + 1;
  }
  await rest("push_subscriptions?id=eq." + row.id, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      failure_count: failures,
      enabled: failures < MAX_FAILURES,
      last_error: message.slice(0, 300),
    }),
  });
}

async function markSuccess(id: number): Promise<void> {
  await rest("push_subscriptions?id=eq." + id, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ last_success_at: new Date().toISOString(), failure_count: 0, last_error: null }),
  });
}

type SendResult = { sent: number; failed: number; removed: number };

async function sendTo(
  appServer: webpush.ApplicationServer,
  rows: Subscription[],
  payload: PushPayload,
): Promise<SendResult> {
  const result: SendResult = { sent: 0, failed: 0, removed: 0 };
  const message = JSON.stringify(payload);

  for (let i = 0; i < rows.length; i += SEND_CONCURRENCY) {
    const chunk = rows.slice(i, i + SEND_CONCURRENCY);
    await Promise.all(chunk.map(async (row) => {
      try {
        const subscriber = appServer.subscribe({
          endpoint: row.endpoint,
          keys: { p256dh: row.p256dh, auth: row.auth },
        });
        await subscriber.pushTextMessage(message, { ttl: 3600, urgency: webpush.Urgency.High });
        result.sent++;
        await markSuccess(row.id);
      } catch (error) {
        if (error instanceof webpush.PushMessageError && error.isGone()) {
          result.removed++;
          await dropSubscription(row.id);
          return;
        }
        result.failed++;
        await markFailure(row, error instanceof Error ? error.message : String(error));
      }
    }));
  }

  return result;
}

async function staffUserFromToken(token: string): Promise<{ id: string; email: string } | null> {
  const res = await fetch(SUPABASE_URL + "/auth/v1/user", {
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: "Bearer " + token },
  });
  if (!res.ok) return null;
  const user = await res.json() as { id?: string; email?: string };
  if (!user?.id) return null;
  return { id: user.id, email: user.email ?? "" };
}

async function appServer(): Promise<webpush.ApplicationServer> {
  const vapidKeys = await webpush.importVapidKeys(
    { publicKey: JSON.parse(VAPID_PUBLIC_JWK), privateKey: JSON.parse(VAPID_PRIVATE_JWK) },
    { extractable: false },
  );
  return await webpush.ApplicationServer.new({ contactInformation: VAPID_SUBJECT, vapidKeys });
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }

  if (req.method === "GET") {
    return jsonResponse({
      ok: true,
      configured: Boolean(VAPID_PUBLIC_JWK && VAPID_PRIVATE_JWK && SUPABASE_URL && SERVICE_ROLE_KEY),
    }, 200, origin);
  }

  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: "method_not_allowed" }, 405, origin);
  }

  let body: { event?: string; order?: Record<string, unknown> } = {};
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ ok: false, error: "invalid_json" }, 400, origin);
  }

  const hookSecret = req.headers.get("x-push-hook-secret");
  const authHeader = req.headers.get("authorization") ?? "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";

  if (!VAPID_PUBLIC_JWK || !VAPID_PRIVATE_JWK) {
    return jsonResponse({ ok: false, error: "vapid_keys_missing" }, 500, origin);
  }

  try {
    const server = await appServer();

    // 1) Database trigger: a new order.
    if (secretMatches(hookSecret, HOOK_SECRET)) {
      if (body.event !== "order_created" || !body.order) {
        return jsonResponse({ ok: false, error: "unsupported_event" }, 400, origin);
      }
      const staffIds = await loadStaffUserIds();
      const rows = await loadSubscriptions(staffIds);
      const result = await sendTo(server, rows, orderPayload(body.order));
      return jsonResponse({ ok: true, target: "staff", candidates: rows.length, ...result }, 200, origin);
    }

    // 2) Signed-in staff member sending themselves a test notification.
    if (bearer) {
      const user = await staffUserFromToken(bearer);
      if (!user) return jsonResponse({ ok: false, error: "invalid_token" }, 401, origin);

      const staffIds = await loadStaffUserIds();
      if (!staffIds.has(user.id)) return jsonResponse({ ok: false, error: "not_staff" }, 403, origin);

      if (body.event !== "test") return jsonResponse({ ok: false, error: "unsupported_event" }, 400, origin);

      const rows = await loadSubscriptions(new Set([user.id]));
      const result = await sendTo(server, rows, testPayload());
      return jsonResponse({ ok: true, target: "self", candidates: rows.length, ...result }, 200, origin);
    }

    return jsonResponse({ ok: false, error: "unauthorized" }, 401, origin);
  } catch (error) {
    console.error("order-push-notifications failed", error);
    return jsonResponse({
      ok: false,
      error: "push_failed",
      message: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300),
    }, 500, origin);
  }
});
