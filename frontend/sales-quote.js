// THE QUOTATION BUILDER, on the Sales card (John, 21 Dec 2026).
//
// "We can add units/parts and add notes to each unit/part" - and print the
// quotation in the new design. A quotation is groups of items: packages on
// the Packages template, machines or sets on Individual. Every item has a
// note box: each line of it prints under the item, the way OM's AutoCount
// quotations already carry "(Ex-stock available)" and "- Refer to warranty 1".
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
    adding: -1,          // the group whose "add a unit or part" box is open
    fold: {},            // which of Warranty and Other terms is unfolded
    open: {},            // "gi.ii" -> the item's extra fields are showing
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
          <span class="sq-li-sub">${q.template === "packages" ? "Packages" : "Individual"} · S$ ${money(q.total)}${q.template === "packages" ? " (dearest package)" : ""}</span>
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
        body: JSON.stringify({ doc: { template: "individual", terms: { warranties: [] }, groups: [{ title: "", items: [] }] } }),
      });
      load(q);
      sq.adding = 0;
      showScreen("sq");
      render();
      setTimeout(() => { const c = $("sq-cust-q"); if (c) c.focus(); }, 50);
    } catch (e) { toast(e.message, "err"); }
  };

  async function sqOpen(id) {
    try {
      load(await api(`/api/sales-quotes/${id}`));
      sq.adding = -1;
      showScreen("sq");
      render();
    } catch (e) { toast(e.message, "err"); }
  }
  window.sqOpen = sqOpen;

  function load(q) {
    clearTimeout(sq.timer);
    sq.id = q.id; sq.doc = q.doc; sq.status = q.status; sq.qtDocNo = q.qt_doc_no || "";
    sq.savedBy = q.saved_by || ""; sq.savedAt = q.saved_at || ""; sq.savingOn = !!q.saving_on; sq.seen = "";
    sq.open = {};
    sq.fold = {};
    if (!sq.doc.groups.length) sq.doc.groups.push({ title: "", items: [] });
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
    const nums = C.numbering(d);
    $("sq-body").innerHTML = `
      ${customerHtml()}
      <div class="toggle sq-tpl" id="sq-tpl">
        <button type="button" data-tpl="individual" class="${d.template === "individual" ? "on" : ""}">Individual machines</button>
        <button type="button" data-tpl="packages" class="${d.template === "packages" ? "on" : ""}">Packages</button>
      </div>
      <p class="nsm-hint sq-tpl-hint">${d.template === "packages"
        ? "Each package is priced on its own, with its saving - the customer picks one. No grand total."
        : "Add units and parts one line at a time. They add up to one total."}</p>
      ${d.groups.map((g, gi) => groupHtml(g, gi, nums[gi])).join("")}
      ${d.template === "packages" ? `<button type="button" class="btn-secondary sq-addgroup" data-act="add-group">+ Add another package</button>` : ""}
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
    fillHints();
  }

  function title() {
    const name = C.customerName(sq.doc.customer);
    $("sq-title").textContent = name ? `Quotation · ${name}` : "New quotation";
  }

  // In AutoCount: to look at and print. Changes are made in AutoCount, whose
  // copy is the real one from here on.
  function lockedHtml() {
    const d = sq.doc, c = d.customer, nums = C.numbering(d), pk = d.template === "packages";
    const line = (it, no) => `<tr class="item"><td>${esc(no)}</td><td><code>${esc(it.code)}</code><br>${esc(it.name)}${it.notes ? `<div class="sq-lk-note">${esc(it.notes).replace(/\n/g, "<br>")}</div>` : ""}</td>
      <td>${it.qty} ${esc(it.uom)}</td><td>${it.kind === "free" ? "FREE" : money(C.lineAmount(it))}${it.kind === "optional" ? "<br>optional" : ""}</td></tr>`;
    return `${sq.status === "SENDING"
      ? `<div class="sq-ac-warn"><strong>Being saved to AutoCount.</strong> Open it again in a minute to see its number. Do not make it again.</div>`
      : `<div class="sq-ac-ok sq-lk"><strong>In AutoCount as ${esc(sq.qtDocNo)}</strong>${sq.savedBy ? `Saved by ${esc(sq.savedBy)}, ${esc(sq.savedAt.slice(0, 16))}. ` : ""}To change it, change it in AutoCount.</div>`}
      <div class="sq-sec"><h3>Customer</h3><div class="sq-cust"><strong>${esc(C.customerName(c))}</strong> <span class="sq-code">${esc(c.code)}</span>
        ${c.addr.length ? `<div class="sq-addr">${c.addr.map(esc).join("<br>")}</div>` : ""}
        ${[c.attn, c.tel, c.email].filter(Boolean).length ? `<div class="sq-addr">${[c.attn, c.tel, c.email].filter(Boolean).map(esc).join(" · ")}</div>` : ""}</div></div>
      ${d.groups.map((g, gi) => (g.items.length ? `<div class="sq-sec">${pk ? `<h3>Package ${gi + 1}${g.title ? " · " + esc(g.title) : ""}</h3>` : "<h3>Items</h3>"}
        <div class="sq-ac-lines sq-lk-lines"><table><tbody>${g.items.map((it, ii) => line(it, nums[gi][ii])).join("")}</tbody></table></div></div>` : "")).join("")}
      <div class="sq-sec"><h3>Totals</h3><div id="sq-totals"></div></div>
      ${sq.status === "SENDING" ? "" : `<div class="sq-actions"><button type="button" class="btn-primary" data-act="print">Preview and print</button></div>`}`;
  }

  function customerHtml() {
    const c = sq.doc.customer;
    if (!c.name) {
      return `<div class="sq-sec"><h3>Customer</h3>
        <div class="field"><input id="sq-cust-q" type="text" autocomplete="off" placeholder="Search AutoCount customers…" /></div>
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

  // A package has its name and its own total. Individual items are one plain
  // list: no headings, just line after line.
  function groupHtml(g, gi, nums) {
    const pk = sq.doc.template === "packages";
    return `<div class="sq-group${pk ? "" : " sq-flat"}" data-gi="${gi}">
      ${pk ? `<div class="sq-ghead"><span class="sq-gno">PACKAGE ${gi + 1}</span>
        <input type="text" class="sq-gtitle" data-g="title" value="${at(g.title)}" placeholder="e.g. 520iHE3 hedge trimmer set" />
        ${sq.doc.groups.length > 1 ? `<button type="button" class="sq-x" data-act="del-group" aria-label="Remove package ${gi + 1}">×</button>` : ""}</div>` : ""}
      ${g.items.map((it, ii) => itemHtml(it, gi, ii, nums[ii], g.items.length)).join("")}
      ${sq.adding === gi ? pickerHtml(gi) : `<button type="button" class="sq-add" data-act="adding">+ Add unit or part</button>`}
      ${pk ? `<div class="sq-gfoot" id="sq-gfoot-${gi}">${groupFoot(C.quoteTotals(sq.doc).groups[gi])}</div>` : ""}
    </div>`;
  }

  function groupFoot(t) {
    const bits = [`Package S$ <b>${money(t.sub)}</b>`, `GST S$ ${money(t.gst)}`, `<b>Total S$ ${money(t.total)}</b>`];
    if (t.saving) bits.push(`<span class="sq-save">saves S$ ${money(t.saving)}</span>`);
    if (t.optional) bits.push(`optional extra S$ ${money(t.optional)}`);
    return bits.join(" · ");
  }

  function itemHtml(it, gi, ii, no, count) {
    const key = `${gi}.${ii}`;
    const more = !!sq.open[key];
    const kindTag = it.kind === "free" ? `<span class="sq-pill sq-free">Complimentary</span>` : it.kind === "optional" ? `<span class="sq-pill sq-opt">Optional</span>` : "";
    return `<div class="sq-item${it.kind !== "item" ? " sq-k-" + it.kind : ""}" data-gi="${gi}" data-ii="${ii}">
      <div class="sq-itop">
        <img class="sq-thumb" src="/api/item-image/${encodeURIComponent(it.code)}" alt="" onerror="this.style.visibility='hidden'" />
        <div class="sq-iid"><span class="sq-no">${esc(no)}</span> <strong>${esc(it.code)}</strong> ${kindTag}
          <div class="sq-hint" data-hint="${at(it.code)}"></div></div>
        <div class="sq-imove">
          <button type="button" data-act="up" ${ii === 0 ? "disabled" : ""} aria-label="Move up">↑</button>
          <button type="button" data-act="down" ${ii === count - 1 ? "disabled" : ""} aria-label="Move down">↓</button>
          <button type="button" data-act="del-item" aria-label="Remove">×</button>
        </div>
      </div>
      <textarea class="sq-name" data-i="name" rows="2">${esc(it.name)}</textarea>
      <div class="sq-grid3 sq-money">
        <div class="field"><label>Qty${it.uom ? " (" + esc(it.uom) + ")" : ""}</label><input data-i="qty" type="number" inputmode="decimal" min="0" step="1" value="${at(it.qty)}" /></div>
        <div class="field${it.kind !== "free" && !(Number(it.price) > 0) ? " sq-noprice" : ""}"><label>${it.kind !== "free" && !(Number(it.price) > 0) ? "No price yet" : "Unit price S$"}</label><input data-i="price" type="number" inputmode="decimal" min="0" step="0.01" value="${at(it.price || "")}" placeholder="0.00" /></div>
        <div class="field"><label>Amount</label><div class="sq-amt" data-amt="${key}">${it.kind === "free" ? "FREE" : money(C.lineAmount(it))}</div></div>
      </div>
      ${itemWarrantyHtml(it)}
      <div class="field"><label>Remarks (optional) - printed below the item</label>
        <textarea data-i="notes" rows="2" placeholder="e.g. Max. runtime 40 mins&#10;Includes 1x BLi10 battery">${esc(it.notes)}</textarea></div>
      <button type="button" class="sq-link" data-act="more">${more ? "Fewer details" : "List price, complimentary or optional, stock"}</button>
      ${more ? `<div class="sq-more">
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
    </div>`;
  }

  function pickerHtml(gi) {
    return `<div class="sq-pick">
      <div class="field"><input id="sq-item-q" type="search" autocomplete="off" enterkeyhint="search" placeholder="Unit or part: code, description or model" /></div>
      <div id="sq-item-res" class="sq-res"><p class="nsm-hint">Type at least 2 letters.</p></div>
      <button type="button" class="sq-link" data-act="adding-done">Done adding</button>
    </div>`;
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
      ${C.WARRANTIES.map((w) => { const a = on.find((x) => x.id === w.id);
        // Just the number (John, 22 Dec 2026); the Warranty section says what each
        // is. One not in use yet has no number, so it is offered by name.
        return `<option value="${w.id}"${it.warranty === w.id ? " selected" : ""}>${a ? `Warranty ${a.no}` : `+ Add ${w.id === "bat" ? "battery / charger" : esc(w.label)}`}</option>`; }).join("")}
    </select></div>`;
  }

  // Chosen on an item: tick it. And the one it had, if no item has it any
  // more, is unticked - a slip of the thumb must not print a warranty.
  function chooseWarranty(it, id) {
    const t = sq.doc.terms, was = it.warranty;
    // Its old one goes if this was the only item with it, which makes room.
    const freed = was && was !== id && itemsWith(was) === 1;
    if (id && !t.warranties.includes(id) && !(freed && was !== "bat") && !roomFor(id)) return;
    it.warranty = id;
    t.warranties = C.WARRANTY_IDS.filter((x) => (x === id || t.warranties.includes(x)) && !(x === was && x !== id && !itemsWith(x)));
  }

  // AutoCount holds two unit warranties and the battery one (John, 22 Dec 2026:
  // three is so rare there is "no need to leave room for that").
  function roomFor(id) {
    const units = sq.doc.terms.warranties.filter((x) => x !== "bat" && x !== id);
    if (id === "bat" || units.length < 2) return true;
    toast("Two unit warranties at most on one quotation, plus the battery one", "err");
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
    sq.doc.groups.forEach((g, gi) => { const f = $("sq-gfoot-" + gi); if (f) f.innerHTML = groupFoot(t.groups[gi]); });
    sq.doc.groups.forEach((g, gi) => g.items.forEach((it, ii) => {
      const a = document.querySelector(`[data-amt="${gi}.${ii}"]`);
      if (a) a.textContent = it.kind === "free" ? "FREE" : money(C.lineAmount(it));
    }));
    if (t.packages) {
      box.innerHTML = sq.doc.groups.map((g, gi) => `<div class="sq-trow"><span>Package ${gi + 1}${g.title ? " · " + esc(g.title) : ""}</span><b>S$ ${money(t.groups[gi].total)}</b></div>`).join("") +
        `<p class="nsm-hint">Each with ${t.gstLabel}. The customer picks one, so there is no grand total.</p>`;
    } else {
      box.innerHTML = `
        <div class="sq-trow"><span>Subtotal</span><b>S$ ${money(t.sub)}</b></div>
        <div class="sq-trow"><span>${t.gstLabel}</span><b>S$ ${money(t.gst)}</b></div>
        <div class="sq-trow sq-grand"><span>Total</span><b>S$ ${money(t.total)}</b></div>
        ${t.saving ? `<div class="sq-trow sq-save"><span>Saving off list price</span><b>S$ ${money(t.saving)}</b></div>` : ""}
        ${t.freeWorth ? `<div class="sq-trow sq-save"><span>Complimentary items worth</span><b>S$ ${money(t.freeWorth)}</b></div>` : ""}
        ${t.optional ? `<div class="sq-trow"><span>Optional add-ons (not in the total)</span><b>S$ ${money(t.optional)}</b></div>` : ""}`;
    }
  }

  // "Last quoted S$ 195.00 on QT-2612-026 (21 Dec 26)" - asked once per item.
  async function fillHints() {
    for (const el of document.querySelectorAll("#sq-body .sq-hint")) {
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
      document.querySelectorAll(`#sq-body .sq-hint[data-hint="${CSS.escape(code)}"]`).forEach((x) => { x.innerHTML = parts.join(" · "); });
    }
  }

  // ---- Typing --------------------------------------------------------------

  const NUMERIC = ["qty", "price", "list", "validDays"];
  // Text boxes report as they are typed; dropdowns once, when one is picked.
  function onEdit(e) {
    const el = e.target;
    if ((el.tagName === "SELECT" || el.type === "checkbox") !== (e.type === "change")) return;
    const d = sq.doc;
    if (el.id === "sq-cust-q") return custSearch(el.value);
    if (el.id === "sq-item-q") return itemSearch(el.value);
    if (el.dataset.w) return tickWarranty(el.dataset.w, el.checked);
    const val = NUMERIC.includes(el.dataset.i || el.dataset.t) ? (el.value === "" ? 0 : Number(el.value)) : el.value;
    if (el.dataset.c) {
      d.customer[el.dataset.c] = el.dataset.c === "addr" ? val.split("\n").slice(0, 5) : val;
      if (el.dataset.c === "cash") title();
      return changed();
    }
    if (el.dataset.g) { d.groups[Number(el.closest(".sq-group").dataset.gi)].title = val; return changed(); }
    if (el.dataset.i) {
      const row = el.closest(".sq-item");
      const it = d.groups[Number(row.dataset.gi)].items[Number(row.dataset.ii)];
      if (el.dataset.i === "warranty") { chooseWarranty(it, val); render(); return changed(); }
      it[el.dataset.i] = val;
      if (el.dataset.i === "kind") render();     // the tag and the amount change
      if (el.dataset.i === "price") {
        const f = el.closest(".field"), none = it.kind !== "free" && !(Number(val) > 0);
        f.classList.toggle("sq-noprice", none);
        f.querySelector("label").textContent = none ? "No price yet" : "Unit price S$";
      }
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
    const b = e.target.closest("[data-act], [data-tpl], [data-pick-item], [data-pick-cust], [data-pick-cash]");
    if (!b) return;
    const d = sq.doc;
    const grp = b.closest(".sq-group");
    const gi = grp ? Number(grp.dataset.gi) : -1;
    const row = b.closest(".sq-item");
    const ii = row ? Number(row.dataset.ii) : -1;

    if (b.dataset.tpl) {
      if (b.dataset.tpl === d.template) return;
      // Individual is one list, so packages run together into it.
      if (b.dataset.tpl === "individual") {
        const named = d.groups.filter((g) => g.items.length || g.title.trim());
        if ((named.length > 1 || named.some((g) => g.title.trim())) && !(await confirmAction({ title: "Change to individual items?",
          sub: "The items stay, in one list. The package names and grouping go.", ok: "Change" }))) return;
        d.groups = [{ title: "", items: d.groups.flatMap((g) => g.items) }];
        sq.adding = -1; sq.open = {};
      }
      d.template = b.dataset.tpl; render(); return changed();
    }
    if ("pickCash" in b.dataset) return pickCustomer(C.CASH_SALES.code, C.CASH_SALES.name, b.dataset.pickCash);
    if (b.dataset.pickCust) return pickCustomer(b.dataset.pickCust, b.dataset.name);
    if (b.dataset.pickItem) return addItem(gi, b.dataset.pickItem);

    switch (b.dataset.act) {
      case "cust-change": d.customer = { code: "", name: "", cash: "", addr: [], attn: "", tel: "", email: "" }; render(); changed(); break;
      case "adding": sq.adding = gi; render(); setTimeout(() => { const q = $("sq-item-q"); if (q) q.focus(); }, 30); break;
      case "adding-done": sq.adding = -1; render(); break;
      case "add-group": d.groups.push({ title: "", items: [] }); sq.adding = d.groups.length - 1; render(); changed(); break;
      case "del-group": {
        const g = d.groups[gi];
        if (g.items.length && !(await confirmAction({ title: `Remove package ${gi + 1}?`, sub: `${g.items.length} item(s) in it go too.`, ok: "Remove" }))) return;
        d.groups.splice(gi, 1); sq.adding = -1; sq.open = {}; render(); changed(); break;
      }
      case "del-item": d.groups[gi].items.splice(ii, 1); sq.open = {}; render(); changed(); break;
      case "up": case "down": {
        const items = d.groups[gi].items, j = b.dataset.act === "up" ? ii - 1 : ii + 1;
        if (j < 0 || j >= items.length) return;
        [items[ii], items[j]] = [items[j], items[ii]];
        sq.open = {}; render(); changed(); break;
      }
      case "more": sq.open[`${gi}.${ii}`] = !sq.open[`${gi}.${ii}`]; render(); break;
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
      ${sq.doc.template === "packages" ? `<p class="nsm-hint">AutoCount adds all the packages together. The printed quotation does not.</p>` : ""}` : ""}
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

  // ---- Adding a unit or part ----------------------------------------------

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

  async function addItem(gi, code) {
    let f = sq.hints[code];
    try { if (!f) f = sq.hints[code] = await api(`/api/sales-quotes/item/${encodeURIComponent(code)}`); }
    catch (e) { toast(e.message, "err"); return; }
    // The price OM last quoted it at, else AutoCount's own - machine units
    // have none in AutoCount. And the list price typed under it last time.
    const price = (f.last && f.last.price) || f.price || 0;
    sq.doc.groups[gi].items.push({
      code: f.code, name: f.name, uom: f.uom, qty: 1, price,
      list: (f.last && f.last.list) || 0, kind: "item",
      // Suggested for a battery or charger only; a unit's is the salesperson's.
      warranty: sq.doc.terms.warranties.includes("bat") && C.isBattery(f.code, f.name) ? "bat" : "",
      stock: "auto", notes: "",
      bal: f.balance,
    });
    render();
    changed();
    toast(`${f.code} added`, "ok");
    const nq = $("sq-item-q");
    if (nq) nq.focus();
  }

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
