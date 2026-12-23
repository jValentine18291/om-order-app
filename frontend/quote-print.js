// THE PRINTED QUOTATION (John, 21 Dec 2026) - the new design, from a
// quotation built on the Sales card. Carried across from the approved mock-up
// (quotation-redesign/mockup/build.py): letterhead, "Prepared for", packages
// at a glance, a card per package or set with photos, notes and tags, the
// totals, warranty, terms and the customer's acceptance box.
//
// Figures come from quote-calc.js, as in the builder, so the two agree.
(function () {
  "use strict";
  const C = window.QuoteCalc;
  const E = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (n) => (Number(n) || 0).toLocaleString("en-SG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtDate = (d) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

  const SERVICES = `
    <div class="services">
      <h2>After-sales services</h2>
      <ul>
        <li>Free delivery within Singapore (orders &ge; S$200 nett)</li>
        <li>Free on-site handling &amp; basic maintenance training on request</li>
        <li>Wear &amp; tear spare parts kept in stock for units supplied</li>
        <li>Technical repairs &amp; servicing by our own workshop</li>
      </ul>
    </div>`;
  const TH = `<tr><th></th><th>Item</th><th class="n">Qty</th><th class="n">Unit price S$</th><th class="n">Amount S$</th></tr>`;

  function photo(code) {
    return `<div class="ph-box"><img src="/api/item-image/${encodeURIComponent(code)}" alt="" onerror="this.classList.add('gone')"></div>`;
  }

  function tags(it, w) {
    const t = [];
    const stock = String(it.stock == null ? "auto" : it.stock).trim();
    if (stock.toLowerCase() === "auto") { if (Number(it.bal) > 0) t.push(`<span class="tag stock">In stock</span>`); }
    else if (stock) t.push(`<span class="tag ${/^in stock$/i.test(stock) ? "stock" : "low"}">${E(stock)}</span>`);
    if (w) t.push(`<span class="tag war">Warranty ${w.no}</span>`);   // explained in the Warranty section
    if (it.kind === "free") t.push(`<span class="tag free">Complimentary</span>`);
    if (it.kind === "optional") t.push(`<span class="tag opt">Optional - not in the total</span>`);
    return t.length ? `<div class="tags">${t.join("")}</div>` : "";
  }

  function itemRow(it, no, w) {
    const info = String(it.notes || "").split("\n").map((s) => s.trim()).filter(Boolean)
      .map((s) => `<div class="it-info">${E(s)}</div>`).join("");
    const qty = Number(it.qty) || 0;
    const was = it.list > it.price && it.kind !== "free" ? `<span class="was">List <s>${money(it.list)}</s></span>` : "";
    const amount = it.kind === "free"
      ? `<span class="price">FREE</span><span class="was">worth <s>${money(C.lineSaving(it))}</s></span>`
      : `<span class="price">${money(C.lineAmount(it))}</span>`;
    return `
      <tr class="${it.kind === "free" ? "free" : it.kind === "optional" ? "opt" : ""}">
        <td class="ph">${photo(it.code)}</td>
        <td><div class="it-name"><span class="it-no">${E(no)}</span>${E(it.name)}</div>
            <div class="it-pn">${E(it.code)}</div>${info}${tags(it, w)}</td>
        <td class="n qty">${qty} ${E(it.uom)}</td>
        <td class="n">${was}<span class="price">${money(it.price)}</span></td>
        <td class="n">${amount}</td>
      </tr>`;
  }

  // What a group comes to. With a grand total below, its subtotal; when the
  // customer picks one package, everything about that one, GST and all.
  function foot(tot, t, name) {
    const saved = t.saving + t.freeWorth;
    return `
      <div class="pkg-foot">${saved ? `<span class="save-pill">You save S$ ${money(saved)}${t.freeWorth ? " incl. complimentary items" : " off list price"}</span>` : "<span></span>"}
        <div class="sums">${tot.pickOne
          ? `<span>${name} S$ <b>${money(t.sub)}</b></span><span>${tot.gstLabel} S$ <b>${money(t.gst)}</b></span><span class="grand">Total S$ ${money(t.total)}</span>`
          : `<span class="grand">${name} S$ ${money(t.sub)}</span>`}</div>
      </div>`;
  }

  // Individual items: one table, line after line, no headings. The columns'
  // names are in a thead, so a list over a page long repeats them.
  function flatList(doc, g, gi, nums, tot) {
    return `
      <div class="pkg tall"><table class="items"><thead>${TH}</thead><tbody>${
        g.items.map((it, ii) => itemRow(it, nums[ii], C.warrantyOf(doc, it))).join("")}</tbody></table>${
        C.hasSubtotal(doc.groups, gi) || tot.pickOne ? foot(tot, tot.groups[gi], g.title.trim() ? `Subtotal - ${E(g.title)}` : "Subtotal") : ""}</div>`;
  }

  // One package. (Individual items are flatList, above.)
  function groupCard(doc, g, gi, nums, tot) {
    // A group of only complimentary and optional items is not a thing to buy
    // on its own: no price on it, and called what it is.
    const extras = g.items.length && g.items.every((i) => i.kind !== "item");
    const label = extras ? "EXTRAS" : `PACKAGE ${C.packageNo(doc.groups, gi)}`;
    const rows = g.items.map((it, ii) => itemRow(it, nums[ii], C.warrantyOf(doc, it))).join("");
    return `
      <div class="pkg${g.items.length > 7 ? " tall" : ""}">
        <div class="pkg-head"><span class="pkg-no">${label}</span><span class="pkg-name">${E(g.title || (g.items[0] && g.items[0].name) || "")}</span>
          ${extras ? "" : `<span class="amt">S$ ${money(tot.groups[gi].sub)}<small>before GST</small></span>`}</div>
        <table class="items">${TH}${rows}</table>${foot(tot, tot.groups[gi], tot.pickOne ? "Package" : "Subtotal")}
      </div>`;
  }

  function glance(doc, tot) {
    const rows = doc.groups.map((g, gi) => {
      if (!C.isPackage(g)) return "";
      const t = tot.groups[gi];
      const inc = g.items.filter((i) => i.kind !== "optional")
        .map((i) => E(String(i.name).split(" - ")[0].split(" (")[0])).join(" + ");
      return `<tr><td class="pk">PACKAGE ${C.packageNo(doc.groups, gi)}</td>
        <td><div class="nm">${E(g.title || "")}</div><div class="inc">${inc}</div></td>
        <td class="n">${money(t.sub)}</td>
        <td class="n">${t.saving + t.freeWorth ? `<span class="save">${money(t.saving + t.freeWorth)}</span>` : '<span style="color:#7b8698">-</span>'}</td>
        <td class="n tot">${money(t.total)}</td></tr>`;
    }).join("");
    return `
      <h2>Your options at a glance <span class="sub">Choose the package that suits you - full details follow</span></h2>
      <table class="glance">
        <tr><th>Package</th><th>What's included</th><th class="n">Price S$</th><th class="n">You save S$</th><th class="n">Total incl. GST S$</th></tr>
        ${rows}
        <tr><td colspan="5" class="note">Prices in Singapore dollars. "You save" is against the standard list price, and includes what complimentary items are worth.</td></tr>
      </table>
      <div style="height:5mm"></div>`;
  }

  function totalsBlock(doc, tot) {
    // Subtotals above: these two are told apart from them.
    const many = doc.groups.some((_, gi) => C.hasSubtotal(doc.groups, gi));
    if (tot.pickOne) return `<div class="totals-wrap" style="grid-template-columns:1fr">${SERVICES}</div>`;
    return `
      <div class="totals-wrap">
        ${SERVICES}
        <div class="totals">
          <div class="row"><span>${many ? "Total before GST" : "Subtotal"}</span><b>S$ ${money(tot.sub)}</b></div>
          <div class="row"><span>${tot.gstLabel}</span><b>S$ ${money(tot.gst)}</b></div>
          ${tot.saving ? `<div class="row saving"><span>You save</span><span>S$ ${money(tot.saving)}</span></div>` : ""}
          ${tot.freeWorth ? `<div class="row saving"><span>Complimentary items worth</span><span>S$ ${money(tot.freeWorth)}</span></div>` : ""}
          <div class="row grand"><span>${many ? "Grand total" : "Total"}</span><span>S$ ${money(tot.total)}</span></div>
          ${tot.optional ? `<div class="cap">Optional add-ons, if wanted: S$ ${money(tot.optional)} before GST - not included above</div>` : ""}
        </div>
      </div>`;
  }

  function closing(doc, q, valid, date) {
    const t = doc.terms;
    const wars = C.activeWarranties(doc);
    const by = q.created_by || "";
    return `
      <div class="closing">
      ${wars.length ? `<div class="warranties"><h2>Warranty</h2>
      ${wars.map((w) => `<div class="war-block"><div class="h">Warranty ${w.no} <span>${E(w.on)} - ${E(w.label)}</span></div><p>${E(w.text)}</p></div>`).join("")}</div>` : ""}
      <div class="terms">
        <div><div class="k">Payment</div><div class="v">${E(t.pay)}</div></div>
        <div><div class="k">Delivery</div><div class="v">${E(t.delivery)}<small>Free delivery for orders &ge; S$200 nett</small></div></div>
        <div><div class="k">Lead time</div><div class="v">${E(t.lead)}</div></div>
        <div><div class="k">Valid until</div><div class="v">${E(fmtDate(valid))}<small>${t.validDays} days from quotation date</small></div></div>
      </div>
      <div class="sign">
        <div class="box">
          <div class="lab">Prepared by</div>
          <div class="sig">${E(by)}</div>
          <div class="line" style="margin-top:14mm"></div>
          <div class="cap"><span>${E(by)}, Outboard &amp; Marine Pte Ltd</span><span>${E(fmtDate(date))}</span></div>
        </div>
        <div class="box accept">
          <div class="lab">Accepted by customer</div>
          <p>To confirm your order, please sign, stamp and return this page.</p>
          <div class="line"></div><div class="cap"><span>Signature</span></div>
          <div class="line" style="width:60%"></div><div class="cap" style="width:60%"><span>Name &amp; designation</span><span>Date</span></div>
          <div class="stamp">Company<br>stamp</div>
        </div>
      </div>
      <div class="contact">Questions about this quotation? Call ${E(by || "us")} on (65) 6743 4039 or email sales@omprotools.com.sg</div>
      </div>`;
  }

  function render(q) {
    const doc = q.doc;
    const tot = C.quoteTotals(doc);
    const nums = C.numbering(doc);
    const qno = q.qt_doc_no || `DRAFT ${q.id}`;
    // Once in AutoCount it keeps the date it was saved, as AutoCount does,
    // however often it is printed.
    const date = q.qt_doc_no && q.saved_at ? new Date(String(q.saved_at).replace(" ", "T")) : new Date();
    const valid = new Date(date.getTime() + (Number(doc.terms.validDays) || 30) * 86400000);
    const c = doc.customer;
    const attn = [c.attn && `<span><b>Attn</b>${E(c.attn)}</span>`, c.tel && `<span><b>Tel</b>${E(c.tel)}</span>`, c.email && `<span><b>Email</b>${E(String(c.email).split(/\s*[;,]\s*/).filter(Boolean).join("; "))}</span>`].filter(Boolean).join("");

    // The footer and, from page 2, a running header - in the page margins, so
    // they land on every page however the content breaks.
    const cust = C.customerName(c).replace(/["\\]/g, "'");
    document.getElementById("page-boxes").textContent = `
      @page { @bottom-left { content: "Outboard & Marine Pte Ltd  ·  (65) 6743 4039  ·  sales@omprotools.com.sg"; font: 7pt "Segoe UI", Arial, sans-serif; color: #7b8698; }
              @bottom-right { content: "${qno}  ·  Page " counter(page) " of " counter(pages); font: 7pt "Segoe UI", Arial, sans-serif; color: #7b8698; }
              @top-right { content: "QUOTATION  ·  ${qno}  ·  ${cust}"; font: 700 7.5pt "Segoe UI", Arial, sans-serif; color: #16294a; } }
      @page :first { @top-right { content: none; } }`;
    document.title = `${qno} ${C.customerName(c)}`.trim();

    const body = doc.groups.map((g, gi) => (C.isPackage(g) ? groupCard : flatList)(doc, g, gi, nums[gi], tot)).join("");

    document.getElementById("sheet").innerHTML = `
      <div class="lh">
        <div class="lh-co">
          <img class="lh-logo" src="./img/om-letterhead.png" alt="Outboard &amp; Marine Pte Ltd">
          <div class="co-addr">9 Kaki Bukit Road 1, #01-03, Eunos Technolink, Singapore 415938<br>
            Tel (65) 6743 4039 &nbsp;·&nbsp; Fax (65) 6748 2031 &nbsp;·&nbsp; sales@omprotools.com.sg<br>
            www.gardenequipment.com.sg &nbsp;·&nbsp; GST Reg. No. M2-0009392-5 &nbsp;·&nbsp; Co. Reg. No. 196800629G</div>
        </div>
        <div class="lh-title"><h1>QUOTATION</h1><div class="qno">${E(qno)}</div>
          ${q.qt_doc_no ? "" : `<div class="draft-mark">DRAFT - NOT YET IN AUTOCOUNT</div>`}</div>
      </div>
      <div class="band"></div>
      <div class="parties">
        <div class="card">
          <div class="lab">Prepared for</div>
          <div class="cust-name">${E(C.customerName(c) || "-")}</div>
          <div class="cust-addr">${(c.addr || []).filter((a) => String(a).trim()).map(E).join("<br>")}</div>
          <div class="cust-attn">${attn}</div>
        </div>
        <div class="card">
          <div class="lab">Quotation details</div>
          <dl class="kv">
            <dt>Quotation no.</dt><dd>${E(qno)}</dd>
            <dt>Date</dt><dd>${E(fmtDate(date))}</dd>
            <dt>Valid until</dt><dd>${E(fmtDate(valid))} <small>(${doc.terms.validDays} days)</small></dd>
            <dt>Customer ID</dt><dd>${E(c.code || "-")}</dd>
            <dt>Prepared by</dt><dd>${E(q.created_by || "-")}</dd>
          </dl>
        </div>
      </div>
      <p class="intro">${E(doc.intro || "Thank you for your enquiry. We are pleased to offer the following, with photos and details of each item for your review.")}</p>
      ${tot.pickOne ? glance(doc, tot) : ""}
      ${body || `<div class="status">Nothing on this quotation yet.</div>`}
      ${totalsBlock(doc, tot)}
      ${closing(doc, q, valid, date)}`;
  }

  async function main() {
    const id = new URLSearchParams(location.search).get("id");
    try {
      // The app's sign-in, as app.js sends it, for the day logins are on.
      let token = "";
      try { token = localStorage.getItem("om_token") || ""; } catch (_) {}
      const r = await fetch(`/api/sales-quotes/${encodeURIComponent(id || "")}`,
        token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
      const q = await r.json();
      if (!r.ok) throw new Error(q.error || "Could not read the quotation.");
      render(q);
    } catch (e) {
      document.getElementById("sheet").innerHTML = `<div class="status">${E(e.message)}</div>`;
    }
  }
  document.getElementById("print").addEventListener("click", () => window.print());
  document.getElementById("back").addEventListener("click", () => { window.close(); if (history.length > 1) history.back(); else location.href = "./"; });
  main();
})();
