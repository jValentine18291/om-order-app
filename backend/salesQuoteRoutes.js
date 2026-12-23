// SALES QUOTATIONS - the routes behind the Sales card (21 Dec 2026).
// See salesQuotes.js for what a quotation is.
//
// AutoCount is READ here - and written in one place, "Save to AutoCount"
// (23 Dec 2026), through data/autocountQuotationSave.js. Reads: items to add, their pictures and last quoted
// price, and the customer's address and terms. Reads are on wherever Stock
// Watch's are (stockWatchRoutes.enabled): the server, or a test copy with
// STOCK_WATCH=autocount.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const quotes = require("./salesQuotes");
const FN = require("../frontend/app-functions.js");
const { enabled } = require("./stockWatchRoutes");

function who(req) {
  return String((req.user && req.user.name) || (req.body && req.body.by) || req.get("X-OM-User") || "").slice(0, 40);
}

const fail = (res, e, where) => {
  if (!e.status) console.error(`[sales-quotes] ${where}:`, e.message);
  res.status(e.status || 500).json({ error: e.status ? e.message : "Could not do that. Try again in a minute." });
};

// Every attempt, saved or not, in plain text beside the app: AutoCount's own
// audit trail does not see a document written this way.
function logSave(id, outcome, detail, by) {
  const d = new Date(), p = (n) => String(n).padStart(2, "0"), flat = (s) => String(s || "").split(/[\s|]+/).join(" ").trim();
  const at = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  const file = process.env.OM_QT_LOG || path.join(__dirname, "autocount-quotations.log");
  try { fs.appendFileSync(file, `${at} | ${id} | ${outcome} | ${flat(detail)} | ${flat(by)}\n`); }
  catch (e) { console.error("[autocount-quotations log]", e.message); }
}

// Why this person cannot save to AutoCount just now, or "".
//
// Signed in, always, even while signing in is optional: a real document
// carries their name. And only on the live server (ITEMS_SOURCE=autocount): a
// test copy of the database brings the switch with it, turned on, and must
// never put its trial quotations into the real AutoCount.
function cannotSave(req) {
  if (!quotes.savingOn()) return "Saving quotations to AutoCount is switched off.";
  if ((process.env.ITEMS_SOURCE || "").toLowerCase() !== "autocount") return "This is a test copy of the app. It never saves to AutoCount.";
  if (!req.user) return "Sign in with your 6-digit code to save to AutoCount.";
  if (!FN.functionsFor(req.user).includes("qtnew")) return "Your login does not include quotations.";
  return "";
}

function register(app, { query: q, writer: w } = {}) {
  const writer = () => w || require("./data/autocountQuotationSave");
  const busy = new Set();            // being saved by this server, this moment

  // A quotation left at SENDING: the server stopped, or AutoCount's answer
  // never came. Ask AutoCount whether it has it, and only then decide.
  async function settle(quote) {
    if (!quote || quote.status !== "SENDING" || busy.has(quote.id)) return quote;
    try {
      const there = await writer().findByGuid(quote.ac_guid);
      if (there) {
        logSave(quote.id, "FOUND", `${there.doc_no} was saved after all`, quote.updated_by);
        return quotes.landed(quote.id, { docNo: there.doc_no, docKey: there.doc_key, by: "" });
      }
      logSave(quote.id, "NOT SAVED", "AutoCount does not have it; a draft again", quote.updated_by);
      return quotes.release(quote.id);
    } catch (e) { console.error("[sales-quotes] settle:", e.message); return quote; }
  }

  const query = (...a) => (q || require("./data/autocountConnection").query)(...a);
  const needAutoCount = (res) => {
    if (enabled()) return false;
    res.status(503).json({ error: "This needs AutoCount, which is not switched on here." });
    return true;
  };

  // ---- The quotations ------------------------------------------------------
  app.get("/api/sales-quotes", (req, res) => {
    try { res.json({ quotes: quotes.list({ limit: req.query.limit }) }); }
    catch (e) { fail(res, e, "list"); }
  });

  app.get("/api/sales-quotes/:id(\\d+)", async (req, res) => {
    const q = await settle(quotes.get(req.params.id));
    if (!q) return res.status(404).json({ error: "That quotation no longer exists." });
    res.json({ ...q, saving_on: quotes.savingOn() });
  });

  app.post("/api/sales-quotes", (req, res) => {
    try { res.json({ ...quotes.create({ doc: req.body && req.body.doc, by: who(req) }), saving_on: quotes.savingOn() }); }
    catch (e) { fail(res, e, "create"); }
  });

  app.put("/api/sales-quotes/:id(\\d+)", (req, res) => {
    try { res.json(quotes.save(req.params.id, { doc: req.body && req.body.doc, by: who(req) })); }
    catch (e) { fail(res, e, "save"); }
  });

  app.delete("/api/sales-quotes/:id(\\d+)", (req, res) => {
    try { res.json(quotes.remove(req.params.id)); }
    catch (e) { fail(res, e, "delete"); }
  });

  // ---- Reading AutoCount for the builder -----------------------------------

  // Units and parts to add: any item, by code, description or model.
  app.get("/api/sales-quotes/items", async (req, res) => {
    if (needAutoCount(res)) return;
    try {
      const rows = await require("./data/stockWatch/queries").searchItems({ term: String(req.query.q || ""), limit: 25 });
      res.json({ results: rows.map((r) => ({
        code: r.itemCode, name: r.description, model: r.desc2 || "", balance: r.balance,
        active: r.isActive !== false,
      })) });
    } catch (e) { fail(res, e, "items"); }
  });

  // One item, as a new line on a quotation: its unit, AutoCount's price, its
  // stock, whether it has a picture, and what it was last quoted at.
  //
  // Machine units carry no price in AutoCount at all (21 Dec 2026), so the
  // price a salesperson most wants is the last one OM quoted - and the "Std
  // List Price" typed under it, which is where OM keeps list prices: they
  // match neither ItemUOM.Price nor Price6.
  app.get("/api/sales-quotes/item/:code", async (req, res) => {
    if (needAutoCount(res)) return;
    try {
      const code = String(req.params.code || "");
      const [it] = await query(
        `SELECT i.ItemCode, ISNULL(NULLIF(i.Description, ''), i.ItemCode) AS Description, i.Desc2, i.BaseUOM,
                u.Price, CASE WHEN DATALENGTH(i.Image) > 0 THEN 1 ELSE 0 END AS HasImage,
                (SELECT SUM(s.Qty) FROM StockDTL s WHERE s.ItemCode = i.ItemCode) AS Balance
           FROM Item i
           LEFT JOIN ItemUOM u ON u.ItemCode = i.ItemCode AND u.UOM = i.BaseUOM
          WHERE i.ItemCode = @code`, { code });
      if (!it) return res.status(404).json({ error: "AutoCount has no item " + code + "." });
      const [last] = await query(
        `SELECT TOP 1 h.DocNo, h.DocDate, h.DebtorName, d.UnitPrice, d.DocKey, d.Seq
           FROM QTDTL d JOIN QT h ON h.DocKey = d.DocKey
          WHERE d.ItemCode = @code AND h.Cancelled = 'F' AND d.UnitPrice > 0
          ORDER BY h.DocDate DESC, d.DtlKey DESC`, { code });
      let list = 0;
      if (last) {
        // The note lines straight after it, up to the next item.
        const notes = await query(
          `SELECT CAST(Description AS NVARCHAR(300)) AS d FROM QTDTL
            WHERE DocKey = @k AND Seq > @s
              AND Seq < ISNULL((SELECT MIN(Seq) FROM QTDTL WHERE DocKey = @k AND Seq > @s AND ItemCode IS NOT NULL), 2147483647)
            ORDER BY Seq`, { k: last.DocKey, s: last.Seq });
        for (const n of notes) {
          const m = /list\s*price[^$\d]*\$?\s*([\d,]+(?:\.\d+)?)/i.exec(n.d || "");
          if (m) { list = Number(m[1].replace(/,/g, "")) || 0; break; }
        }
      }
      res.json({
        code: it.ItemCode,
        name: String(it.Description || "").trim(),
        model: String(it.Desc2 || "").trim(),
        uom: String(it.BaseUOM || "").trim(),
        price: Number(it.Price) || 0,
        balance: Number(it.Balance) || 0,
        has_image: !!it.HasImage,
        last: last ? {
          doc_no: last.DocNo, date: last.DocDate ? new Date(last.DocDate).toISOString().slice(0, 10) : "",
          customer: String(last.DebtorName || "").trim(), price: Number(last.UnitPrice) || 0, list,
        } : null,
      });
    } catch (e) { fail(res, e, "item"); }
  });

  // AutoCount's own picture of an item. Small - typically 140 px wide - but
  // it is the one place OM keeps them (John, 21 Dec 2026).
  app.get("/api/item-image/:code", async (req, res) => {
    if (!enabled()) return res.status(404).end();
    try {
      const [r] = await query("SELECT Image FROM Item WHERE ItemCode = @code", { code: String(req.params.code || "") });
      const b = r && r.Image;
      if (!b || !b.length) return res.status(404).end();
      const type = b[0] === 0x89 ? "image/png" : b[0] === 0x47 ? "image/gif" : b[0] === 0x42 ? "image/bmp" : "image/jpeg";
      res.set("Content-Type", type);
      res.set("Cache-Control", "private, max-age=3600");
      res.end(b);
    } catch (e) {
      console.error("[item-image]", e.message);
      res.status(404).end();
    }
  });

  // Customers to quote, by name - the same search New Service uses.
  app.get("/api/sales-quotes/debtors", async (req, res) => {
    if (needAutoCount(res)) return;
    try {
      res.json({ results: await require("./data/autocountRepo").searchDebtors(String(req.query.q || ""), 12) });
    } catch (e) { fail(res, e, "debtors"); }
  });

  // THE TEST RUN: what Save to AutoCount would write, written nowhere.
  app.get("/api/sales-quotes/:id(\\d+)/autocount-preview", async (req, res) => {
    if (needAutoCount(res)) return;
    try {
      const quote = quotes.get(req.params.id);
      if (!quote) return res.status(404).json({ error: "That quotation no longer exists." });
      const run = await require("./data/autocountQuotation").dryRun(quote, { who: who(req), query });
      res.json({ ...run, seen: quotes.fingerprint(quote), saving_on: quotes.savingOn(), cannot_save: cannotSave(req) });
    } catch (e) { fail(res, e, "test run"); }
  });

  // SAVE TO AUTOCOUNT: the quotation the person has just looked at becomes a
  // real QT. `seen` is the word the test run gave for that exact version.
  app.post("/api/sales-quotes/:id(\\d+)/save-to-autocount", async (req, res) => {
    const no = cannotSave(req), by = who(req);
    if (no) return res.status(403).json({ error: no });
    const quote = await settle(quotes.get(req.params.id));
    if (!quote) return res.status(404).json({ error: "That quotation no longer exists." });
    if (quote.status === "IN_AUTOCOUNT") return res.status(409).json({ error: `It is already in AutoCount as ${quote.qt_doc_no}.`, quote });
    if (quote.status !== "DRAFT") return res.status(409).json({ error: "It is being saved to AutoCount already. Open it again in a minute." });
    if (!(req.body && req.body.seen) || req.body.seen !== quotes.fingerprint(quote)) {
      return res.status(409).json({ error: "The quotation has changed since you checked it. Check it again, then save." });
    }
    const guid = crypto.randomUUID().toUpperCase();
    if (!quotes.claim(quote.id, { guid })) return res.status(409).json({ error: "It is being saved to AutoCount already. Open it again in a minute." });
    busy.add(quote.id);
    try {
      const out = await writer().save(quote, { who: by, guid });
      const saved = quotes.landed(quote.id, { docNo: out.doc_no, docKey: out.doc_key, by });
      logSave(quote.id, "SAVED", `${out.doc_no} ${saved.customer} ${out.totals.net.toFixed(2)} (DocKey ${out.doc_key}, ${out.lines} lines, login ${out.login})`, by);
      return res.json({ ok: true, doc_no: out.doc_no, quote: { ...saved, saving_on: true } });
    } catch (e) {
      console.error("[sales-quotes] save to AutoCount:", e.message);
      logSave(quote.id, "FAILED", e.message, by);
      busy.delete(quote.id);
      // Refused before anything was sent, or not known: AutoCount says which.
      const after = e.notSaved ? quotes.release(quote.id) : await settle(quotes.get(quote.id));
      if (after.status === "IN_AUTOCOUNT") return res.json({ ok: true, doc_no: after.qt_doc_no, quote: { ...after, saving_on: true } });
      if (after.status === "SENDING") {
        return res.status(502).json({ error: "Lost contact with AutoCount while saving, so it may or may not have gone in. Do not make it again: open this quotation in a few minutes and the app will check.", quote: after });
      }
      return res.status(e.status || 502).json({ error: e.notSaved ? e.message : "AutoCount did not take it, and nothing was saved. Try again in a minute. If it happens again, tell John.", problems: e.problems || [] });
    } finally { busy.delete(quote.id); }
  });

  // The switch, on the Admin card. Anyone may see it; only an admin, signed
  // in, may turn it.
  app.get("/api/sales-quotes/saving", (req, res) => res.json({ on: quotes.savingOn() }));
  app.post("/api/sales-quotes/saving", (req, res) => {
    if (!req.user || !FN.isAdmin(req.user)) return res.status(req.user ? 403 : 401).json({ error: req.user ? "Only an admin can do this." : "Sign in as an admin first." });
    const on = quotes.setSaving(!!(req.body && req.body.on === true));
    logSave("-", on ? "SWITCHED ON" : "SWITCHED OFF", "Saving quotations to AutoCount", who(req));
    res.json({ on });
  });

  // The customer, for the quotation's "Prepared for" and its payment term.
  app.get("/api/sales-quotes/debtor/:acc", async (req, res) => {
    if (needAutoCount(res)) return;
    try {
      const acRepo = require("./data/autocountRepo");
      const d = await acRepo.getDebtor(req.params.acc);
      if (!d) return res.status(404).json({ error: "AutoCount has no customer " + req.params.acc + "." });
      const [t] = await query("SELECT DisplayTerm, TaxType FROM Debtor WHERE AccNo = @acc", { acc: String(req.params.acc) });
      res.json({ ...d, term: t ? String(t.DisplayTerm || "").trim() : "",
        zero: !!t && String(t.TaxType || "").trim() === "ZR" });
    } catch (e) { fail(res, e, "debtor"); }
  });
}

module.exports = { register };
