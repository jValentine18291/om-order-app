// PARTS WITH NONE IN STOCK GO INTO AUTOCOUNT AS "MISC - UNACC". No database:
//
//   node tools/test-so-no-stock-misc.js
//
// John, 27 Dec 2026: a part a technician fitted that AutoCount holds none of
// goes on the Sales Order as MISC - UNACC, with its part number and name as the
// description. Always, without asking. AutoCount is faked here.
//
// Checked: 0 and below are changed; one left where two were fitted is not;
// service codes, MISC codes and packages are left alone; quantity, price, GST,
// totals and the models line are the same either way; the unit is one
// MISC - UNACC has; and if stock cannot be read, or MISC - UNACC is missing,
// every line keeps its own code and the order is still built.
const path = require("path");

const STOCK = {
  "SZEN 678213441": 0, "M1618GC 330285400R": -3, "SZEN 0125230520": 1,
  "SHUQ 580715603": 12, "SHUQ 503230024": null, "DANGER SIGN BOARD": 0,
};
let units = ["BTL", "DOZ", "FT", "KG", "MTR", "PC", "SET", "UN"];
let stockFails = false;
async function query(sql, params = {}) {
  if (/FROM StockDTL/.test(sql)) {
    if (stockFails) throw new Error("timeout");
    if (!/StockControl = 'T'/.test(sql)) throw new Error("asked for items that carry no stock");
    return Object.values(params).filter((c) => c.toUpperCase() in STOCK)
      .map((c) => ({ ItemCode: c, BalQty: STOCK[c.toUpperCase()] }));
  }
  if (/FROM ItemUOM/.test(sql)) return params.code === "MISC - UNACC" ? units.map((UOM) => ({ UOM })) : [{ UOM: "PC" }];
  if (/FROM Debtor/.test(sql)) return [{ CompanyName: "TEST CO", DisplayTerm: "C.O.D" }];
  if (/FROM Package WHERE/.test(sql)) return [{ DocKey: 1, PackageCode: params.c, Description: "Kit", UserUOM: "SET" }];
  if (/FROM PackageDTL/.test(sql)) return [{ Seq: 16, ItemCode: "SZEN 678213441", Description: "Plate", UOM: "PC", Qty: 1, UnitPrice: 5 }];
  if (/SELECT ItemCode, Desc2 FROM Item/.test(sql)) return Object.values(params).map((c) => ({ ItemCode: c, Desc2: "fits " + c }));
  if (/SELECT DocNo FROM SO/.test(sql)) return [];
  throw new Error("unexpected query: " + sql.slice(0, 80));
}
const conn = path.resolve(__dirname, "..", "backend", "data", "autocountConnection.js");
require.cache[conn] = { id: conn, filename: conn, loaded: true, exports: { query, execute: async () => {} } };
const so = require(path.resolve(__dirname, "..", "backend", "data", "autocountSalesOrder.js"));

let failures = 0;
function check(what, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (expected ${JSON.stringify(want)})`}`);
}
const part = (item_code, description, more = {}) => ({ item_code, description, uom: "PC", unit_price: 12.2, quantity: 1, ...more });
const build = (...parts) => so.buildRows({ slipNumber: "00123", debtorCode: "C0112", lines: [
  { item_code: "A1 SVR LANDSCAPE", description: "Service", uom: "NOS", unit_price: 65, quantity: 1 },
  { item_code: "", description: "BK3410, S/S: 00123 - 1/1" },
  ...parts,
  { item_code: "", description: "SubTotal" },
] });
const line = (built, n = 2) => { const d = built.details[n]; return [d.ItemCode, d.Description, d.UOM, d.Qty, d.UnitPrice]; };

(async () => {
  let b = await build(part("SZEN 678213441", "Plate", { quantity: 2 }));
  check("none in stock: MISC - UNACC, part number and name", line(b), ["MISC - UNACC", "P/N: 678213441 Plate", "PC", 2, 12.2]);
  check("the models it fits stay", b.details[2].Desc2, "fits SZEN 678213441");
  check("and it is reported", b.billedAsMisc, ["SZEN 678213441"]);
  const same = [b.totalExTax, b.totalTax, b.net];

  STOCK["SZEN 678213441"] = 5;
  b = await build(part("SZEN 678213441", "Plate", { quantity: 2 }));
  check("in stock: its own code", line(b), ["SZEN 678213441", "Plate", "PC", 2, 12.2]);
  check("the money is the same either way", [b.totalExTax, b.totalTax, b.net], same);
  STOCK["SZEN 678213441"] = 0;

  check("below zero", line(await build(part("M1618GC 330285400R", "Filter R (WALBRO)")))[1], "P/N: 330285400R Filter R (WALBRO)");
  check("never had any", line(await build(part("SHUQ 503230024", "Washer")))[0], "MISC - UNACC");
  check("a code that differs only in capitals", line(await build(part("szen 678213441", "Plate")))[0], "MISC - UNACC");
  check("one left, two fitted: its own code", line(await build(part("SZEN 0125230520", "Screw", { quantity: 2 })))[0], "SZEN 0125230520");
  check("a code with no supplier word is kept whole", line(await build(part("Danger Sign Board", "Sign")))[1], "P/N: Danger Sign Board Sign");
  check("the number is not said twice", line(await build(part("SZEN 678213441", "678213441 Plate")))[1], "P/N: 678213441 Plate");
  check("the longest codes", so.partNumberOf("SPUL K10SP 103c G00008"), "K10SP 103c G00008");
  check("sold by the metre stays by the metre", line(await build(part("SZEN 678213441", "Hose", { uom: "MTR" })))[2], "MTR");
  check("a unit it does not have becomes PC", line(await build(part("SZEN 678213441", "Plate", { uom: "TIN" })))[2], "PC");

  b = await build(part("MISC - DISM", "Loom"), part("A7 SVR WAREHOUSE", "Welding"), part("SHUQ 580715603", "Blade"));
  check("MISC, service and stocked lines are left alone", [2, 3, 4].map((n) => b.details[n].ItemCode),
    ["MISC - DISM", "A7 SVR WAREHOUSE", "SHUQ 580715603"]);
  check("the opener too", b.details[0].ItemCode, "A1 SVR LANDSCAPE");
  check("nothing to report", b.billedAsMisc, []);

  b = await build(part("SZEN KIT", "Kit", { is_package: 1, uom: "SET" }));
  check("a package's items keep their codes", [b.details[3].DtlType, b.details[3].ItemCode], ["P", "SZEN 678213441"]);

  console.warn = () => {};
  stockFails = true;
  b = await build(part("SZEN 678213441", "Plate"));
  check("stock cannot be read: its own code, order still built", [line(b)[0], b.billedAsMisc], ["SZEN 678213441", []]);
  stockFails = false; units = [];
  check("no MISC - UNACC in AutoCount: its own code", line(await build(part("SZEN 678213441", "Plate")))[0], "SZEN 678213441");

  console.log(failures ? `\n${failures} FAILED` : "\nAll passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
