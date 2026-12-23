// NO WINDOW CLOSES ON A CLICK OUTSIDE IT (John, 23 Dec 2026).
//
//   node tools/test-windows-close.js
//
// Selecting text with a mouse and letting go past the window's edge counts as a
// click outside it, and that closed the window with whatever had been typed.
// "Make those windows close only with X or Cancel or their own version of a
// Done/Save button." So every window has a close button that works, and nothing
// listens for a click on the dark surround.
const fs = require("fs"), path = require("path");
const front = path.resolve(__dirname, "..", "frontend");
const html = fs.readFileSync(path.join(front, "index.html"), "utf8");
const files = fs.readdirSync(front).filter((f) => f.endsWith(".js"));
const js = files.map((f) => fs.readFileSync(path.join(front, f), "utf8")).join("\n");
let failures = 0;
function check(what, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (expected ${JSON.stringify(want)})`}`);
}
const windows = [...html.matchAll(/class="modal-overlay[^"]*" id="([^"]+)"/g)].map((m) => ({ id: m[1], at: m.index }));
check("the windows were found", windows.length === html.split('class="modal-overlay').length - 1 && windows.length > 20, true);

const noX = windows.filter((w, i) => {
  const part = html.slice(w.at, i + 1 < windows.length ? windows[i + 1].at : undefined);
  const x = (part.match(/<button[^>]*class="modal-x"[^>]*>/) || [""])[0];
  const id = (x.match(/id="([^"]+)"/) || [])[1];
  return !id || !(js.includes(`$("${id}").addEventListener("click"`) || js.includes(`$("${id}").onclick`) || js.includes(`b.id === "${id}"`));
}).map((w) => w.id);
check("every one has an X that does something", noX, []);

const outside = js.split("\n").filter((l) => /\.target(\.id)?\s*===?\s*(\$\("[\w-]+-(modal|win)"\)|"[\w-]+-(modal|win)"|modal\b|winEl\b|overlay\b)/.test(l)).map((l) => l.trim());
check("none closes on a click outside it", outside, []);
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
