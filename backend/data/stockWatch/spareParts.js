// What counts as a "spare part", and what counts as a sale.
//
// This is the one file to edit when the purchaser disagrees with what shows up
// in the lists. Everything else builds on these definitions.
//
// Derived from live inspection of AED_OUTBOARD (Aug 2026):
//  - Item codes are the reliable signal. "S..." = spare part, "U..." = whole machine.
//    Only 2 of 7,771 items break the convention.
//  - Item.ItemType is NOT reliable on its own: 3,361 legacy items migrated in 2022 were
//    never tagged, and they outsell the tagged ones. Tagging has been good since 2023.
//  - "A..." and "MISC..." codes are service and catch-all lines (A8 SPARE PARTS,
//    A1 SVR LANDSCAPE, MISC - DISM). They carry large quantities and are meaningless
//    as parts, so they are excluded.

// Sales = stock leaving on a sales document. CN (credit note) brings stock back and
// nets off automatically, because StockDTL records returns as positive quantities.
const SALES_DOC_TYPES = "'DO','CS','IV','CN'";

// How much stock a suggested order should buy, in months of demand.
//
// Kept deliberately separate from the "flag below N months of cover" dropdown. That
// dropdown decides which parts are worth LOOKING at; this decides how much to BUY once
// you've decided to. Tying them together meant loosening the filter to spot more parts
// also inflated every quantity on the page.
//
// The demand rate itself always comes from the last 12 months of sales (DEMAND_MONTHS),
// so seasonality averages out; this constant only sets how far ahead you are buying.
const ORDER_COVER_MONTHS = 6;
const DEMAND_MONTHS = 12;

// When the suggestion deducts stock already on order, only purchase orders raised within
// this many months count. Older open POs are treated as abandoned paperwork rather than
// goods in transit — there are open lines dating back to 2022 that will never be received,
// and deducting those would suppress a reorder for something that is never coming.
const NET_ORDER_WINDOW_MONTHS = 6;

// Only items sold since this date are eligible for either list. Set by John:
// anything that hasn't sold since 2024 is treated as dead stock and stays hidden,
// which stands in for the Discontinued flag that nobody fills in.
const ACTIVE_SINCE = '2024-01-01';

// Item codes that are never real spare parts.
const EXCLUDED_CODE_PREFIXES = [
  'U', // whole machines: UHUQ, UZEN, UBNS, UMWR...
  'A', // service and catch-all lines: A1 SVR, A5 SVR, A7 SVR, A8 SPARE PARTS
];

const EXCLUDED_CODE_PATTERNS = [
  'MISC%', // MISC - DISM "Dismantled Parts (New)" and friends
];

// ItemTypes that are clothing, safety gear, chemicals or consumables rather than parts.
// Move an entry out of this list to make it appear in the dashboards.
const EXCLUDED_ITEM_TYPES = [
  'ACC',
  'GLOVES',
  'BODY WEAR',
  'HEAD WEAR',
  'EYE WEAR',
  'EAR PROTECT',
  'HELMET',
  'BAG',
  'TOY',
  'UN',
  'RIDE ON',
  'ENGINE OIL',
  '2T OIL',
  'HYDRAULIC OI',
  'GREASE',
  'HERBICIDE',
  'PESTICIDE',
  'DISINFECTANT',
  'NYLON', // nylon trimmer line — a consumable. Remove this line to include it.
];

function quoteList(values) {
  return values.map((v) => `'${v.replace(/'/g, "''")}'`).join(', ');
}

// Always excluded, in every scope: anything AutoCount does not stock-control.
//
// StockControl = 'F' marks the posting and service lines — 42 items in the active
// catalogue, including 97/98/99 -SALES, every A-code service line, B1 - OTHER PURCHASE and
// the MISC - group. They carry huge phantom balances and values: B1 - OTHER PURCHASE alone
// showed a balance of 4,881 worth $815,731, which was 48% of the reported dormant stock
// value under the "all stock items" scope, and 99 -SALES contributed $3.4m of fictional
// revenue in a single half-year.
//
// This is the primary guard. The code-prefix rules below are kept as a second line of
// defence, since they cost nothing and still hold if someone flips a flag by accident.
const NON_STOCK_PREDICATE = `
      i.IsActive = 'T'
  AND i.StockControl = 'T'
  AND i.ItemCode NOT LIKE 'A%'
  AND ${EXCLUDED_CODE_PATTERNS.map((p) => `i.ItemCode NOT LIKE '${p}'`).join('\n  AND ')}`;

// SQL predicate identifying a spare part. Expects the Item table aliased as `i`.
const SPARE_PART_PREDICATE = `${NON_STOCK_PREDICATE}
  AND (i.ItemCode LIKE 'S%' OR i.ItemType = 'SP')
  AND ${EXCLUDED_CODE_PREFIXES.map((p) => `i.ItemCode NOT LIKE '${p}%'`).join('\n  AND ')}
  AND (i.ItemType IS NULL OR i.ItemType NOT IN (${quoteList(EXCLUDED_ITEM_TYPES)}))`;

// The non-parts merchandise range, by John's list. These are real Item.ItemCategory values
// — all seven exist in the database exactly as spelled here.
const MERCHANDISE_CATEGORIES = [
  'MERCHANDISE',
  'APPAREL',
  'TOY',
  'ACCESSORIES',
  'ARBORIST',
  'PPE',
  'TOOLS',
];

// Everything in those categories that is NOT a spare part. Machines are not excluded:
// the category list is what defines membership, so a machine filed under TOOLS belongs.
const MERCHANDISE_PREDICATE = `${NON_STOCK_PREDICATE}
  AND NOT (i.ItemCode LIKE 'S%' OR i.ItemType = 'SP')
  AND i.ItemCategory IN (${quoteList(MERCHANDISE_CATEGORIES)})`;

// Item types that are clothing or safety gear even when they carry a machine code — the
// Xplorer caps and t-shirts are UHUQ items, and 52 of them would otherwise be listed as
// machine units.
const MACHINE_EXCLUDED_ITEM_TYPES = [
  'BODY WEAR',
  'HEAD WEAR',
  'EYE WEAR',
  'EAR PROTECT',
  'HELMET',
  'GLOVES',
  'BOOT',
  'BAG',
  'TOY',
  'ACC',
  'SP',
];

// Whole machine units. "U..." is the code convention, and ItemType 'UN' catches the seven
// genuine machines that were coded M... instead (Koshin water pumps, a Den-Sin pressure
// cleaner, a chipper, sprayers, a Mori hedge trimmer).
//
// The S-prefix exclusion matters: three spare parts are mistagged as ItemType 'UN' — a
// Kawasaki engine, a guide bar and a hexagon head screw — and would otherwise appear here
// as machines.
const MACHINE_PREDICATE = `${NON_STOCK_PREDICATE}
  AND (i.ItemCode LIKE 'U%' OR i.ItemType = 'UN')
  AND i.ItemCode NOT LIKE 'S%'
  AND (i.ItemType IS NULL OR i.ItemType NOT IN (${quoteList(MACHINE_EXCLUDED_ITEM_TYPES)}))`;

/**
 * Which items a report covers.
 *   'parts' — spare parts only (the default view)
 *   'all'   — every stock item: parts plus machines, oils, chemicals, PPE and consumables.
 *             Service and catch-all lines stay out even here, because they are not stock.
 *   'merch' — non-parts merchandise: the seven categories in MERCHANDISE_CATEGORIES,
 *             with spare parts excluded.
 *   'machines' — whole machine units, with apparel and spare parts excluded.
 */
function itemPredicate(scope) {
  if (scope === 'all') return NON_STOCK_PREDICATE;
  if (scope === 'merch') return MERCHANDISE_PREDICATE;
  if (scope === 'machines') return MACHINE_PREDICATE;
  return SPARE_PART_PREDICATE;
}

// Brand for filtering and display. Expects the Item table aliased as `i`.
//
// Item.ItemBrand is the source: it is filled for all but 139 of ~6,900 spare parts, and it
// agrees with the item-code prefixes almost perfectly (SHUQ→HUSQVARNA 99.4%, SBNS→BNS 99.7%).
// The prefix alone is not enough — M-coded parts (Champion, NGK, Bosch, Bando, Honda) do not
// encode brand at all, and M161 has 40 of 60 parts with no brand recorded.
//
// Two deliberate departures from what AutoCount stores:
//  * SHCN parts are recorded as plain "HUSQVARNA" but are the Husqvarna Construction range,
//    a separate brand to OM. The code prefix identifies them at 100%, so it wins here.
//  * The "R" twins (ZENOAH R, HUSQVARNA R, BNS R, PULSFOG R) are folded into their parent
//    brand, per John's instruction.
// Prefix → brand rescues, applied ONLY where ItemBrand is blank so a recorded brand is
// never overridden. Confirmed by John, Aug 2026:
//   SHOL / UHOL = Hockman Lewis. Spelled to match the 11 items that already carry the brand,
//                 so the 8 blank ones merge into that entry instead of forming a near-duplicate.
//   SMWR / UMWR = Mowrator. No item records this brand today, so the entry is new.
//   SJHM        = deliberately left unmapped; John said to ignore it.
const BRAND_EXPR = `
  CASE
    WHEN i.ItemCode LIKE 'SHCN%' THEN 'HUSQVARNA CONSTRUCTION'
    WHEN NULLIF(LTRIM(RTRIM(i.ItemBrand)), '') IS NULL
     AND (i.ItemCode LIKE 'SHOL%' OR i.ItemCode LIKE 'UHOL%') THEN 'HOCKMAN LEWIS'
    WHEN NULLIF(LTRIM(RTRIM(i.ItemBrand)), '') IS NULL
     AND (i.ItemCode LIKE 'SMWR%' OR i.ItemCode LIKE 'UMWR%') THEN 'MOWRATOR'
    WHEN NULLIF(LTRIM(RTRIM(i.ItemBrand)), '') IS NULL THEN '(unspecified)'
    WHEN RIGHT(LTRIM(RTRIM(i.ItemBrand)), 2) = ' R'
      THEN LEFT(LTRIM(RTRIM(i.ItemBrand)), LEN(LTRIM(RTRIM(i.ItemBrand))) - 2)
    ELSE LTRIM(RTRIM(i.ItemBrand))
  END`;

// Description is often NULL on this database — fall back to Desc2, then the code itself.
const DESCRIPTION_EXPR = `ISNULL(NULLIF(i.Description, ''), ISNULL(NULLIF(i.Desc2, ''), i.ItemCode))`;

module.exports = {
  SALES_DOC_TYPES,
  ACTIVE_SINCE,
  ORDER_COVER_MONTHS,
  DEMAND_MONTHS,
  NET_ORDER_WINDOW_MONTHS,
  SPARE_PART_PREDICATE,
  itemPredicate,
  BRAND_EXPR,
  MERCHANDISE_CATEGORIES,
  MACHINE_EXCLUDED_ITEM_TYPES,
  DESCRIPTION_EXPR,
  EXCLUDED_ITEM_TYPES,
};
