// Owner-level figures: what the stock is worth, whether sales are growing, and how much
// value is being written off through stock adjustments.
//
// A note on valuing stock. AutoCount's own valuation table, UTDStockCost, is EMPTY on this
// database — all 5,506 rows carry UTDQty 0, UTDCost 0 and a NULL AverageCost. Do not build
// on it. The costing is instead read from StockDTL.Cost, which AutoCount stamps on movements
// as a per-unit local-currency figure; the most recent one covers 5,380 of 5,477 in-stock
// items. See the README for why local currency matters here.

const { query } = require('../autocountConnection');
const { SALES_DOC_TYPES, itemPredicate, BRAND_EXPR } = require('./spareParts');

const brandFilter = (brand) => (brand ? `\n        AND ${BRAND_EXPR} = @brand` : '');
const brandParam = (brand) => (brand ? { brand } : {});

// Most recent unit cost from any movement that carried one. The rn = 1 filter sits inside
// the subquery deliberately — see the note in queries.js about the timeout this caused.
const LAST_COST_CTE = `
  lastCost AS (
    SELECT x.ItemCode, x.Cost
      FROM (
        SELECT s.ItemCode, s.Cost,
               ROW_NUMBER() OVER (
                 PARTITION BY s.ItemCode ORDER BY s.DocDate DESC, s.StockDTLKey DESC
               ) AS rn
          FROM StockDTL s
         WHERE s.Cost > 0
      ) x
     WHERE x.rn = 1
  )`;

const BALANCE_CTE = `
  bal AS (
    SELECT s.ItemCode, SUM(s.Qty) AS Balance FROM StockDTL s GROUP BY s.ItemCode
  )`;

// Sales movements carrying their own value, aggregated per item and half-year before the
// Item join so the scope filter runs against thousands of rows rather than hundreds of
// thousands.
const salesByPeriodCTE = (fromDate) => `
  mv AS (
    SELECT s.ItemCode, s.DocType, s.DtlKey, s.DocDate
      FROM StockDTL s
     WHERE s.DocType IN (${SALES_DOC_TYPES})
       AND s.DocDate >= '${fromDate}'
  ),
  sales AS (
    SELECT mv.ItemCode, mv.DocDate,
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

/** Stock on hand valued at its last known cost, plus the split by brand. */
async function stockValue({ scope = 'parts', brand = '' } = {}) {
  const rows = await query(
    `WITH ${BALANCE_CTE},
     ${LAST_COST_CTE}
     SELECT ${BRAND_EXPR} AS Brand,
            COUNT(*) AS Items,
            SUM(CASE WHEN c.Cost IS NULL THEN 1 ELSE 0 END) AS Unvalued,
            CAST(SUM(b.Balance * ISNULL(c.Cost, 0)) AS decimal(18,2)) AS ValueAtCost
       FROM bal b
       JOIN Item i ON i.ItemCode = b.ItemCode
       LEFT JOIN lastCost c ON c.ItemCode = b.ItemCode
      WHERE ${itemPredicate(scope)}${brandFilter(brand)}
        AND b.Balance > 0
      GROUP BY ${BRAND_EXPR}
      ORDER BY SUM(b.Balance * ISNULL(c.Cost, 0)) DESC`,
    brandParam(brand)
  );

  return rows.map((r) => ({
    brand: r.Brand,
    items: Number(r.Items),
    unvalued: Number(r.Unvalued),
    valueAtCost: Number(r.ValueAtCost),
  }));
}

/** Revenue per half-year, oldest first. */
async function revenueByHalf({ scope = 'parts', brand = '', fromYear = 2023 } = {}) {
  const rows = await query(
    `WITH ${salesByPeriodCTE(`${fromYear}-01-01`)},
     perItem AS (
       SELECT sa.ItemCode,
              YEAR(sa.DocDate) AS Yr,
              CASE WHEN MONTH(sa.DocDate) <= 6 THEN 1 ELSE 2 END AS Half,
              SUM(sa.Amount) AS Amount
         FROM sales sa
        GROUP BY sa.ItemCode, YEAR(sa.DocDate),
                 CASE WHEN MONTH(sa.DocDate) <= 6 THEN 1 ELSE 2 END
     )
     SELECT p.Yr, p.Half, CAST(SUM(p.Amount) AS decimal(18,2)) AS Revenue
       FROM perItem p
       JOIN Item i ON i.ItemCode = p.ItemCode
      WHERE ${itemPredicate(scope)}${brandFilter(brand)}
      GROUP BY p.Yr, p.Half
      ORDER BY p.Yr, p.Half`,
    brandParam(brand)
  );

  return rows.map((r) => ({
    year: Number(r.Yr),
    half: Number(r.Half),
    label: `${r.Yr} H${r.Half}`,
    revenue: Number(r.Revenue),
  }));
}

/** Rolling last-12-months revenue against the 12 months before it. */
async function revenueRolling({ scope = 'parts', brand = '' } = {}) {
  const rows = await query(
    `WITH ${salesByPeriodCTE('2000-01-01')},
     perItem AS (
       SELECT sa.ItemCode,
              SUM(CASE WHEN sa.DocDate >= DATEADD(month, -12, CAST(GETDATE() AS date))
                       THEN sa.Amount ELSE 0 END) AS Last12,
              SUM(CASE WHEN sa.DocDate >= DATEADD(month, -24, CAST(GETDATE() AS date))
                        AND sa.DocDate <  DATEADD(month, -12, CAST(GETDATE() AS date))
                       THEN sa.Amount ELSE 0 END) AS Prior12
         FROM sales sa
        GROUP BY sa.ItemCode
     )
     SELECT CAST(SUM(p.Last12) AS decimal(18,2)) AS Last12,
            CAST(SUM(p.Prior12) AS decimal(18,2)) AS Prior12
       FROM perItem p
       JOIN Item i ON i.ItemCode = p.ItemCode
      WHERE ${itemPredicate(scope)}${brandFilter(brand)}`,
    brandParam(brand)
  );

  const r = rows[0] || {};
  const last12 = Number(r.Last12 || 0);
  const prior12 = Number(r.Prior12 || 0);
  return {
    last12,
    prior12,
    changePct: prior12 ? ((last12 - prior12) / prior12) * 100 : null,
  };
}

/**
 * Stock written up or down through adjustments (DocType SA), by year.
 * TotalCost is the value impact; a negative year means stock value was written off.
 * This mixes genuine stock-take corrections with losses — it shows the size, not the cause.
 */
async function adjustmentsByYear({ scope = 'parts', brand = '' } = {}) {
  const rows = await query(
    `SELECT YEAR(s.DocDate) AS Yr,
            COUNT(*) AS Lines_,
            CAST(SUM(CASE WHEN s.Qty > 0 THEN s.Qty ELSE 0 END) AS decimal(18,2)) AS UnitsUp,
            CAST(SUM(CASE WHEN s.Qty < 0 THEN s.Qty ELSE 0 END) AS decimal(18,2)) AS UnitsDown,
            CAST(SUM(s.TotalCost) AS decimal(18,2)) AS ValueImpact
       FROM StockDTL s
       JOIN Item i ON i.ItemCode = s.ItemCode
      WHERE s.DocType = 'SA'
        AND ${itemPredicate(scope)}${brandFilter(brand)}
      GROUP BY YEAR(s.DocDate)
      ORDER BY YEAR(s.DocDate)`,
    brandParam(brand)
  );

  return rows.map((r) => ({
    year: Number(r.Yr),
    lines: Number(r.Lines_),
    unitsUp: Number(r.UnitsUp),
    unitsDown: Number(r.UnitsDown),
    valueImpact: Number(r.ValueImpact),
  }));
}

async function overview(opts = {}) {
  const [byBrand, halves, rolling, adjustments] = await Promise.all([
    stockValue(opts),
    revenueByHalf(opts),
    revenueRolling(opts),
    adjustmentsByYear(opts),
  ]);

  return {
    stock: {
      totalValue: byBrand.reduce((sum, b) => sum + b.valueAtCost, 0),
      totalItems: byBrand.reduce((sum, b) => sum + b.items, 0),
      unvalued: byBrand.reduce((sum, b) => sum + b.unvalued, 0),
      byBrand: byBrand.slice(0, 12),
    },
    revenue: { rolling, halves },
    adjustments,
  };
}

module.exports = { overview };
