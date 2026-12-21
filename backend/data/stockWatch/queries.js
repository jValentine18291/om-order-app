// Read-only queries against AutoCount. Nothing in this file writes.
//
// STOCK WATCH, moved into OM Service (John, 21 Dec 2026) from the separate
// dashboard at :8446 (repo om-purchaser-app, backend/queries.js). Kept as close
// to that file as possible so the two can be compared line for line; the one
// change is the brand filter in discontinueCandidates, noted there.
//
// Design note — why StockDTL is the backbone rather than the invoice tables:
// IVDTL holds 165,473 detail lines transferred from delivery orders, but only a
// fraction of those ever posted stock (AutoCount posts once, on the DO). Ranking off
// the document tables would inflate quantities roughly tenfold. StockDTL records each
// movement exactly once, and every movement joins cleanly back to its detail row for
// the dollar value — verified 20,670 of 20,670 delivery-order movements matched.

const { query } = require('../autocountConnection');
const {
  SALES_DOC_TYPES,
  ACTIVE_SINCE,
  ORDER_COVER_MONTHS,
  DEMAND_MONTHS,
  NET_ORDER_WINDOW_MONTHS,
  itemPredicate,
  BRAND_EXPR,
  DESCRIPTION_EXPR,
} = require('./spareParts');

// Optional brand filter, appended to a WHERE that already has conditions.
// Empty string = all brands, so callers can interpolate it unconditionally.
const brandFilter = (brand) => (brand ? `\n        AND ${BRAND_EXPR} = @brand` : '');
const brandParam = (brand) => (brand ? { brand } : {});

// Items that have actually sold since the cut-off. Stands in for a Discontinued flag.
const ACTIVE_ITEMS_CTE = `
  active AS (
    SELECT s.ItemCode
      FROM StockDTL s
     WHERE s.DocType IN (${SALES_DOC_TYPES})
       AND s.DocDate >= @activeSince
     GROUP BY s.ItemCode
    HAVING SUM(s.Qty) < 0
  )`;

// Total balance per item = every movement ever. Matches AutoCount's on-screen figure.
const BALANCE_CTE = `
  bal AS (
    SELECT s.ItemCode, SUM(s.Qty) AS Balance
      FROM StockDTL s
     GROUP BY s.ItemCode
  )`;

// Sales movements in the requested window, each carrying its own dollar value.
// CN (credit note) quantities arrive positive because stock comes back, so -Qty nets
// returns off automatically; the value is negated to match.
const SALES_CTE = `
  mv AS (
    SELECT s.ItemCode, s.DocType, s.DtlKey, s.Qty
      FROM StockDTL s
     WHERE s.DocType IN (${SALES_DOC_TYPES})
       AND s.DocDate >= DATEADD(month, -@months, CAST(GETDATE() AS date))
  ),
  sales AS (
    SELECT mv.ItemCode,
           -mv.Qty AS QtyOut,
           CASE WHEN mv.DocType = 'CN' THEN -1 ELSE 1 END *
             ISNULL(dd.LocalSubTotalExTax,
             ISNULL(cd.LocalSubTotalExTax,
             ISNULL(iv.LocalSubTotalExTax,
             ISNULL(cn.LocalSubTotalExTax, 0)))) AS Amount
      FROM mv
      LEFT JOIN DODTL dd ON dd.DtlKey = mv.DtlKey AND mv.DocType = 'DO'
      LEFT JOIN CSDTL cd ON cd.DtlKey = mv.DtlKey AND mv.DocType = 'CS'
      LEFT JOIN IVDTL iv ON iv.DtlKey = mv.DtlKey AND mv.DocType = 'IV'
      LEFT JOIN CNDTL cn ON cn.DtlKey = mv.DtlKey AND mv.DocType = 'CN'
  )`;

/**
 * Top selling spare parts over a rolling window.
 * @param {number} months  window length: 12, 6 or 3
 * @param {'qty'|'value'} rankBy
 * @param {number} limit
 */
async function topSellers({
  months = 12,
  rankBy = 'qty',
  limit = 100,
  scope = 'parts',
  brand = '',
} = {}) {
  const orderBy = rankBy === 'value' ? 't.SalesValue' : 't.QtySold';

  // Totals are rolled up per item BEFORE joining to Item/bal. Joining at the raw
  // movement level first (~30k rows) makes this query take minutes instead of seconds.
  const rows = await query(
    `WITH ${ACTIVE_ITEMS_CTE},
     ${BALANCE_CTE},
     ${SALES_CTE},
     totals AS (
       SELECT sa.ItemCode,
              SUM(sa.QtyOut) AS QtySold,
              SUM(sa.Amount) AS SalesValue
         FROM sales sa
        GROUP BY sa.ItemCode
       HAVING SUM(sa.QtyOut) > 0
     )
     SELECT TOP (@limit)
            i.ItemCode,
            ${DESCRIPTION_EXPR} AS Description,
            ISNULL(NULLIF(LTRIM(RTRIM(i.Desc2)), ''), '') AS Desc2,
            CAST(t.QtySold AS decimal(18,2)) AS QtySold,
            CAST(t.SalesValue AS decimal(18,2)) AS SalesValue,
            CAST(ISNULL(b.Balance, 0) AS decimal(18,2)) AS Balance
       FROM totals t
       JOIN Item i ON i.ItemCode = t.ItemCode
       JOIN active a ON a.ItemCode = t.ItemCode
       LEFT JOIN bal b ON b.ItemCode = t.ItemCode
      WHERE ${itemPredicate(scope)}${brandFilter(brand)}
      ORDER BY ${orderBy} DESC`,
    { months, limit, activeSince: ACTIVE_SINCE, ...brandParam(brand) }
  );

  return rows.map((r, index) => ({
    rank: index + 1,
    itemCode: r.ItemCode,
    description: r.Description,
    desc2: r.Desc2,
    qtySold: Number(r.QtySold),
    salesValue: Number(r.SalesValue),
    balance: Number(r.Balance),
  }));
}

/**
 * Spare parts running low, measured as months of cover against their own recent demand.
 * @param {number} coverMonths  flag anything with less than this much cover
 * @param {number} months       demand history window used to compute the monthly rate
 */
async function lowStock({
  coverMonths = 2,
  months = 12,
  scope = 'parts',
  netOnOrder = false,
  brand = '',
} = {}) {
  const rows = await query(
    `WITH ${ACTIVE_ITEMS_CTE},
     ${BALANCE_CTE},
     ${SALES_CTE},
     demand AS (
       SELECT sa.ItemCode,
              SUM(sa.QtyOut) AS QtyOut,
              SUM(sa.QtyOut) / CAST(@months AS float) AS MonthlyRate
         FROM sales sa
        GROUP BY sa.ItemCode
       HAVING SUM(sa.QtyOut) > 0
     ),
     -- Last time the part actually went out the door. Credit notes are excluded: a
     -- return coming back in is not a sale. Not limited to the demand window, so the
     -- date is the true last sale.
     lastSold AS (
       SELECT s.ItemCode, MAX(s.DocDate) AS LastSold
         FROM StockDTL s
        WHERE s.DocType IN ('DO','CS','IV')
          AND s.Qty < 0
        GROUP BY s.ItemCode
     ),
     -- Stock already on a purchase order but not yet received.
     -- AutoCount tracks receipts by filling in PODTL.TransferedQty as goods arrive.
     -- Two traps, both verified against live data:
     --  * TransferedQty can EXCEED Qty on over-received lines (-58,466 units across the
     --    fully-received set), so each line is clamped by the WHERE rather than summing
     --    raw differences, which would silently cancel out other items' genuine orders.
     --  * Cancelled POs still carry untransferred lines — 128 of them, 2,883 units — so
     --    they must be excluded or the app reports stock that will never arrive.
     onOrder AS (
       SELECT d.ItemCode,
              SUM(d.Qty - ISNULL(d.TransferedQty, 0)) AS OnOrder,
              -- Only recent POs are eligible for netting off the suggestion.
              SUM(CASE WHEN h.DocDate >= DATEADD(month, -@netWindow, CAST(GETDATE() AS date))
                       THEN d.Qty - ISNULL(d.TransferedQty, 0) ELSE 0 END) AS OnOrderRecent,
              MIN(h.DocDate) AS OldestPODate,
              COUNT(DISTINCT h.DocNo) AS OpenPOs
         FROM PODTL d
         JOIN PO h ON h.DocKey = d.DocKey
        WHERE h.Cancelled = 'F'
          AND d.Qty > ISNULL(d.TransferedQty, 0)
        GROUP BY d.ItemCode
     )
     SELECT i.ItemCode,
            ${DESCRIPTION_EXPR} AS Description,
            ISNULL(NULLIF(LTRIM(RTRIM(i.Desc2)), ''), '') AS Desc2,
            CAST(ISNULL(b.Balance, 0) AS decimal(18,2)) AS Balance,
            CAST(d.QtyOut AS decimal(18,2)) AS QtySold,
            CAST(d.MonthlyRate AS decimal(18,3)) AS MonthlyRate,
            CAST(ISNULL(b.Balance, 0) / d.MonthlyRate AS decimal(18,2)) AS MonthsCover,
            ls.LastSold,
            CAST(ISNULL(oo.OnOrder, 0) AS decimal(18,2)) AS OnOrder,
            CAST(ISNULL(oo.OnOrderRecent, 0) AS decimal(18,2)) AS OnOrderRecent,
            oo.OldestPODate,
            ISNULL(oo.OpenPOs, 0) AS OpenPOs
       FROM demand d
       JOIN Item i ON i.ItemCode = d.ItemCode
       JOIN active a ON a.ItemCode = d.ItemCode
       LEFT JOIN bal b ON b.ItemCode = d.ItemCode
       LEFT JOIN lastSold ls ON ls.ItemCode = d.ItemCode
       LEFT JOIN onOrder oo ON oo.ItemCode = d.ItemCode
      WHERE ${itemPredicate(scope)}${brandFilter(brand)}
        AND ISNULL(b.Balance, 0) / d.MonthlyRate < @coverMonths
      ORDER BY CASE WHEN ISNULL(b.Balance, 0) <= 0 THEN 0 ELSE 1 END,
               ISNULL(b.Balance, 0) / d.MonthlyRate,
               d.QtyOut DESC`,
    {
      months,
      coverMonths,
      activeSince: ACTIVE_SINCE,
      netWindow: NET_ORDER_WINDOW_MONTHS,
      ...brandParam(brand),
    }
  );

  return rows.map((r) => {
    const balance = Number(r.Balance);
    const monthlyRate = Number(r.MonthlyRate);

    // Buy up to ORDER_COVER_MONTHS of demand, priced off the 12-month rate. Independent
    // of coverMonths, which only decides whether the part appears on the list at all.
    const target = ORDER_COVER_MONTHS * monthlyRate;

    // Optionally treat recently-ordered stock as already covering the gap.
    const onOrderRecent = Number(r.OnOrderRecent);
    const alreadyCovered = netOnOrder ? onOrderRecent : 0;

    return {
      itemCode: r.ItemCode,
      description: r.Description,
      desc2: r.Desc2,
      balance,
      qtySold: Number(r.QtySold),
      monthlyRate,
      monthsCover: Number(r.MonthsCover),
      suggestedOrder: Math.max(0, Math.ceil(target - balance - alreadyCovered)),
      orderCoverMonths: ORDER_COVER_MONTHS,
      outOfStock: balance <= 0,
      lastSold: r.LastSold ? new Date(r.LastSold).toISOString().slice(0, 10) : null,
      onOrder: Number(r.OnOrder),
      onOrderRecent,
      openPOs: Number(r.OpenPOs),
      oldestPODate: r.OldestPODate ? new Date(r.OldestPODate).toISOString().slice(0, 10) : null,
    };
  });
}

/** Headline counts for the top of the page. */
async function summary({ coverMonths = 2, months = 12, scope = 'parts', brand = '' } = {}) {
  const rows = await query(
    `WITH ${ACTIVE_ITEMS_CTE},
     ${BALANCE_CTE},
     ${SALES_CTE},
     demand AS (
       SELECT sa.ItemCode,
              SUM(sa.QtyOut) AS QtyOut,
              SUM(sa.QtyOut) / CAST(@months AS float) AS MonthlyRate
         FROM sales sa
        GROUP BY sa.ItemCode
       HAVING SUM(sa.QtyOut) > 0
     )
     SELECT COUNT(*) AS PartsTracked,
            SUM(CASE WHEN ISNULL(b.Balance, 0) <= 0 THEN 1 ELSE 0 END) AS OutOfStock,
            SUM(CASE WHEN ISNULL(b.Balance, 0) > 0
                      AND ISNULL(b.Balance, 0) / d.MonthlyRate < @coverMonths
                     THEN 1 ELSE 0 END) AS RunningLow
       FROM demand d
       JOIN Item i ON i.ItemCode = d.ItemCode
       JOIN active a ON a.ItemCode = d.ItemCode
       LEFT JOIN bal b ON b.ItemCode = d.ItemCode
      WHERE ${itemPredicate(scope)}${brandFilter(brand)}`,
    { months, coverMonths, activeSince: ACTIVE_SINCE, ...brandParam(brand) }
  );

  const r = rows[0] || {};
  return {
    partsTracked: Number(r.PartsTracked || 0),
    outOfStock: Number(r.OutOfStock || 0),
    runningLow: Number(r.RunningLow || 0),
  };
}

/**
 * Stock sitting on the shelf that nobody has bought in a long time — the parts worth
 * asking "do we still stock this?" about.
 *
 * Unlike the other two reports this one deliberately IGNORES the "sold since 2024" filter.
 * That filter exists to hide dead stock; here the dead stock is the whole point.
 *
 * @param {number} quietMonths  no sale in this many months counts as quiet
 * @param {boolean} neverOnly   restrict to items with no recorded sale at all
 */
async function discontinueCandidates({
  quietMonths = 12,
  neverOnly = false,
  scope = 'parts',
  brand = '',
  limit = 0,
} = {}) {
  // "Never sold" is a stricter case of quiet, not a longer window: only items with no
  // sales record at all since the system started in 2022.
  //
  // Expressed as NOT EXISTS rather than `ls.LastSold IS NULL`. Testing the outer join for
  // NULL stopped the optimiser narrowing rows before they reached the cost lookups below,
  // and the query went from under two seconds to a 60-second timeout.
  const quietCondition = neverOnly
    ? `NOT EXISTS (
             SELECT 1 FROM StockDTL sx
              WHERE sx.ItemCode = i.ItemCode
                AND sx.DocType IN ('DO','CS','IV')
                AND sx.Qty < 0
           )`
    : `(ls.LastSold IS NULL
             OR ls.LastSold < DATEADD(month, -@quietMonths, CAST(GETDATE() AS date)))`;

  const rows = await query(
    `WITH ${BALANCE_CTE},
     lastSold AS (
       SELECT s.ItemCode, MAX(s.DocDate) AS LastSold
         FROM StockDTL s
        WHERE s.DocType IN ('DO','CS','IV')
          AND s.Qty < 0
        GROUP BY s.ItemCode
     ),
     -- Selling price lives on ItemUOM, at the item's base unit.
     price AS (
       SELECT u.ItemCode, MAX(u.Price) AS Price
         FROM ItemUOM u
         JOIN Item it ON it.ItemCode = u.ItemCode AND u.UOM = it.BaseUOM
        GROUP BY u.ItemCode
     ),
     -- Fallback when no selling price is on file: what the part last cost to buy.
     --
     -- StockDTL.Cost is already a PER-UNIT cost in local currency — verified against GRDTL
     -- (Cost 250.3612 x Qty 160 = 40,057.79, exactly the GR line's LocalSubTotal). That
     -- matters: a third of goods receipts are in USD, JPY, MYR or EUR, and one JPY line
     -- carries a foreign unit price of 8,532 against a local cost of 136.34. Never value
     -- anything off the raw UnitPrice in GRDTL/PODTL — always the local figure.
     --
     -- Not named "gr": SQL Server reads a CTE referencing a table of the same name as a
     -- recursive self-reference and refuses the query outright.
     -- The rn = 1 filter is applied INSIDE each of these, not in the join below. Left in
     -- the join, the optimiser materialised every historical cost row before discarding
     -- all but the latest, which is what made the "never sold" query time out.
     grCost AS (
       SELECT x.ItemCode, x.UnitCost
         FROM (
           SELECT s.ItemCode, s.Cost AS UnitCost,
                  ROW_NUMBER() OVER (
                    PARTITION BY s.ItemCode ORDER BY s.DocDate DESC, s.StockDTLKey DESC
                  ) AS rn
             FROM StockDTL s
            WHERE s.DocType = 'GR' AND s.Qty > 0 AND s.Cost > 0
         ) x
        WHERE x.rn = 1
     ),
     -- Last resort: ordered but never yet received, so valued off the purchase order.
     poCost AS (
       SELECT y.ItemCode, y.UnitCost
         FROM (
           SELECT d.ItemCode, d.LocalSubTotal / d.Qty AS UnitCost,
                  ROW_NUMBER() OVER (
                    PARTITION BY d.ItemCode ORDER BY h.DocDate DESC, d.DtlKey DESC
                  ) AS rn
             FROM PODTL d
             JOIN PO h ON h.DocKey = d.DocKey
            WHERE h.Cancelled = 'F' AND d.Qty > 0 AND d.LocalSubTotal > 0
         ) y
        WHERE y.rn = 1
     ),
     valued AS (
       SELECT i.ItemCode,
              b.Balance,
              ls.LastSold,
              COALESCE(NULLIF(p.Price, 0), g.UnitCost, po.UnitCost) AS UnitValue,
              CASE
                WHEN ISNULL(p.Price, 0) > 0 THEN 'price'
                WHEN g.UnitCost IS NOT NULL OR po.UnitCost IS NOT NULL THEN 'cost'
              END AS ValueBasis
         FROM Item i
         JOIN bal b ON b.ItemCode = i.ItemCode
         LEFT JOIN lastSold ls ON ls.ItemCode = i.ItemCode
         LEFT JOIN price p ON p.ItemCode = i.ItemCode
         LEFT JOIN grCost g ON g.ItemCode = i.ItemCode
         LEFT JOIN poCost po ON po.ItemCode = i.ItemCode
        WHERE ${itemPredicate(scope)}
          AND b.Balance > 0
          AND ${quietCondition}
     )
     SELECT ${limit > 0 && !brand ? 'TOP (@limit)' : ''}
            v.ItemCode,
            ${DESCRIPTION_EXPR} AS Description,
            CAST(v.Balance AS decimal(18,2)) AS Balance,
            v.LastSold,
            CAST(ISNULL(v.UnitValue, 0) AS decimal(18,4)) AS UnitValue,
            v.ValueBasis,
            CAST(v.Balance * ISNULL(v.UnitValue, 0) AS decimal(18,2)) AS StockValue,
            ${BRAND_EXPR} AS Brand
       FROM valued v
       JOIN Item i ON i.ItemCode = v.ItemCode
      ORDER BY v.Balance * ISNULL(v.UnitValue, 0) DESC, v.Balance DESC`,
    {
      ...(neverOnly ? {} : { quietMonths }),
      ...(limit > 0 && !brand ? { limit } : {}),
    }
  );

  // The brand is matched here, not in the SQL (21 Dec 2026). With the brand in
  // the WHERE, the optimiser gave up the plan that keeps this query near one
  // second: on :8446, "no sale in 12 months, all stock, Husqvarna" ran past
  // the 60-second limit and "never sold, parts, Zenoah" took 38 seconds, while
  // the same lists without a brand take about one. Same rows, same order.
  const kept = brand ? rows.filter((r) => String(r.Brand || '').trim() === brand) : rows;
  const capped = brand && limit > 0 ? kept.slice(0, limit) : kept;

  return capped.map((r) => ({
    itemCode: r.ItemCode,
    description: r.Description,
    balance: Number(r.Balance),
    lastSold: r.LastSold ? new Date(r.LastSold).toISOString().slice(0, 10) : null,
    unitValue: Number(r.UnitValue),
    valueBasis: r.ValueBasis || null, // 'price' | 'cost' | null
    stockValue: Number(r.StockValue),
  }));
}

/**
 * Brands available for filtering, most parts first so the big three sit at the top of the
 * dropdown. Counts cover every item in scope, not just those in any one report.
 */
async function brands({ scope = 'parts' } = {}) {
  const rows = await query(
    `SELECT ${BRAND_EXPR} AS Brand, COUNT(*) AS Parts
       FROM Item i
      WHERE ${itemPredicate(scope)}
      GROUP BY ${BRAND_EXPR}
      ORDER BY COUNT(*) DESC`
  );

  return rows.map((r) => ({ brand: r.Brand, parts: Number(r.Parts) }));
}

/** Look up one part: current balance and how it has been selling. */
async function itemDetail(itemCode) {
  const rows = await query(
    `WITH ${BALANCE_CTE}
     SELECT i.ItemCode,
            ${DESCRIPTION_EXPR} AS Description,
            i.Desc2,
            i.ItemBrand,
            i.ItemType,
            i.BaseUOM,
            CAST(ISNULL(b.Balance, 0) AS decimal(18,2)) AS Balance
       FROM Item i
       LEFT JOIN bal b ON b.ItemCode = i.ItemCode
      WHERE i.ItemCode = @itemCode`,
    { itemCode }
  );
  if (rows.length === 0) return null;

  const history = await query(
    `SELECT YEAR(s.DocDate) AS Yr, MONTH(s.DocDate) AS Mth,
            CAST(-SUM(s.Qty) AS decimal(18,2)) AS QtyOut
       FROM StockDTL s
      WHERE s.ItemCode = @itemCode
        AND s.DocType IN (${SALES_DOC_TYPES})
        AND s.DocDate >= DATEADD(month, -24, CAST(GETDATE() AS date))
      GROUP BY YEAR(s.DocDate), MONTH(s.DocDate)
      ORDER BY 1, 2`,
    { itemCode }
  );

  const r = rows[0];
  return {
    itemCode: r.ItemCode,
    description: r.Description,
    desc2: r.Desc2,
    brand: r.ItemBrand,
    itemType: r.ItemType,
    uom: r.BaseUOM,
    balance: Number(r.Balance),
    history: history.map((h) => ({
      month: `${h.Yr}-${String(h.Mth).padStart(2, '0')}`,
      qtyOut: Number(h.QtyOut),
    })),
  };
}

/**
 * Look up any item in AutoCount and return the same figures the Low stock tab shows.
 *
 * Deliberately unrestricted: no scope filter, no "sold since 2024" rule, no cover
 * threshold, and inactive or non-stock-controlled items are returned too. The Low stock
 * tab answers "what should I buy this week"; this answers "what about THIS part", and a
 * search that silently hid the part you asked for would be worse than useless. Anything
 * that would not appear on a dashboard comes back flagged instead.
 *
 * Matching follows the pattern proven in the OM Service app: codes are compared with
 * spaces stripped and case ignored, barcodes are checked too, and a description search is
 * split into words that must each appear in the code, description or Desc2.
 */
async function searchItems({ term = '', limit = 100 } = {}) {
  const cleaned = String(term).trim().replace(/\s+/g, ' ');
  if (cleaned.length < 2) return [];

  const squashed = cleaned.toUpperCase().replace(/\s/g, '');
  const words = cleaned.toUpperCase().split(' ').filter(Boolean).slice(0, 6);

  // STEP 1 — find the matching codes. Item alone is ~7,700 rows, so the function-wrapped
  // LIKE is cheap here. Every word must appear somewhere on the item, so "muffler gasket"
  // does not match everything containing "gasket".
  const wordClause = words
    .map(
      (_, i) =>
        '(UPPER(i.ItemCode) LIKE @w' + i +
        " OR UPPER(ISNULL(i.Description, '')) LIKE @w" + i +
        " OR UPPER(ISNULL(i.Desc2, '')) LIKE @w" + i + ')'
    )
    .join(' AND ');

  const MATCH_RANK = `
       CASE
         WHEN REPLACE(UPPER(i.ItemCode), ' ', '') = @exact THEN 0
         WHEN REPLACE(UPPER(i.ItemCode), ' ', '') LIKE @prefix THEN 1
         ELSE 2
       END`;

  const matchParams = {
    limit,
    exact: squashed,
    prefix: squashed + '%',
    contains: '%' + squashed + '%',
  };
  words.forEach((w, i) => {
    matchParams['w' + i] = '%' + w + '%';
  });

  const matches = await query(
    `SELECT TOP (@limit) i.ItemCode, ${MATCH_RANK} AS MatchRank
       FROM Item i
      WHERE REPLACE(UPPER(i.ItemCode), ' ', '') LIKE @contains
         OR EXISTS (
              SELECT 1 FROM ItemUOM u
               WHERE u.ItemCode = i.ItemCode
                 AND REPLACE(UPPER(ISNULL(u.BarCode, '')), ' ', '') = @exact
            )
         OR (${wordClause})
      ORDER BY ${MATCH_RANK}, i.ItemCode`,
    matchParams
  );

  if (matches.length === 0) return [];

  // STEP 2 — measure only those codes, passed as an explicit parameter list.
  //
  // This is deliberately two round trips. Done as one query with the matches in a CTE and
  // five `IN (SELECT ItemCode FROM matched)` subqueries, SQL Server re-evaluated the match
  // for each subquery and a broad term like "muffler gasket" took over 60 seconds. With a
  // fixed list it is well under a second. (No STRING_SPLIT here — this is SQL Server 2012.)
  const codes = matches.map((m) => m.ItemCode);
  const rank = new Map(matches.map((m) => [m.ItemCode, Number(m.MatchRank)]));

  const codeParams = {};
  codes.forEach((c, i) => {
    codeParams['c' + i] = c;
  });
  const codeList = codes.map((_, i) => '@c' + i).join(', ');

  const rows = await query(
    `WITH bal AS (
       SELECT s.ItemCode, SUM(s.Qty) AS Balance
         FROM StockDTL s
        WHERE s.ItemCode IN (${codeList})
        GROUP BY s.ItemCode
     ),
     sold AS (
       SELECT s.ItemCode, -SUM(s.Qty) AS QtyOut
         FROM StockDTL s
        WHERE s.ItemCode IN (${codeList})
          AND s.DocType IN (${SALES_DOC_TYPES})
          AND s.DocDate >= DATEADD(month, -@months, CAST(GETDATE() AS date))
        GROUP BY s.ItemCode
     ),
     lastSold AS (
       SELECT s.ItemCode, MAX(s.DocDate) AS LastSold
         FROM StockDTL s
        WHERE s.ItemCode IN (${codeList})
          AND s.DocType IN ('DO','CS','IV')
          AND s.Qty < 0
        GROUP BY s.ItemCode
     ),
     onOrder AS (
       SELECT d.ItemCode,
              SUM(d.Qty - ISNULL(d.TransferedQty, 0)) AS OnOrder,
              SUM(CASE WHEN h.DocDate >= DATEADD(month, -@netWindow, CAST(GETDATE() AS date))
                       THEN d.Qty - ISNULL(d.TransferedQty, 0) ELSE 0 END) AS OnOrderRecent,
              MIN(h.DocDate) AS OldestPODate,
              COUNT(DISTINCT h.DocNo) AS OpenPOs
         FROM PODTL d
         JOIN PO h ON h.DocKey = d.DocKey
        WHERE d.ItemCode IN (${codeList})
          AND h.Cancelled = 'F'
          AND d.Qty > ISNULL(d.TransferedQty, 0)
        GROUP BY d.ItemCode
     ),
     shelf AS (
       SELECT u.ItemCode, MAX(u.Shelf) AS Shelf
         FROM ItemUOM u
         JOIN Item it ON it.ItemCode = u.ItemCode AND u.UOM = it.BaseUOM
        WHERE u.ItemCode IN (${codeList})
        GROUP BY u.ItemCode
     )
     SELECT i.ItemCode,
            ${DESCRIPTION_EXPR} AS Description,
            ISNULL(NULLIF(LTRIM(RTRIM(i.Desc2)), ''), '') AS Desc2,
            ${BRAND_EXPR} AS Brand,
            ISNULL(i.BaseUOM, '') AS UOM,
            ISNULL(NULLIF(LTRIM(RTRIM(sh.Shelf)), ''), '') AS Shelf,
            i.IsActive,
            i.StockControl,
            CAST(ISNULL(b.Balance, 0) AS decimal(18,2)) AS Balance,
            CAST(ISNULL(so.QtyOut, 0) AS decimal(18,2)) AS QtySold,
            ls.LastSold,
            CAST(ISNULL(oo.OnOrder, 0) AS decimal(18,2)) AS OnOrder,
            CAST(ISNULL(oo.OnOrderRecent, 0) AS decimal(18,2)) AS OnOrderRecent,
            oo.OldestPODate,
            ISNULL(oo.OpenPOs, 0) AS OpenPOs
       FROM Item i
       LEFT JOIN bal b ON b.ItemCode = i.ItemCode
       LEFT JOIN sold so ON so.ItemCode = i.ItemCode
       LEFT JOIN lastSold ls ON ls.ItemCode = i.ItemCode
       LEFT JOIN onOrder oo ON oo.ItemCode = i.ItemCode
       LEFT JOIN shelf sh ON sh.ItemCode = i.ItemCode
      WHERE i.ItemCode IN (${codeList})`,
    { ...codeParams, months: DEMAND_MONTHS, netWindow: NET_ORDER_WINDOW_MONTHS }
  );

  return rows
    .map((r) => {
      const balance = Number(r.Balance);
      const qtySold = Number(r.QtySold);
      const monthlyRate = qtySold / DEMAND_MONTHS;
      const onOrderRecent = Number(r.OnOrderRecent);

      // A part with no sales in the demand window has no rate, so cover is undefined
      // rather than infinite and there is nothing to base a recommendation on. Say so,
      // rather than printing a confident zero.
      // A service or posting line (StockControl = F) can carry sales history and a wild
      // negative balance — A12 SVR AUTOMOWER sits at -477 — so it must never produce an
      // order recommendation. It is still returned, flagged, because someone searching
      // for it should see it rather than wonder why nothing came back.
      const isStockControlled = r.StockControl === 'T';
      const hasDemand = monthlyRate > 0 && isStockControlled;
      const target = ORDER_COVER_MONTHS * monthlyRate;

      return {
        itemCode: r.ItemCode,
        description: r.Description,
        desc2: r.Desc2,
        brand: r.Brand,
        uom: r.UOM,
        shelf: r.Shelf,
        balance,
        qtySold,
        monthlyRate,
        hasDemand,
        monthsCover: hasDemand ? balance / monthlyRate : null,
        suggestedOrder: hasDemand
          ? Math.max(0, Math.ceil(target - balance - onOrderRecent))
          : null,
        suggestedOrderGross: hasDemand ? Math.max(0, Math.ceil(target - balance)) : null,
        orderCoverMonths: ORDER_COVER_MONTHS,
        outOfStock: balance <= 0,
        lastSold: r.LastSold ? new Date(r.LastSold).toISOString().slice(0, 10) : null,
        onOrder: Number(r.OnOrder),
        onOrderRecent,
        openPOs: Number(r.OpenPOs),
        oldestPODate: r.OldestPODate
          ? new Date(r.OldestPODate).toISOString().slice(0, 10)
          : null,
        isActive: r.IsActive === 'T',
        isStockControlled,
      };
    })
    .sort(
      (a, b) =>
        (rank.get(a.itemCode) ?? 9) - (rank.get(b.itemCode) ?? 9) ||
        a.itemCode.localeCompare(b.itemCode)
    );
}

module.exports = {
  topSellers,
  lowStock,
  summary,
  itemDetail,
  discontinueCandidates,
  brands,
  searchItems,
};
