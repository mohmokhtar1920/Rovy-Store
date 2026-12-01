#!/usr/bin/env node
/*
 * ROVY STORE — push notification setup.
 *
 * Creates the VAPID key pair used to sign web push messages, writes it to
 * .env.push (gitignored), and puts the public half into admin/admin-push.js.
 *
 * Run once from the repo root, on the machine that will deploy:
 *
 *   node scripts/push-setup.mjs
 *   supabase secrets set --env-file .env.push
 *   supabase functions deploy order-push-notifications --no-verify-jwt
 *
 * Running it again keeps the existing keys (so devices that already
 * subscribed keep working) and only re-applies the public key.
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { webcrypto } from "node:crypto";

const ENV_FILE = ".env.push";
const ADMIN_SCRIPT = "admin/admin-push.js";
const PLACEHOLDER = "REPLACE_WITH_VAPID_PUBLIC_KEY";
const SUBJECT = "mailto:rovystore2@gmail.com";

const subtle = webcrypto.subtle;

function base64url(bytes) {
  return Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64url(value) {
  return Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

async function generate() {
  const pair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicKey = await subtle.exportKey("jwk", pair.publicKey);
  const privateKey = await subtle.exportKey("jwk", pair.privateKey);
  return { publicKey, privateKey };
}

/** Raw uncompressed P-256 point (0x04 || x || y), the form browsers accept. */
function applicationServerKey(jwk) {
  return base64url(Buffer.concat([Buffer.from([4]), fromBase64url(jwk.x), fromBase64url(jwk.y)]));
}

function readExisting() {
  if (!existsSync(ENV_FILE)) return null;
  const text = readFileSync(ENV_FILE, "utf8");
  const read = (name) => {
    const match = text.match(new RegExp("^" + name + "=(.*)$", "m"));
    if (!match) return null;
    return match[1].trim().replace(/^'(.*)'$/, "$1").replace(/^"(.*)"$/, "$1");
  };
  const pub = read("VAPID_PUBLIC_JWK");
  const priv = read("VAPID_PRIVATE_JWK");
  if (!pub || !priv) return null;
  return { publicKey: JSON.parse(pub), privateKey: JSON.parse(priv) };
}

function writeEnv(keys) {
  const lines = [
    "# ROVY push notification secrets. Never commit this file.",
    "VAPID_PUBLIC_JWK='" + JSON.stringify(keys.publicKey) + "'",
    "VAPID_PRIVATE_JWK='" + JSON.stringify(keys.privateKey) + "'",
    "VAPID_SUBJECT='" + SUBJECT + "'",
    "",
  ];
  writeFileSync(ENV_FILE, lines.join("\n"), { mode: 0o600 });
}

function patchAdminScript(publicKey) {
  const source = readFileSync(ADMIN_SCRIPT, "utf8");
  const pattern = /var VAPID_PUBLIC_KEY = '[^']*';/;
  if (!pattern.test(source)) {
    throw new Error("Could not find the VAPID_PUBLIC_KEY line in " + ADMIN_SCRIPT);
  }
  const updated = source.replace(pattern, "var VAPID_PUBLIC_KEY = '" + publicKey + "';");
  writeFileSync(ADMIN_SCRIPT, updated);
}

const existing = readExisting();
const keys = existing || await generate();
if (!existing) writeEnv(keys);

const publicKey = applicationServerKey(keys.publicKey);
patchAdminScript(publicKey);

console.log(existing ? "Reused the existing VAPID keys in " + ENV_FILE : "Created new VAPID keys in " + ENV_FILE);
console.log("Public key written to " + ADMIN_SCRIPT + ":");
console.log("  " + publicKey);
console.log("");
console.log("Next steps (from the repo root):");
console.log("  supabase secrets set --env-file .env.push");
console.log("  supabase functions deploy order-push-notifications --no-verify-jwt");
console.log("  supabase db push   # or apply supabase/migrations/20261201090000_order_push_notifications.sql");
