// SALES QUOTATIONS - the arithmetic, in one place (21 Dec 2026).
//
// Used by the server (to list a quotation's total), by the builder on the
// Sales card, and by the printed quotation - so the figure a salesperson sees
// while building is the figure the customer reads.
//
// A quotation is one list of GROUPS, in the order they print (John, 23 Dec
// 2026: one "Add item", for an individual item or a package, on the same
// quotation). A group is
//   kind "package"   - several items under one name, with its own subtotal
//   kind "items"     - individual items, line after line; `sub` when sales have
//                      asked for a subtotal under them, `title` its name
// Each holds ITEMS:
//   kind "item"      - counted in the price
//   kind "free"      - complimentary: shown with what it is worth, costs 0
//   kind "optional"  - an add-on: shown with its price, NOT in the total
//                      (John, 21 Dec 2026: "shown, not in the total")
//
// Everything adds up to one grand total. Unless `pickOne` is ticked: packages
// to choose from, each priced on its own, and no grand total (John, 23 Dec 2026).
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.QuoteCalc = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const GST_RATE = 0.09;
  const money = (n) => Math.round((Number(n) || 0) * 100) / 100;
  // GST in whole cents, as AutoCount and the Sales Order writer have it: 9% of
  // 79.50 is 7.155, which plain arithmetic holds as 7.15499... and rounds down.
  // A customer AutoCount zero-rates (exports) pays none.
  const rateFor = (doc) => (doc && doc.customer && doc.customer.zero ? 0 : GST_RATE);
  const gstOn = (n, rate) => Math.round((Math.round((Number(n) || 0) * 100) * Math.round(rate * 100)) / 100) / 100;
  // An amount with its GST added: what a machine or a slip comes to (24 Dec 2026).
  const withGst = (n) => money(money(n) + gstOn(n, GST_RATE));
  const qtyOf = (it) => Math.max(0, Number(it.qty) || 0);

  // What a line costs the customer.
  function lineAmount(it) {
    if (it.kind === "free") return 0;
    return money(qtyOf(it) * money(it.price));
  }

  // What a line saves against the list price. A complimentary item saves
  // all of what it is worth: its list price if it has one, else its price.
  function lineSaving(it) {
    const q = qtyOf(it), list = money(it.list), price = money(it.price);
    if (it.kind === "free") return money(q * (list > 0 ? list : price));
    return list > price ? money((list - price) * q) : 0;
  }

  // ---- The list -------------------------------------------------------------

  const isPackage = (g) => !!g && g.kind === "package";

  // Tidied: nothing empty, and individual items with no subtotal between them
  // are one group. A group that is neither a package nor subtotalled has no name.
  function arrange(groups) {
    const out = [];
    for (const g of groups || []) {
      if (!g || !(g.items || []).length) continue;
      if (isPackage(g)) { out.push({ kind: "package", title: g.title || "", sub: false, items: g.items.slice() }); continue; }
      const last = out[out.length - 1];
      const open = last && !isPackage(last) && !last.sub ? last : out[out.push({ kind: "items", title: "", sub: false, items: [] }) - 1];
      open.items.push(...g.items);
      open.sub = !!g.sub;
      open.title = g.sub ? g.title || "" : "";
    }
    return out;
  }

  // Does a subtotal come under this group? Always under a package. In AutoCount
  // a subtotal adds up everything since the one before (all 667 checked on real
  // quotations, bar four), so individual items just above a package need theirs
  // too, or they would be counted into the package's.
  function hasSubtotal(groups, gi) {
    const g = groups[gi];
    return isPackage(g) || !!(g && g.sub) || isPackage(groups[gi + 1]);
  }

  // "PACKAGE 2": counted among the packages only.
  const packageNo = (groups, gi) => groups.slice(0, gi + 1).filter(isPackage).length;

  // Ticked, and there is something to pick from.
  const picksOne = (doc) => !!(doc && doc.pickOne) && ((doc && doc.groups) || []).filter(isPackage).length > 1;

  function groupTotals(g, rate = GST_RATE) {
    const items = (g && g.items) || [];
    let sub = 0, saving = 0, optional = 0, freeWorth = 0;
    for (const it of items) {
      if (it.kind === "optional") { optional = money(optional + lineAmount(it)); continue; }
      sub = money(sub + lineAmount(it));
      if (it.kind === "free") freeWorth = money(freeWorth + lineSaving(it));
      else saving = money(saving + lineSaving(it));
    }
    const gst = gstOn(sub, rate);
    return { sub, gst, total: money(sub + gst), saving, optional, freeWorth };
  }

  function quoteTotals(doc) {
    const groups = (doc && doc.groups) || [];
    const rate = rateFor(doc);
    const per = groups.map((g) => groupTotals(g, rate));
    const sub = money(per.reduce((t, g) => t + g.sub, 0));
    const gst = gstOn(sub, rate);
    return {
      rate, gstLabel: rate ? "GST 9%" : "GST 0% (zero-rated)",
      groups: per,
      sub, gst, total: money(sub + gst),
      saving: money(per.reduce((t, g) => t + g.saving, 0)),
      optional: money(per.reduce((t, g) => t + g.optional, 0)),
      freeWorth: money(per.reduce((t, g) => t + g.freeWorth, 0)),
      // What the list on the Sales card shows: the one total, or when the
      // customer picks one package, the dearest.
      pickOne: picksOne(doc),
      dearest: Math.max(0, ...per.filter((_, i) => isPackage(groups[i])).map((g) => g.total)),
    };
  }

  // Item numbers as the printed quotation shows them: 1, 2, 3 straight down,
  // through every group. Individual items were sets, 1 / 1A / 1B, for a day;
  // John, 22 Dec 2026: "simply allow us to add in item line by line".
  function numbering(doc) {
    let n = 0;
    return ((doc && doc.groups) || []).map((g) => (g.items || []).map(() => String(++n)));
  }

  // SOMEBODY NOT IN AUTOCOUNT is quoted on the Cash Sales account with their
  // name beside it, "CASH SALES - Yen Lee Fireweld Pte Ltd" (John, 22 Dec
  // 2026) - as 136 of 2026's 155 Cash Sales quotations in AutoCount are. The
  // account's name and the person's are kept apart (customer.cash) and joined
  // here, so every screen and the printout say it the same way.
  const CASH_SALES = { code: "C0112", name: "CASH SALES" };
  const isCash = (c) => /^cash sales\b/i.test(String((c && c.name) || "").trim());
  function customerName(c) {
    const name = String((c && c.name) || "").trim(), who = String((c && c.cash) || "").trim();
    return isCash(c) && who ? `${name} - ${who}` : name;
  }

  // THE WARRANTIES OM GIVES (John, 22 Dec 2026, from AutoCount's own lists).
  // Sales tick the ones a quotation has, then choose one of those on each
  // item. The app does not guess for a machine: ride-ons get a year where most
  // machines get six months, and nothing in AutoCount says which. The wording
  // is fixed - ticked, never typed. "Commerical" in AutoCount is spelled right
  // here; otherwise it is AutoCount's, without the number, which is given in
  // the order below to whichever are ticked.
  const UNIT_REST = " from date of purchase by original purchaser against manufacturer's defect in materials and workmanship. (Except for common expendable and wear & tear components; pickup & delivery charges; or repairs arising due to use of incompatible parts, accessories or supplies, such as gasoline, oil";
  const WARRANTIES = [
    { id: "m6", label: "6 months", on: "Units", text: "Six (06) months limited warranty (commercial use)" + UNIT_REST + " or lubricants.)" },
    { id: "y1", label: "1 year", on: "Units", text: "One (1) year limited warranty (Commercial use)" + UNIT_REST + ", 3rd party spare parts.)" },
    { id: "y2", label: "2 years", on: "Units", text: "Two (2) years limited warranty (Commercial use)" + UNIT_REST + ", 3rd party spare parts.)" },
    { id: "bat", label: "1 year / 400 cycles", on: "Lithium-ion batteries and chargers", text: "Lithium-Ion Batteries / Charger - One (01) Year limited warranty or 400 full charging cycles (Commercial Use) from date of purchase by original purchaser against manufacturer's defect in materials and workmanship." },
  ];
  const WARRANTY_IDS = WARRANTIES.map((w) => w.id);

  // The ticked ones, numbered 1, 2, 3 as they print.
  function activeWarranties(doc) {
    const on = (doc && doc.terms && doc.terms.warranties) || [];
    return WARRANTIES.filter((w) => on.includes(w.id)).map((w, i) => ({ ...w, no: i + 1 }));
  }
  // The one an item carries, or null: spare parts mostly have none.
  function warrantyOf(doc, it) {
    return activeWarranties(doc).find((w) => w.id === (it && it.warranty)) || null;
  }

  // PAYMENT TERMS, AutoCount's own list on a quotation, in its order.
  const PAY_TERMS = ["C.O.D.", "Prepaid", "30 Days", "45 Days", "60 Days",
    "30% Deposit, balance at the end of 30 days", "30% Deposit, balance on delivery",
    "50% Deposit, balance on delivery", "50% Deposit, balance at the end of 30 days",
    "70% Deposit, balance on delivery"];
  // A customer's account says "C.O.D" and "30 DAYS"; the list says "C.O.D."
  // and "30 Days". A term not on the list (14 DAYS) is kept, tidied.
  function payTerm(raw) {
    const t = String(raw == null ? "" : raw).trim();
    const key = (s) => s.toLowerCase().replace(/[^a-z0-9%]/g, "");
    return PAY_TERMS.find((p) => key(p) === key(t)) || t.replace(/\bDAYS\b/, "Days");
  }

  // A battery pack or charger, for SUGGESTING the battery warranty. Not every
  // "battery": cables, belts, bags, adapters and the batteries inside a robot
  // mower's chassis are spare parts, and OM's quotations never gave them one
  // (checked against every battery item quoted since June 2024).
  function isBattery(code, name) {
    const c = String(code || "").trim(), n = String(name || "");
    if (!/^S/i.test(c)) return false;            // U = a machine; M = lead-acid batteries
    if (/\b(kit|cable|belt|bag|box|adapt[eo]r|indicator|holder|plate|lid|pipe|power head)\b/i.test(n)) return false;
    return (/\d\s*Ah\b/i.test(n) && /batter|\bBLi/i.test(n))
      || /li-?ion batter|\bPACE\b.*batter/i.test(n)
      || /(battery|quick|twin|double|dual port|\d ports?|fast)\s+charger/i.test(n)
      || /\bQC\d{2,}/i.test(n);
  }

  return { GST_RATE, money, gstOn, withGst, lineAmount, lineSaving, groupTotals, quoteTotals, numbering,
           isPackage, arrange, hasSubtotal, packageNo, picksOne,
           CASH_SALES, isCash, customerName,
           WARRANTIES, WARRANTY_IDS, activeWarranties, warrantyOf, PAY_TERMS, payTerm, isBattery };
});
