// Server-side proxy. The RentCast key lives in an environment variable and
// is never sent to the browser. Access is gated by a shared password.
const crypto = require("crypto");

const RENTCAST = "https://api.rentcast.io/v1";
const hits = new Map(); // per-instance rate limit: ip -> [timestamps]
const cache = new Map(); // per-instance result cache: address -> {at, body}
const CACHE_MS = 24 * 60 * 60 * 1000; // repeat lookups within a day cost nothing
const MAX_PER_HOUR = 20;

function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 3600 * 1000);
  list.push(now);
  hits.set(ip, list);
  return list.length > MAX_PER_HOUR;
}

async function rentcast(path, address, key) {
  const url = RENTCAST + path + "?address=" + encodeURIComponent(address);
  const res = await fetch(url, { headers: { Accept: "application/json", "X-Api-Key": key } });
  if (res.status === 404) return [];
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error("upstream_auth"), { code: 502 });
  if (res.status === 429) throw Object.assign(new Error("upstream_limit"), { code: 429 });
  if (!res.ok) throw Object.assign(new Error("upstream_error"), { code: 502 });
  const data = await res.json();
  return Array.isArray(data) ? data : data ? [data] : [];
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const key = process.env.RENTCAST_API_KEY;
  const pw = process.env.APP_PASSWORD;
  if (!key || !pw) return res.status(500).json({ error: "Server is not configured." });

  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed." });

  const ip = String(req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  if (limited(ip)) return res.status(429).json({ error: "Too many lookups. Try again in an hour." });

  const given = req.headers["x-app-password"] || "";
  if (!safeEqual(given, pw)) return res.status(401).json({ error: "Wrong password." });

  const address = String((req.query && req.query.address) || "").trim();
  if (address.length < 8 || address.length > 200) {
    return res.status(400).json({ error: "Enter a full street address with city and state." });
  }

  const ck = address.toLowerCase();
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.at < CACHE_MS) return res.status(200).json(hit.body);

  try {
    const [props, listings] = await Promise.all([
      rentcast("/properties", address, key),
      rentcast("/listings/sale", address, key).catch((e) => {
        if (e.message === "upstream_limit") throw e;
        return [];
      }),
    ]);
    const body = { property: props[0] || null, listings };
    cache.set(ck, { at: Date.now(), body });
    return res.status(200).json(body);
  } catch (e) {
    if (e.message === "upstream_limit") {
      return res.status(429).json({ error: "The monthly lookup limit has been reached." });
    }
    return res.status(502).json({ error: "The data provider had a problem. Try again shortly." });
  }
};
