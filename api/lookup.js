// Server-side proxy. The RentCast key lives in an environment variable and
// is never sent to the browser. Access is gated by a shared password, a
// per-IP hourly limit, and a hard monthly cap stored in Upstash Redis so it
// survives server restarts.
const crypto = require("crypto");

const RENTCAST = "https://api.rentcast.io/v1";
const CALLS_PER_SEARCH = 2; // /properties + /listings/sale
const CACHE_SECONDS = 24 * 60 * 60; // repeat lookups within a day cost nothing
const MAX_PER_HOUR = 20;
const hits = new Map(); // per-instance IP limiter (soft)

function monthlyLimit() {
  const n = parseInt(process.env.MONTHLY_LIMIT || "45", 10);
  return Number.isFinite(n) && n > 0 ? n : 45;
}

// --- Upstash Redis over REST (no dependencies) ---------------------------
function redisConf() {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

async function redis(conf, command) {
  const res = await fetch(conf.url, {
    method: "POST",
    headers: { Authorization: "Bearer " + conf.token, "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  if (!res.ok) throw new Error("redis_" + res.status);
  const data = await res.json();
  if (data.error) throw new Error("redis_error");
  return data.result;
}

function monthKey() {
  const d = new Date();
  return "rentcast:usage:" + d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0");
}

// Reserve quota before calling RentCast. Returns the new total, or null if
// the cap would be exceeded (the reservation is rolled back).
async function reserve(conf, amount, limit) {
  const key = monthKey();
  const total = await redis(conf, ["INCRBY", key, amount]);
  if (total === amount) await redis(conf, ["EXPIRE", key, 45 * 24 * 3600]);
  if (total > limit) {
    await redis(conf, ["DECRBY", key, amount]);
    return null;
  }
  return total;
}

async function used(conf) {
  const v = await redis(conf, ["GET", monthKey()]);
  return parseInt(v || "0", 10);
}

// --- Helpers --------------------------------------------------------------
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
  if (res.status === 429) throw new Error("upstream_limit");
  if (!res.ok) throw new Error("upstream_error");
  const data = await res.json();
  return Array.isArray(data) ? data : data ? [data] : [];
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const key = process.env.RENTCAST_API_KEY;
  const pw = process.env.APP_PASSWORD;
  const conf = redisConf();
  if (!key || !pw) return res.status(500).json({ error: "Server is not configured." });
  if (!conf) {
    return res.status(500).json({ error: "Usage counter is not set up. Connect Upstash Redis in Vercel." });
  }

  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed." });

  const ip = String(req.headers["x-forwarded-for"] || "unknown").split(",")[0].trim();
  if (limited(ip)) return res.status(429).json({ error: "Too many lookups. Try again in an hour." });

  const given = req.headers["x-app-password"] || "";
  if (!safeEqual(given, pw)) return res.status(401).json({ error: "Wrong password." });

  const address = String((req.query && req.query.address) || "").trim();
  if (address.length < 8 || address.length > 200) {
    return res.status(400).json({ error: "Enter a full street address with city and state." });
  }

  const limit = monthlyLimit();
  const cacheKey = "rentcast:cache:" + crypto.createHash("sha256").update(address.toLowerCase()).digest("hex");

  try {
    // 1. Cached result: free, no RentCast call.
    const cached = await redis(conf, ["GET", cacheKey]);
    if (cached) {
      const body = JSON.parse(cached);
      body.usage = { used: await used(conf), limit, cached: true };
      return res.status(200).json(body);
    }

    // 2. Reserve quota. Stops hard at the cap.
    const total = await reserve(conf, CALLS_PER_SEARCH, limit);
    if (total === null) {
      return res.status(429).json({
        error: "Monthly lookup limit reached (" + limit + "). It resets next month, or raise MONTHLY_LIMIT in Vercel.",
      });
    }

    // 3. Call RentCast.
    const [props, listings] = await Promise.all([
      rentcast("/properties", address, key),
      rentcast("/listings/sale", address, key).catch((e) => {
        if (e.message === "upstream_limit") throw e;
        return [];
      }),
    ]);
    const body = { property: props[0] || null, listings };
    await redis(conf, ["SET", cacheKey, JSON.stringify(body), "EX", CACHE_SECONDS]).catch(() => {});
    body.usage = { used: total, limit, cached: false };
    return res.status(200).json(body);
  } catch (e) {
    if (e.message === "upstream_limit") {
      return res.status(429).json({ error: "RentCast reports its own limit has been reached." });
    }
    if (String(e.message).indexOf("redis") === 0) {
      return res.status(503).json({ error: "The usage counter is unavailable. Nothing was looked up." });
    }
    return res.status(502).json({ error: "The data provider had a problem. Try again shortly." });
  }
};
