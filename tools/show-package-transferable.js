// What AutoCount puts in Transferable on a package's own item lines, and
// whether slip 00431 is already on a document in AutoCount.
//
//   cd /d C:\om-order-app
//   node tools\show-package-transferable.js
//
// RUN THIS ON THE SERVER. It is the only machine that can reach AutoCount.
//
// WHY IT EXISTS
// 21 Dec 2026: slip 00431 (physical 37376) was the first Sales Order the app
// sent with an Item Package on it (SZEN 140082002 Cleaner Assy). AutoCount
// refused it: "Cannot insert the value NULL into column 'Transferable', table
// SODTL". The app copied the package layout from a cash sale, read by
// show-package-lines.js - which hides every "F" as well as every blank, so it
// could not tell "F" from nothing. This prints the real values, so the app
// writes what AutoCount itself writes.
//
// READ-ONLY. Every statement is a SELECT. There is no INSERT, UPDATE or DELETE
// anywhere in this file, and it writes nothing to disk.
const path = require("path");

try {
  require(path.resolve(__dirname, "..", "backend", "serviceEnv.js")).load();
} catch (e) {
  console.log("(could not read the service settings: " + e.message + ")");
}

const { query } = require(path.resolve(__dirname, "..", "backend", "data", "autocountConnection.js"));

const show = (v) => (v === null || v === undefined ? "NULL"
  : v instanceof Date ? v.toISOString().slice(0, 10) : `"${String(v).trim()}"`);

async function columnsOf(table) {
  const rows = await query(
    `SELECT COLUMN_NAME AS c, IS_NULLABLE AS n, COLUMN_DEFAULT AS d
       FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = @t`, { t: table });
  return Object.fromEntries(rows.map((r) => [r.c, r]));
}

async function main() {
  const who = await query("SELECT DB_NAME() AS db, SUSER_SNAME() AS login");
  console.log(`Connected to ${who[0].db} as ${who[0].login} (read-only)\n`);

  // 1. Package item lines on every kind of sales document.
  for (const t of ["SODTL", "DODTL", "IVDTL", "CSDTL"]) {
    const cols = await columnsOf(t);
    if (!cols.Transferable) { console.log(`=== ${t}: no Transferable column ===\n`); continue; }
    const tr = cols.Transferable;
    console.log(`=== ${t}: Transferable ${tr.n === "NO" ? "NOT NULL" : "may be NULL"}, default ${tr.d || "none"}` +
      (cols.DeliveryDate ? `; DeliveryDate ${cols.DeliveryDate.n === "NO" ? "NOT NULL" : "may be NULL"}` : "") + " ===");

    const kids = await query(
      `SELECT ISNULL(Transferable, '(NULL)') AS v, COUNT(*) AS n FROM [${t}]
        WHERE DtlType = 'P' GROUP BY ISNULL(Transferable, '(NULL)')`);
    console.log("  package ITEM lines (DtlType P): " +
      (kids.length ? kids.map((k) => `Transferable ${k.v} x ${k.n}`).join(", ") : "none on any document"));
    const parents = await query(
      `SELECT ISNULL(Transferable, '(NULL)') AS v, COUNT(*) AS n FROM [${t}]
        WHERE PackageDocKey IS NOT NULL GROUP BY ISNULL(Transferable, '(NULL)')`);
    console.log("  PACKAGE lines (PackageDocKey set): " +
      (parents.length ? parents.map((k) => `Transferable ${k.v} x ${k.n}`).join(", ") : "none"));

    const pick = ["DocKey", "DtlKey", "Seq", "DtlType", "ItemCode", "PackageDocKey", "ParentDtlKey",
                  "Qty", "SubQty", "Transferable", "TransferedQty", "DeliveryDate"].filter((c) => cols[c]);
    const sample = await query(
      `SELECT TOP 6 ${pick.map((c) => `[${c}]`).join(", ")} FROM [${t}]
        WHERE DocKey = (SELECT MAX(DocKey) FROM [${t}] WHERE DtlType = 'P')
        ORDER BY DtlKey`);
    if (sample.length) {
      console.log("  newest document with a package, its first lines:");
      sample.forEach((r) => console.log("    " + pick.map((c) => `${c}=${show(r[c])}`).join("  ")));
    }
    console.log("");
  }

  // 2. Every column a Sales Order line must have (NOT NULL, no default).
  const req = await query(
    `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME IN ('SO', 'SODTL')
        AND IS_NULLABLE = 'NO' AND COLUMN_DEFAULT IS NULL ORDER BY TABLE_NAME, ORDINAL_POSITION`);
  console.log("=== Required with no default ===");
  for (const t of ["SO", "SODTL"]) {
    console.log(`  ${t}: ` + req.filter((r) => r.t === t).map((r) => r.c).join(", "));
  }
  console.log("");

  // 3. Is slip 00431 / 37376 on any AutoCount document already?
  console.log("=== Slip 00431 / 37376 in AutoCount (since 1 Dec 2026) ===");
  let found = 0;
  for (const [hdr, dtl] of [["SO", "SODTL"], ["DO", "DODTL"], ["IV", "IVDTL"], ["CS", "CSDTL"]]) {
    const rows = await query(
      `SELECT DISTINCT h.DocNo, h.DocDate, h.DebtorCode, h.Cancelled, h.NetTotal
         FROM [${hdr}] h JOIN [${dtl}] d ON d.DocKey = h.DocKey
        WHERE h.DocDate >= '2026-12-01'
          AND (d.Description LIKE '%00431%' OR d.Description LIKE '%37376%'
               OR CAST(h.Remark1 AS NVARCHAR(200)) LIKE '%37376%' OR CAST(h.Remark1 AS NVARCHAR(200)) LIKE '%00431%')`)
      .catch(() => query(
        `SELECT DISTINCT h.DocNo, h.DocDate, h.DebtorCode, h.Cancelled, h.NetTotal
           FROM [${hdr}] h JOIN [${dtl}] d ON d.DocKey = h.DocKey
          WHERE h.DocDate >= '2026-12-01'
            AND (d.Description LIKE '%00431%' OR d.Description LIKE '%37376%')`))
      .catch((e) => { console.log(`  (could not search ${hdr}: ${e.message})`); return []; });
    rows.forEach((r) => {
      found++;
      console.log(`  ${hdr} ${r.DocNo}  ${show(r.DocDate)}  ${String(r.DebtorCode).trim()}  ` +
        `$${Number(r.NetTotal || 0).toFixed(2)}${String(r.Cancelled).trim() === "T" ? "  CANCELLED" : ""}`);
    });
  }
  const c0521 = await query(
    `SELECT DocNo, DocDate, NetTotal, Cancelled FROM SO
      WHERE DebtorCode = 'C0521' AND DocDate >= '2026-12-01' ORDER BY DocDate`);
  console.log(found ? "" : "  no document mentions 00431 or 37376");
  console.log(`  Sales Orders for C0521 Prince's Landscape since 1 Dec: ` +
    (c0521.length ? c0521.map((r) => `${r.DocNo} (${show(r.DocDate)}, $${Number(r.NetTotal || 0).toFixed(2)})`).join(", ") : "none"));
}

main().then(() => process.exit(0)).catch((e) => {
  console.error("\nStopped: " + e.message);
  process.exit(1);
});
