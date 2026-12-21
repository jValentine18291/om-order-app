// STOCK WATCH, on the Purchaser card (John, 21 Dec 2026).
//
// The purchasing dashboard that ran on its own at :8446 (repo om-purchaser-app,
// public/app.js), brought into this app: Low stock, Top 100 sold, Discontinue
// candidates ("Dormant" on the tab, to fit a phone), Overview and Item search.
// Same reports and the same figures - the server's /api/stock-watch/* answer
// exactly what :8446's /api/* did - drawn as rows a phone can read instead of
// a nine-column table. The printed report keeps the table (stock-report.html).
//
// Read-only. Nothing here changes AutoCount or the app's own records.
//
// Loaded after app.js, and uses its api(), $, escapeHtml and showScreen.

(function () {
  "use strict";

  const sw = {
    tab: "low",
    cover: 2,
    months: 12,
    rankBy: "qty",
    scope: "parts",
    brand: "",
    netOnOrder: true,
    quiet: "12",
    low: [], top: [], dead: [], deadMeta: null, overview: null, search: null,
    shown: 0,          // how many Dormant rows are drawn so far
    open: "",          // the part whose detail is showing
    seq: 0,            // the newest load; older answers are thrown away
    brandsFor: null,   // the scope the brand list was built for
  };
  const PAGE = 150;    // Dormant runs to thousands of rows; draw them in pages

  const num = new Intl.NumberFormat("en-SG", { maximumFractionDigits: 0 });
  const money = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD", maximumFractionDigits: 0 });
  // A $0.35 washer is "$0" in whole dollars.
  const unitMoney = new Intl.NumberFormat("en-SG", { style: "currency", currency: "SGD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const esc = (v) => escapeHtml(v == null ? "" : String(v));
  const q = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");

  // ---- Small pieces -------------------------------------------------------

  function shortDate(iso) {
    return new Date(iso + "T00:00:00").toLocaleDateString("en-SG", { day: "2-digit", month: "short", year: "2-digit" });
  }
  // Greyed once a part has been quiet for more than six months - worth a
  // second look before reordering.
  function lastSold(iso) {
    if (!iso) return `<span class="sw-stale">never sold</span>`;
    const months = (Date.now() - new Date(iso + "T00:00:00").getTime()) / (1000 * 60 * 60 * 24 * 30.44);
    return months > 6 ? `<span class="sw-stale">last sold ${shortDate(iso)}</span>` : `last sold ${shortDate(iso)}`;
  }
  // Stock on an open purchase order. With "Deduct on order", any of it on a PO
  // older than six months is not deducted, and is marked *.
  function onOrder(r) {
    if (!r.onOrder) return "";
    const stale = r.onOrder - (r.onOrderRecent || 0);
    const star = sw.netOnOrder && stale > 0 ? "*" : "";
    return `<span class="sw-pill sw-ord">${num.format(r.onOrder)}${star} on order</span>`;
  }
  function coverPill(r) {
    if (r.outOfStock) return `<span class="sw-pill sw-out">Out</span>`;
    const m = r.monthsCover < 0.1 ? "<0.1" : r.monthsCover.toFixed(1);
    return `<span class="sw-pill sw-low">${m} mth</span>`;
  }
  function textMatch(r, term) {
    return !term ||
      r.itemCode.toLowerCase().includes(term) ||
      String(r.description || "").toLowerCase().includes(term) ||
      String(r.desc2 || "").toLowerCase().includes(term);
  }
  function rowHead(r, right) {
    return `
      <div class="sw-top"><span class="sw-code">${esc(r.itemCode)}</span>${right || ""}</div>
      <div class="sw-desc">${esc(r.description)}</div>
      ${r.desc2 ? `<div class="sw-model">${esc(r.desc2)}</div>` : ""}`;
  }
  const detailSlot = (code) => sw.open === code ? `<div class="sw-detail" data-detail="${escapeAttr(code)}">Reading AutoCount…</div>` : "";

  // ---- The five tabs ------------------------------------------------------

  function renderLow() {
    const term = $("sw-filter").value.trim().toLowerCase();
    const rows = sw.low.filter((r) => textMatch(r, term));
    $("sw-list").innerHTML = rows.length ? rows.map((r) => `
      <div class="sw-row" data-code="${escapeAttr(r.itemCode)}">
        ${rowHead(r, coverPill(r))}
        <div class="sw-facts">${num.format(r.balance)} in stock ${onOrder(r)} · sold ${num.format(r.qtySold)} in 12m · ${lastSold(r.lastSold)}</div>
        <div class="sw-order">Order 6 mth <strong>${num.format(r.suggestedOrder)}</strong></div>
        ${detailSlot(r.itemCode)}
      </div>`).join("") : `<p class="sw-empty">Nothing below the threshold.</p>`;
    $("sw-explain").textContent =
      "Cover is stock divided by the last 12 months' average sales: 40 in stock selling 20 a month is 2 months. " +
      "Out of stock first. Order 6 mth is what to buy for six months at that rate, less what is on the shelf. " +
      (sw.netOnOrder
        ? "It deducts stock on purchase orders raised in the last 6 months; older open POs are marked * and not deducted."
        : "It does NOT deduct what is already on order - check the on-order figure before raising a PO.");
  }

  function renderTop() {
    const term = $("sw-filter").value.trim().toLowerCase();
    const rows = sw.top.filter((r) => textMatch(r, term));
    $("sw-list").innerHTML = rows.length ? rows.map((r) => `
      <div class="sw-row" data-code="${escapeAttr(r.itemCode)}">
        <div class="sw-rank">${r.rank}</div>
        ${rowHead(r, `<span class="sw-metric">${sw.rankBy === "value" ? money.format(r.salesValue) : num.format(r.qtySold) + " sold"}</span>`)}
        <div class="sw-facts">${r.balance <= 0 ? `<span class="sw-pill sw-out">Out</span>` : num.format(r.balance) + " in stock"}</div>
        ${detailSlot(r.itemCode)}
      </div>`).join("") : `<p class="sw-empty">No sales in this period.</p>`;
    $("sw-explain").textContent =
      `Ranked by ${sw.rankBy === "value" ? "sales value" : "quantity sold"} over the last ${sw.months} months, ` +
      "from delivery orders, cash sales and invoices, credit notes netted off. Only parts sold since 1 Jan 2024.";
  }

  // Valued at selling price where AutoCount has one, else at purchase cost -
  // and a row valued at cost says so.
  function valueText(r) {
    if (!r.stockValue) return `<span class="sw-stale">no price or cost</span>`;
    if (r.valueBasis === "cost") return `${money.format(r.stockValue)} <span class="sw-basis" title="At purchase cost ${unitMoney.format(r.unitValue)} each">cost</span>`;
    return money.format(r.stockValue);
  }

  function renderDead(more) {
    const term = $("sw-filter").value.trim().toLowerCase();
    const rows = sw.dead.filter((r) => textMatch(r, term));
    if (!more) sw.shown = Math.min(PAGE, rows.length);
    const page = rows.slice(0, sw.shown);
    const m = sw.deadMeta;
    $("sw-list").innerHTML = (m ? `
      <div class="sw-figs">
        <div><strong>${num.format(m.totalCount)}</strong><span>parts listed</span></div>
        <div><strong>${money.format(m.totalValue)}</strong><span>total value</span></div>
      </div>` : "") +
      (page.length ? page.map((r) => `
        <div class="sw-row" data-code="${escapeAttr(r.itemCode)}">
          ${rowHead(r, `<span class="sw-metric">${valueText(r)}</span>`)}
          <div class="sw-facts">${num.format(r.balance)} in stock · ${lastSold(r.lastSold)}</div>
          ${detailSlot(r.itemCode)}
        </div>`).join("") : `<p class="sw-empty">Nothing has gone quiet for that long.</p>`) +
      (rows.length > sw.shown
        ? `<button type="button" class="btn-secondary sw-more" id="sw-more">Show ${num.format(Math.min(PAGE, rows.length - sw.shown))} more of ${num.format(rows.length - sw.shown)}</button>`
        : "");
    $("sw-explain").textContent =
      "Stock on the shelf with no sale in the chosen time, highest value first - the parts worth asking \"do we still stock this?\" about. " +
      (m ? `Value uses the selling price where AutoCount has one (${num.format(m.atPriceCount)} parts) and the last purchase cost otherwise (${num.format(m.atCostCount)}), so the total mixes retail and cost.` +
           (m.unvaluedCount ? ` ${num.format(m.unvaluedCount)} parts have neither and count as zero.` : "") : "");
  }

  function renderOverview() {
    const d = sw.overview;
    if (!d) { $("sw-list").innerHTML = ""; return; }
    const ch = d.revenue.rolling.changePct;
    const now = new Date();
    const curYear = now.getFullYear(), curHalf = now.getMonth() < 6 ? 1 : 2;
    const maxH = Math.max(1, ...d.revenue.halves.map((h) => h.revenue));
    const maxB = Math.max(1, ...d.stock.byBrand.map((b) => b.valueAtCost));
    $("sw-list").innerHTML = `
      <div class="sw-figs sw-figs-3">
        <div><strong>${money.format(d.stock.totalValue)}</strong><span>stock at cost</span></div>
        <div><strong>${money.format(d.revenue.rolling.last12)}</strong><span>sales, last 12 months</span></div>
        <div><strong class="${ch == null ? "" : ch >= 0 ? "sw-up" : "sw-down"}">${ch == null ? "&mdash;" : (ch >= 0 ? "+" : "") + ch.toFixed(1) + "%"}</strong><span>vs previous 12 months</span></div>
      </div>
      <p class="nsm-hint">Stock is valued at the last cost AutoCount recorded for each part, not at selling price.
        ${num.format(d.stock.totalItems - d.stock.unvalued)} of ${num.format(d.stock.totalItems)} items in stock have a cost on record; the other ${num.format(d.stock.unvalued)} count as zero.</p>
      <h3 class="sw-h">Sales by half-year</h3>
      <div class="sw-trend">${d.revenue.halves.map((h) => {
        const partial = h.year === curYear && h.half === curHalf;
        return `<div class="sw-tcol${partial ? " sw-partial" : ""}" title="${partial ? "So far - this half-year is still running" : ""}">
          <span class="sw-tamt">${Math.round(h.revenue / 1000)}k</span>
          <span class="sw-tbar" style="height:${Math.max(1, (h.revenue / maxH) * 100)}%"></span>
          <span class="sw-tlbl">${String(h.year).slice(2)} H${h.half}${partial ? "*" : ""}</span></div>`;
      }).join("")}</div>
      <p class="nsm-hint">* this half-year is still running.</p>
      <h3 class="sw-h">Stock value by brand</h3>
      <div class="sw-table">${d.stock.byBrand.map((b) => `
        <div class="sw-brow"><span class="sw-bname">${esc(b.brand)}<small>${num.format(b.items)} items</small></span>
          <span class="sw-bval">${money.format(b.valueAtCost)}</span>
          <span class="sw-share"><span style="width:${Math.max(1, (b.valueAtCost / maxB) * 100)}%"></span></span></div>`).join("")}</div>
      <h3 class="sw-h">Stock adjustments by year</h3>
      <p class="nsm-hint">Stock written up or down outside buying and selling - stock-takes, corrections, damage. Negative means value written off. This shows the size, not the cause.</p>
      <div class="sw-table">${d.adjustments.map((r) => `
        <div class="sw-brow"><span class="sw-bname">${r.year}<small>${num.format(r.lines)} lines · +${num.format(r.unitsUp)} / -${num.format(r.unitsDown)} units</small></span>
          <span class="sw-bval ${r.valueImpact < 0 ? "sw-down" : ""}">${money.format(r.valueImpact)}</span></div>`).join("")}</div>`;
    $("sw-explain").textContent = "";
  }

  function coverText(r) {
    if (!r.hasDemand) return "";
    if (r.monthsCover <= 0) return `<span class="sw-pill sw-out">Out</span>`;
    return `<span class="sw-pill sw-low">${r.monthsCover > 99 ? "99+" : r.monthsCover.toFixed(1)} mth</span>`;
  }
  function renderSearch() {
    const d = sw.search;
    if (!d) {
      $("sw-list").innerHTML = `<p class="sw-empty">Type a part number or description above.</p>`;
    } else if (!d.rows.length) {
      $("sw-list").innerHTML = `<p class="sw-empty">Nothing in AutoCount matches "${esc(d.term)}".</p>`;
    } else {
      $("sw-list").innerHTML = d.rows.map((r) => `
        <div class="sw-row" data-code="${escapeAttr(r.itemCode)}">
          ${rowHead(r, coverText(r))}
          ${(!r.isActive || !r.isStockControlled) ? `<div class="sw-flags">${!r.isActive ? `<span class="sw-flag">inactive</span>` : ""}${!r.isStockControlled ? `<span class="sw-flag">not stock</span>` : ""}</div>` : ""}
          <div class="sw-facts">${num.format(r.balance)} in stock ${onOrder(r)}${r.shelf ? ` · shelf ${esc(r.shelf)}` : ""}</div>
          <div class="sw-facts">sold ${num.format(r.qtySold)} in 12m · ${lastSold(r.lastSold)}</div>
          ${r.isStockControlled && r.hasDemand ? `<div class="sw-order">Order 6 mth <strong>${num.format(r.suggestedOrder)}</strong></div>`
            : `<div class="sw-order sw-stale">${!r.isStockControlled ? "not a stock item" : "no sales in 12 months"}</div>`}
          ${detailSlot(r.itemCode)}
        </div>`).join("");
    }
    $("sw-explain").textContent = "Any item in AutoCount, sold or not. Shelf, stock, what is on order, sales in the last 12 months and what to order.";
  }

  const RENDER = { low: renderLow, top: renderTop, dead: renderDead, overview: renderOverview, search: renderSearch };
  function render() { RENDER[sw.tab](); fillOpenDetail(); }

  // ---- Reading ------------------------------------------------------------

  function showError(msg) {
    const el = $("sw-error");
    el.style.display = msg ? "block" : "none";
    el.textContent = msg || "";
  }
  function loading(on) {
    if (on) $("sw-list").innerHTML = `<p class="sw-empty">Reading AutoCount…</p>`;
  }

  async function loadBrands() {
    if (sw.brandsFor === sw.scope) return;
    const d = await api(`/api/stock-watch/brands?scope=${sw.scope}`);
    sw.brandsFor = sw.scope;
    // A brand that is not in the new scope falls back to All brands.
    if (!d.rows.some((r) => r.brand === sw.brand)) sw.brand = "";
    $("sw-brand").innerHTML = `<option value="">All brands</option>` +
      d.rows.map((r) => `<option value="${escapeAttr(r.brand)}">${esc(r.brand)}</option>`).join("");
    $("sw-brand").value = sw.brand;
  }

  async function loadSummary() {
    const s = await api(`/api/stock-watch/summary?${q({ cover: sw.cover, scope: sw.scope, brand: sw.brand })}`);
    $("sw-stat-tracked").textContent = num.format(s.partsTracked);
    $("sw-stat-out").textContent = num.format(s.outOfStock);
    $("sw-stat-low").textContent = num.format(s.runningLow);
  }

  const LOAD = {
    low: async () => { sw.low = (await api(`/api/stock-watch/low-stock?${q({ cover: sw.cover, scope: sw.scope, net: sw.netOnOrder ? "on" : "off", brand: sw.brand })}`)).rows; },
    top: async () => { sw.top = (await api(`/api/stock-watch/top-sellers?${q({ months: sw.months, rank: sw.rankBy, scope: sw.scope, brand: sw.brand })}`)).rows; },
    dead: async () => { const d = await api(`/api/stock-watch/discontinue-candidates?${q({ quiet: sw.quiet, scope: sw.scope, brand: sw.brand })}`); sw.dead = d.rows; sw.deadMeta = d; },
    overview: async () => { sw.overview = await api(`/api/stock-watch/overview?${q({ scope: sw.scope, brand: sw.brand })}`); },
  };

  async function load() {
    const my = ++sw.seq;
    showError("");
    showControls();
    if (sw.tab === "search") { render(); return; }
    loading(true);
    try {
      await loadBrands().catch(() => {});   // a stale brand list beats a broken screen
      await Promise.all([loadSummary(), LOAD[sw.tab]()]);
      if (my !== sw.seq) return;           // the filters changed while this was out
      render();
    } catch (e) {
      if (my !== sw.seq) return;
      $("sw-list").innerHTML = "";
      showError(`${e.message} AutoCount may be busy - try Refresh in a minute.`);
    }
  }

  async function runSearch() {
    const term = $("sw-search").value.trim();
    if (term.length < 2) { sw.search = null; render(); return; }
    const my = ++sw.seq;
    showError("");
    loading(true);
    try {
      const d = await api(`/api/stock-watch/search?${q({ q: term })}`);
      if (my !== sw.seq) return;
      sw.search = d;
      render();
    } catch (e) {
      if (my === sw.seq) { $("sw-list").innerHTML = ""; showError(e.message); }
    }
  }

  // Only the controls the tab on screen uses.
  function showControls() {
    document.querySelectorAll("#screen-stock [data-for]").forEach((el) => {
      el.style.display = el.dataset.for.split(" ").includes(sw.tab) ? "" : "none";
    });
    document.querySelectorAll("#sw-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.swtab === sw.tab));
  }

  // ---- One part, tapped open ---------------------------------------------
  // Its facts and two years of monthly sales, under the row - no popup to
  // close on a phone. Tap again to fold it away.
  async function fillOpenDetail() {
    const slot = document.querySelector("#sw-list .sw-detail");
    if (!slot) return;
    const code = slot.dataset.detail;
    try {
      const d = await api(`/api/stock-watch/item/${encodeURIComponent(code)}`);
      if (sw.open !== code || !slot.isConnected) return;
      if (d.error) { slot.textContent = "AutoCount has no more on this part."; return; }
      // AutoCount only has the months something sold. Every month of the last
      // 24 gets a bar - an empty one when nothing went out - so the bars are
      // evenly spaced in time and a quiet spell looks quiet.
      const sold = Object.fromEntries(d.history.map((h) => [h.month, h.qtyOut]));
      const now = new Date();
      const months = [];
      for (let k = 23; k >= 0; k--) {
        const m = new Date(now.getFullYear(), now.getMonth() - k, 1);
        const key = `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, "0")}`;
        months.push({ month: key, qtyOut: sold[key] || 0 });
      }
      const max = Math.max(1, ...months.map((h) => h.qtyOut));
      slot.innerHTML = `
        <dl class="sw-dl">
          <dt>In stock</dt><dd>${num.format(d.balance)} ${esc(d.uom || "")}</dd>
          <dt>Brand</dt><dd>${esc(d.brand || "—")}</dd>
          <dt>Model</dt><dd>${esc(d.desc2 || "—")}</dd>
          <dt>Item type</dt><dd>${esc(d.itemType || "not tagged")}</dd>
        </dl>
        <div class="sw-hist-h">Sold per month</div>
        <div class="sw-hist">${months.map((h) =>
          `<span class="${h.qtyOut ? "" : "sw-zero"}" style="height:${h.qtyOut ? Math.max(3, (h.qtyOut / max) * 100) : 1}%" title="${esc(h.month)}: ${num.format(h.qtyOut)}">${h.month.endsWith("-01") ? `<i>${h.month.slice(0, 4)}</i>` : ""}</span>`).join("")}</div>`;
    } catch (e) {
      if (slot.isConnected) slot.textContent = e.message;
    }
  }

  $("sw-list").addEventListener("click", (e) => {
    if (e.target.closest("#sw-more")) { sw.shown += PAGE; renderDead(true); fillOpenDetail(); return; }
    if (e.target.closest(".sw-detail")) return;   // reading the chart is not a tap to close
    const row = e.target.closest(".sw-row[data-code]");
    if (!row) return;
    sw.open = sw.open === row.dataset.code ? "" : row.dataset.code;
    if (sw.tab === "dead") { renderDead(true); fillOpenDetail(); } else render();
  });

  // ---- Wiring -------------------------------------------------------------

  document.querySelectorAll("#sw-tabs button").forEach((b) => b.addEventListener("click", () => {
    if (sw.tab === b.dataset.swtab) return;
    sw.tab = b.dataset.swtab;
    sw.open = "";
    $("sw-filter").value = "";
    load();
  }));
  const onChange = (id, apply) => $(id).addEventListener("change", (e) => { apply(e.target.value); sw.open = ""; load(); });
  onChange("sw-scope", (v) => { sw.scope = v; });
  onChange("sw-brand", (v) => { sw.brand = v; });
  onChange("sw-cover", (v) => { sw.cover = Number(v); });
  onChange("sw-months", (v) => { sw.months = Number(v); });
  onChange("sw-quiet", (v) => { sw.quiet = v; });
  function segmented(id, apply) {
    $(id).querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      $(id).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
      apply(b);
      load();
    }));
  }
  segmented("sw-net", (b) => { sw.netOnOrder = b.dataset.net === "on"; });
  segmented("sw-rank", (b) => { sw.rankBy = b.dataset.rank; });
  $("sw-filter").addEventListener("input", () => { if (sw.tab !== "search" && sw.tab !== "overview") render(); });
  $("sw-search").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); runSearch(); } });
  $("sw-search").addEventListener("search", runSearch);

  // Refresh: the server forgets its five-minute copy, then reads AutoCount again.
  $("sw-refresh").addEventListener("click", async () => {
    try { await api("/api/stock-watch/refresh", { method: "POST" }); } catch (_) {}
    sw.brandsFor = null;
    if (sw.tab === "search") runSearch(); else load();
    swCardCounts();
  });

  // The printed A4 report, for whichever list is on screen. Its own page, as
  // on :8446, so it prints the full table rather than the phone rows.
  $("sw-print").addEventListener("click", () => {
    const base = { scope: sw.scope, brand: sw.brand };
    const p = sw.tab === "low" ? { type: "low", cover: sw.cover, net: sw.netOnOrder ? "on" : "off", ...base }
            : sw.tab === "top" ? { type: "top", months: sw.months, rank: sw.rankBy, ...base }
            : { type: "dead", quiet: sw.quiet, ...base };
    window.open(`./stock-report.html?${q(p)}`, "_blank");
  });

  // Opened from the Purchaser card.
  window.enterStockWatch = function () {
    showScreen("stock");
    load();
  };

  // The counts on the Purchaser card's Stock Watch button: out of stock and
  // running low, spare parts, two months of cover - what the screen opens on.
  window.swCardCounts = async function () {
    const sub = $("sw-card-sub");
    if (!sub) return;
    try {
      const s = await api(`/api/stock-watch/summary?${q({ cover: 2, scope: "parts", brand: "" })}`);
      sub.innerHTML = `<span class="sw-pill sw-out">${num.format(s.outOfStock)} out</span> <span class="sw-pill sw-low">${num.format(s.runningLow)} low</span>`;
    } catch (_) {
      sub.textContent = "Low stock, top 100 sold, discontinue list, item search";
    }
  };
})();
