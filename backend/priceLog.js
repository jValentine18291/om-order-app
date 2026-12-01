// priceLog.js
// ============================================================================
// Text-file audit log for every price the app writes into AutoCount.
//
// This log matters more than a normal app log. Writing straight to AutoCount's
// database bypasses AutoCount's OWN audit trail, so if a price is ever queried
// months later this file is the only record of who set it and when. It is
// append-only, never rotated, and plain text — open it in Notepad any time.
//
// Format:
//   2026-08-24 11:20:05 | Parts Diagram | SZEN 612912230C | List Price | not set -> 12.80 | JT (sales) | updated in AutoCount
//   2026-08-24 11:21:40 | Slip 00012 | SZEN 140051111 | Contractor Price | not set -> 9.50 | WJ (tech) | updated in AutoCount
//
// Every attempt is logged, including the ones that changed nothing, so a
// missing line means the request never reached the server.
// ============================================================================

const fs = require("fs");
const path = require("path");

const LOG_PATH = path.join(__dirname, "price-updates.log");

function ts() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
         `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// A price that was never set reads better as "not set" than "0.00", which
// looks like someone deliberately priced the part at zero.
//
// A non-numeric string is passed straight through, for the one case where the
// old price is neither blank nor known: an overwrite refused before AutoCount
// was ever asked. Printing "not set" there would record that the part had no
// price, which is the opposite of what happened - the whole reason the attempt
// was refused is that it HAD one.
const amount = (v) => {
  if (typeof v === "string" && v.trim() && !Number.isFinite(Number(v))) return v.trim();
  return v === null || v === undefined || Number(v) === 0 ? "not set" : Number(v).toFixed(2);
};

function logPriceEvent({ source, itemCode, tier, oldPrice, newPrice, who, outcome }) {
  const line =
    `${ts()} | ${source || "-"} | ${itemCode || "-"} | ${tier || "-"} | ` +
    `${amount(oldPrice)} -> ${amount(newPrice)} | ${who || "-"} | ${outcome}\n`;
  try {
    fs.appendFileSync(LOG_PATH, line);
  } catch (e) {
    console.error("[priceLog] could not write log:", e.message);
  }
}

// Shelf locations, same reasoning and a file of their own. A location is
// MEANT to change, so unlike a price there is no "already set" guard to fall
// back on - this log is the whole safety net for a shelf that was moved by
// mistake, because it records what it used to be.
const LOCATION_LOG_PATH = path.join(__dirname, "location-updates.log");

function logLocationEvent({ source, itemCode, oldShelf, newShelf, who, outcome }) {
  const place = (v) => (v === null || v === undefined || String(v).trim() === "" ? "not set" : String(v).trim());
  const line =
    `${ts()} | ${source || "-"} | ${itemCode || "-"} | ` +
    `${place(oldShelf)} -> ${place(newShelf)} | ${who || "-"} | ${outcome}
`;
  try {
    fs.appendFileSync(LOCATION_LOG_PATH, line);
  } catch (e) {
    console.error("[locationLog] could not write log:", e.message);
  }
}

// Machines added to what a part fits (Item.Desc2). Same reasoning again: a
// write AutoCount keeps no record of, so this is the record. It holds the
// whole line before and after, so any addition can be undone by hand.
//   2026-12-01 15:02:11 | Find Part | SHUS 5372922-01 | + 550XP | 525, 545 -> 525, 545, 550XP | JT (admin) | updated in AutoCount
const FITS_LOG_PATH = path.join(__dirname, "fits-updates.log");

function logFitsEvent({ source, itemCode, model, oldLine, newLine, who, outcome }) {
  const line_ = (v) => (v === null || v === undefined || String(v).trim() === "" ? "blank" : String(v).trim());
  const line =
    `${ts()} | ${source || "-"} | ${itemCode || "-"} | + ${model || "-"} | ` +
    `${line_(oldLine)} -> ${newLine === undefined ? "-" : line_(newLine)} | ${who || "-"} | ${outcome}\n`;
  try {
    fs.appendFileSync(FITS_LOG_PATH, line);
  } catch (e) {
    console.error("[fitsLog] could not write log:", e.message);
  }
}

module.exports = {
  logPriceEvent, LOG_PATH, logLocationEvent, LOCATION_LOG_PATH, logFitsEvent, FITS_LOG_PATH,
};
