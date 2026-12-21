// SALES QUOTATIONS - the arithmetic, in one place (21 Dec 2026).
//
// Used by the server (to list a quotation's total), by the builder on the
// Sales card, and by the printed quotation - so the figure a salesperson sees
// while building is the figure the customer reads.
//
// A quotation is a list of GROUPS. On the "packages" template a group is a
// package; on "individual" it is one machine or set (the machine with its
// battery and charger, say). Each group holds ITEMS:
//   kind "item"      - counted in the price
//   kind "free"      - complimentary: shown with what it is worth, costs 0
//   kind "optional"  - an add-on: shown with its price, NOT in the total
//                      (John, 21 Dec 2026: "shown, not in the total")
//
// Packages are each priced alone, with no grand total - the customer picks
// one (John, 21 Dec 2026). Individual quotations add up to one total.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.QuoteCalc = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const GST_RATE = 0.09;
  const money = (n) => Math.round((Number(n) || 0) * 100) / 100;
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

  function groupTotals(g) {
    const items = (g && g.items) || [];
    let sub = 0, saving = 0, optional = 0, freeWorth = 0;
    for (const it of items) {
      if (it.kind === "optional") { optional = money(optional + lineAmount(it)); continue; }
      sub = money(sub + lineAmount(it));
      if (it.kind === "free") freeWorth = money(freeWorth + lineSaving(it));
      else saving = money(saving + lineSaving(it));
    }
    const gst = money(sub * GST_RATE);
    return { sub, gst, total: money(sub + gst), saving, optional, freeWorth };
  }

  function quoteTotals(doc) {
    const groups = (doc && doc.groups) || [];
    const per = groups.map(groupTotals);
    const sub = money(per.reduce((t, g) => t + g.sub, 0));
    const gst = money(sub * GST_RATE);
    return {
      groups: per,
      sub, gst, total: money(sub + gst),
      saving: money(per.reduce((t, g) => t + g.saving, 0)),
      optional: money(per.reduce((t, g) => t + g.optional, 0)),
      freeWorth: money(per.reduce((t, g) => t + g.freeWorth, 0)),
      // What the list on the Sales card shows: the one total, or for
      // packages the cheapest and dearest, since only one is bought.
      packages: doc && doc.template === "packages",
      from: per.length ? Math.min(...per.map((g) => g.total)) : 0,
      to: per.length ? Math.max(...per.map((g) => g.total)) : 0,
    };
  }

  // Item numbers as the printed quotation shows them. Packages run 1, 2, 3...
  // straight through. Individual sets number their machine 1 and its
  // accessories 1A, 1B - as OM's quotations already do.
  function numbering(doc) {
    const out = [];
    const groups = (doc && doc.groups) || [];
    let n = 0;
    groups.forEach((g, gi) => {
      out[gi] = (g.items || []).map((_, ii) => {
        if (doc.template === "packages") return String(++n);
        return ii === 0 ? String(gi + 1) : String(gi + 1) + String.fromCharCode(64 + ii);
      });
    });
    return out;
  }

  // Lithium-ion batteries and chargers carry their own warranty (warranty 2).
  // A guess for a new line - the salesperson can change it.
  //
  // A machine first: a "Battery Blower" is a U-coded unit and takes warranty 1
  // (found on the first test print, 21 Dec 2026). Batteries and chargers are
  // S-coded parts.
  function warrantyFor(code, name) {
    if (/^U/i.test(String(code || "").trim())) return 1;
    if (/batter|charger|\bBLi\d|\bQC\d/i.test(`${code || ""} ${name || ""}`)) return 2;
    return 0;
  }

  return { GST_RATE, money, lineAmount, lineSaving, groupTotals, quoteTotals, numbering, warrantyFor };
});
