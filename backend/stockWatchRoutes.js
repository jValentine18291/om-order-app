// STOCK WATCH - the purchaser's stock reports, inside OM Service.
//
// John, 21 Dec 2026: Stock Watch moves from its own dashboard at :8446 (repo
// om-purchaser-app) into the Purchaser card. Same reports, same AutoCount
// figures, same answers - these routes return exactly what :8446's /api/*
// return, so the screens could be carried across without re-deriving anything.
//
// READ-ONLY. Every query is in data/stockWatch/, and every one is a SELECT.
//
// On when the app reads AutoCount (ITEMS_SOURCE=autocount, as on the server),
// or when STOCK_WATCH=autocount on its own - which lets a test copy show real
// reports without switching on everything else that AutoCount brings with it.

const CACHE_TTL_MS = 5 * 60 * 1000;
const SCOPES = ["all", "merch", "machines"];

function enabled() {
  return (process.env.ITEMS_SOURCE || "").toLowerCase() === "autocount" ||
         (process.env.STOCK_WATCH || "").toLowerCase() === "autocount";
}

const scopeParam = (raw) => (SCOPES.includes(raw) ? raw : "parts");
// Empty or "all" means no brand filter. Values go through a bound parameter or
// an exact match - never into the SQL text.
const brandParam = (raw) => (typeof raw === "string" && raw && raw !== "all" ? raw : "");
function intParam(raw, fallback, allowed) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  if (allowed && !allowed.includes(n)) return fallback;
  return n;
}

function register(app, { load } = {}) {
  // The queries are only required once Stock Watch is first used, so a copy of
  // the app with no AutoCount never loads them. `load` lets a test hand in
  // stand-ins instead.
  const mods = () => (load ? load() : {
    q: require("./data/stockWatch/queries"),
    o: require("./data/stockWatch/overview"),
  });

  // AutoCount changes a handful of times an hour, and every report scans the
  // whole movement history - so five minutes of memory keeps it instant.
  const cache = new Map();
  async function cached(key, fn) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
    const value = await fn();
    cache.set(key, { at: Date.now(), value });
    return value;
  }

  const handle = (fn) => async (req, res) => {
    if (!enabled()) return res.status(503).json({ error: "Stock Watch needs AutoCount, which is not switched on here." });
    try {
      res.json(await fn(req, mods()));
    } catch (err) {
      console.error(`[stock-watch] ${req.path}:`, err.message);
      res.status(503).json({ error: "Could not reach AutoCount. Try again in a minute." });
    }
  };

  app.get("/api/stock-watch/brands", handle(async (req, { q }) => {
    const scope = scopeParam(req.query.scope);
    const rows = await cached(`brands:${scope}`, () => q.brands({ scope }));
    return { scope, count: rows.length, rows };
  }));

  app.get("/api/stock-watch/summary", handle(async (req, { q }) => {
    const coverMonths = intParam(req.query.cover, 2, [1, 2, 3, 6]);
    const scope = scopeParam(req.query.scope);
    const brand = brandParam(req.query.brand);
    return cached(`summary:${coverMonths}:${scope}:${brand}`, () => q.summary({ coverMonths, scope, brand }));
  }));

  app.get("/api/stock-watch/low-stock", handle(async (req, { q }) => {
    const coverMonths = intParam(req.query.cover, 2, [1, 2, 3, 6]);
    const scope = scopeParam(req.query.scope);
    const netOnOrder = req.query.net !== "off";
    const brand = brandParam(req.query.brand);
    const rows = await cached(`low:${coverMonths}:${scope}:${netOnOrder}:${brand}`,
      () => q.lowStock({ coverMonths, scope, netOnOrder, brand }));
    return { coverMonths, scope, netOnOrder, brand, count: rows.length, rows };
  }));

  app.get("/api/stock-watch/top-sellers", handle(async (req, { q }) => {
    const months = intParam(req.query.months, 12, [3, 6, 12]);
    const rankBy = req.query.rank === "value" ? "value" : "qty";
    const scope = scopeParam(req.query.scope);
    const brand = brandParam(req.query.brand);
    const rows = await cached(`top:${months}:${rankBy}:${scope}:${brand}`,
      () => q.topSellers({ months, rankBy, scope, brand }));
    return { months, rankBy, scope, brand, count: rows.length, rows };
  }));

  app.get("/api/stock-watch/discontinue-candidates", handle(async (req, { q }) => {
    const neverOnly = req.query.quiet === "never";
    const quietMonths = intParam(req.query.quiet, 12, [12, 18, 24, 36]);
    const scope = scopeParam(req.query.scope);
    const brand = brandParam(req.query.brand);
    const all = await cached(`dead:${neverOnly ? "never" : quietMonths}:${scope}:${brand}`,
      () => q.discontinueCandidates({ quietMonths, neverOnly, scope, brand }));
    // Thousands of rows. A cap may be asked for (the printed report, the
    // phone's first page); the counts always describe the FULL list, so
    // nothing is left out without saying so.
    const limit = intParam(req.query.limit, 0);
    const rows = limit > 0 ? all.slice(0, limit) : all;
    return {
      quietMonths, neverOnly, scope, brand,
      count: rows.length,
      totalCount: all.length,
      totalValue: all.reduce((sum, r) => sum + r.stockValue, 0),
      pricedCount: all.filter((r) => r.stockValue > 0).length,
      atPriceCount: all.filter((r) => r.valueBasis === "price").length,
      atCostCount: all.filter((r) => r.valueBasis === "cost").length,
      unvaluedCount: all.filter((r) => !r.valueBasis).length,
      neverSoldCount: all.filter((r) => !r.lastSold).length,
      rows,
    };
  }));

  app.get("/api/stock-watch/search", handle(async (req, { q }) => {
    const term = String(req.query.q || "");
    const rows = await q.searchItems({ term });   // cheap and always different: not cached
    return { term, count: rows.length, rows };
  }));

  app.get("/api/stock-watch/overview", handle(async (req, { o }) => {
    const scope = scopeParam(req.query.scope);
    const brand = brandParam(req.query.brand);
    return cached(`overview:${scope}:${brand}`, () => o.overview({ scope, brand }));
  }));

  app.get("/api/stock-watch/item/:itemCode", handle(async (req, { q }) => {
    const detail = await q.itemDetail(req.params.itemCode);
    return detail || { error: "Not found" };
  }));

  // Refresh: forget what is remembered, so the next read is straight from
  // AutoCount. Changes nothing in AutoCount.
  app.post("/api/stock-watch/refresh", (_req, res) => {
    cache.clear();
    res.json({ ok: true });
  });
}

module.exports = { register, enabled };
