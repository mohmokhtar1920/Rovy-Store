import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import nodemailer from "npm:nodemailer@^9";

const smtpUser = Deno.env.get("GMAIL_USER") ?? "";
const smtpPass = Deno.env.get("GMAIL_APP_PASSWORD") ?? "";
const smtpHost = Deno.env.get("SMTP_HOST") ?? "smtp.gmail.com";
const smtpPort = Number(Deno.env.get("SMTP_PORT") ?? "465");
const smtpSecure = (Deno.env.get("SMTP_SECURE") ?? "true").toLowerCase() === "true";
const mailFrom = Deno.env.get("MAIL_FROM") ?? smtpUser;
const hookSecret = Deno.env.get("EMAIL_HOOK_SECRET") ?? "";

const STORE_EMAIL = "rovystore2@gmail.com";
const STORE_WHATSAPP = "01012853009";
const STORE_WHATSAPP_LINK = "https://wa.me/201012853009";
const STORE_TRACK_URL = "https://rovy-store.pages.dev/track.html";

const transporter = nodemailer.createTransport({
  host: smtpHost,
  port: smtpPort,
  secure: smtpSecure,
  auth: { user: smtpUser, pass: smtpPass },
  connectionTimeout: 12000,
  greetingTimeout: 12000,
  socketTimeout: 20000,
});

function esc(value: unknown): string {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" } as Record<string, string>
  )[ch]);
}

function money(value: unknown): string {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2) + " EGP" : "—";
}

function moneyAr(value: unknown): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  const formatted = n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return formatted + " ج.م";
}

function isEmail(value: unknown): boolean {
  const v = String(value ?? "").trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
}

type Item = { product_name?: string; quantity?: number; price?: number; size?: string | null; color?: string | null };
type Order = Record<string, any>;

function lineTotal(item: Item): number | null {
  const unit = Number(item.price);
  const qty = Number(item.quantity);
  if (!Number.isFinite(unit) || !Number.isFinite(qty)) return null;
  return unit * qty;
}

function subtotalOf(items: Item[]): number {
  return items.reduce((sum, item) => sum + (lineTotal(item) ?? 0), 0);
}

/* ---------- store notification (internal) ---------- */

function storeEmail(order: Order, items: Item[], event: string, oldStatus: string) {
  const orderId = esc(order.id);
  const customerName = esc(order.customer_name);
  const customerPhone = esc(order.customer_phone);
  const customerEmail = esc(order.customer_email);
  const address = esc(order.customer_address);
  const total = money(order.total_price);
  const governorate = esc(order.governorate_name);
  const shipping = money(order.shipping_fee);
  const newStatus = esc(order.status);
  const isNew = event === "order_created";
  const subject = isNew ? `ROVY STORE | New order #${orderId}` : `ROVY STORE | Order #${orderId} status: ${newStatus}`;

  const itemRows = items.map((item) => {
    const name = esc(item.product_name || "Product");
    const qty = Math.max(0, Number(item.quantity) || 0);
    const size = esc(item.size);
    const color = esc(item.color);
    const line = lineTotal(item);
    return `<tr><td style="padding:9px;border:1px solid #ddd">${name}<br><small>${[size && "Size: " + size, color && "Color: " + color].filter(Boolean).join(" · ")}</small></td><td style="padding:9px;border:1px solid #ddd;text-align:center">${qty}</td><td style="padding:9px;border:1px solid #ddd;text-align:right">${line === null ? "—" : money(line)}</td></tr>`;
  }).join("");

  const rows = [
    ["Order number", orderId],
    ["Customer", customerName],
    ["Phone", customerPhone],
    ["Email", customerEmail],
    ["Address", address],
    ["Governorate", governorate],
    ["Shipping fee", shipping],
    ["Total", total],
    ["Status", newStatus],
  ].map(([label, value]) => `<tr><td style="padding:8px;border:1px solid #ddd"><b>${label}</b></td><td style="padding:8px;border:1px solid #ddd">${value || "—"}</td></tr>`).join("");

  const statusLine = isNew
    ? "<p>A new order has been placed on the store.</p>"
    : `<p>Order status changed from <b>${esc(oldStatus)}</b> to <b>${newStatus}</b>.</p>`;

  const textItems = items.map((item) => `- ${String(item.product_name ?? "Product")} × ${Number(item.quantity) || 0} | ${String(item.size ?? "")} | ${String(item.color ?? "")} | ${money(lineTotal(item) ?? 0)}`).join("\n");

  const text = `${isNew ? "New order" : "Order status changed"} #${orderId}
Customer: ${customerName}
Phone: ${customerPhone}
Email: ${customerEmail}
Address: ${address}
Governorate: ${governorate}
Shipping: ${shipping}
Total: ${total}
Status: ${newStatus}
Items:
${textItems || "No item details supplied"}`;

  const html = `<div style="font-family:Arial,sans-serif;direction:ltr;color:#172033;max-width:760px;margin:auto"><div style="background:#171717;color:#d7b36a;padding:20px"><h2 style="margin:0">ROVY STORE</h2></div><div style="padding:20px">${statusLine}<h3>Order details</h3><table style="border-collapse:collapse;width:100%">${rows}</table><h3>Products</h3><table style="border-collapse:collapse;width:100%"><thead><tr><th style="padding:9px;border:1px solid #ddd;text-align:left">Product</th><th style="padding:9px;border:1px solid #ddd">Qty</th><th style="padding:9px;border:1px solid #ddd;text-align:right">Line total</th></tr></thead><tbody>${itemRows || '<tr><td colspan="3" style="padding:10px;border:1px solid #ddd">No item details supplied</td></tr>'}</tbody></table><p style="color:#777;font-size:12px;margin-top:22px">Store notification — do not reply to this automated email.</p></div></div>`;

  return { subject, text, html };
}

/* ---------- customer confirmation (Arabic) ---------- */

function customerEmail(order: Order, items: Item[]) {
  const orderId = String(order.id ?? "");
  const customerName = String(order.customer_name ?? "").trim();
  const governorate = String(order.governorate_name ?? "").trim();
  const shipping = Number(order.shipping_fee) || 0;
  const discount = Number(order.discount_amount) || 0;
  const total = Number(order.total_price) || 0;
  const subtotal = subtotalOf(items);
  const greetingName = customerName ? esc(customerName.split(/\s+/)[0]) : "عميلنا العزيز";

  const subject = `ROVY STORE | تأكيد طلبك رقم #${orderId}`;

  const itemRows = items.map((item) => {
    const name = esc(item.product_name || "منتج");
    const qty = Math.max(0, Number(item.quantity) || 0);
    const variant = [item.size && "مقاس " + esc(item.size), item.color && esc(item.color)].filter(Boolean).join(" · ");
    const line = lineTotal(item);
    const unit = Number(item.price);
    return `<tr>
      <td style="padding:10px 8px;border-bottom:1px solid #eee">${name}${variant ? `<br><span style="color:#8a8a8a;font-size:12px">${variant}</span>` : ""}</td>
      <td style="padding:10px 8px;border-bottom:1px solid #eee;text-align:center;white-space:nowrap">${qty}</td>
      <td style="padding:10px 8px;border-bottom:1px solid #eee;text-align:center;white-space:nowrap">${Number.isFinite(unit) ? moneyAr(unit) : "—"}</td>
      <td style="padding:10px 8px;border-bottom:1px solid #eee;text-align:left;white-space:nowrap">${line === null ? "—" : moneyAr(line)}</td>
    </tr>`;
  }).join("");

  const totalRows = [
    ["المجموع الفرعي", moneyAr(subtotal)],
    ...(discount > 0 ? [["الخصم", "- " + moneyAr(discount)]] : []),
    ["مصاريف الشحن" + (governorate ? ` (${esc(governorate)})` : ""), shipping > 0 ? moneyAr(shipping) : "مجاناً"],
    ["الإجمالي", moneyAr(total)],
  ].map(([label, value], index, arr) => {
    const isTotal = index === arr.length - 1;
    return `<tr><td style="padding:7px 0;color:${isTotal ? "#171717" : "#5b5b5b"};${isTotal ? "font-weight:bold;font-size:16px" : ""}">${label}</td><td style="padding:7px 0;text-align:left;white-space:nowrap;color:${isTotal ? "#171717" : "#5b5b5b"};${isTotal ? "font-weight:bold;font-size:16px" : ""}">${value}</td></tr>`;
  }).join("");

  const textItems = items.map((item) => {
    const variant = [item.size && "مقاس " + item.size, item.color].filter(Boolean).join(" · ");
    const line = lineTotal(item);
    return `- ${item.product_name ?? "منتج"}${variant ? " (" + variant + ")" : ""} × ${Number(item.quantity) || 0} = ${line === null ? "—" : moneyAr(line)}`;
  }).join("\n");

  const text = `ROVY STORE
أهلاً ${customerName || "عميلنا العزيز"}،
تم استلام طلبك بنجاح. رقم الطلب: #${orderId}

المنتجات:
${textItems || "لا توجد تفاصيل للمنتجات"}

المجموع الفرعي: ${moneyAr(subtotal)}
${discount > 0 ? "الخصم: - " + moneyAr(discount) + "\n" : ""}مصاريف الشحن${governorate ? " (" + governorate + ")" : ""}: ${shipping > 0 ? moneyAr(shipping) : "مجاناً"}
الإجمالي: ${moneyAr(total)}

هنكلمك على واتساب أو بالتليفون لتأكيد الطلب قبل الشحن.
متابعة الطلب: ${STORE_TRACK_URL} (برقم الطلب ورقم الموبايل)

للتواصل: واتساب ${STORE_WHATSAPP} | ${STORE_EMAIL}
يومياً من 10 صباحاً حتى 10 مساءً.

لو مش أنت اللي عملت الطلب، كلمنا على واتساب على طول.`;

  const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f5f1ea;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">تم استلام طلبك رقم #${esc(orderId)} في ROVY STORE</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f1ea;padding:22px 12px;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:14px;overflow:hidden;font-family:'Cairo','Segoe UI',Tahoma,Arial,sans-serif;direction:rtl;color:#171717;">
  <tr><td style="background:#171717;padding:22px 24px;text-align:center;">
    <div style="color:#d7b36a;font-size:22px;font-weight:bold;letter-spacing:2px;">ROVY STORE</div>
  </td></tr>
  <tr><td style="padding:26px 24px 8px;">
    <h1 style="margin:0 0 10px;font-size:20px;">أهلاً ${greetingName}،</h1>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.8;color:#333;">تم استلام طلبك بنجاح ✅</p>
    <div style="background:#faf7f1;border:1px solid #eee3d2;border-radius:10px;padding:14px 16px;text-align:center;margin:0 0 20px;">
      <div style="font-size:12px;color:#8a8a8a;margin-bottom:4px;">رقم الطلب</div>
      <div style="font-size:24px;font-weight:bold;color:#171717;letter-spacing:1px;">#${esc(orderId)}</div>
    </div>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.8;color:#333;">هنكلمك على واتساب أو بالتليفون في أقرب وقت لتأكيد الطلب قبل الشحن. راجع تفاصيل الطلب تحت.</p>
  </td></tr>
  <tr><td style="padding:0 24px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;">
      <thead><tr style="background:#faf7f1;color:#5b5b5b;font-size:12px;">
        <th align="right" style="padding:9px 8px;border-bottom:1px solid #eee3d2;">المنتج</th>
        <th align="center" style="padding:9px 8px;border-bottom:1px solid #eee3d2;">الكمية</th>
        <th align="center" style="padding:9px 8px;border-bottom:1px solid #eee3d2;">السعر</th>
        <th align="left" style="padding:9px 8px;border-bottom:1px solid #eee3d2;">الإجمالي</th>
      </tr></thead>
      <tbody>${itemRows || '<tr><td colspan="4" style="padding:12px;text-align:center;color:#8a8a8a">لا توجد تفاصيل للمنتجات</td></tr>'}</tbody>
    </table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;margin-top:14px;">
      ${totalRows}
    </table>
    <p style="margin:10px 0 22px;font-size:12px;color:#8a8a8a;line-height:1.7;">طريقة الدفع وموعد التوصيل هيتم تأكيدهم معاك على واتساب.</p>
  </td></tr>
  <tr><td style="padding:0 24px 24px;text-align:center;">
    <a href="${STORE_TRACK_URL}" style="display:inline-block;background:#b58a61;color:#ffffff;text-decoration:none;font-size:15px;font-weight:bold;padding:13px 26px;border-radius:9px;">تتبع طلبك</a>
    <p style="margin:10px 0 0;font-size:12px;color:#8a8a8a;">افتح صفحة التتبع وأدخل رقم الطلب ورقم الموبايل.</p>
  </td></tr>
  <tr><td style="background:#faf7f1;padding:20px 24px;border-top:1px solid #eee3d2;">
    <p style="margin:0 0 8px;font-size:13px;color:#333;font-weight:bold;">محتاج مساعدة؟</p>
    <p style="margin:0;font-size:13px;color:#5b5b5b;line-height:2;">
      واتساب: <a href="${STORE_WHATSAPP_LINK}" style="color:#b58a61;text-decoration:none;direction:ltr;display:inline-block;">${STORE_WHATSAPP}</a><br>
      البريد الإلكتروني: <a href="mailto:${STORE_EMAIL}" style="color:#b58a61;text-decoration:none;">${STORE_EMAIL}</a><br>
      يومياً من 10 صباحاً حتى 10 مساءً (كل أيام الأسبوع)
    </p>
  </td></tr>
  <tr><td style="padding:16px 24px;text-align:center;font-size:11px;color:#9b9b9b;line-height:1.8;">
    لو مش أنت اللي عملت الطلب، كلمنا على واتساب على طول.<br>
    ROVY STORE — رسالة تلقائية، مفيش داعي للرد عليها.
  </td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;

  return { subject, text, html };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  if (!hookSecret || req.headers.get("x-email-hook-secret") !== hookSecret) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const missing: string[] = [];
  if (!smtpUser.trim()) missing.push("GMAIL_USER");
  if (!smtpPass.trim()) missing.push("GMAIL_APP_PASSWORD");
  if (!mailFrom.trim()) missing.push("MAIL_FROM");
  if (smtpPort !== 465) missing.push("SMTP_PORT (must be 465)");
  if (!smtpSecure) missing.push("SMTP_SECURE (must be true)");
  if (smtpHost !== "smtp.gmail.com") missing.push("SMTP_HOST (expected smtp.gmail.com)");
  if (missing.length) {
    console.error("Email configuration check failed:", missing.join(", "));
    return Response.json({ error: "EMAIL_NOT_CONFIGURED", missing }, { status: 503 });
  }

  let payload: any;
  try {
    payload = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const event = String(payload?.event ?? "");
  const order: Order = payload?.order ?? {};
  if (!order || !["order_created", "order_status_changed"].includes(event)) {
    return Response.json({ error: "Invalid event payload" }, { status: 400 });
  }

  const items: Item[] = Array.isArray(order.items) ? order.items : [];
  const isNew = event === "order_created";
  const result: Record<string, unknown> = { item_count: items.length };

  // 1) Internal store notification (unchanged behaviour).
  try {
    const store = storeEmail(order, items, event, String(payload?.old_status ?? ""));
    await transporter.sendMail({
      from: { name: "ROVY STORE", address: mailFrom },
      to: STORE_EMAIL,
      subject: store.subject,
      text: store.text,
      html: store.html,
    });
    result.store_email = "sent";
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Store order email delivery failed:", message);
    const authFailure = /535|BadCredentials|Invalid login|Username and Password not accepted/i.test(message);
    result.store_email = authFailure ? "GMAIL_AUTHENTICATION_FAILED" : "EMAIL_DELIVERY_FAILED";
    return Response.json({ ...result, error: result.store_email }, { status: 502 });
  }

  // 2) Customer order confirmation (new).
  if (!isNew) {
    result.customer_email = "skipped_not_new_order";
    return Response.json({ success: true, ...result });
  }

  const customerAddress = String(order.customer_email ?? "").trim();
  if (!isEmail(customerAddress)) {
    result.customer_email = "skipped_no_customer_email";
    return Response.json({ success: true, ...result });
  }

  try {
    const customer = customerEmail(order, items);
    await transporter.sendMail({
      from: { name: "ROVY STORE", address: mailFrom },
      to: customerAddress,
      replyTo: { name: "ROVY STORE", address: STORE_EMAIL },
      subject: customer.subject,
      text: customer.text,
      html: customer.html,
    });
    result.customer_email = "sent";
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Customer confirmation email failed:", message);
    result.customer_email = /535|BadCredentials|Invalid login|Username and Password not accepted/i.test(message)
      ? "GMAIL_AUTHENTICATION_FAILED"
      : "EMAIL_DELIVERY_FAILED";
  }

  return Response.json({ success: true, ...result });
});
