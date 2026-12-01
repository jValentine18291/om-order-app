// ADDING A MACHINE TO WHAT A PART FITS. No database needed:
//
//   node tools/test-part-fits.js
//
// John, 1 Dec 2026: an admin can add a machine to a part's "Fits" line from
// the app, which writes Item.Desc2 in AutoCount. Add only - removing stays in
// AutoCount. AutoCount is faked here, so this checks the exact line that would
// be written, and that nothing is written when it should not be.
const path = require("path");

let items = {};
const writes = [];
let refuseNextWrite = false;
async function query(sql, params = {}) {
  if (/INFORMATION_SCHEMA\.COLUMNS/.test(sql)) return [{ Len: 40 }];
  if (/SELECT TOP 1 ItemCode, Description, Desc2 FROM Item WHERE ItemCode = @code/.test(sql)) {
    const it = items[params.code];
    return it ? [{ ItemCode: params.code, ...it }] : [];
  }
  if (/SELECT Description, Desc2 FROM Item/.test(sql)) return Object.values(items);
  throw new Error("unexpected query: " + sql.slice(0, 80));
}
async function execute(sql, params = {}) {
  if (!/^UPDATE Item SET Desc2 = @next WHERE ItemCode = @code AND ISNULL\(Desc2, ''\) = @current$/.test(sql)) {
    throw new Error("unexpected write: " + sql);
  }
  writes.push({ ...params });
  if (refuseNextWrite) { refuseNextWrite = false; return { rowsAffected: 0 }; }
  const it = items[params.code];
  if (!it || (it.Desc2 || "") !== params.current) return { rowsAffected: 0 };
  it.Desc2 = params.next;
  return { rowsAffected: 1 };
}
const conn = path.resolve(__dirname, "..", "backend", "data", "autocountConnection.js");
require.cache[conn] = { id: conn, filename: conn, loaded: true, exports: { query, execute, inTransaction: async () => {} } };
const ac = require(path.resolve(__dirname, "..", "backend", "data", "autocountRepo.js"));

let failures = 0;
function check(what, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (expected ${JSON.stringify(want)})`}`);
}
async function refusal(fn) {
  try { await fn(); return ""; } catch (e) { return `${e.status} ${e.message}`; }
}

(async () => {
  items = {
    "SHUS 5372922-01": { Description: "Air filter", Desc2: "525, 545" },
    "SHUS TIGHT":      { Description: "Gasket", Desc2: "525,545" },
    "SHUS BLANK":      { Description: "Spring", Desc2: null },
    "SHUS COPY":       { Description: "Bar nose", Desc2: "Bar nose" },
    "SHUS NODESC":     { Description: "", Desc2: "Chain 72DL" },
    "SHUS LONG":       { Description: "Bolt", Desc2: "T435, T540XP, 525, 545, 550XP, 560XP" },
    "SHUS ALIAS":      { Description: "Filter", Desc2: "HBZ260" },
  };

  console.log("-- adding to a line that has machines --");
  let r = await ac.addPartFits("SHUS 5372922-01", "  550XP ");
  check("added on the end, in the line's own style", [r.status, r.new_desc2], ["updated", "525, 545, 550XP"]);
  check("AutoCount now holds it", items["SHUS 5372922-01"].Desc2, "525, 545, 550XP");
  check("the write is guarded by what the line read before",
    writes[writes.length - 1].current, "525, 545");
  r = await ac.addPartFits("SHUS TIGHT", "550XP");
  check("a tight line stays tight", r.new_desc2, "525,545,550XP");

  console.log("\n-- a blank line, and one that only repeats the description --");
  r = await ac.addPartFits("SHUS BLANK", "T435");
  check("blank becomes just the machine", [r.status, r.new_desc2], ["updated", "T435"]);
  r = await ac.addPartFits("SHUS COPY", "T540XP");
  check("a copy of the description is replaced, not added to", [r.status, r.old_desc2, r.new_desc2],
    ["updated", "Bar nose", "T540XP"]);

  console.log("\n-- nothing is written when it should not be --");
  let n = writes.length;
  r = await ac.addPartFits("SHUS 5372922-01", "525");
  check("already listed", [r.status, r.listed_as], ["unchanged", "525"]);
  r = await ac.addPartFits("SHUS 5372922-01", "550 xp");
  check("already listed in another spelling", [r.status, r.listed_as], ["unchanged", "550XP"]);
  r = await ac.addPartFits("SHUS ALIAS", "HBZ260EZ");
  check("already listed under an alias of the same machine", [r.status, r.listed_as], ["unchanged", "HBZ260"]);
  r = await ac.addPartFits("SHUS NODESC", "T435");
  check("no first description: the second line IS the name, so leave it", r.status, "no_description");
  r = await ac.addPartFits("SHUS LONG", "T540XP II");
  check("longer than AutoCount's column: refused, not truncated", [r.status, r.max], ["too_long", 40]);
  r = await ac.addPartFits("NO SUCH ITEM", "T435");
  check("an item AutoCount does not have", r.status, "not_found");
  check("none of those wrote anything", writes.length, n);

  check("two machines at once is refused",
    await refusal(() => ac.addPartFits("SHUS BLANK", "T435, T540")), "400 Add one machine at a time.");
  check("an empty machine is refused",
    await refusal(() => ac.addPartFits("SHUS BLANK", "   ")), "400 Enter the machine this part fits.");
  check("punctuation alone is refused",
    await refusal(() => ac.addPartFits("SHUS BLANK", "--")), "400 A machine needs at least a letter or a number.");
  check("still nothing written", writes.length, n);

  console.log("\n-- someone edits the part in AutoCount meanwhile --");
  refuseNextWrite = true;
  const before = items["SHUS BLANK"].Desc2;
  r = await ac.addPartFits("SHUS BLANK", "T540XP");
  check("the stale write is reported, not forced", r.status, "changed_meanwhile");
  check("and the line is untouched", items["SHUS BLANK"].Desc2, before);

  console.log("\n-- the suggestions offered while typing --");
  const v = await ac.fitsVocabulary();
  const of = (m) => (v.find((x) => x.model === m) || {}).parts || 0;
  check("counted across parts", [of("525"), of("545"), of("550XP")], [3, 3, 3]);
  check("a description copy is not a machine", v.some((x) => x.model === "Bar nose"), false);
  check("most-used first", v[0].parts >= v[v.length - 1].parts, true);

  console.log(failures ? `\n${failures} FAILED\n` : "\nall passed\n");
  process.exit(failures ? 1 : 0);
})();
