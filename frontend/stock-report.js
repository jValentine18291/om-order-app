'use strict';

// Stock Watch printed report, carried across from :8446 (om-purchaser-app
// public/report.js) on 21 Dec 2026. Only the addresses changed: the figures
// now come from this app's /api/stock-watch/*.

// Renders a printable A4 report. All parameters arrive in the query string so the page
// can be opened, bookmarked or shared as a plain link:
//   report.html?type=low&cover=2&scope=parts
//   report.html?type=top&months=12&rank=qty&scope=all

const params = new URLSearchParams(location.search);
const requested = params.get('type');
const type = requested === 'top' || requested === 'dead' ? requested : 'low';
const scopeRaw = params.get('scope');
const scope = ['all', 'merch', 'machines'].includes(scopeRaw) ? scopeRaw : 'parts';
const cover = Number(params.get('cover')) || 2;
const months = Number(params.get('months')) || 12;
const quietRaw = params.get('quiet') || '12';
const neverOnly = quietRaw === 'never';
const quiet = neverOnly ? null : Number(quietRaw) || 12;
const rankBy = params.get('rank') === 'value' ? 'value' : 'qty';
const netOnOrder = params.get('net') !== 'off';
const brand = params.get('brand') || '';
const brandQuery = `&brand=${encodeURIComponent(brand)}`;

// The dormant-stock list runs to thousands of rows. Printing all of it would be ~90 pages,
// so the report covers the highest-value ones and says so on the page.
const DEAD_PRINT_LIMIT = 200;

const money = new Intl.NumberFormat('en-SG', { style: 'currency', currency: 'SGD', maximumFractionDigits: 0 });
const num = new Intl.NumberFormat('en-SG', { maximumFractionDigits: 0 });

const SCOPE_LABEL =
  { all: 'All stock items', merch: 'Non-parts merchandise', machines: 'Machine units' }[scope] ||
  'Spare parts only';
const BRAND_LABEL = brand || 'All brands';

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

function stamp() {
  return new Date().toLocaleString('en-SG', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: true,
  });
}

function letterhead() {
  return `
    <div class="letterhead">
      <div class="lh-left">
        <span class="lh-mark">OM</span>
        <div>
          <div class="lh-company">Outboard &amp; Marine (Pte) Ltd</div>
          <div class="lh-sub">Purchasing — Stock Watch</div>
        </div>
      </div>
      <div class="lh-right">
        Generated ${escapeHtml(stamp())}<br>
        Source: AutoCount AED_OUTBOARD<br>
        Location: HQ
      </div>
    </div>`;
}

function scopeNote() {
  if (scope === 'all') {
    return 'Spare parts, machines, oils, chemicals, PPE and consumables. Service and catch-all lines are always excluded.';
  }
  if (scope === 'merch') {
    return 'Item categories Merchandise, Apparel, Toy, Accessories, Arborist, PPE and Tools. Spare parts are excluded.';
  }
  if (scope === 'machines') {
    return 'Whole machine units — U-coded items plus the machines coded M. Apparel, safety gear and spare parts are excluded.';
  }
  return 'Machines, oils, chemicals, PPE, consumables and nylon line are excluded.';
}

async function getJSON(url) {
  const res = await fetch(url);
  const body = await res.json();
  if (!res.ok) throw new Error(body.detail || body.error || `Request failed (${res.status})`);
  return body;
}

/** "03 Jul 26", italicised once the part has been quiet for more than 6 months. */
function lastSoldCell(iso) {
  if (!iso) return '<span class="stale">never</span>';
  const date = new Date(iso + 'T00:00:00');
  const label = date.toLocaleDateString('en-SG', { day: '2-digit', month: 'short', year: '2-digit' });
  const monthsAgo = (Date.now() - date.getTime()) / (1000 * 60 * 60 * 24 * 30.44);
  return monthsAgo > 6 ? `<span class="stale">${label}</span>` : label;
}

function onOrderCell(row) {
  if (!row.onOrder) return '<span class="stale">—</span>';
  // Asterisk marks quantity sitting on a PO too old to have been deducted.
  const stale = row.onOrder - row.onOrderRecent;
  return netOnOrder && stale > 0
    ? `${num.format(row.onOrder)}<span class="stale">*</span>`
    : num.format(row.onOrder);
}

function renderLow(data) {
  const outCount = data.rows.filter((r) => r.outOfStock).length;
  const onOrderCount = data.rows.filter((r) => r.onOrder > 0).length;

  return `
    ${letterhead()}
    <h1>Low Stock Report</h1>
    <p class="subtitle">Parts below ${cover} month${cover === 1 ? '' : 's'} of cover, out-of-stock first
      — order quantities ${netOnOrder ? 'net of recent purchase orders' : 'ignoring stock on order'}</p>

    <div class="criteria">
      <b>Scope:</b> ${escapeHtml(SCOPE_LABEL)}. ${escapeHtml(scopeNote())}<br>
      <b>Brand:</b> ${escapeHtml(BRAND_LABEL)}.
      ${brand ? '' : 'Husqvarna Construction is listed separately from Husqvarna; "R" brands are counted under their parent.'}<br>
      <b>Cover:</b> current stock ÷ average monthly sales over the last 12 months.
      A part with 40 in stock selling 20 a month has 2 months of cover.<br>
      <b>Included:</b> items with at least one sale since 1 January 2024.<br>
      <b>Order 6 mth:</b> quantity to buy for six months of stock, using that same 12-month
      average, less what is already on the shelf. Independent of the ${cover}-month flag
      threshold above, which only decides which parts are listed.
      ${
        netOnOrder
          ? 'Stock already on a purchase order raised in the last 6 months <u>is deducted</u>.'
          : 'Stock already on order is <u>not</u> deducted.'
      }<br>
      <b>On order:</b> quantity on purchase orders not yet received, cancelled POs excluded.
      ${num.format(onOrderCount)} of the parts listed here already have stock coming.
      ${
        netOnOrder
          ? 'A <b>*</b> marks quantity on purchase orders older than 6 months, which are treated as stale and not deducted.'
          : ''
      }<br>
      <b>Last sold:</b> the most recent delivery order, cash sale or invoice for that part.
      Dates in italics are more than six months old — worth checking whether the part is
      still wanted before reordering.
    </div>

    <div class="figures">
      <div><div class="figure-value">${num.format(data.rows.length)}</div><div class="figure-label">parts listed</div></div>
      <div><div class="figure-value alert">${num.format(outCount)}</div><div class="figure-label">out of stock</div></div>
      <div><div class="figure-value">${num.format(data.rows.length - outCount)}</div><div class="figure-label">running low</div></div>
    </div>

    <table>
      <thead>
        <tr>
          <th>Part number</th>
          <th>Description</th>
          <th>Model</th>
          <th class="num">In stock</th>
          <th class="num">On order</th>
          <th class="num">Sold 12m</th>
          <th class="num">Last sold</th>
          <th class="num">Cover</th>
          <th class="num">Order 6 mth</th>
        </tr>
      </thead>
      <tbody>
        ${data.rows
          .map(
            (r) => `
          <tr>
            <td class="code">${escapeHtml(r.itemCode)}</td>
            <td>${escapeHtml(r.description)}</td>
            <td class="model">${escapeHtml(r.desc2 || '—')}</td>
            <td class="num${r.outOfStock ? ' out' : ''}">${num.format(r.balance)}</td>
            <td class="num">${onOrderCell(r)}</td>
            <td class="num">${num.format(r.qtySold)}</td>
            <td class="num">${lastSoldCell(r.lastSold)}</td>
            <td class="num${r.outOfStock ? ' out' : ''}">${
              r.outOfStock ? 'OUT' : r.monthsCover.toFixed(1)
            }</td>
            <td class="num suggest">${num.format(r.suggestedOrder)}</td>
          </tr>`
          )
          .join('')}
      </tbody>
    </table>

    ${footNote()}`;
}

function renderTop(data) {
  const metric = rankBy === 'value' ? 'Sales value' : 'Qty sold';
  const periodLabel = `last ${months} months`;

  return `
    ${letterhead()}
    <h1>Top ${data.rows.length} Best Sellers</h1>
    <p class="subtitle">Ranked by ${rankBy === 'value' ? 'sales value' : 'quantity sold'}, ${periodLabel}</p>

    <div class="criteria">
      <b>Scope:</b> ${escapeHtml(SCOPE_LABEL)}. ${escapeHtml(scopeNote())}<br>
      <b>Brand:</b> ${escapeHtml(BRAND_LABEL)}.
      ${brand ? '' : 'Husqvarna Construction is listed separately from Husqvarna; "R" brands are counted under their parent.'}<br>
      <b>Period:</b> ${escapeHtml(periodLabel)}, counted from stock movements on delivery orders,
      cash sales and invoices. Credit notes are netted off.<br>
      <b>Included:</b> items with at least one sale since 1 January 2024.
    </div>

    <table>
      <thead>
        <tr>
          <th class="num rank">#</th>
          <th>Part number</th>
          <th>Description</th>
          <th>Model</th>
          <th class="num">${escapeHtml(metric)}</th>
          <th class="num">In stock</th>
        </tr>
      </thead>
      <tbody>
        ${data.rows
          .map(
            (r) => `
          <tr>
            <td class="num rank">${r.rank}</td>
            <td class="code">${escapeHtml(r.itemCode)}</td>
            <td>${escapeHtml(r.description)}</td>
            <td class="model">${escapeHtml(r.desc2 || '—')}</td>
            <td class="num">${
              rankBy === 'value' ? money.format(r.salesValue) : num.format(r.qtySold)
            }</td>
            <td class="num${r.balance <= 0 ? ' out' : ''}">${num.format(r.balance)}</td>
          </tr>`
          )
          .join('')}
      </tbody>
    </table>

    ${footNote()}`;
}

function renderDead(data) {
  const capped = data.totalCount > data.rows.length;

  return `
    ${letterhead()}
    <h1>Discontinue Candidates</h1>
    <p class="subtitle">${
      neverOnly
        ? 'Stock on hand that has never been sold, highest value first'
        : `Stock on hand with no sale in the last ${quiet} months, highest value first`
    }</p>

    <div class="criteria">
      <b>Scope:</b> ${escapeHtml(SCOPE_LABEL)}. ${escapeHtml(scopeNote())}<br>
      <b>Brand:</b> ${escapeHtml(BRAND_LABEL)}.
      ${brand ? '' : 'Husqvarna Construction is listed separately from Husqvarna; "R" brands are counted under their parent.'}<br>
      <b>Quiet:</b> ${
        neverOnly
          ? 'no delivery order, cash sale or invoice ever recorded since the system started in 2022.'
          : `no delivery order, cash sale or invoice in the last ${quiet} months.
             "Never" means no recorded sale at all since the system started in 2022.`
      }<br>
      <b>Value:</b> stock on hand × unit value. The selling price is used where AutoCount has
      one (${num.format(data.atPriceCount)} parts); otherwise the last purchase cost from the
      goods receipt, or the purchase order if it was never received
      (${num.format(data.atCostCount)} parts, marked <b>c</b>). The total therefore mixes
      retail and cost figures.
      ${
        data.unvaluedCount
          ? `${num.format(data.unvaluedCount)} parts have neither and count as zero.`
          : ''
      }<br>
      ${
        capped
          ? `<b>Note:</b> showing the ${num.format(data.rows.length)} highest-value of
             ${num.format(data.totalCount)} candidates. The full list is on screen.`
          : '<b>Note:</b> this is the complete list.'
      }
    </div>

    <div class="figures">
      <div><div class="figure-value">${num.format(data.totalCount)}</div><div class="figure-label">candidates</div></div>
      <div><div class="figure-value">${money.format(data.totalValue)}</div><div class="figure-label">dormant stock value</div></div>
      ${
        neverOnly
          ? ''
          : `<div><div class="figure-value">${num.format(
              data.neverSoldCount
            )}</div><div class="figure-label">never sold at all</div></div>`
      }
    </div>

    <table>
      <thead>
        <tr>
          <th>Part number</th>
          <th>Description</th>
          <th class="num">In stock</th>
          <th class="num">Last sold</th>
          <th class="num">Value</th>
        </tr>
      </thead>
      <tbody>
        ${data.rows
          .map(
            (r) => `
          <tr>
            <td class="code">${escapeHtml(r.itemCode)}</td>
            <td>${escapeHtml(r.description)}</td>
            <td class="num">${num.format(r.balance)}</td>
            <td class="num">${lastSoldCell(r.lastSold)}</td>
            <td class="num">${
              r.stockValue > 0
                ? money.format(r.stockValue) +
                  (r.valueBasis === 'cost' ? '<span class="stale"> c</span>' : '')
                : '<span class="stale">—</span>'
            }</td>
          </tr>`
          )
          .join('')}
      </tbody>
    </table>

    ${footNote()}`;
}

function footNote() {
  return `
    <p class="foot-note">
      Read-only extract from AutoCount — this report does not change any accounting record.
      Stock balance is the total across all movements at HQ and matches AutoCount's on-screen
      balance. Figures move as sales are keyed in, so reprint before acting on old copies.
    </p>`;
}

async function main() {
  try {
    if (type === 'dead') {
      const data = await getJSON(
        `/api/stock-watch/discontinue-candidates?quiet=${quietRaw}&scope=${scope}` +
          `&limit=${DEAD_PRINT_LIMIT}${brandQuery}`
      );
      document.getElementById('sheet').innerHTML = renderDead(data);
      document.title = `OM Discontinue Candidates — ${new Date().toISOString().slice(0, 10)}`;
    } else if (type === 'low') {
      const data = await getJSON(
        `/api/stock-watch/low-stock?cover=${cover}&scope=${scope}&net=${netOnOrder ? 'on' : 'off'}${brandQuery}`
      );
      document.getElementById('sheet').innerHTML = renderLow(data);
      document.title = `OM Low Stock — ${new Date().toISOString().slice(0, 10)}`;
    } else {
      const data = await getJSON(
        `/api/stock-watch/top-sellers?months=${months}&rank=${rankBy}&scope=${scope}${brandQuery}`
      );
      document.getElementById('sheet').innerHTML = renderTop(data);
      document.title = `OM Top Sellers — ${new Date().toISOString().slice(0, 10)}`;
    }
  } catch (err) {
    document.getElementById('sheet').innerHTML =
      `<div class="status">Could not build the report: ${escapeHtml(err.message)}</div>`;
  }
}

document.getElementById('print').addEventListener('click', () => window.print());
document.getElementById('back').addEventListener('click', () => {
  // Opened in its own tab from Stock Watch: closing it goes back there.
  window.close();
  if (history.length > 1) history.back();
  else location.href = './';
});

main();
