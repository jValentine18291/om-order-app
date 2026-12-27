// EVERY SEARCH BOX HAS ITS X. No database, no browser:
//
//   node tools/test-search-clear.js
//
// John, 27 Dec 2026: an x in any search box, to empty it in one tap. The x is
// markup beside the input, so a search box added later without it would go
// unnoticed. This finds search boxes by what they are - type="search", or a
// name ending the way ours do - and fails on one with no x, or with no
// placeholder (the x is hidden by the placeholder showing).
const fs = require("fs");
const path = require("path");
const read = (f) => fs.readFileSync(path.resolve(__dirname, "..", "frontend", f), "utf8");
let failures = 0, boxes = 0;
const check = (what, ok) => { if (!ok) failures++; console.log(`${ok ? "  ok  " : " FAIL "} ${what}`); };

// Named like form fields, but they are searches.
const ALSO = new Set(["cj-code", "qt-item", "code-input", "sw-filter", "ipl-filter"]);
// Has had an x of its own since the model picker was built.
const OWN = new Set(["ipl-search"]);
for (const f of ["index.html", "app.js", "sales-quote.js", "stock-watch.js"]) {
  const s = read(f);
  for (const m of s.matchAll(/<input\b[^>]*>/g)) {
    const id = (m[0].match(/\bid="([^"]*)"/) || [])[1] || "";
    if (!(/type="search"/.test(m[0]) || /-(q|search)$/.test(id) || ALSO.has(id)) || OWN.has(id)) continue;
    boxes++;
    const after = s.slice(m.index + m[0].length);
    const before = s.slice(0, m.index);
    check(`${f}: ${id || m[0]}`, /<span class="q-box"[^>]*>$/.test(before)
      && after.startsWith('<button type="button" class="q-x" aria-label="Clear search"></button></span>')
      && /placeholder="[^"]+"/.test(m[0]));
  }
}
check(`${boxes} search boxes found, 20 or more`, boxes >= 20);
check("the model picker still has its own", /id="ipl-search-clear"/.test(read("index.html")));
check("one handler, in app.js", read("app.js").split('closest(".q-x");\n').length === 2 || read("app.js").split('closest(".q-x");\r\n').length === 2);
console.log(failures ? `\n${failures} FAILED` : "\nAll passed");
process.exit(failures ? 1 : 0);
