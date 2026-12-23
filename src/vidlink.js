import player from "./generated/vidlink.js";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BASE = "https://vidlink.pro";
// webpack module id of libsodium-wrappers inside vidlink's Next.js bundle
const SODIUM_MODULE = "73551";

async function getEncoder() {
  if (!player) throw new Error("player not bundled at build time");
  const modules = {};
  const ctx = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    TextEncoder, TextDecoder, crypto, performance, WebAssembly, atob, btoa, Date, Uint8Array, Array,
    Object, JSON, Math, String, Number, Error, Promise, Reflect,
    setTimeout: (...a) => setTimeout(...a), clearTimeout: (t) => clearTimeout(t),
    setInterval: (...a) => setInterval(...a), clearInterval: (t) => clearInterval(t),
  };
  ctx.self = ctx.window = ctx.globalThis = ctx;
  ctx.webpackChunk_N_E = { push: ([, mods]) => Object.assign(modules, mods) };
  for (const chunk of player.chunks) {
    try { chunk(ctx); } catch {}
  }
  if (!modules[SODIUM_MODULE]) throw new Error("sodium module not found in bundle");

  const cache = {};
  const req = (id) => {
    if (cache[id]) return cache[id].exports;
    if (!modules[id]) throw new Error("missing webpack module " + id);
    const m = (cache[id] = { exports: {} });
    modules[id].call(m.exports, m, m.exports, req);
    return m.exports;
  };
  req.d = (e, d) => {
    for (const k in d) Object.defineProperty(e, k, { enumerable: true, get: d[k] });
  };
  req.n = (m) => (m && m.__esModule ? () => m.default : () => m);
  req.g = ctx;
  req.o = (o, p) => Object.prototype.hasOwnProperty.call(o, p);
  req.r = (e) => Object.defineProperty(e, "__esModule", { value: true });

  const sodium = req.n(req(SODIUM_MODULE))();
  await sodium.ready;
  ctx.sodium = sodium;

  player.wasmExec(ctx);
  const go = new ctx.Go();
  const instance = await WebAssembly.instantiate(player.wasm, go.importObject);
  go.run(instance);
  for (let i = 0; i < 50 && typeof ctx.getAdv !== "function"; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
  if (typeof ctx.getAdv !== "function") throw new Error("getAdv not exposed by fu.wasm");
  return ctx.getAdv;
}

export async function vidlinkExtract(type, tmdbId, season, episode) {
  try {
    const getAdv = await getEncoder();
    const enc = getAdv(String(tmdbId));
    if (!enc) return [];
    const api =
      type === "tv"
        ? `${BASE}/api/b/tv/${enc}/${season}/${episode}?multiLang=0`
        : `${BASE}/api/b/movie/${enc}?multiLang=0`;
    const page = type === "tv" ? `${BASE}/tv/${tmdbId}/${season}/${episode}` : `${BASE}/movie/${tmdbId}`;
    const r = await fetch(api, {
      headers: { "User-Agent": UA, Referer: page, "X-Playback-Environment": "standard" },
    });
    if (!r.ok) throw new Error(`api HTTP ${r.status}`);
    const stream = (await r.json())?.stream;
    if (!stream) return [];

    const base = { provider: "vidlink", providerName: "VidLink" };
    // The MovieBox CDN (*.hakunaymatata.com) answers 428 to browser UAs and 429 whenever a
    // Referer header is present at all, so the proxy must send a non-browser UA and no Referer
    // (null = "don't send"). Most of its files are HEVC, which only plays where the browser decodes h265.
    const withHeaders = (url, h, codec) => {
      const out = /^(hevc|h265|hvc1|hev1)$/i.test(codec || "") ? { providerName: "VidLink (HEVC)" } : {};
      if (/\.hakunaymatata\.com$/.test(new URL(url).hostname)) {
        return { ...out, headers: { ...h, "User-Agent": "okhttp/4.12.0", Referer: null } };
      }
      return h && Object.keys(h).length ? { ...out, headers: h } : out;
    };
    if (stream.type === "hls" && stream.playlist) {
      return [{ ...base, url: stream.playlist, type: "hls", ...withHeaders(stream.playlist, stream.headers) }];
    }
    if (stream.type === "file" && stream.qualities) {
      return Object.entries(stream.qualities)
        .filter(([, q]) => q?.url)
        .sort(([a], [b]) => (parseInt(b) || 0) - (parseInt(a) || 0))
        .map(([q, v]) => ({
          ...base,
          url: v.url,
          type: "file",
          quality: /^\d+$/.test(q) ? `${q}p` : q,
          ...withHeaders(v.url, { ...stream.headers, ...v.headers }, v.codecName),
        }));
    }
    return [];
  } catch (e) {
    console.log("[vidlink] error:", e.message);
    return [];
  }
}
