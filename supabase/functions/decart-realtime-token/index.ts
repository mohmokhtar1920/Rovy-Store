import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const ALLOWED_ORIGINS = [
  "https://rovy-store.pages.dev",
  "https://mohmokhtar1920.github.io",
];
const MODEL = "lucy-vton-3.6";
const RATE_LIMIT = 8;

function jsonResponse(body: Record<string, unknown>, status: number, cors: Record<string,string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}

function getSupabaseSecretKey(): string | null {
  try {
    const raw = Deno.env.get("SUPABASE_SECRET_KEYS");
    if (raw) {
      const keys = JSON.parse(raw);
      if (typeof keys?.default === "string" && keys.default) return keys.default;
    }
  } catch (_error) {
    console.error("Could not parse Supabase secret-key configuration");
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? null;
}

async function hashClientIp(ip: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(ip));
  return Array.from(new Uint8Array(signature)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") ?? "";
  const requestOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : null;
  const cors = {
    "Access-Control-Allow-Origin": requestOrigin ?? ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };

  if (req.method === "OPTIONS") {
    return new Response("ok", {
      status: 200,
      headers: { ...cors, "Access-Control-Allow-Origin": requestOrigin ?? "null" },
    });
  }
  if (!requestOrigin) return jsonResponse({ error: "Origin not allowed" }, 403, cors);
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405, cors);

  const decartApiKey = Deno.env.get("DECART_API_KEY");
  if (!decartApiKey) return jsonResponse({ error: "TRYON_NOT_CONFIGURED" }, 503, cors);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseSecretKey = getSupabaseSecretKey();
  if (!supabaseUrl || !supabaseSecretKey) {
    console.error("Supabase server-side secret key is unavailable for try-on rate limiting");
    return jsonResponse({ error: "RATE_LIMIT_NOT_CONFIGURED" }, 503, cors);
  }

  try {
    const forwarded = req.headers.get("cf-connecting-ip") ??
      req.headers.get("x-real-ip") ??
      req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ??
      "";
    if (!forwarded) return jsonResponse({ error: "RATE_LIMIT_UNAVAILABLE" }, 503, cors);

    const ipHash = await hashClientIp(forwarded, decartApiKey);
    const rateHeaders: Record<string,string> = {
      "apikey": supabaseSecretKey,
      "Content-Type": "application/json",
    };
    if (!supabaseSecretKey.startsWith("sb_secret_")) {
      rateHeaders["Authorization"] = `Bearer ${supabaseSecretKey}`;
    }

    const quotaResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/consume_tryon_token_quota`, {
      method: "POST",
      headers: rateHeaders,
      body: JSON.stringify({ p_ip_hash: ipHash }),
    });
    if (!quotaResponse.ok) {
      console.error("Try-on rate-limit check failed:", quotaResponse.status);
      return jsonResponse({ error: "RATE_LIMIT_UNAVAILABLE" }, 503, cors);
    }
    const quotaResult = await quotaResponse.json().catch(() => false);
    const allowed = quotaResult === true || (Array.isArray(quotaResult) && quotaResult[0] === true);
    if (!allowed) return jsonResponse({ error: "TRYON_RATE_LIMITED", retryAfterSeconds: 600 }, 429, cors);

    const response = await fetch("https://api.decart.ai/v1/client/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-api-key": decartApiKey },
      body: JSON.stringify({
        expiresIn: 300,
        allowedModels: [MODEL],
        allowedOrigins: [requestOrigin],
      }),
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.apiKey) {
      console.error("Decart client-token creation failed:", response.status);
      return jsonResponse({ error: "TOKEN_CREATION_FAILED" }, 502, cors);
    }

    return jsonResponse({ apiKey: result.apiKey, expiresAt: result.expiresAt }, 200, cors);
  } catch (error) {
    console.error("Try-on token endpoint failed:", error);
    return jsonResponse({ error: "TOKEN_SERVICE_UNAVAILABLE" }, 502, cors);
  }
});
