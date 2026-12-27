// THE QUOTATION BUILDER, on the Sales card (John, 21 Dec 2026).
//
// "We can add units/parts and add notes to each unit/part" - and print the
// quotation in the new design. The quotation is one list. "Add item" opens a
// window: an individual item or a package, found, filled in, and only then
// added; tapping a line opens the same window on it (John, 23 Dec 2026). Every
// item has a note box: each line of it prints under the item, the way OM's
// AutoCount quotations already carry "(Ex-stock available)".
//
// A draft lives in the app only (salesQuotes.js). "Save to AutoCount" shows it
// as AutoCount would hold it, and one more tap makes it a real QT; after that
// it is shown here and can no longer be changed here.
// Prices, numbering and totals come from quote-calc.js, shared with the
// server and the printed quotation.
//
// Loaded after app.js: uses its api(), $, escapeHtml, escapeAttr, toast,
// showScreen, userName and confirmAction.
(function () {
  "use strict";
  const C = window.QuoteCalc;
  const esc = (v) => escapeHtml(v == null ? "" : String(v));
  const at = (v) => escapeAttr(v == null ? "" : String(v));
  const money = (n) => (Number(n) || 0).toLocaleString("en-SG", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const sq = {
    id: null, doc: null, status: "DRAFT", qtDocNo: "",
    timer: null, saving: false, again: false,
    fold: {},            // which of Warranty and Other terms is unfolded
    hints: {},           // code -> what it was last quoted at
  };

  const hdrs = () => ({ "Content-Type": "application/json", "X-OM-User": userName() });

  // ---- The list on the Sales card -----------------------------------------

  window.sqRenderList = async function () {
    const box = $("sq-list");
    if (!box) return;
    try {
      const { quotes } = await api("/api/sales-quotes");
      if (!quotes.length) {
        box.innerHTML = `<p class="nsm-hint">None yet. "New Quotation" starts one; it is saved as you go.</p>`;
        return;
      }
      box.innerHTML = quotes.map((q) => `
        <button type="button" class="sq-li" data-sq="${q.id}">
          <span class="sq-li-top"><strong>${esc(q.customer || "No customer yet")}</strong>
            <span class="sq-pill ${q.status === "DRAFT" ? "sq-draft" : "sq-ac"}">${q.status === "DRAFT" ? "Draft" : esc(q.qt_doc_no || "Saving…")}</span></span>
          <span class="sq-li-sub">S$ ${money(q.total)}${q.template === "packages" ? " (the dearest package, customer picks one)" : ""}</span>
          <span class="sq-li-sub">${esc(q.updated_by || q.created_by || "")} · ${esc(String(q.updated_at || "").slice(0, 16))}</span>
        </button>`).join("");
    } catch (e) {
      box.innerHTML = `<p class="nsm-hint">${esc(e.message)}</p>`;
    }
  };
  document.addEventListener("click", (e) => {
    const b = e.target.closest("#sq-list .sq-li");
    if (b) sqOpen(Number(b.dataset.sq));
  });

  // ---- Starting and opening -----------------------------------------------

  window.sqNew = async function () {
    try {
      const q = await api("/api/sales-quotes", {
        method: "POST", headers: hdrs(),
        body: JSON.stringify({ doc: { terms: { warranties: [] }, groups: [] } }),
      });
      load(q);
      showScreen("sq");
      render();
      setTimeout(() => { const c = $("sq-cust-q"); if (c) c.focus(); }, 50);
    } catch (e) { toast(e.message, "err"); }
  };

  async function sqOpen(id) {
    try {
      load(await api(`/api/sales-quotes/${id}`));
      showScreen("sq");
      render();
    } catch (e) { toast(e.message, "err"); }
  }
  window.sqOpen = sqOpen;

  function load(q) {
    clearTimeout(sq.timer);
    sq.id = q.id; sq.doc = q.doc; sq.status = q.status; sq.qtDocNo = q.qt_doc_no || "";
    sq.savedBy = q.saved_by || ""; sq.savedAt = q.saved_at || ""; sq.savingOn = !!q.saving_on; sq.seen = "";
    sq.fold = {};
  }

  // ---- Saving, as it is typed ----------------------------------------------

  function changed() {
    $("sq-saved").textContent = "Not saved yet…";
    clearTimeout(sq.timer);
    sq.timer = setTimeout(save, 700);
    sq.seen = "";
    const run = $("sq-actest");       // a check of what it was before the change
    if (run) run.innerHTML = "";
    totals();
  }
  async function save() {
    if (sq.status !== "DRAFT") return;
    if (sq.saving) { sq.again = true; return; }
    sq.saving = true;
    try {
      await api(`/api/sales-quotes/${sq.id}`, { method: "PUT", headers: hdrs(), body: JSON.stringify({ doc: sq.doc }) });
      $("sq-saved").textContent = "Saved";
    } catch (e) {
      $("sq-saved").textContent = "Not saved: " + e.message;
    } finally {
      sq.saving = false;
      if (sq.again) { sq.again = false; save(); }
    }
  }
  async function saveNow() {
    clearTimeout(sq.timer);
    await save();
  }

  // ---- Drawing -------------------------------------------------------------

  function render() {
    const d = sq.doc;
    title();
    if (sq.status !== "DRAFT") { $("sq-saved").textContent = ""; $("sq-body").innerHTML = lockedHtml(); totals(); return; }
    $("sq-saved").textContent = "Saved";
    $("sq-body").innerHTML = `
      ${customerHtml()}
      <div class="sq-sec sq-list-sec"><h3>Items</h3>
        ${linesHtml()}
        <button type="button" class="btn-primary sq-additem" data-act="add">+ Add item</button>
        ${openRun().length ? `<button type="button" class="btn-secondary sq-addsub" data-act="add-sub">Subtotal the items above</button>` : ""}
      </div>
      <div class="sq-sec"><h3>Totals</h3><div id="sq-totals"></div></div>
      ${warrantyHtml()}
      ${termsHtml()}
      <div class="sq-actions">
        <button type="button" class="btn-primary" data-act="print">Preview and print</button>
        <button type="button" class="btn-secondary" data-act="actest">${sq.savingOn ? "Save to AutoCount…" : "AutoCount test run"}</button>
        <div id="sq-actest"></div>
        <button type="button" class="btn-secondary sq-del" data-act="delete">Delete this draft</button>
      </div>
      <p class="nsm-hint">${sq.savingOn ? "Saved in the app as you type. \"Save to AutoCount\" shows you what will go in first, and asks." : "Saved in the app as you type. The test run only looks: nothing is saved to AutoCount."}</p>`;
    totals();
  }

  function title() {
    const name = C.customerName(sq.doc.customer);
    $("sq-title").textContent = name ? `Quotation · ${name}` : "New quotation";
  }

  // In AutoCount: to look at and print. Changes are made in AutoCount, whose
  // copy is the real one from here on.
  function lockedHtml() {
    const d = sq.doc, c = d.customer, nums = C.numbering(d), per = C.quoteTotals(d).groups;
    const line = (it, no) => `<tr class="item"><td>${esc(no)}</td><td><code>${esc(it.code)}</code><br>${esc(it.name)}${it.notes ? `<div class="sq-lk-note">${esc(it.notes).replace(/\n/g, "<br>")}</div>` : ""}</td>
      <td>${it.qty} ${esc(it.uom)}</td><td>${it.kind === "free" ? "FREE" : money(C.lineAmount(it))}${it.kind === "optional" ? "<br>optional" : ""}</td></tr>`;
    return `${sq.status === "SENDING"
      ? `<div class="sq-ac-warn"><strong>Being saved to AutoCount.</strong> Open it again in a minute to see its number. Do not make it again.</div>`
      : `<div class="sq-ac-ok sq-lk"><strong>In AutoCount as ${esc(sq.qtDocNo)}</strong>${sq.savedBy ? `Saved by ${esc(sq.savedBy)}, ${esc(sq.savedAt.slice(0, 16))}. ` : ""}To change it, change it in AutoCount.</div>`}
      <div class="sq-sec"><h3>Customer</h3><div class="sq-cust"><strong>${esc(C.customerName(c))}</strong> <span class="sq-code">${esc(c.code)}</span>
        ${c.addr.length ? `<div class="sq-addr">${c.addr.map(esc).join("<br>")}</div>` : ""}
        ${[c.attn, c.tel, c.email].filter(Boolean).length ? `<div class="sq-addr">${[c.attn, c.tel, c.email].filter(Boolean).map(esc).join(" · ")}</div>` : ""}</div></div>
      <div class="sq-sec"><h3>Items</h3>${d.groups.map((g, gi) => `${C.isPackage(g) ? `<div class="sq-lk-pkg">${pkgName(gi)}</div>` : ""}
        <div class="sq-ac-lines sq-lk-lines"><table><tbody>${g.items.map((it, ii) => line(it, nums[gi][ii])).join("")}
        ${C.hasSubtotal(d.groups, gi) ? `<tr class="sub"><td></td><td>${subName(g)}</td><td></td><td>${money(per[gi].sub)}</td></tr>` : ""}</tbody></table></div>`).join("")}</div>
      <div class="sq-sec"><h3>Totals</h3><div id="sq-totals"></div></div>
      ${sq.status === "SENDING" ? "" : `<div class="sq-actions"><button type="button" class="btn-primary" data-act="print">Preview and print</button></div>`}`;
  }

  function customerHtml() {
    const c = sq.doc.customer;
    if (!c.name) {
      return `<div class="sq-sec"><h3>Customer</h3>
        <div class="field"><span class="q-box"><input id="sq-cust-q" type="text" autocomplete="off" placeholder="Search AutoCount customers…" /><button type="button" class="q-x" aria-label="Clear search"></button></span></div>
        <div class="company-suggest" id="sq-cust-sug"></div></div>`;
    }
    return `<div class="sq-sec"><h3>Customer <button type="button" class="sq-link" data-act="cust-change">Change</button></h3>
      <div class="sq-cust"><strong>${esc(c.name)}</strong>${c.code ? ` <span class="sq-code">${esc(c.code)}</span>` : ""}
        ${c.addr.length && !C.isCash(c) ? `<div class="sq-addr">${c.addr.map(esc).join("<br>")}</div>` : ""}</div>
      ${C.isCash(c) ? `<div class="field sq-cash"><label>Person or company name</label>
        <input type="text" data-c="cash" value="${at(c.cash)}" maxlength="75" autocomplete="off" placeholder="e.g. Yen Lee Fireweld Pte Ltd" /></div>
      <div class="field"><label>Address (optional)</label>
        <textarea data-c="addr" rows="3" placeholder="One line each, up to 5">${esc(c.addr.join("\n"))}</textarea></div>` : ""}
      <div class="sq-grid3">
        <div class="field"><label>Attn</label><input type="text" data-c="attn" value="${at(c.attn)}" /></div>
        <div class="field"><label>Tel</label><input type="text" data-c="tel" value="${at(c.tel)}" inputmode="tel" /></div>
        <div class="field"><label>Email</label><input type="text" data-c="email" value="${at(c.email)}" inputmode="email" /></div>
      </div></div>`;
  }

  // ---- The list -------------------------------------------------------------
  // The groups (quote-calc.js) as the lines somebody sees and taps: an
  // individual item, a package, or a subtotal that was asked for.
  function linesOf(groups) {
    return groups.flatMap((g) => (C.isPackage(g) ? [{ pkg: g }]
      : g.items.map((it) => ({ item: it })).concat(g.sub ? [{ sub: true, title: g.title }] : [])));
  }
  function groupsOf(lines) {
    const out = [];
    let run = null;
    for (const l of lines) {
      if (l.pkg) { out.push(l.pkg); run = null; continue; }
      if (!run) out.push(run = { kind: "items", title: "", sub: false, items: [] });
      if (l.item) run.items.push(l.item);
      else { run.sub = true; run.title = l.title; run = null; }
    }
    return C.arrange(out);
  }
  // Individual items at the end that no subtotal has taken in yet.
  function openRun() {
    const last = sq.doc.groups[sq.doc.groups.length - 1];
    return last && !C.isPackage(last) && !last.sub ? last.items : [];
  }
  const pkgName = (gi) => `Package ${C.packageNo(sq.doc.groups, gi)}${sq.doc.groups[gi].title.trim() ? " · " + esc(sq.doc.groups[gi].title) : ""}`;
  const subName = (g) => `Subtotal${g.title.trim() ? " · " + esc(g.title) : ""}`;
  const kindTag = (it) => (it.kind === "free" ? `<span class="sq-pill sq-free">Complimentary</span>` : it.kind === "optional" ? `<span class="sq-pill sq-opt">Optional</span>` : "");
  const thumb = (code) => `<img class="sq-thumb" src="/api/item-image/${encodeURIComponent(code)}" alt="" onerror="this.style.visibility='hidden'" />`;
  const noPrice = (it) => it.kind !== "free" && !(Number(it.price) > 0);

  // One item, in short: what it is, how many at what, and what is said of it.
  function shortHtml(it, no) {
    const w = C.warrantyOf(sq.doc, it), notes = String(it.notes || "").trim();
    return `${thumb(it.code)}
      <span class="sq-l-main"><span class="sq-l-top">${no ? `<span class="sq-no">${esc(no)}</span> ` : ""}<strong>${esc(it.name || it.code)}</strong> ${kindTag(it)}</span>
        <span class="sq-l-sub">${esc(it.code)}</span>
        <span class="sq-l-sub">${esc(it.qty)} ${esc(it.uom)}${it.price > 0 ? ` × ${money(it.price)}` : ""}${w ? ` · Warranty ${w.no}` : ""}</span>
        ${notes ? `<span class="sq-l-note">${esc(notes).replace(/\n/g, "<br>")}</span>` : ""}</span>
      <span class="sq-l-amt">${it.kind === "free" ? "FREE" : noPrice(it) ? `<span class="sq-l-none">No price yet</span>` : money(C.lineAmount(it))}</span>`;
  }

  function linesHtml() {
    const d = sq.doc, nums = C.numbering(d), per = C.quoteTotals(d).groups;
    if (!d.groups.length) return `<p class="nsm-hint">Nothing on it yet.</p>`;
    let at = 0;
    const html = d.groups.map((g, gi) => {
      const sub = `<span>${subName(g)}</span><b>${money(per[gi].sub)}</b>`;
      if (C.isPackage(g)) {
        return `<button type="button" class="sq-line sq-line-pkg" data-line="${at++}"><span class="sq-l-main"><span class="sq-l-top"><span class="sq-gno">${pkgName(gi)}</span></span>
          ${g.items.map((it, ii) => `<span class="sq-l-in">${shortHtml(it, nums[gi][ii])}</span>`).join("")}</span></button>
          <div class="sq-line-sub">${sub}</div>`;
      }
      const items = g.items.map((it, ii) => `<button type="button" class="sq-line" data-line="${at++}">${shortHtml(it, nums[gi][ii])}</button>`).join("");
      // One that was asked for can be renamed or taken off. One that is only
      // there because a package follows goes when the package does.
      return items + (g.sub ? `<button type="button" class="sq-line-sub" data-line="${at++}">${sub}</button>`
        : C.hasSubtotal(d.groups, gi) ? `<div class="sq-line-sub">${sub}</div>` : "");
    }).join("");
    return `<div class="sq-lines">${html}</div><p class="nsm-hint sq-l-hint">Tap a line to change, move or remove it.</p>`;
  }

  // ---- Warranties and payment (John, 22 Dec 2026) --------------------------
  // Below the items, folded (John, 22 Dec 2026: "so as to not crowd the form").
  // So that nobody has to scroll down here first, every item offers all four:
  // choosing one that is not ticked ticks it.
  const itemsWith = (id) => sq.doc.groups.flatMap((g) => g.items).filter((it) => it.warranty === id).length;

  function warrantyHtml() {
    const on = C.activeWarranties(sq.doc);
    const pay = sq.doc.terms.pay;
    return fold("w", "Warranty", on.length ? on.map((w) => `${w.no}: ${w.id === "bat" ? "Battery" : w.label}`).join(" · ") : "None", `
      <p class="nsm-hint sq-w-hint">The ones ticked here are printed. Choosing one on an item ticks it for you.</p>
      ${C.WARRANTIES.map((w) => {
        const a = on.find((x) => x.id === w.id), n = itemsWith(w.id);
        return `<div class="sq-w">
          <label><input type="checkbox" data-w="${w.id}"${a ? " checked" : ""} />
            <span><strong>${esc(w.label)}</strong> <span class="sq-w-on">${esc(w.on)}</span></span>
            ${a ? `<span class="sq-pill sq-w-no">Warranty ${a.no}</span>` : ""}</label>
          ${a ? `<div class="sq-w-sub">${n ? `On ${n} item${n === 1 ? "" : "s"}` : "Not on any item yet"}</div>` : ""}
          <details><summary>Wording</summary><p>${esc(w.text)}</p></details></div>`;
      }).join("")}
    `);
  }

  // One of the two folding sections. Its heading says what is inside, so it
  // can be read without opening it.
  function fold(key, name, summary, body) {
    return `<details class="sq-sec sq-fold" data-fold="${key}"${sq.fold[key] ? " open" : ""}>
      <summary><span class="sq-fold-n">${name}</span><span class="sq-fold-s">${esc(summary)}</span></summary>${body}</details>`;
  }

  function itemWarrantyHtml(it) {
    const on = C.activeWarranties(sq.doc);
    return `<div class="field"><label>Warranty</label><select data-i="warranty">
      <option value="">No warranty</option>
      ${C.WARRANTIES.map((w) => { const a = on.find((x) => x.id === w.id), name = w.id === "bat" ? "battery / charger" : esc(w.label);
        // Just the number (John, 22 Dec 2026); the Warranty section says what each
        // is. One not in use yet has no number, so it is offered by name.
        return `<option value="${w.id}"${it.warranty === w.id ? " selected" : ""}>${a ? `Warranty ${a.no}` : it.warranty === w.id ? `${name} (new here)` : `+ Add ${name}`}</option>`; }).join("")}
    </select></div>`;
  }

  // The ticks once `gone` items are replaced by `come`. One chosen on an item
  // is ticked. One that only the items going had is unticked - a slip of the
  // thumb must not print a warranty.
  function warrantiesWith(gone, come) {
    const has = (list, id) => list.some((it) => it.warranty === id);
    const all = sq.doc.groups.flatMap((g) => g.items).filter((it) => !gone.includes(it)).concat(come);
    return C.WARRANTY_IDS.filter((id) => has(all, id) || (sq.doc.terms.warranties.includes(id) && !has(gone, id)));
  }
  const TOO_MANY = "Two unit warranties at most on one quotation, plus the battery one";
  const tooMany = (ids) => ids.filter((x) => x !== "bat").length > 2;

  // AutoCount holds two unit warranties and the battery one (John, 22 Dec 2026:
  // three is so rare there is "no need to leave room for that").
  function roomFor(id) {
    const units = sq.doc.terms.warranties.filter((x) => x !== "bat" && x !== id);
    if (id === "bat" || units.length < 2) return true;
    toast(TOO_MANY, "err");
    return false;
  }

  async function tickWarranty(id, on) {
    if (on && !roomFor(id)) return render();
    const t = sq.doc.terms, items = sq.doc.groups.flatMap((g) => g.items);
    if (on) {
      t.warranties = C.WARRANTY_IDS.filter((x) => x === id || t.warranties.includes(x));
      // The battery one goes on the batteries and chargers already here. A
      // unit's is never guessed.
      if (id === "bat") {
        const got = items.filter((it) => !it.warranty && C.isBattery(it.code, it.name));
        got.forEach((it) => { it.warranty = "bat"; });
        if (got.length) toast(`Put on ${got.length} battery or charger item${got.length === 1 ? "" : "s"}`, "ok");
      }
    } else {
      const n = itemsWith(id), w = C.WARRANTIES.find((x) => x.id === id);
      if (n && !(await confirmAction({ title: `Remove the ${w.label} warranty?`, sub: `${n} item${n === 1 ? "" : "s"} will have no warranty.`, ok: "Remove" }))) { render(); return; }
      t.warranties = t.warranties.filter((x) => x !== id);
      items.forEach((it) => { if (it.warranty === id) it.warranty = ""; });
    }
    render();
    changed();
  }

  function termsHtml() {
    const t = sq.doc.terms;
    const pay = t.pay;
    return fold("t", "Other terms", [pay, `valid ${t.validDays} days`, t.delivery].filter(Boolean).join(" · "), `
      <div class="field sq-pay"><label>Payment</label><select data-t="pay">
        ${(C.PAY_TERMS.includes(pay) ? [] : [pay]).concat(C.PAY_TERMS).map((p) => `<option value="${at(p)}"${p === pay ? " selected" : ""}>${esc(p)}</option>`).join("")}
      </select></div>
      <div class="sq-grid3">
        <div class="field"><label>Valid for (days)</label><input data-t="validDays" type="number" min="1" max="365" value="${at(t.validDays)}" /></div>
        <div class="field"><label>Delivery</label><input type="text" data-t="delivery" value="${at(t.delivery)}" /></div>
        <div class="field"><label>Lead time</label><input type="text" data-t="lead" value="${at(t.lead)}" /></div>
      </div>`);
  }

  function totals() {
    const box = $("sq-totals");
    if (!box) return;
    const t = C.quoteTotals(sq.doc);
    const d = sq.doc, many = d.groups.some((_, gi) => C.hasSubtotal(d.groups, gi));
    // Offered once there is something to pick from.
    const tick = d.groups.filter(C.isPackage).length < 2 ? "" : sq.status === "DRAFT"
      ? `<label class="sq-pick1"><input type="checkbox" data-pick1${d.pickOne ? " checked" : ""} /><span>Customer picks one package, so no grand total</span></label>` : "";
    if (t.pickOne) {
      let n = 0;
      box.innerHTML = tick + d.groups.map((g, gi) => { const from = n + 1; n += g.items.length;
        return `<div class="sq-trow"><span>${C.isPackage(g) ? pkgName(gi) : g.title.trim() ? esc(g.title) : from === n ? `Item ${n}` : `Items ${from} to ${n}`}</span><b>S$ ${money(t.groups[gi].total)}</b></div>`; }).join("") +
        `<p class="nsm-hint">Each with ${t.gstLabel}. The printout compares the packages.</p>`;
    } else {
      box.innerHTML = `${tick}
        <div class="sq-trow"><span>${many ? "Total before GST" : "Subtotal"}</span><b>S$ ${money(t.sub)}</b></div>
        <div class="sq-trow"><span>${t.gstLabel}</span><b>S$ ${money(t.gst)}</b></div>
        <div class="sq-trow sq-grand"><span>${many ? "Grand total" : "Total"}</span><b>S$ ${money(t.total)}</b></div>
        ${t.saving ? `<div class="sq-trow sq-save"><span>Saving off list price</span><b>S$ ${money(t.saving)}</b></div>` : ""}
        ${t.freeWorth ? `<div class="sq-trow sq-save"><span>Complimentary items worth</span><b>S$ ${money(t.freeWorth)}</b></div>` : ""}
        ${t.optional ? `<div class="sq-trow"><span>Optional add-ons (not in the total)</span><b>S$ ${money(t.optional)}</b></div>` : ""}`;
    }
  }

  // "Last quoted S$ 195.00 on QT-2612-026 (21 Dec 26)" - asked once per item.
  async function fillHints() {
    for (const el of document.querySelectorAll("#sq-win .sq-hint")) {
      const code = el.dataset.hint;
      if (!(code in sq.hints)) {
        sq.hints[code] = null;
        try { sq.hints[code] = await api(`/api/sales-quotes/item/${encodeURIComponent(code)}`); } catch (_) {}
      }
      const h = sq.hints[code];
      const parts = [];
      if (h && h.balance > 0) parts.push(`${h.balance} in stock`);
      else if (h) parts.push("none in stock");
      if (h && h.last) parts.push(`last quoted S$ ${money(h.last.price)} on ${esc(h.last.doc_no)}`);
      document.querySelectorAll(`#sq-win .sq-hint[data-hint="${CSS.escape(code)}"]`).forEach((x) => { x.innerHTML = parts.join(" · "); });
    }
  }

  // ---- Typing --------------------------------------------------------------

  const NUMERIC = ["qty", "price", "list", "validDays"];
  const typed = (el, name) => (NUMERIC.includes(name) ? (el.value === "" ? 0 : Number(el.value)) : el.value);
  // Text boxes report as they are typed; dropdowns once, when one is picked.
  function onEdit(e) {
    const el = e.target;
    if ((el.tagName === "SELECT" || el.type === "checkbox") !== (e.type === "change")) return;
    const d = sq.doc;
    if (el.id === "sq-cust-q") return custSearch(el.value);
    if ("pick1" in el.dataset) { d.pickOne = el.checked; return changed(); }
    if (el.dataset.w) return tickWarranty(el.dataset.w, el.checked);
    const val = typed(el, el.dataset.t);
    if (el.dataset.c) {
      d.customer[el.dataset.c] = el.dataset.c === "addr" ? val.split("\n").slice(0, 5) : val;
      if (el.dataset.c === "cash") title();
      return changed();
    }
    if (el.dataset.t) {
      d.terms[el.dataset.t] = val;
      if (el.dataset.t === "pay") render();       // the folded heading says it
      return changed();
    }
  }
  $("sq-body").addEventListener("input", onEdit);
  $("sq-body").addEventListener("change", onEdit);
  // Kept open or shut across a redraw. ("toggle" does not bubble.)
  $("sq-body").addEventListener("toggle", (e) => { const k = e.target.dataset.fold; if (k) sq.fold[k] = e.target.open; }, true);

  // ---- Buttons -------------------------------------------------------------

  $("sq-body").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-act], [data-line], [data-pick-cust], [data-pick-cash]");
    if (!b) return;
    const d = sq.doc;

    if (b.dataset.line) return openLine(Number(b.dataset.line));
    if ("pickCash" in b.dataset) return pickCustomer(C.CASH_SALES.code, C.CASH_SALES.name, b.dataset.pickCash);
    if (b.dataset.pickCust) return pickCustomer(b.dataset.pickCust, b.dataset.name);

    switch (b.dataset.act) {
      case "cust-change": d.customer = { code: "", name: "", cash: "", addr: [], attn: "", tel: "", email: "" }; render(); changed(); break;
      case "add": openWin({ view: "choose" }); break;
      case "add-sub": openWin({ kind: "sub", view: "sub", title: "", items: openRun() }); break;
      case "print":
        await saveNow();
        window.open(`./quote-print.html?id=${sq.id}`, "_blank");
        break;
      case "actest": {
        const box = $("sq-actest");
        box.innerHTML = `<p class="nsm-hint">Checking with AutoCount…</p>`;
        sq.seen = "";
        try {
          await saveNow();
          const id = sq.id, r = await api(`/api/sales-quotes/${id}/autocount-preview`, { headers: hdrs() });
          if (sq.id !== id) return;                 // another quotation is open by now
          sq.seen = r.ok && r.saving_on && !r.cannot_save ? r.seen : "";
          sq.net = r.totals.net;
          box.innerHTML = testRunHtml(r);
        } catch (err) { box.innerHTML = `<div class="sq-ac-bad">${esc(err.message)}</div>`; }
        break;
      }
      case "acsave": return saveToAutoCount(b);
      case "delete":
        if (!(await confirmAction({ title: "Delete this draft quotation?", sub: "It cannot be brought back.", ok: "Delete" }))) return;
        try {
          clearTimeout(sq.timer);
          await api(`/api/sales-quotes/${sq.id}`, { method: "DELETE" });
          toast("Draft deleted", "ok");
          openCard("sales");
        } catch (err) { toast(err.message, "err"); }
        break;
    }
  });

  // ---- Save to AutoCount --------------------------------------------------

  // What was just checked, and only that: the server refuses if the quotation
  // has changed since (a colleague may have it open too).
  async function saveToAutoCount(b) {
    if (!sq.seen || sq.sending) return;
    const id = sq.id;
    if (!(await confirmAction({ title: "Save to AutoCount?",
      sub: `This makes a real quotation for ${C.customerName(sq.doc.customer)}, S$ ${money(sq.net)} with GST.`,
      detail: "After this it can only be changed in AutoCount.", ok: "Save to AutoCount" }))) return;
    if (sq.id !== id || !sq.seen || sq.sending) return;   // changed, or another one opened, meanwhile
    sq.sending = true; b.disabled = true; b.textContent = "Saving to AutoCount…";
    try {
      const r = await api(`/api/sales-quotes/${id}/save-to-autocount`, { method: "POST", headers: hdrs(), body: JSON.stringify({ seen: sq.seen }) });
      toast(`Saved to AutoCount as ${r.doc_no}`, "ok");
      if (sq.id === id) { load(r.quote); render(); window.scrollTo(0, 0); }
    } catch (err) {
      if (sq.id !== id) return toast(err.message, "err");
      // Where it stands now, from the server: a draft still, or not known yet.
      try { const q = await api(`/api/sales-quotes/${id}`); if (q.status !== "DRAFT") { load(q); render(); toast(err.message, "err"); return; } } catch (_) { /* say what is known */ }
      sq.seen = "";
      const box = $("sq-actest");
      if (box) box.innerHTML = `<div class="sq-ac-bad">${esc(err.message)}</div>`;
    } finally { sq.sending = false; }
  }

  // ---- The check: the quotation as AutoCount would show it ----------------

  function testRunHtml(r) {
    const list = (cls, title, a) => (a.length ? `<div class="${cls}"><strong>${title}</strong><ul>${a.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>` : "");
    const h = r.header, kv = (k, v) => (v ? `<div><span>${k}</span><b>${esc(v)}</b></div>` : "");
    return `<div class="sq-ac-run">
      <h3>${r.saving_on ? "Check before saving" : "Test run"} <span class="sq-pill">Nothing saved yet</span></h3>
      ${r.ok ? `<div class="sq-ac-ok">${r.saving_on ? "Ready. It will be" : "AutoCount would take it, as"} <strong>${esc(r.doc_no)}</strong>${r.saving_on ? ", or the next number if a colleague saves one first" : ""}.</div>` : list("sq-ac-bad", "To fix first", r.problems)}
      ${list("sq-ac-warn", "Worth a look", r.warnings)}
      ${r.rows.length ? `<div class="sq-ac-kv">${kv("Customer", `${h.DebtorCode} ${h.DebtorName}`)}${kv("Address", [h.InvAddr1, h.InvAddr2, h.InvAddr3, h.InvAddr4].filter(Boolean).join(", "))}${kv("Attention", h.Attention)}${kv("Phone", h.Phone1)}
        ${kv("Sales agent", h.SalesAgent || "(none)")}${kv("AutoCount login", h.CreatedUserID)}${kv("Payment", h.UDF_PayTerm)}${kv("Validity", h.UDF_QValidity)}${kv("Delivery", h.UDF_DelTerm)}${kv("Lead time", h.UDF_DelLTime)}
        ${[h.UDF_Warranty, h.UDF_Warranty2, h.UDF_Warranty3].filter(Boolean).map((w) => kv("Warranty", w.length > 60 ? w.slice(0, 60) + "…" : w)).join("")}</div>
      <div class="sq-ac-lines"><table><tbody>${r.rows.map((x) => `<tr class="${x.DtlType === "S" ? "sub" : x.ItemCode ? "item" : ""}"><td>${esc(x.Numbering || "")}</td><td>${x.ItemCode ? `<code>${esc(x.ItemCode)}</code><br>` : ""}${esc(x.Description || "")}&nbsp;</td><td>${x.ItemCode ? `${x.Qty} ${esc(x.UOM)}` : ""}</td><td>${x.ItemCode || x.DtlType === "S" ? money(x.SubTotal) : ""}${x.Discount ? "<br>" + esc(x.Discount) + " off" : ""}</td></tr>`).join("")}</tbody></table></div>
      <div class="sq-trow"><span>Total in AutoCount</span><b>S$ ${money(r.totals.ex_tax)} + ${money(r.totals.tax)} GST = ${money(r.totals.net)}</b></div>
      ${C.picksOne(sq.doc) ? `<p class="nsm-hint">AutoCount adds all the packages together. The printed quotation does not.</p>` : ""}` : ""}
      ${!r.saving_on || !r.ok ? "" : r.cannot_save ? `<div class="sq-ac-warn">${esc(r.cannot_save)}</div>` : `<button type="button" class="btn-primary sq-ac-save" data-act="acsave">Save to AutoCount</button>`}
    </div>`;
  }

  // ---- The customer --------------------------------------------------------

  let custSeq = 0;
  async function custSearch(q) {
    const my = ++custSeq;
    const box = $("sq-cust-sug");
    if (q.trim().length < 2) { box.innerHTML = ""; return; }
    try {
      const { results } = await api(`/api/sales-quotes/debtors?q=${encodeURIComponent(q.trim())}`);
      if (my !== custSeq) return;
      box.innerHTML = results.length
        ? results.map((r) => `<button type="button" class="sq-sug" data-pick-cust="${at(r.acc_no)}" data-name="${at(r.company)}"><strong>${esc(r.company)}</strong> <span class="sq-code">${esc(r.acc_no)}</span></button>`).join("")
        : `<p class="nsm-hint">No AutoCount customer matches.</p>`;
      // Not one of ours: straight onto Cash Sales with the name just typed.
      const typed = q.trim();
      if (!/^cash/i.test(typed)) box.innerHTML += `<button type="button" class="sq-sug sq-sug-cash" data-pick-cash="${at(typed)}">Not in AutoCount? Quote as <strong>CASH SALES - ${esc(typed)}</strong></button>`;
    } catch (_) { /* suggestions only */ }
  }
  async function pickCustomer(acc, name, cash = "") {
    const d = sq.doc;
    d.customer = { code: acc, name, cash, addr: [], attn: "", tel: "", email: "" };
    try {
      const c = await api(`/api/sales-quotes/debtor/${encodeURIComponent(acc)}`);
      d.customer = { code: acc, name: c.company || name, cash, addr: c.address_lines || [], attn: c.attention || "", tel: c.phone || "", email: c.email || "", zero: !!c.zero };
      // The customer's own term, which is what most quotations say.
      if (c.term) d.terms.pay = C.payTerm(c.term);
    } catch (_) { /* the name alone will do */ }
    render();
    changed();
    // Cash Sales without a name yet: that is the next thing to type.
    const who = document.querySelector('#sq-body [data-c="cash"]');
    if (who && !who.value) who.focus();
  }

  // ---- Finding a unit or part ----------------------------------------------

  let itemSeq = 0, itemTimer = null;
  function itemSearch(q) {
    clearTimeout(itemTimer);
    itemTimer = setTimeout(async () => {
      const my = ++itemSeq;
      const box = $("sq-item-res");
      if (!box) return;
      if (q.trim().length < 2) { box.innerHTML = `<p class="nsm-hint">Type at least 2 letters.</p>`; return; }
      box.innerHTML = `<p class="nsm-hint">Searching AutoCount…</p>`;
      try {
        const { results } = await api(`/api/sales-quotes/items?q=${encodeURIComponent(q.trim())}`);
        if (my !== itemSeq) return;
        box.innerHTML = results.length ? results.map((r) => `
          <button type="button" class="sq-sug" data-pick-item="${at(r.code)}">
            <strong>${esc(r.code)}</strong>${r.active ? "" : ` <span class="sq-pill">inactive</span>`}
            <span class="sq-sug-d">${esc(r.name)}${r.model ? " · " + esc(r.model) : ""}</span>
            <span class="sq-sug-s">${r.balance > 0 ? r.balance + " in stock" : "none in stock"}</span>
          </button>`).join("") : `<p class="nsm-hint">Nothing in AutoCount matches.</p>`;
      } catch (e) {
        if (my === itemSeq) box.innerHTML = `<p class="nsm-hint">${esc(e.message)}</p>`;
      }
    }, 250);
  }

  // As it starts out on the quotation.
  async function freshItem(code) {
    let f = sq.hints[code];
    if (!f) f = sq.hints[code] = await api(`/api/sales-quotes/item/${encodeURIComponent(code)}`);
    // The price OM last quoted it at, else AutoCount's own - machine units
    // have none in AutoCount. And the list price typed under it last time.
    const price = (f.last && f.last.price) || f.price || 0;
    return {
      code: f.code, name: f.name, uom: f.uom, qty: 1, price,
      list: (f.last && f.last.list) || 0, kind: "item",
      // Suggested for a battery or charger only; a unit's is the salesperson's.
      warranty: sq.doc.terms.warranties.includes("bat") && C.isBattery(f.code, f.name) ? "bat" : "",
      stock: "auto", notes: "",
      bal: f.balance,
    };
  }

  // ---- The window: Add item, and changing a line ----------------------------
  // Nothing in it touches the quotation until Add (or Save). It works on
  // copies, so closing it leaves the quotation as it was.
  //   kind   "one" an individual item, "pkg" a package, "sub" a subtotal
  //   at     the line it is changing, or -1 for a new one
  //   view   choose | search | item | pkg | sub
  //   item   the item on screen; inAt, its place in the package (-1 = new)
  let win = null;
  const copy = (x) => JSON.parse(JSON.stringify(x));

  function openWin(o) {
    if (sq.status !== "DRAFT") return;
    win = { kind: "", at: -1, view: "", title: "", items: [], item: null, inAt: -1, more: false, was: "", itemWas: "", ...o };
    win.was = stateOf();
    win.itemWas = JSON.stringify(win.item);
    $("sq-win").style.display = "flex";
    document.body.style.overflow = "hidden";
    drawWin();
  }
  function closeWin() {
    if (!win) return;
    win = null;
    itemSeq++; clearTimeout(itemTimer);
    $("sq-win").style.display = "none";
    $("sq-win-body").innerHTML = "";
    document.body.style.overflow = "";
  }
  // Going to another screen takes it away. (app.js, showScreen)
  window.sqCloseWindow = closeWin;

  const stateOf = () => JSON.stringify([win.title, win.items]);
  const itemTouched = () => win.view === "item" && (JSON.stringify(win.item) !== win.itemWas || (win.kind === "one" ? win.at : win.inAt) < 0);
  const touched = () => itemTouched() || (win.kind !== "one" && stateOf() !== win.was);
  const leaveIt = (what) => confirmAction({ title: `Leave without ${what}?`, sub: "What you filled in here is not on the quotation yet.", ok: "Leave" });
  async function askClose() {
    const w = win;
    if (w && touched() && !(await leaveIt(w.at < 0 ? "adding it" : "saving the change"))) return;
    if (win === w) closeWin();
  }

  function openLine(at) {
    const l = linesOf(sq.doc.groups)[at];
    if (!l) return;
    if (l.item) openWin({ kind: "one", at, view: "item", item: copy(l.item) });
    else if (l.pkg) openWin({ kind: "pkg", at, view: "pkg", title: l.pkg.title, items: copy(l.pkg.items) });
    else openWin({ kind: "sub", at, view: "sub", title: l.title, items: sq.doc.groups[groupOfLine(at)].items });
  }
  // Which group a line belongs to.
  function groupOfLine(at) {
    let n = 0;
    return sq.doc.groups.findIndex((g) => { n += C.isPackage(g) ? 1 : g.items.length + (g.sub ? 1 : 0); return at < n; });
  }

  function drawWin({ top = true } = {}) {
    const w = win, inPkg = w.kind === "pkg", adding = w.at < 0;
    const head = w.view === "choose" ? "Add item"
      : w.view === "sub" ? "Subtotal"
      : w.view === "pkg" ? (adding ? "New package" : "Package")
      : w.view === "search" ? (inPkg ? "Add to package" : "Individual item")
      : (inPkg ? w.inAt : w.at) < 0 ? (inPkg ? "Add to package" : "Individual item") : "Change item";
    $("sq-win-title").textContent = head;
    $("sq-win-sub").textContent = inPkg && w.view !== "pkg" ? w.title.trim() || "Package with no name yet" : "";
    // Back, where there is a step to go back to.
    $("sq-win-back").style.display = w.view === "choose" || w.view === "sub" || (!inPkg && !adding) || (w.view === "pkg" && !adding) ? "none" : "";
    const body = $("sq-win-body"), y = body.scrollTop;
    body.innerHTML = w.view === "choose" ? chooseHtml() : w.view === "search" ? searchHtml() : w.view === "item" ? itemHtml(w.item) : w.view === "pkg" ? pkgHtml() : subHtml();
    body.scrollTop = top ? 0 : y;
    const ok = $("sq-win-ok");
    ok.style.display = w.view === "choose" || w.view === "search" ? "none" : "";
    ok.textContent = w.view === "item" && inPkg ? (w.inAt < 0 ? "Add to package" : "Save") : adding ? (w.view === "sub" ? "Add subtotal" : "Add") : "Save";
    if (w.view === "item") fillHints();
    if (w.view === "search") setTimeout(() => { const q = $("sq-item-q"); if (q) q.focus(); }, 40);
  }

  const chooseHtml = () => `
    <button type="button" class="sq-kind" data-kind="one"><strong>Individual</strong><span>One unit or part</span></button>
    <button type="button" class="sq-kind" data-kind="pkg"><strong>Package</strong><span>Several units and parts under one name, with a subtotal</span></button>`;

  const searchHtml = () => `
    <div class="field"><label for="sq-item-q">Search by code, description or model</label>
      <span class="q-box"><input id="sq-item-q" type="search" autocomplete="off" enterkeyhint="search" placeholder="e.g. 572XP, BLi200X…" /><button type="button" class="q-x" aria-label="Clear search"></button></span></div>
    <div id="sq-item-res" class="sq-res"><p class="nsm-hint">Type at least 2 letters.</p></div>`;

  function itemHtml(it) {
    const list = win.kind === "pkg" ? win.items : null;
    return `<div class="sq-item">
      <div class="sq-itop">${thumb(it.code)}
        <div class="sq-iid"><strong>${esc(it.code)}</strong><div class="sq-hint" data-hint="${at(it.code)}"></div></div></div>
      <div class="field"><label>Description</label><textarea class="sq-name" data-i="name" rows="2">${esc(it.name)}</textarea></div>
      <div class="sq-grid3 sq-money">
        <div class="field"><label>Qty${it.uom ? " (" + esc(it.uom) + ")" : ""}</label><input data-i="qty" type="number" inputmode="decimal" min="0" step="1" value="${at(it.qty)}" /></div>
        <div class="field${noPrice(it) ? " sq-noprice" : ""}"><label>${noPrice(it) ? "No price yet" : "Unit price S$"}</label><input data-i="price" type="number" inputmode="decimal" min="0" step="0.01" value="${at(it.price || "")}" placeholder="0.00" /></div>
        <div class="field"><label>Amount</label><div class="sq-amt" id="sq-win-amt">${it.kind === "free" ? "FREE" : money(C.lineAmount(it))}</div></div>
      </div>
      ${itemWarrantyHtml(it)}
      <div class="field"><label>Remarks (optional) - printed below the item</label>
        <textarea data-i="notes" rows="3" placeholder="e.g. Max. runtime 40 mins&#10;Includes 1x BLi10 battery">${esc(it.notes)}</textarea></div>
      <button type="button" class="sq-link" data-win="more">${win.more ? "Fewer details" : "List price, complimentary or optional, stock"}</button>
      ${win.more ? `<div class="sq-more">
        <div class="sq-grid3">
          <div class="field"><label>List price S$ (shows the saving)</label><input data-i="list" type="number" inputmode="decimal" min="0" step="0.01" value="${at(it.list || "")}" placeholder="none" /></div>
          <div class="field"><label>This item is</label><select data-i="kind">
            <option value="item"${it.kind === "item" ? " selected" : ""}>In the price</option>
            <option value="free"${it.kind === "free" ? " selected" : ""}>Complimentary (free)</option>
            <option value="optional"${it.kind === "optional" ? " selected" : ""}>Optional add-on</option></select></div>
        </div>
        <div class="field"><label>Stock line - "auto" says In stock when AutoCount has some; blank says nothing</label>
          <input type="text" data-i="stock" value="${at(it.stock)}" placeholder="e.g. In stock: 1 unit - subject to prior sales" /></div>
      </div>` : ""}
      ${list ? (win.inAt < 0 ? "" : toolsHtml(win.inAt, list.length, "in this package")) : win.at < 0 ? "" : toolsHtml(win.at, linesOf(sq.doc.groups).length, "on the quotation")}
    </div>`;
  }

  function pkgHtml() {
    const t = C.groupTotals({ items: win.items });
    return `<div class="field"><label>Package name</label>
        <input type="text" id="sq-pkg-name" value="${at(win.title)}" maxlength="200" autocomplete="off" placeholder="e.g. 520iHE3 hedge trimmer set" /></div>
      ${win.items.length ? `<div class="sq-lines">${win.items.map((it, i) => `<button type="button" class="sq-line" data-in="${i}">${shortHtml(it, "")}</button>`).join("")}
        <div class="sq-line-sub"><span>Package price, before GST</span><b>${money(t.sub)}</b></div></div>` : `<p class="nsm-hint">Nothing in it yet.</p>`}
      <button type="button" class="sq-add" data-win="in-add">+ Add a unit or part to this package</button>
      ${win.at < 0 ? "" : toolsHtml(win.at, linesOf(sq.doc.groups).length, "on the quotation")}`;
  }

  function subHtml() {
    return `<p class="nsm-hint">Adds up ${win.items.length === 1 ? "this item" : `these ${win.items.length} items`}, everything since the last subtotal:</p>
      <div class="sq-lines">${win.items.map((it) => `<div class="sq-line sq-line-flat"><span class="sq-l-main"><strong>${esc(it.name || it.code)}</strong></span><span class="sq-l-amt">${it.kind === "free" ? "FREE" : it.kind === "optional" ? "optional" : money(C.lineAmount(it))}</span></div>`).join("")}
        <div class="sq-line-sub"><span>Subtotal</span><b>${money(C.groupTotals({ items: win.items }).sub)}</b></div></div>
      <div class="field"><label>Name (optional)</label><input type="text" id="sq-pkg-name" value="${at(win.title)}" maxlength="80" autocomplete="off" placeholder="e.g. Chainsaw set" /></div>
      ${win.at < 0 ? "" : `<div class="sq-tools"><button type="button" class="sq-del" data-win="remove">Remove subtotal</button></div>`}`;
  }

  // Moving happens at once; the words say where it has got to.
  const toolsHtml = (i, n, where) => `<div class="sq-tools">
    <button type="button" data-win="up"${i <= 0 ? " disabled" : ""}>↑ Up</button>
    <button type="button" data-win="down"${i >= n - 1 ? " disabled" : ""}>↓ Down</button>
    <button type="button" class="sq-del" data-win="remove">Remove</button>
    <span class="sq-tools-at">Line ${i + 1} of ${n} ${where}</span></div>`;

  // Up or down one line on the quotation. A subtotal left with nothing to add
  // up goes; if that is all the move did, it goes one further.
  function moveLine(at, by) {
    const lines = linesOf(sq.doc.groups), me = lines[at], all = sq.doc.groups.flatMap((g) => g.items);
    const shape = (g) => JSON.stringify(g.map((x) => [x.kind, x.items.map((it) => all.indexOf(it))]));
    const thing = me.item || me.pkg.items[0], was = shape(sq.doc.groups);
    let i = at;
    for (;;) {
      const j = i + by;
      if (j < 0 || j >= lines.length) return at;       // nowhere to go: as it was
      [lines[i], lines[j]] = [lines[j], lines[i]];
      i = j;
      if (shape(groupsOf(lines)) !== was) break;
    }
    sq.doc.groups = groupsOf(lines);
    return linesOf(sq.doc.groups).findIndex((l) => l.item === thing || (l.pkg && l.pkg.items[0] === thing));
  }

  // The item on screen, put with what it belongs to: what comes, for what goes.
  function swap() {
    const old = win.at < 0 ? null : linesOf(sq.doc.groups)[win.at];
    const gone = !old ? [] : old.item ? [old.item] : old.pkg ? old.pkg.items : [];
    const items = win.kind === "one" ? [win.item] : win.items.slice();
    if (win.kind === "pkg" && win.view === "item") { if (win.inAt < 0) items.push(win.item); else items[win.inAt] = win.item; }
    return [gone, items];
  }

  function winOk() {
    const w = win;
    if (w.view === "item" && !(w.item.qty > 0)) return toast("How many? The quantity is empty", "err");
    if (w.view === "item" && w.kind === "pkg") {
      w.items = swap()[1];
      w.view = "pkg"; w.item = null; w.inAt = -1; w.more = false;
      return drawWin();
    }
    if (w.kind === "pkg" && !w.items.length) return toast("Add at least one unit or part to the package", "err");
    const lines = linesOf(sq.doc.groups);
    let line, said;
    if (w.kind === "sub") {
      line = { sub: true, title: w.title.trim() };
      said = w.at < 0 ? "Subtotal added" : "Subtotal changed";
    } else {
      const [gone, come] = swap(), ticks = warrantiesWith(gone, come);
      if (tooMany(ticks)) return toast(TOO_MANY, "err");
      sq.doc.terms.warranties = ticks;
      line = w.kind === "one" ? { item: w.item } : { pkg: { kind: "package", title: w.title.trim(), sub: false, items: w.items } };
      const what = w.kind === "one" ? w.item.code : w.title.trim() || "Package";
      said = `${what} ${w.at < 0 ? "added" : "changed"}`;
    }
    if (w.at < 0) lines.push(line); else lines[w.at] = line;
    sq.doc.groups = groupsOf(lines);
    closeWin();
    render();
    changed();
    toast(said, "ok");
  }

  async function removeLine() {
    const w = win;
    if (w.kind === "pkg" && w.view === "item") {
      w.items.splice(w.inAt, 1);
      w.view = "pkg"; w.item = null; w.inAt = -1; w.more = false;
      return drawWin();
    }
    if (w.kind !== "sub" && !(await confirmAction(w.kind === "one" ? { title: `Remove ${w.item.code}?`, ok: "Remove" }
      : { title: `Remove ${w.title.trim() || "this package"}?`, sub: `The ${w.items.length} item${w.items.length === 1 ? "" : "s"} in it go too.`, ok: "Remove" }))) return;
    if (win !== w) return;
    const lines = linesOf(sq.doc.groups), [l] = lines.splice(w.at, 1);
    if (!l.sub) sq.doc.terms.warranties = warrantiesWith(l.item ? [l.item] : l.pkg.items, []);
    sq.doc.groups = groupsOf(lines);
    closeWin(); render(); changed();
    if (l.sub && C.hasSubtotal(sq.doc.groups, groupOfLine(w.at - 1))) toast("The subtotal stays while a package comes next, or these items would count into the package", "ok");
  }

  async function winBack() {
    const w = win;
    if (w.view === "item" && w.kind === "pkg" && w.inAt >= 0) {
      if (itemTouched() && !(await leaveIt("saving the change"))) return;
      if (win !== w) return;
      w.view = "pkg";
    } else if (w.view === "item") w.view = "search";
    else if (w.view === "search") w.view = w.kind === "pkg" ? "pkg" : "choose";
    else {
      if (touched() && !(await leaveIt("adding it"))) return;
      if (win !== w) return;
      w.view = "choose"; w.title = ""; w.items = [];
    }
    w.item = null; w.inAt = -1; w.more = false;
    drawWin();
  }

  async function pickItem(code) {
    const w = win;
    let it;
    try { it = await freshItem(code); } catch (e) { return toast(e.message, "err"); }
    if (win !== w || w.view !== "search") return;      // closed, or gone back, meanwhile
    w.item = it; w.itemWas = JSON.stringify(it); w.inAt = -1; w.more = false; w.view = "item";
    drawWin();
  }

  const winEl = $("sq-win");
  winEl.addEventListener("click", (e) => {
    if (!win) return;
    // Only the X closes it. Selecting text with a mouse and letting go outside the
    // window counts as a click outside it (John, 23 Dec 2026).
    const b = e.target.closest("button");
    if (!b) return;
    const w = win;
    if (b.id === "sq-win-x") return askClose();
    if (b.id === "sq-win-back") return winBack();
    if (b.id === "sq-win-ok") return winOk();
    if (b.dataset.kind) { w.kind = b.dataset.kind; w.view = w.kind === "one" ? "search" : "pkg"; w.was = stateOf(); return drawWin(); }
    if (b.dataset.pickItem) return pickItem(b.dataset.pickItem);
    if (b.dataset.in) { w.inAt = Number(b.dataset.in); w.item = copy(w.items[w.inAt]); w.itemWas = JSON.stringify(w.item); w.view = "item"; return drawWin(); }
    switch (b.dataset.win) {
      case "more": w.more = !w.more; return drawWin({ top: false });
      case "in-add": w.view = "search"; return drawWin();
      case "remove": return removeLine();
      case "up": case "down": {
        const by = b.dataset.win === "up" ? -1 : 1;
        if (w.kind === "pkg" && w.view === "item") {
          const j = w.inAt + by;
          [w.items[w.inAt], w.items[j]] = [w.items[j], w.items[w.inAt]];
          w.inAt = j;
        } else { w.at = moveLine(w.at, by); render(); changed(); }
        return drawWin({ top: false });
      }
    }
  });
  function winEdit(e) {
    const el = e.target;
    if (!win || (el.tagName === "SELECT") !== (e.type === "change")) return;
    if (el.id === "sq-item-q") return itemSearch(el.value);
    if (el.id === "sq-pkg-name") { win.title = el.value; return; }
    const name = el.dataset.i, it = win.item;
    if (!name || !it) return;
    if (name === "warranty") {
      const was = it.warranty;
      it.warranty = el.value;
      if (tooMany(warrantiesWith(...swap()))) { it.warranty = was; toast(TOO_MANY, "err"); }
      return drawWin({ top: false });
    }
    it[name] = typed(el, name);
    if (name === "kind") return drawWin({ top: false });
    if (name === "price") {
      const f = el.closest(".field");
      f.classList.toggle("sq-noprice", noPrice(it));
      f.querySelector("label").textContent = noPrice(it) ? "No price yet" : "Unit price S$";
    }
    if (name === "price" || name === "qty") $("sq-win-amt").textContent = it.kind === "free" ? "FREE" : money(C.lineAmount(it));
  }
  winEl.addEventListener("input", winEdit);
  winEl.addEventListener("change", winEdit);

  // ---- The switch, on the Admin card ---------------------------------------
  // Whether anybody can save quotations to AutoCount at all. Off until an
  // admin turns it on; the server checks who is asking.
  const tile = $("home-qtsave");
  let savingOn = false;
  const showState = () => { $("home-qtsave-state").textContent = savingOn ? "Saving is ON. Tap to turn it off" : "Saving is off. Tap to turn it on"; };
  window.showQuoteSaving = async function (admin) {
    if (!tile) return;
    tile.style.display = admin ? "flex" : "none";
    if (!admin) return;
    try { savingOn = !!(await api("/api/sales-quotes/saving")).on; showState(); } catch (_) { /* as it was */ }
  };
  if (tile) tile.addEventListener("click", async () => {
    const on = !savingOn;
    if (!(await confirmAction({ title: on ? "Let the app save quotations to AutoCount?" : "Stop saving quotations to AutoCount?",
      sub: on ? "Sales will be able to turn a finished quotation into a real one in AutoCount." : "Quotations can still be made and printed as drafts. Those already in AutoCount stay there.",
      ok: on ? "Turn on" : "Turn off" }))) return;
    try {
      savingOn = !!(await api("/api/sales-quotes/saving", { method: "POST", headers: hdrs(), body: JSON.stringify({ on }) })).on;
      showState();
      toast(savingOn ? "Saving to AutoCount is on" : "Saving to AutoCount is off", "ok");
    } catch (e) { toast(e.message, "err"); }
  });
})();
