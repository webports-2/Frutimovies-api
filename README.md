# movies (Cloudflare Pages)

## Deploy
1. Push this folder to a GitHub repository.
2. Cloudflare dashboard → Workers & Pages → Create → Pages → connect the repository.
3. Build command: `node scripts/fetch-players.mjs`. Output directory: `public`.
4. Settings → Variables and secrets: add `TMDB_API_KEY` and `PROXY_SECRET` (any long random string), then redeploy.

Use the Workers Paid plan if requests fail with "exceeded CPU" (the free limit is 10 ms per request).
Player code is downloaded at build time, so **retry the deployment** when Hexa, VidLink or VidZee stop working.
Check the build log for `[players] ...: bundled` or `stubbed`.

## Local
`bun install && bun run dev` with `TMDB_API_KEY=...` in `.dev.vars`. Offline test: `bun run test`.

## Provider status
None has been tested against the live sites.
- Ported as before: VidSpark, VixSrc, VidRock, 2Embed, VidNest, VidPrime, p-stream.
- Bundled at build time, experimental: Hexa, VidLink, VidZee's encrypted fallback.
- Partly working at best: VidSrc (can't compile its per-response wasm), XPass (set `XPASS_BUILD` if its key rotates).
- Not ported: CineSrc, VidFast, VidCore, VidUp. They load and run code continuously while scraping.

## Caution
Bundled player code comes from third-party sites and runs with the Worker's full privileges, including
access to your secrets and requests. Use values here that you use nowhere else.
To leave it out, set the build command to `node scripts/fetch-players.mjs --stub`.
