/**
 * Burrito Challenge sign-ups: website form -> this Google Sheet.
 *
 * Lives inside the "Burrito Challenge Sign-ups (Jan 2027)" Sheet
 * (Extensions > Apps Script), deployed as a web app:
 *   Execute as: Me    Who has access: Anyone
 * The web app URL goes in SIGNUP_URL in burrito-challenge/index.html.
 *
 * Columns: Signed up (Hilo time) | Name | Phone | Email | Thursday | Instagram | Notes
 *          | Checked in | Finished? | Time | Staff notes   (last four are for staff)
 */
const DAYS = ["Thu Jan 7", "Thu Jan 14", "Thu Jan 21", "Thu Jan 28"];

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    let d = {};
    try { d = JSON.parse((e && e.postData && e.postData.contents) || "{}"); } catch (err) { return out({ ok: false, error: "bad request" }); }
    if (d.website) return out({ ok: true }); // honeypot: bots fill the hidden field, people don't

    const name = clean(d.name, 80), phone = String(d.phone || "").trim().slice(0, 30), email = clean(d.email, 120);
    const day = String(d.day || "").trim(), ig = clean(d.instagram, 40), notes = clean(d.notes, 300);
    const digits = phone.replace(/\D/g, "");
    if (!name || digits.length < 7 || DAYS.indexOf(day) < 0) return out({ ok: false, error: "missing fields" });

    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
    const rows = sh.getDataRange().getValues().slice(1);
    // Same phone, same Thursday: already on the list, so don't add a second row.
    if (rows.some(r => String(r[2]).replace(/\D/g, "") === digits && String(r[4]) === day)) return out({ ok: true, duplicate: true });

    const when = Utilities.formatDate(new Date(), "Pacific/Honolulu", "yyyy-MM-dd h:mm a");
    // Leading ' stores phone and day as plain text. Without it Sheets turns "Thu Jan 7" into a date.
    sh.appendRow([when, name, "'" + phone, email, "'" + day, ig, notes]);
    return out({ ok: true });
  } finally {
    lock.releaseLock();
  }
}

// Health check and sign-up counts per Thursday, e.g. for caps later.
function doGet() {
  const rows = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0].getDataRange().getValues().slice(1);
  const counts = {};
  DAYS.forEach(k => counts[k] = rows.filter(r => String(r[4]) === k).length);
  return out({ ok: true, counts: counts });
}

// Trim, cap the length, and stop text starting with = + - @ from being read as a formula.
function clean(v, n) {
  v = String(v == null ? "" : v).trim().slice(0, n);
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
