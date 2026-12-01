// Blocks public access to the Supabase source tree that lives in this repo.
// Cloudflare Pages serves every file in the repository as a static asset, so
// /supabase/functions/*, /supabase/migrations/* and /supabase/config.toml were
// downloadable by anyone. Pages Functions take precedence over static assets,
// so this route answers with 404 instead of serving those files.
export async function onRequest() {
  return new Response("Not found", {
    status: 404,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex, nofollow",
      "x-content-type-options": "nosniff",
    },
  });
}
