/**
 * Bhajan Beatz | Bhajan Jamming & Clubbing — registration + QR entry tickets (free or paid by Zelle/cash)
 * Runs as a Google Apps Script web app attached to a Google Sheet. No servers, no cost.
 *
 * Pages (all at the same web app URL):
 *   <url>              Registration form (shows seats left; waitlist when full)
 *   <url>?t=BB-XXXXXX  An attendee's ticket (QR code). Volunteers who unlocked
 *                      the door PIN on their phone also see a "Check in" button here.
 *   <url>?page=door    Door desk: PIN unlock, live counts, search by name/email/ticket.
 *   <url>?page=rsvp&t=..&k=..  Reconfirm page (from the reconfirm email): "I'm coming" / "Release my seat".
 *   <url>?page=report  Organizer report (same door PIN): totals, sign-ups per day, party sizes, arrivals.
 *
 * Only the plain <url> is for the public. Never post the ?page=door or ?page=report links.
 */

// ===== SETTINGS: edit these =====
var SETTINGS = {
  EVENT_NAME: 'Bhajan Beatz | Bhajan Jamming & Clubbing',
  EVENT_WHEN: 'Sunday, December 27, 2026 · 4 PM – 8 PM',
  EVENT_EXTRA: 'Served with Snacks, Chai & Delicious Dinner',   // extra line under the date ('' hides it)
  EVENT_WHERE: 'UUCD, 24 Clapboard Ridge Rd, Danbury, CT',
  PRESENTED_BY: 'Presented by Sai Sannidhi',
  CAPACITY: 75,          // total seats when PRICE_TIERS is empty (with tiers, capacity = sum of tier seats)
  MAX_PARTY: 5,          // most people one registration can bring
  REGISTRATION_OPEN: true,
  ORGANIZER_EMAIL: '',   // optional: shown on emails as reply-to

  // ----- Ticket price -----
  // Tiers: seats are priced by their place in line. All 100 seats free (Nov 24).
  // An order that crosses a tier line pays each seat at its own tier (e.g. 2 free + 2 x $20).
  // Remove all tiers (PRICE_TIERS: []) to use one flat PRICE_PER_PERSON instead (0 = free event).
  PRICE_TIERS: [
    { seats: 100, price: 0 }
  ],
  // Optional wording for the price line on the page ('' = built from the tiers, e.g. "First 80 free, next 20 at $20").
  PRICE_LABEL: 'Overwhelming response: 80 seats gone in a day! So ALL 100 seats are now FREE 🎉 Grab one of the last few!',
  PRICE_PER_PERSON: 50,  // only used when PRICE_TIERS is empty
  ZELLE_TO: 'FILL IN: Zelle email or phone',
  ZELLE_NAME: 'FILL IN: name the Zelle account shows',
  PAYPAL_ME: '',         // optional: your PayPal.me name, e.g. 'SaiSannidhi' for paypal.me/SaiSannidhi ('' hides PayPal)
  CASH_INFO: 'Cash can be handed to an organizer at Sai Sannidhi.',
  PAY_WITHIN_DAYS: 3,    // shown to people; unpaid holds are NOT released automatically
  REFUND_POLICY: 'Cancellation Penalty - $100',   // shown on the registration page and in emails ('' hides it)
  SHEET_NAME: 'Registrations',
  // ----- Attendance reconfirmation (Dec 6) -----
  RSVP_BY: 'Thursday, December 10',        // reply-by date shown in the reconfirm email and page
  ARRIVAL_NOTE: 'Doors open at 4:00 PM for snacks and chai. The program starts at 4:30 PM sharp.',
  NO_SHOW_NOTE: 'A gentle note: seats are limited, so a $100 no-show fee applies to seats left empty without letting us know. A quick tap on one of the buttons above is all it takes.',
  // Public site (GitHub Pages) address, ending in '/'. When set, ticket links and QR codes point there.
  // Leave '' to use Google's own pages at the /exec link.
  PUBLIC_SITE_URL: 'https://bjtickets.saisannidhiusa.org/'
};
// The door PIN is NOT kept in code. Set it once by running setDoorPin() from the editor.

var HEADERS = ['Ticket ID', 'Registered At', 'Name', 'Email', 'Phone', 'Party Size',
               'Status', 'Checked In At', 'Checked In Count', 'Notes', 'Amount Due', 'Amount Paid', 'Paid Via', 'Paid At',
               'RSVP', 'RSVP At', 'Reconfirm Emails'];
var COL_KEYS = ['id', 'at', 'name', 'email', 'phone', 'party', 'status', 'inAt', 'inCount', 'notes',
                'due', 'paid', 'via', 'paidAt', 'rsvp', 'rsvpAt', 'rsvpSent'];   // same order as HEADERS
// Column positions (0-based). These defaults are replaced by sheet_(), which reads the real header row,
// so you can insert, move or add columns (e.g. "Language") without breaking the script.
// Only the header TEXT matters: keep the names in HEADERS spelled the same in row 1.
var COL = {}; COL_KEYS.forEach(function (k, i) { COL[k] = i; });
var WIDTH = HEADERS.length;   // number of columns to read; updated by sheet_()
// Optional extra columns the script reads if present (header text, case-insensitive, starts with).
var OPTIONAL_COLS = { language: 'language' };
var PENDING = 'Pending payment';
function tiers_() {
  var t = (SETTINGS.PRICE_TIERS || []).filter(function (x) { return Number(x.seats) > 0; })
    .map(function (x) { return { seats: Number(x.seats), price: Number(x.price) || 0 }; });
  return t.length ? t : [{ seats: Number(SETTINGS.CAPACITY), price: Number(SETTINGS.PRICE_PER_PERSON) || 0 }];
}
function capacity_() { return tiers_().reduce(function (s, t) { return s + t.seats; }, 0); }
/** Price of seat number n (1-based place in line). Past capacity (waitlist) uses the last tier's price. */
function seatPrice_(n) {
  var t = tiers_(), end = 0;
  for (var i = 0; i < t.length; i++) { end += t[i].seats; if (n <= end) return t[i].price; }
  return t[t.length - 1].price;
}
/** Total for `party` seats when `used` seats are already taken, plus a plain-words breakdown. */
function quote_(used, party) {
  var total = 0, parts = {}, order = [];
  for (var k = 1; k <= party; k++) {
    var p = seatPrice_(used + k); total += p;
    if (!(p in parts)) { parts[p] = 0; order.push(p); } parts[p]++;
  }
  return { total: total, breakdown: order.map(function (p) { return parts[p] + (p ? ' x ' + money_(p) : ' free'); }).join(' + ') };
}
function paidEvent_() { return tiers_().some(function (t) { return t.price > 0; }); }
function priceLabel_() {
  if (SETTINGS.PRICE_LABEL) return SETTINGS.PRICE_LABEL;
  var t = tiers_();
  if (!paidEvent_()) return 'Free entry';
  if (t.length === 1) return money_(t[0].price) + ' per person (Zelle or cash)';
  return t.map(function (x, i) { return (i === 0 ? 'First ' : 'next ') + x.seats + (x.price ? ' at ' + money_(x.price) : ' free'); }).join(', ');
}
function money_(n) { return '$' + (Math.round(Number(n) * 100) / 100).toFixed(2).replace(/\.00$/, ''); }
/** Payment details shown on the page and in emails. */
function payInfo_() {
  return { price: seatPrice_(seatsUsed_(rows_()) + 1), zelleTo: SETTINGS.ZELLE_TO, zelleName: SETTINGS.ZELLE_NAME,
           cash: SETTINGS.CASH_INFO, days: SETTINGS.PAY_WITHIN_DAYS, refund: SETTINGS.REFUND_POLICY,
           paypal: paypalHandle_() };
}
function paypalHandle_() { return String(SETTINGS.PAYPAL_ME || '').replace(/^.*paypal\.me\//i, '').replace(/[^\w-]/g, ''); }
/** PayPal.me link that opens PayPal with the amount filled in (the payer adds the ticket ID as the note). */
function paypalLink_(amount) { var h = paypalHandle_(); return h ? 'https://paypal.me/' + h + '/' + Number(amount).toFixed(2) + 'USD' : ''; }

// ---------- One-time setup helpers (run from the Apps Script editor) ----------
function setup() {
  sheet_();
  if (!PropertiesService.getScriptProperties().getProperty('DOOR_PIN')) {
    setDoorPin('2712');
    Logger.log('Door PIN set to 2712 for now. Change it with setDoorPin("your-pin").');
  }
  Logger.log('Sheet ready: ' + SpreadsheetApp.getActive().getUrl());
}
function setDoorPin(pin) {
  PropertiesService.getScriptProperties().setProperty('DOOR_PIN', String(pin || '').trim());
}

// ---------- Web entry point ----------
function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.fn) return jsonp_(p);
  if (p.page === 'ping') return diagnose_();
  if (p.page === 'hello') {
    // Simplest possible page: no template, no styles, no scripts. If this is blank too, the browser
    // or network is blocking Google's page frame (googleusercontent.com), not our code.
    var mode = p.frame === 'deny' ? HtmlService.XFrameOptionsMode.DEFAULT : HtmlService.XFrameOptionsMode.ALLOWALL;
    return HtmlService.createHtmlOutput('<h1 style="font-family:Arial;color:#c2187a">Hello from Bhajan Beatz</h1><p style="font-family:Arial">If you can read this, the page frame works.</p>')
      .setTitle('Bhajan Beatz test').setXFrameOptionsMode(mode);
  }
  try { return render_(p); }
  catch (err) {
    // Show the problem instead of a blank page.
    return HtmlService.createHtmlOutput('<div style="font:16px Arial;padding:24px;max-width:600px">' +
      '<h2>Bhajan Beatz portal: setup problem</h2><p style="color:#b00">' + String(err).replace(/</g, '&lt;') + '</p>' +
      '<p>Open this same link with <b>?page=ping</b> at the end for a full check.</p></div>').setTitle('Bhajan Beatz · setup problem');
  }
}

/** Plain-text self check: <url>?page=ping. Lists what's missing. Safe to open; reveals no attendee data. */
function diagnose_() {
  var out = ['Bhajan Beatz portal self-check', 'Time: ' + new Date()];
  ['Style', 'Register', 'Ticket', 'Door', 'Report'].forEach(function (f) {
    try { HtmlService.createHtmlOutputFromFile(f); out.push('OK   HTML file "' + f + '"'); }
    catch (err) { out.push('MISSING  HTML file "' + f + '" (create it with + > HTML, name exactly ' + f + ')'); }
  });
  ['Register', 'Ticket'].forEach(function (f) {
    try { var t = HtmlService.createTemplateFromFile(f); t.S = SETTINGS; t.appUrl = 'x'; t.priceLabel = 'x'; t.ticketId = 'x'; t.evaluate(); out.push('OK   page "' + f + '" builds'); }
    catch (err) { out.push('ERROR page "' + f + '": ' + err); }
  });
  try { out.push('OK   sheet "' + SETTINGS.SHEET_NAME + '" rows: ' + rows_().length); } catch (err) { out.push('ERROR sheet: ' + err + ' (run setup from the editor)'); }
  out.push((PropertiesService.getScriptProperties().getProperty('DOOR_PIN') ? 'OK  ' : 'MISSING') + ' door PIN' );
  if (paidEvent_() && /FILL IN/.test(SETTINGS.ZELLE_TO + SETTINGS.ZELLE_NAME)) out.push('TODO Zelle details still say FILL IN');
  out.push('API version: ' + API_VERSION + ' (the site needs 5 or higher)');
  out.push('Web app URL: ' + appUrl_());
  out.push('', 'If every line says OK but the normal page is blank, your browser is blocking Google\'s page frame.',
           'Try a private/incognito window, your phone on mobile data, or turn off ad/tracker blockers for script.google.com.');
  return ContentService.createTextOutput(out.join('\n')).setMimeType(ContentService.MimeType.TEXT);
}

function render_(p) {
  var view, tpl;
  if (p.t && p.page !== 'rsvp') { tpl = HtmlService.createTemplateFromFile('Ticket'); tpl.ticketId = String(p.t); view = 'Your ticket'; }
  else if (p.page === 'report') { tpl = HtmlService.createTemplateFromFile('Report'); view = 'Report'; }
  else if (p.page === 'rsvp') { tpl = HtmlService.createTemplateFromFile('RSVP'); view = 'Reconfirm';
    tpl.rsvpT = String(p.t || ''); tpl.rsvpK = String(p.k || ''); tpl.rsvpA = String(p.a || ''); }
  else if (p.page === 'door') { tpl = HtmlService.createTemplateFromFile('Door'); view = 'Door check-in'; }
  else { tpl = HtmlService.createTemplateFromFile('Register'); view = 'Register'; }
  tpl.S = SETTINGS;
  tpl.appUrl = appUrl_();
  tpl.priceLabel = priceLabel_();
  return tpl.evaluate()
    .setTitle('Bhajan Beatz · ' + view)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}
function include(name) { return HtmlService.createHtmlOutputFromFile(name).getContent(); }

// ---------- JSON API for the public site (GitHub Pages) ----------
// The site POSTs {fn, args} as text/plain (no CORS preflight). Only these functions can be called.
var API_VERSION = 6;
function doPost(e) {
  var req; try { req = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) { req = {}; }
  return ContentService.createTextOutput(JSON.stringify(api_(req.fn, req.args))).setMimeType(ContentService.MimeType.JSON);
}
/** Same API over GET as JSONP (a <script> tag), which never hits browser cross-site (CORS) rules. */
function jsonp_(p) {
  var args; try { args = JSON.parse(p.args || '[]'); } catch (x) { args = []; }
  var cb = /^[A-Za-z_$][\w$.]{0,60}$/.test(p.callback || '') ? p.callback : 'console.log';
  // A retried request (same rid) gets the first answer back instead of running twice.
  var cache = CacheService.getScriptCache(), key = /^[\w-]{8,40}$/.test(p.rid || '') ? 'rid_' + p.rid : null;
  var body = key && cache.get(key);
  if (!body) { body = JSON.stringify(api_(p.fn, args)); if (key && body.length < 90000) cache.put(key, body, 600); }
  return ContentService.createTextOutput(cb + '(' + body + ');')
    .setMimeType(ContentService.MimeType.JAVASCRIPT);
}
function api_(fnName, args) {
  // Only these functions can be called from the site.
  var API = { getAvailability: getAvailability, register: register, getTicket: getTicket, verifyPin: verifyPin,
              checkIn: checkIn, doorStats: doorStats, doorSearch: doorSearch, reportData: reportData,
              markPaid: markPaid, pendingList: pendingList, resendTickets: resendTickets, getEventInfo: getEventInfo,
              getRsvp: getRsvp, rsvp: rsvp };
  API.apiVersion = function () { return API_VERSION; };
  try {
    if (!Object.prototype.hasOwnProperty.call(API, fnName)) throw new Error('Unknown request.');
    return { ok: true, result: API[fnName].apply(null, Array.isArray(args) ? args : []) };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err).replace(/^Error:\s*/, '') };
  }
}

// ---------- Called from the pages ----------
function getAvailability() {
  var rows = rows_();
  var used = seatsUsed_(rows);
  return { capacity: capacity_(), used: used, left: Math.max(0, capacity_() - used),
           open: SETTINGS.REGISTRATION_OPEN, maxParty: SETTINGS.MAX_PARTY, pay: payInfo_(), event: eventInfo_() };
}

function register(form) {
  var name = clean_(form && form.name, 80);
  var email = clean_(form && form.email, 120).toLowerCase();
  var phone = clean_(form && form.phone, 30);
  var party = parseInt(form && form.party, 10);
  if (!name) throw new Error('Please enter your name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Please enter a valid email address.');
  if (phone.replace(/\D/g, '').length < 10) throw new Error('Please enter your mobile number (at least 10 digits).');
  if (!(party >= 1 && party <= SETTINGS.MAX_PARTY)) throw new Error('Party size must be 1 to ' + SETTINGS.MAX_PARTY + '.');
  if (!SETTINGS.REGISTRATION_OPEN) throw new Error('Registration is closed.');

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = sheet_(), rows = rows_();
    // Every registration is its own order with its own ticket ID, even from the same email or phone.
    var left = capacity_() - seatsUsed_(rows);
    var q = quote_(seatsUsed_(rows), party);
    var status = party <= left ? (q.total > 0 ? PENDING : 'Confirmed') : 'Waitlist';
    var id = newId_(rows);
    var due = q.total;
    var row = newRow_({ id: id, at: new Date(), name: name, email: email, phone: "'" + phone, party: party, status: status,
                        inAt: '', inCount: 0, notes: q.total ? q.breakdown : '', due: due, paid: 0, via: '', paidAt: '',
                        language: clean_(form && form.language, 40) });
    sh.appendRow(row);
    SpreadsheetApp.flush();
    var rec = rowObj_(row); rec.phone = phone;
    sendTicketEmail_(rec);
    return { duplicate: false, ticket: publicTicket_(rec), seatsLeft: Math.max(0, left - (status === 'Waitlist' ? 0 : party)) };
  } finally { lock.releaseLock(); }
}

/** Event text the site shows, so changing SETTINGS + redeploying updates the site without a rebuild. */
function eventInfo_() {
  return { when: SETTINGS.EVENT_WHEN, where: SETTINGS.EVENT_WHERE, presentedBy: SETTINGS.PRESENTED_BY,
           extra: SETTINGS.EVENT_EXTRA || '', policy: SETTINGS.REFUND_POLICY || '',
           price: paidEvent_() ? seatPrice_(seatsUsed_(rows_()) + 1) : 0, maxParty: SETTINGS.MAX_PARTY,
           tiers: tiers_(), priceLabel: priceLabel_() };
}
function getEventInfo() { return eventInfo_(); }

/** "Lost my ticket": re-sends every active registration for this email, only to that same email.
 *  Same answer whether or not the email is registered, and at most once per 10 minutes per email. */
function resendTickets(email) {
  email = clean_(email, 120).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Please enter a valid email address.');
  var cache = CacheService.getScriptCache(), key = 'resend_' + Utilities.base64EncodeWebSafe(email).slice(0, 200);
  if (!cache.get(key)) {
    cache.put(key, '1', 600);
    rows_().map(rowObj_).filter(function (r) { return r.email.toLowerCase() === email && r.status !== 'Cancelled'; })
      .slice(0, 10).forEach(sendTicketEmail_);
  }
  return { message: 'If that email has registrations, we\'ve sent them again. Please check your inbox and spam folder.' };
}

/** Public ticket lookup: only what the attendee needs to see. */
function getTicket(id) {
  var r = find_(id);
  return r ? publicTicket_(r) : null;
}

function verifyPin(pin) { return pinOk_(pin); }

/** Door: mark a ticket as arrived. `count` lets part of a party arrive first. */
function checkIn(id, pin, count) {
  if (!pinOk_(pin)) throw new Error('Wrong door PIN.');
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var r = find_(id);
    if (!r) return { ok: false, message: 'No ticket found for ' + id };
    if (r.status !== 'Confirmed') return { ok: false, message: r.status === PENDING ? r.name + ' has not paid yet (' + money_(r.due - r.paid) + ' due). Mark paid first.' : r.name + ' is ' + r.status.toLowerCase() + ', not confirmed.', ticket: doorTicket_(r) };
    var n = Math.min(r.party, Math.max(1, parseInt(count, 10) || r.party));
    var already = r.inCount >= r.party;
    if (!already) {
      var sh = sheet_();
      var newCount = Math.min(r.party, r.inCount + n);
      setCells_(sh, r.rowNum, { inAt: r.inAt || new Date(), inCount: newCount });
      r.inCount = newCount; r.inAt = r.inAt || new Date();
    }
    return { ok: !already, already: already, ticket: doorTicket_(r),
             message: already ? 'Already checked in' : 'Welcome, ' + r.name + '!' };
  } finally { lock.releaseLock(); }
}

function doorStats(pin) {
  if (!pinOk_(pin)) throw new Error('Wrong door PIN.');
  var rows = rows_(), s = { confirmed: 0, arrived: 0, waitlist: 0, capacity: capacity_() };
  rows.forEach(function (row) {
    var r = rowObj_(row);
    if (r.status === 'Confirmed') { s.confirmed += r.party; s.arrived += r.inCount; }
    if (r.status === 'Waitlist') s.waitlist += r.party;
    if (r.status === PENDING) s.pending = (s.pending || 0) + r.party;
  });
  return s;
}

function doorSearch(pin, q) {
  if (!pinOk_(pin)) throw new Error('Wrong door PIN.');
  q = String(q || '').trim().toLowerCase();
  if (q.length < 2) return [];
  return rows_().map(rowObj_).filter(function (r) {
    return (r.name + ' ' + r.email + ' ' + r.id).toLowerCase().indexOf(q) >= 0;
  }).slice(0, 25).map(doorTicket_);
}

/** Organizer/door: record a Zelle or cash payment. Confirms the seat and emails the QR ticket.
 *  `amount` defaults to the full amount due. A waitlisted party is confirmed only if seats are free. */
function markPaid(id, pin, via, amount) {
  if (!pinOk_(pin)) throw new Error('Wrong door PIN.');
  via = /cash/i.test(via) ? 'Cash' : /paypal/i.test(via) ? 'PayPal' : 'Zelle';
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var r = find_(id);
    if (!r) return { ok: false, message: 'No ticket found for ' + id };
    if (r.status === 'Cancelled') return { ok: false, message: 'This registration was cancelled.' };
    if (r.status === 'Confirmed' && r.paid >= r.due) return { ok: false, message: 'Already paid.', ticket: doorTicket_(r) };
    if (r.status === 'Waitlist' && r.party > capacity_() - seatsUsed_(rows_()))
      return { ok: false, message: 'No seats free for this waitlisted party.', ticket: doorTicket_(r) };
    var amt = amount === undefined || amount === '' || amount === null ? r.due - r.paid : Number(amount);
    if (!(amt >= 0)) throw new Error('Enter a valid amount.');
    r.paid += amt; r.via = r.via && r.via !== via ? r.via + ' + ' + via : via;
    var full = r.paid >= r.due;
    if (full) r.status = 'Confirmed';
    var sh = sheet_();
    sh.getRange(r.rowNum, COL.status + 1).setValue(r.status);
    setCells_(sh, r.rowNum, { paid: r.paid, via: r.via, paidAt: new Date() });
    if (full) sendTicketEmail_(r);
    return { ok: true, full: full, ticket: doorTicket_(r),
             message: full ? 'Paid ' + money_(r.paid) + ' by ' + r.via + '. Ticket emailed to ' + r.email + '.'
                           : 'Recorded ' + money_(amt) + '. Still due: ' + money_(r.due - r.paid) + '.' };
  } finally { lock.releaseLock(); }
}

/** Organizer: list unpaid holds for the report page. */
function pendingList(pin) {
  if (!pinOk_(pin)) throw new Error('Wrong door PIN.');
  return rows_().map(rowObj_).filter(function (r) { return r.status === PENDING; }).map(doorTicket_);
}

/** Organizer report (PIN-protected). */
function reportData(pin) {
  if (!pinOk_(pin)) throw new Error('Wrong door PIN.');
  return report_();
}
function report_() {
  var tz = Session.getScriptTimeZone(), rows = rows_().map(rowObj_);
  var r = { capacity: capacity_(), registrations: 0, seats: 0, waitlistRegs: 0, waitlistSeats: 0,
            cancelledRegs: 0, arrivedSeats: 0, arrivedRegs: 0, partyMix: {}, byDay: {}, last24h: 0, recent: [],
            paidEvent: paidEvent_(), price: 0, priceLabel: priceLabel_(), tiers: tiers_(), tierFill: [],
            pendingRegs: 0, pendingSeats: 0, pendingAmount: 0, collected: 0, collectedBy: {}, expected: 0,
            rsvp: { asked: 0, coming: 0, comingSeats: 0, released: 0, releasedSeats: 0, noReply: 0, noReplySeats: 0, by: SETTINGS.RSVP_BY } };
  var now = new Date().getTime();
  rows.forEach(function (x) {
    if (x.paid) { r.collected += x.paid; String(x.via || 'Other').split(' + ').forEach(function (v, i, a) { r.collectedBy[v] = (r.collectedBy[v] || 0) + x.paid / a.length; }); }
    if (x.rsvp === 'Released') { r.rsvp.released++; r.rsvp.releasedSeats += x.party; }
    if (x.status === 'Confirmed') {
      if (x.rsvpSent) r.rsvp.asked++;
      if (x.rsvp === 'Coming') { r.rsvp.coming++; r.rsvp.comingSeats += x.party; }
      else if (x.rsvpSent) { r.rsvp.noReply++; r.rsvp.noReplySeats += x.party; }
    }
    if (x.status === 'Cancelled') { r.cancelledRegs++; return; }
    if (x.status === 'Waitlist') { r.waitlistRegs++; r.waitlistSeats += x.party; return; }
    if (x.status === PENDING) { r.pendingRegs++; r.pendingSeats += x.party; r.pendingAmount += Math.max(0, x.due - x.paid); }
    r.expected += x.due;
    r.registrations++; r.seats += x.party; r.arrivedSeats += x.inCount; if (x.inCount > 0) r.arrivedRegs++;
    r.partyMix[x.party] = (r.partyMix[x.party] || 0) + 1;
    if (x.at) {
      var d = new Date(x.at), day = Utilities.formatDate(d, tz, 'yyyy-MM-dd');
      r.byDay[day] = (r.byDay[day] || 0) + x.party;
      if (now - d.getTime() < 86400000) r.last24h += x.party;
    }
  });
  r.seatsLeft = Math.max(0, r.capacity - r.seats);
  var start = 0;
  r.tierFill = tiers_().map(function (t) {
    var taken = Math.max(0, Math.min(t.seats, r.seats - start)); start += t.seats;
    return { seats: t.seats, price: t.price, taken: taken };
  });
  r.recent = rows.filter(function (x) { return x.at; })
    .sort(function (a, b) { return new Date(b.at) - new Date(a.at); }).slice(0, 10)
    .map(function (x) { return { name: x.name, party: x.party, status: x.status, at: Utilities.formatDate(new Date(x.at), tz, 'MMM d, h:mm a') }; });
  return r;
}

/** Daily summary email to the organizer at ~8 AM. Run enableDailySummary() once from the editor. */
function enableDailySummary() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'sendDailySummary') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('sendDailySummary').timeBased().everyDays(1).atHour(8).create();
}
function sendDailySummary() {
  var r = report_(), to = SETTINGS.ORGANIZER_EMAIL || Session.getEffectiveUser().getEmail();
  var body = 'Bhajan Beatz registrations\n\n' +
    'Seats confirmed: ' + r.seats + ' of ' + r.capacity + ' (' + r.seatsLeft + ' left)\n' +
    'Registrations: ' + r.registrations + '\n' +
    'New seats in last 24h: ' + r.last24h + '\n' +
    'Waitlist: ' + r.waitlistSeats + ' seats (' + r.waitlistRegs + ' registrations)\n' +
    'Cancelled: ' + r.cancelledRegs + '\n' +
    (r.paidEvent ? '\nPaid so far: ' + money_(r.collected) + '\nUnpaid holds: ' + r.pendingSeats + ' seats, ' + money_(r.pendingAmount) + ' due (' + r.pendingRegs + ' registrations)\n' : '') +
    (r.arrivedSeats ? 'Checked in: ' + r.arrivedSeats + '\n' : '') +
    '\nFull report: ' + appUrl_() + '?page=report';
  MailApp.sendEmail(to, 'Bhajan Beatz: ' + r.seats + '/' + r.capacity + ' seats registered', body);
}

// ---------- Internals ----------
var SHEET_CACHE_ = null;
function sheet_() {
  if (SHEET_CACHE_) return SHEET_CACHE_;
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(SETTINGS.SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(SETTINGS.SHEET_NAME);
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  mapColumns_(sh);
  SHEET_CACHE_ = sh;
  return sh;
}
/** Reads row 1 and points COL at wherever each header really is. Adds any missing script header at the end. */
function mapColumns_(sh) {
  var norm = function (v) { return String(v || '').replace(/\s+/g, ' ').trim().toLowerCase(); };
  var last = Math.max(1, sh.getLastColumn());
  var head = sh.getRange(1, 1, 1, last).getValues()[0].map(norm);
  var missing = HEADERS.filter(function (h) { return head.indexOf(norm(h)) < 0; });
  if (missing.length) {
    // Write after the last non-empty header cell, so nothing the organizer typed is overwritten.
    var end = head.length; while (end > 0 && !head[end - 1]) end--;
    sh.getRange(1, end + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
    head = head.slice(0, end).concat(missing.map(norm));
  }
  COL = {};
  HEADERS.forEach(function (h, i) { COL[COL_KEYS[i]] = head.indexOf(norm(h)); });
  Object.keys(OPTIONAL_COLS).forEach(function (k) {
    var want = OPTIONAL_COLS[k], at = -1;
    head.forEach(function (h, i) { if (at < 0 && h.indexOf(want) === 0) at = i; });
    COL[k] = at;   // -1 when the sheet has no such column
  });
  WIDTH = head.length;
}
/** Writes several fields of one sheet row by name, e.g. setCells_(sh, 5, { status: 'Confirmed' }). */
function setCells_(sh, rowNum, vals) {
  Object.keys(vals).forEach(function (k) {
    if (COL[k] >= 0) sh.getRange(rowNum, COL[k] + 1).setValue(vals[k]);
  });
}
/** Builds a full-width new row with each field placed in its own column. */
function newRow_(vals) {
  var row = []; for (var i = 0; i < WIDTH; i++) row.push('');
  Object.keys(vals).forEach(function (k) { if (COL[k] >= 0) row[COL[k]] = vals[k]; });
  return row;
}
function rows_() {
  var sh = sheet_(), n = sh.getLastRow() - 1;
  return n > 0 ? sh.getRange(2, 1, n, WIDTH).getValues() : [];
}
function rowObj_(row, i) {
  return { id: String(row[COL.id]), at: row[COL.at], name: String(row[COL.name]), email: String(row[COL.email]),
           phone: String(row[COL.phone]).replace(/^'/, ''), party: Number(row[COL.party]) || 1,
           status: String(row[COL.status] || 'Confirmed'), inAt: row[COL.inAt] || '',
           inCount: Number(row[COL.inCount]) || 0, rowNum: (i || 0) + 2,
           due: Number(row[COL.due]) || 0, paid: Number(row[COL.paid]) || 0, via: String(row[COL.via] || ''),
           notes: String(row[COL.notes] || ''), rsvp: String(row[COL.rsvp] || ''), rsvpAt: row[COL.rsvpAt] || '',
           rsvpSent: String(row[COL.rsvpSent] || ''),
           language: COL.language >= 0 ? String(row[COL.language] || '') : '' };
}
function find_(id) {
  id = String(id || '').trim().toUpperCase();
  if (!id) return null;
  var rows = rows_();
  for (var i = 0; i < rows.length; i++) if (String(rows[i][COL.id]).toUpperCase() === id) return rowObj_(rows[i], i);
  return null;
}
function seatsUsed_(rows) {
  return rows.reduce(function (sum, row) {
    var st = row[COL.status];
    return sum + (st === 'Confirmed' || st === PENDING ? (Number(row[COL.party]) || 1) : 0);
  }, 0);
}
function newId_(rows) {
  var taken = {}; rows.forEach(function (r) { taken[r[COL.id]] = true; });
  var abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', id;
  do { id = 'BB-'; for (var i = 0; i < 6; i++) id += abc.charAt(Math.floor(Math.random() * abc.length)); } while (taken[id]);
  return id;
}
function pinOk_(pin) {
  // Simple brute-force guard: after 15 wrong PINs within 10 minutes, all PIN checks pause for 10 minutes.
  var cache = CacheService.getScriptCache(), fails = Number(cache.get('pin_fails')) || 0;
  if (fails >= 15) throw new Error('Too many wrong PIN attempts. Try again in 10 minutes.');
  var real = PropertiesService.getScriptProperties().getProperty('DOOR_PIN');
  var ok = !!real && String(pin || '').trim() === real;
  if (!ok) cache.put('pin_fails', String(fails + 1), 600);
  return ok;
}
function clean_(v, max) { return String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max); }
function firstName_(n) { return String(n).split(/\s+/)[0]; }
function publicTicket_(r) {
  var t = { id: r.id, name: firstName_(r.name), party: r.party, status: r.status, checkedIn: r.inCount >= r.party && r.party > 0 };
  if (r.status === PENDING) { t.owed = Math.max(0, r.due - r.paid); t.pay = payInfo_(); }
  return t;
}
function doorTicket_(r) {
  return { id: r.id, name: r.name, email: r.email, party: r.party, status: r.status, inCount: r.inCount,
           due: r.due, paid: r.paid, owed: Math.max(0, r.due - r.paid), via: r.via, phone: r.phone,
           inAt: r.inAt ? Utilities.formatDate(new Date(r.inAt), Session.getScriptTimeZone(), 'h:mm a') : '' };
}
/** Public web app URL. Google Workspace accounts report a /a/<domain>/ URL, which shows a blank page
 *  to anyone signed in to more than one Google account; the plain /macros/s/... form works for everyone. */
function appUrl_() {
  return ScriptApp.getService().getUrl()
    .replace(/\/a\/macros\/[^\/]+\/s\//, '/macros/s/')
    .replace(/\/a\/[^\/]+\/macros\/s\//, '/macros/s/');
}
function ticketUrl_(id) {
  return SETTINGS.PUBLIC_SITE_URL ? SETTINGS.PUBLIC_SITE_URL + 'ticket.html?t=' + encodeURIComponent(id)
                                  : appUrl_() + '?t=' + encodeURIComponent(id);
}
function qrBlob_(text) {
  try {
    var res = UrlFetchApp.fetch('https://quickchart.io/qr?size=360&margin=2&ecLevel=M&text=' + encodeURIComponent(text), { muteHttpExceptions: true });
    if (res.getResponseCode() === 200) return res.getBlob().setName('ticket-qr.png');
  } catch (err) { Logger.log('QR fetch failed: ' + err); }
  return null;
}

/** Event logo for emails, fetched once from the public site and cached for 6 hours. */
function logoBlob_() {
  if (!SETTINGS.PUBLIC_SITE_URL) return null;
  try {
    var cache = CacheService.getScriptCache(), b64 = cache.get('banner_b64');
    if (!b64) {
      var res = UrlFetchApp.fetch(SETTINGS.PUBLIC_SITE_URL + 'banner.jpg', { muteHttpExceptions: true });
      if (res.getResponseCode() !== 200) return null;
      b64 = Utilities.base64Encode(res.getContent());
      if (b64.length < 95000) cache.put('banner_b64', b64, 21600);
    }
    return Utilities.newBlob(Utilities.base64Decode(b64), 'image/jpeg', 'banner.jpg');
  } catch (err) { Logger.log('Logo fetch failed: ' + err); return null; }
}

function sendTicketEmail_(r) {
  var url = ticketUrl_(r.id), confirmed = r.status === 'Confirmed', pending = r.status === PENDING;
  var subject = confirmed ? 'Your entry ticket: ' + SETTINGS.EVENT_NAME + ' (' + r.id + ')'
              : pending ? 'Seat held, payment needed: ' + SETTINGS.EVENT_NAME + ' (' + r.id + ')'
                        : 'You are on the waitlist: ' + SETTINGS.EVENT_NAME;
  var owed = Math.max(0, r.due - r.paid);
  var qr = confirmed ? qrBlob_(url) : null;
  var logo = logoBlob_();
  var esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
  var html =
    '<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;border-radius:14px;overflow:hidden;border:1px solid #e5d4f5">' +
    '<div style="background:#2a0b45;color:#ffd98a;padding:20px 24px">' +
    (logo ? '<img src="cid:logo" alt="Bhajan Beatz · Bhajan Jamming &amp; Clubbing" style="display:block;width:100%;max-width:472px;margin:0 0 12px">' : '<div style="font-size:13px;letter-spacing:2px;color:#ff8bd8">BHAJAN BEATZ</div>') +
    (logo ? '' : '<div style="font-size:20px;font-weight:bold;color:#fff">Bhajan Jamming &amp; Clubbing</div>') +
    '<div style="margin-top:6px">' + esc(SETTINGS.EVENT_WHEN) + '<br>' + (SETTINGS.EVENT_EXTRA ? esc(SETTINGS.EVENT_EXTRA) + '<br>' : '') + '&#128205; <a href="https://www.google.com/maps/search/?api=1&amp;query=' + encodeURIComponent(SETTINGS.EVENT_WHERE) + '" style="color:#ffd98a">' + esc(SETTINGS.EVENT_WHERE) + '</a></div></div>' +
    '<div style="padding:22px 24px;color:#222">' +
    '<p>Namaste ' + esc(firstName_(r.name)) + ',</p>' +
    (confirmed
      ? '<p>You are registered for a party of <b>' + r.party + '</b>. Show this QR code at the door.</p>' +
        (qr ? '<p style="text-align:center"><img src="cid:qr" width="220" height="220" alt="Ticket QR code"></p>' : '') +
        '<p style="text-align:center;font-size:22px;letter-spacing:3px;font-weight:bold">' + esc(r.id) + '</p>' +
        '<p style="text-align:center"><a href="' + url + '" style="background:#c2187a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Open my ticket</a></p>'
      : pending
      ? '<p>We are holding <b>' + r.party + (r.party > 1 ? ' seats' : ' seat') + '</b> for you. To confirm, please pay <b>' + money_(owed) + '</b>' +
        (r.notes ? ' (' + esc(r.notes) + ')' : '') + ' within ' + SETTINGS.PAY_WITHIN_DAYS + ' days.</p>' +
        '<div style="background:#f7f0fc;border-radius:10px;padding:14px 16px">' +
        '<p style="margin:0 0 8px"><b>Zelle:</b> send to <b>' + esc(SETTINGS.ZELLE_TO) + '</b> (' + esc(SETTINGS.ZELLE_NAME) + ')<br>' +
        'Put <b>' + esc(r.id) + '</b> in the Zelle memo so we can match your payment.</p>' +
        (paypalHandle_() ? '<p style="margin:0 0 8px"><b>PayPal:</b> <a href="' + paypalLink_(owed) + '">pay ' + money_(owed) + ' at paypal.me/' + esc(paypalHandle_()) + '</a><br>' +
          'Add <b>' + esc(r.id) + '</b> in the PayPal note.</p>' : '') +
        '<p style="margin:0"><b>Cash:</b> ' + esc(SETTINGS.CASH_INFO) + ' Mention ticket ID <b>' + esc(r.id) + '</b>.</p></div>' +
        '<p>Once we receive your payment, we will email your QR entry ticket.</p>' +
        (SETTINGS.REFUND_POLICY ? '<p style="color:#666;font-size:13px">' + esc(SETTINGS.REFUND_POLICY) + '</p>' : '')
      : '<p>The event is full right now, so you are on the <b>waitlist</b> for a party of ' + r.party + '. We will email you if seats open up.</p>') +
    '<p style="color:#666;font-size:13px">Can\'t make it? Just reply to this email so we can give your seat to someone else.</p>' +
    '<p style="color:#666;font-size:13px">' + esc(SETTINGS.PRESENTED_BY) + '<br><i>Music is the soul\'s language, and God is the soul\'s energy.</i></p></div></div>';
  var opts = { htmlBody: html, name: 'Bhajan Beatz · Sai Sannidhi' };
  opts.inlineImages = {};
  if (qr) opts.inlineImages.qr = qr;
  if (logo) opts.inlineImages.logo = logo;
  if (SETTINGS.ORGANIZER_EMAIL) opts.replyTo = SETTINGS.ORGANIZER_EMAIL;
  MailApp.sendEmail(r.email, subject, (pending ? 'Please pay ' + money_(owed) + ' by Zelle to ' + SETTINGS.ZELLE_TO + ' (memo ' + r.id + ')' + (paypalHandle_() ? ', PayPal ' + paypalLink_(owed) + ' (note ' + r.id + ')' : '') + ' or cash. ' : '') + 'Ticket: ' + url, opts);
}

/** Organizer helper: after changing a row's Status to Confirmed (e.g. promoting from waitlist), select
 *  that row and run this to email the person their ticket. */
function resendTicketForSelectedRow() {
  sheet_();
  var sh = SpreadsheetApp.getActiveSheet(), i = sh.getActiveRange().getRow();
  if (i < 2) throw new Error('Select a registration row first.');
  var row = sh.getRange(i, 1, 1, WIDTH).getValues()[0];
  sendTicketEmail_(rowObj_(row, i - 2));
}
function markSelectedRowPaid_(via) {
  sheet_();
  var sh = SpreadsheetApp.getActiveSheet(), i = sh.getActiveRange().getRow();
  if (i < 2) throw new Error('Select a registration row first.');
  var id = sh.getRange(i, COL.id + 1).getValue();
  var res = markPaid(id, PropertiesService.getScriptProperties().getProperty('DOOR_PIN'), via);
  SpreadsheetApp.getUi().alert(res.message);
}
function markSelectedPaidZelle() { markSelectedRowPaid_('Zelle'); }
function markSelectedPaidCash() { markSelectedRowPaid_('Cash'); }
function markSelectedPaidPayPal() { markSelectedRowPaid_('PayPal'); }
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Bhajan Beatz')
    .addItem('Countdown video 1: send ME a test email', 'countdownSendTest')
    .addItem('Countdown video 2: email all registered + waitlisted', 'countdownSendAll')
    .addItem('Countdown video: show counts', 'countdownShowCounts')
    .addSeparator()
    .addItem('Reconfirm 1: send ME a test email', 'reconfirmSendTest')
    .addItem('Reconfirm 2: email everyone not yet asked', 'reconfirmSendAll')
    .addItem('Reconfirm 3: remind people who have not replied', 'reconfirmSendReminders')
    .addItem('Reconfirm: show counts', 'reconfirmShowCounts')
    .addSeparator()
    .addItem('Export WhatsApp contacts (ticket holders)', 'exportWhatsAppContacts')
    .addSeparator()
    .addItem('Find duplicate registrations', 'findDuplicates')
    .addItem('Cancel selected row(s) and release seats', 'cancelSelectedRows')
    .addItem('Promote selected waitlist row(s) + email ticket', 'promoteSelectedWaitlist')
    .addSeparator()
    .addItem('Mark selected row PAID (Zelle) + email ticket', 'markSelectedPaidZelle')
    .addItem('Mark selected row PAID (Cash) + email ticket', 'markSelectedPaidCash')
    .addItem('Mark selected row PAID (PayPal) + email ticket', 'markSelectedPaidPayPal')
    .addSeparator()
    .addItem('Re-send email to selected row', 'resendTicketForSelectedRow').addToUi();
}

// ===================== Attendance reconfirmation =====================
// Each confirmed ticket holder gets an email with two one-tap links to the public site's rsvp.html page.
// The link carries the ticket ID plus a secret key (k) made from it, so nobody can answer for someone else.
var DEMO_ID = 'BB-DEMO00';

function rsvpSecret_() {
  var props = PropertiesService.getScriptProperties(), s = props.getProperty('RSVP_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props.setProperty('RSVP_SECRET', s); }
  return s;
}
function rsvpKey_(id) {
  var sig = Utilities.computeHmacSha256Signature(String(id).toUpperCase(), rsvpSecret_());
  return Utilities.base64EncodeWebSafe(sig).replace(/=+$/, '').slice(0, 16);
}
function rsvpKeyOk_(id, k) { return !!id && String(k || '') === rsvpKey_(id); }
function rsvpUrl_(id, answer) {
  var base = SETTINGS.PUBLIC_SITE_URL ? SETTINGS.PUBLIC_SITE_URL + 'rsvp.html?' : appUrl_() + '?page=rsvp&';
  return base + 't=' + encodeURIComponent(id) + '&k=' + rsvpKey_(id) + (answer ? '&a=' + answer : '');
}
function rsvpView_(r) {
  return { id: r.id, name: firstName_(r.name), party: r.party, status: r.status, rsvp: r.rsvp, by: SETTINGS.RSVP_BY,
           arrival: SETTINGS.ARRIVAL_NOTE, when: SETTINGS.EVENT_WHEN, where: SETTINGS.EVENT_WHERE, demo: r.id === DEMO_ID };
}
function demoRow_(name) { return { id: DEMO_ID, name: name || 'Friend', party: 2, status: 'Confirmed', rsvp: '', email: '' }; }

/** Site: what the reconfirm page shows. */
function getRsvp(id, k) {
  id = String(id || '').trim().toUpperCase();
  if (!rsvpKeyOk_(id, k)) throw new Error('This link is not valid. Please use the buttons in your email.');
  if (id === DEMO_ID) return rsvpView_(demoRow_());
  var r = find_(id);
  if (!r) throw new Error('We could not find this ticket.');
  return rsvpView_(r);
}

/** Site: records "yes" (coming) or "no" (release the seats, then offer them to the waitlist). */
function rsvp(id, k, answer) {
  id = String(id || '').trim().toUpperCase();
  answer = answer === 'yes' ? 'yes' : answer === 'no' ? 'no' : '';
  if (!answer) throw new Error('Please pick an answer.');
  if (!rsvpKeyOk_(id, k)) throw new Error('This link is not valid. Please use the buttons in your email.');
  if (id === DEMO_ID) { var d = demoRow_(); d.rsvp = answer === 'yes' ? 'Coming' : 'Released'; if (answer === 'no') d.status = 'Cancelled'; return rsvpView_(d); }
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var r = find_(id);
    if (!r) throw new Error('We could not find this ticket.');
    if (r.status === 'Cancelled') return rsvpView_(r);   // already released: nothing to undo here
    if (r.status !== 'Confirmed') throw new Error('This registration is ' + r.status.toLowerCase() + ', so there is nothing to confirm yet.');
    var sh = sheet_(), now = new Date();
    if (answer === 'yes') {
      setCells_(sh, r.rowNum, { rsvp: 'Coming', rsvpAt: now });
      r.rsvp = 'Coming';
    } else {
      if (r.inCount > 0) throw new Error('This ticket is already checked in.');
      sh.getRange(r.rowNum, COL.status + 1).setValue('Cancelled');
      setCells_(sh, r.rowNum, { rsvp: 'Released', rsvpAt: now });
      sh.getRange(r.rowNum, COL.notes + 1).setValue((r.notes ? r.notes + ' | ' : '') + 'Released by attendee ' +
        Utilities.formatDate(now, Session.getScriptTimeZone(), 'MMM d'));
      r.status = 'Cancelled'; r.rsvp = 'Released';
      SpreadsheetApp.flush();
      fillFromWaitlist_();
    }
    SpreadsheetApp.flush();
    return rsvpView_(r);
  } finally { lock.releaseLock(); }
}

/** Gives free seats to the waitlist, oldest first. A party too big for the seats left is skipped,
 *  and the next one that fits is offered instead. Emails each promoted person their ticket.
 *  Call while holding the script lock. Returns the promoted registrations. */
function fillFromWaitlist_() {
  var all = rows_(), left = capacity_() - seatsUsed_(all), sh = sheet_(), done = [];
  if (left <= 0) return done;
  all.map(rowObj_).filter(function (r) { return r.status === 'Waitlist'; })
    .sort(function (a, b) { return new Date(a.at) - new Date(b.at); })
    .forEach(function (r) {
      if (r.party > left) return;
      sh.getRange(r.rowNum, COL.status + 1).setValue('Confirmed');
      sh.getRange(r.rowNum, COL.notes + 1).setValue((r.notes ? r.notes + ' | ' : '') + 'Moved up from waitlist ' +
        Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'MMM d'));
      r.status = 'Confirmed'; left -= r.party; done.push(r);
      try { sendTicketEmail_(r); } catch (err) { Logger.log('Waitlist email failed for ' + r.id + ': ' + err); }
    });
  SpreadsheetApp.flush();
  return done;
}

function reconfirmEmail_(r, reminder) {
  var esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
  var yes = rsvpUrl_(r.id, 'yes'), no = rsvpUrl_(r.id, 'no'), ticket = ticketUrl_(r.id), logo = logoBlob_();
  var guests = r.party + (r.party > 1 ? ' guests' : ' guest');
  var subject = (reminder ? 'Reminder: ' : '') + 'Your seat at Bhajan Beatz is waiting 🎶 Please confirm by ' + SETTINGS.RSVP_BY.replace(/^\w+, /, '').replace('December', 'Dec');
  var html =
    '<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;border-radius:14px;overflow:hidden;border:1px solid #e5d4f5">' +
    '<div style="background:#2a0b45;color:#ffd98a;padding:20px 24px">' +
    (logo ? '<img src="cid:logo" alt="Bhajan Beatz · Bhajan Jamming &amp; Clubbing" style="display:block;width:100%;max-width:472px;margin:0 0 12px">' : '<div style="font-size:13px;letter-spacing:2px;color:#ff8bd8">BHAJAN BEATZ</div><div style="font-size:20px;font-weight:bold;color:#fff">Bhajan Jamming &amp; Clubbing</div>') +
    '<div style="margin-top:6px">' + esc(SETTINGS.EVENT_WHEN) + '<br>&#128205; <a href="https://www.google.com/maps/search/?api=1&amp;query=' + encodeURIComponent(SETTINGS.EVENT_WHERE) + '" style="color:#ffd98a">' + esc(SETTINGS.EVENT_WHERE) + '</a></div></div>' +
    '<div style="padding:22px 24px;color:#222;line-height:1.5">' +
    '<p>Namaste ' + esc(firstName_(r.name)) + ',</p>' +
    (reminder ? '<p><i>Just a gentle reminder: we haven\'t heard back from you yet.</i></p>' : '') +
    '<p>We\'re so excited to welcome you to <b>Bhajan Beatz</b> on <b>Sunday, December 27, 4 to 8 PM</b> at <b>UUCD, 24 Clapboard Ridge Rd, Danbury</b>!</p>' +
    '<p>The response has been overwhelming, and we\'re now planning the hall setup, seating, chai and dinner around the <b>exact number of guests</b>. ' +
    'To make sure everyone has a comfortable, joyful evening, we need one quick tap from you for your <b>' + guests + '</b>:</p>' +
    '<table role="presentation" cellspacing="0" cellpadding="0" style="margin:18px auto"><tr><td style="padding:6px">' +
    '<a href="' + yes + '" style="display:inline-block;background:#1f9d55;color:#fff;padding:13px 22px;border-radius:10px;text-decoration:none;font-weight:bold">&#9989; Yes - Confirm</a></td>' +
    '<td style="padding:6px"><a href="' + no + '" style="display:inline-block;background:#fff;color:#c2187a;border:2px solid #c2187a;padding:11px 22px;border-radius:10px;text-decoration:none;font-weight:bold">No - Cancel</a></td></tr></table>' +
    '<p style="text-align:center;color:#666;font-size:13px;margin-top:-6px">If you cancel, your seat goes to someone on our waitlist, who will be thrilled!</p>' +
    '<p>Please reply by <b>' + esc(SETTINGS.RSVP_BY) + '</b>. If your party size has changed, just let us know. Fewer is perfectly fine.</p>' +
    '<p><b>What\'s in store:</b> soulful live bhajans, collective chanting, a high-energy DJ finale, and a delicious dinner.</p>' +
    '<p>&#127775; <b>Coming soon: Meet the Band!</b> Starting December 10, we\'ll introduce our singers and musicians one by one, so keep an eye on your inbox and WhatsApp. A teaser of the show drops on December 14!</p>' +
    '<div style="background:#f7f0fc;border-radius:10px;padding:14px 16px;margin:6px 0 14px">' +
    '<b>On the day</b><br>&#128336; ' + esc(SETTINGS.ARRIVAL_NOTE) + '<br>' +
    '&#127915; Please bring your QR ticket (<b>' + esc(r.id) + '</b>) on your phone. <a href="' + ticket + '" style="color:#c2187a">Open my ticket</a></div>' +
    '<p>Questions? Contact Ravi Lolla at (914) 924-1821.</p>' +
    '<p>With love and gratitude,<br>Team Sai Sannidhi</p></div></div>';
  var text = 'Namaste ' + firstName_(r.name) + ', please confirm your ' + guests + ' for Bhajan Beatz on Sunday, December 27, 4 to 8 PM at UUCD, 24 Clapboard Ridge Rd, Danbury, by ' + SETTINGS.RSVP_BY +
    '.\nYes - Confirm: ' + yes + '\nNo - Cancel: ' + no + '\n' + SETTINGS.ARRIVAL_NOTE + ' Bring your QR ticket: ' + ticket +
    '\nQuestions? Contact Ravi Lolla at (914) 924-1821.\nWith love and gratitude, Team Sai Sannidhi';
  var opts = { htmlBody: html, name: 'Bhajan Beatz · Sai Sannidhi', inlineImages: {} };
  if (logo) opts.inlineImages.logo = logo;
  if (SETTINGS.ORGANIZER_EMAIL) opts.replyTo = SETTINGS.ORGANIZER_EMAIL;
  return { subject: subject, text: text, opts: opts };
}

/** Menu 1: sends the reconfirm email to you only, using a demo ticket. Tapping its buttons changes nothing. */
function reconfirmSendTest() {
  var me = Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail();
  var first = String(me).split('@')[0].replace(/[._]/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  var m = reconfirmEmail_(demoRow_(first), false);
  MailApp.sendEmail(me, '[TEST] ' + m.subject, m.text, m.opts);
  PropertiesService.getScriptProperties().setProperty('RSVP_TEST_SENT', new Date().toISOString());
  SpreadsheetApp.getUi().alert('Test email sent to ' + me + '.\n\nIt uses a demo ticket (' + DEMO_ID + '), so tapping its buttons ' +
    'shows the real pages but changes nothing in the sheet. When it looks right, use "Reconfirm 2".');
}

function reconfirmTargets_(reminder) {
  return rows_().map(rowObj_).filter(function (r) {
    return r.id && r.status === 'Confirmed' && r.rsvp !== 'Coming' && r.inCount === 0 && (reminder ? !!r.rsvpSent : !r.rsvpSent);
  });
}
function reconfirmSend_(reminder) {
  var ui = SpreadsheetApp.getUi(), list = reconfirmTargets_(reminder);
  if (!PropertiesService.getScriptProperties().getProperty('RSVP_TEST_SENT')) { ui.alert('Please send yourself a test first (Reconfirm 1).'); return; }
  if (!list.length) { ui.alert(reminder ? 'Nobody to remind: everyone emailed has replied (or has not been emailed yet: use Reconfirm 2).' : 'Everyone confirmed has already been emailed. Use Reconfirm 3 for reminders.'); return; }
  var quota = MailApp.getRemainingDailyQuota();
  var seats = list.reduce(function (s, r) { return s + r.party; }, 0);
  if (ui.alert((reminder ? 'Send a reminder' : 'Send the reconfirm email') + ' to ' + list.length + ' registrations (' + seats + ' seats)?',
      'Reply-by date: ' + SETTINGS.RSVP_BY + '\nEmails you can still send today: ' + quota, ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var sh = sheet_(), tz = Session.getScriptTimeZone(), sent = 0, failed = [], started = Date.now();
  for (var i = 0; i < list.length; i++) {
    var r = list[i];
    if (Date.now() - started > 300000 || MailApp.getRemainingDailyQuota() < 1) break;   // stay inside Google's 6-minute limit
    try {
      var m = reconfirmEmail_(r, reminder);
      MailApp.sendEmail(r.email, m.subject, m.text, m.opts);
      var n = (String(r.rsvpSent).match(/^(\d+)/) || [0, 0])[1] * 1 + 1;
      sh.getRange(r.rowNum, COL.rsvpSent + 1).setValue(n + ' sent, last ' + Utilities.formatDate(new Date(), tz, 'MMM d h:mm a'));
      sent++;
    } catch (err) { failed.push(r.name + ' (' + r.email + '): ' + err.message); }
  }
  SpreadsheetApp.flush();
  var leftOver = list.length - sent - failed.length;
  ui.alert('Sent ' + sent + ' email(s).' + (failed.length ? '\n\nFailed:\n' + failed.join('\n') : '') +
    (leftOver ? '\n\n' + leftOver + ' not sent yet (time or daily limit). Run the same menu item again to continue.' : ''));
}
function reconfirmSendAll() { reconfirmSend_(false); }
function reconfirmSendReminders() { reconfirmSend_(true); }
function reconfirmShowCounts() {
  var x = report_().rsvp;
  SpreadsheetApp.getUi().alert('Reconfirmation (reply by ' + x.by + ')\n\n' +
    'Coming: ' + x.coming + ' registrations, ' + x.comingSeats + ' seats\n' +
    'Released: ' + x.released + ' registrations, ' + x.releasedSeats + ' seats\n' +
    'No reply yet: ' + x.noReply + ' registrations, ' + x.noReplySeats + ' seats\n' +
    'Emailed so far: ' + x.asked + ' confirmed registrations');
}

// ===================== 7-days-to-go countdown video email (Dec 20) =====================
// Emails everyone registered (Confirmed or Pending payment) and everyone on the Waitlist, once per email address.
// Cancelled rows are skipped. Who was emailed is remembered in Script Properties (no new sheet column needed),
// so running "Countdown video 2" again only sends to people not yet emailed (e.g. after a time-out).
var COUNTDOWN = {
  PAGE: 'https://bjtickets.saisannidhiusa.org/countdown.html',
  COVER: 'https://bjtickets.saisannidhiusa.org/countdown_email.jpg',
  SUBJECT: 'Only 7 days to go! 🎶 Watch the Bhajan Beatz countdown video',
  PROP: 'COUNTDOWN_SENT'
};
function countdownSent_() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(COUNTDOWN.PROP) || '{}'); } catch (e) { return {}; } }
function countdownTargets_() {
  var seen = {}, sent = countdownSent_(), out = [];
  var order = { 'Confirmed': 0 }; order[PENDING] = 1; order['Waitlist'] = 2;
  rows_().map(rowObj_).filter(function (r) { return r.id && r.email && order.hasOwnProperty(r.status); })
    .sort(function (a, b) { return order[a.status] - order[b.status]; })   // a ticket holder's email wins over a waitlist row
    .forEach(function (r) {
      var key = String(r.email).trim().toLowerCase();
      if (seen[key]) return; seen[key] = 1;
      r.emailKey = key; r.alreadySent = !!sent[key]; out.push(r);
    });
  return out;
}
function countdownCover_() {
  try {
    var res = UrlFetchApp.fetch(COUNTDOWN.COVER, { muteHttpExceptions: true });
    if (res.getResponseCode() === 200) return res.getBlob().setName('countdown.jpg');
  } catch (err) { Logger.log('Cover fetch failed: ' + err); }
  return null;
}
function countdownEmail_(r, cover) {
  var esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); };
  var wait = r.status === 'Waitlist', page = COUNTDOWN.PAGE, ticket = ticketUrl_(r.id);
  var html =
    '<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;border-radius:14px;overflow:hidden;border:1px solid #e5d4f5">' +
    '<div style="background:#2a0b45;color:#ffd98a;padding:18px 24px;text-align:center">' +
    '<div style="font-size:13px;letter-spacing:3px;color:#ff8bd8;font-weight:bold">BHAJAN BEATZ · B3</div>' +
    '<div style="font-size:24px;font-weight:bold;color:#fff;margin:4px 0">Only 7 days to go! &#10024;</div>' +
    '<a href="' + page + '">' + (cover ? '<img src="cid:cover" alt="Watch the 1-minute countdown video" style="display:block;width:100%;max-width:400px;margin:12px auto;border-radius:12px">' : '') + '</a>' +
    '<a href="' + page + '" style="display:inline-block;background:#c2187a;color:#fff;padding:13px 26px;border-radius:10px;text-decoration:none;font-weight:bold;font-size:17px">&#9654; Watch the 1-minute video</a>' +
    '<div style="color:#d9c6ef;font-size:13px;margin-top:8px">Sound on &#128266;</div></div>' +
    '<div style="padding:22px 24px;color:#222;line-height:1.5">' +
    '<p>Namaste ' + esc(firstName_(r.name)) + ',</p>' +
    '<p>The countdown has begun! In just one week, <b>B3, our Bhajan Beatz Band</b>, takes the stage for an evening of ' +
    '<b>Bhakti Swar</b>, <b>Bhakti Anubhav</b> and <b>Bhakti Sangam</b>: soulful live bhajans, singing together, and a high-energy fusion finale. ' +
    'All of it is our humble offering to God.</p>' +
    '<p>We made a short video to get you in the mood. Please watch it, and feel free to share it with family and friends.</p>' +
    '<div style="background:#f7f0fc;border-radius:10px;padding:14px 16px;margin:6px 0 14px">' +
    '<b>Sunday, December 27 · 4 to 8 PM</b><br>&#128205; <a href="https://www.google.com/maps/search/?api=1&amp;query=' + encodeURIComponent(SETTINGS.EVENT_WHERE) + '" style="color:#c2187a">' + esc(SETTINGS.EVENT_WHERE) + '</a><br>' +
    '&#128336; ' + esc(SETTINGS.ARRIVAL_NOTE) + '<br>' +
    (wait ? '&#128203; You are on our <b>waitlist</b>. If a seat opens up, we will email your ticket right away.'
          : '&#127915; Please bring your QR ticket (<b>' + esc(r.id) + '</b>) on your phone. <a href="' + ticket + '" style="color:#c2187a">Open my ticket</a>') +
    '</div>' +
    '<p>Questions? Contact Ravi Lolla at (914) 924-1821.</p>' +
    '<p>See you soon!<br>Team Sai Sannidhi</p></div></div>';
  var text = 'Namaste ' + firstName_(r.name) + ', only 7 days to go for Bhajan Beatz! Watch our 1-minute countdown video: ' + page +
    '\nSunday, December 27, 4 to 8 PM, ' + SETTINGS.EVENT_WHERE + '. ' + SETTINGS.ARRIVAL_NOTE +
    (wait ? '\nYou are on our waitlist. If a seat opens up, we will email your ticket right away.' : '\nPlease bring your QR ticket: ' + ticket) +
    '\nQuestions? Contact Ravi Lolla at (914) 924-1821.\nTeam Sai Sannidhi';
  var opts = { htmlBody: html, name: 'Bhajan Beatz · Sai Sannidhi', inlineImages: {} };
  if (cover) opts.inlineImages.cover = cover;
  if (SETTINGS.ORGANIZER_EMAIL) opts.replyTo = SETTINGS.ORGANIZER_EMAIL;
  return { subject: COUNTDOWN.SUBJECT, text: text, opts: opts };
}
/** Menu: Countdown video 1. Sends the email to you only (ticket-holder version), plus the waitlist version. */
function countdownSendTest() {
  var me = Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail();
  var first = String(me).split('@')[0].replace(/[._]/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  var cover = countdownCover_();
  var a = countdownEmail_(demoRow_(first), cover);
  MailApp.sendEmail(me, '[TEST 1 of 2: ticket holder] ' + a.subject, a.text, a.opts);
  var w = demoRow_(first); w.status = 'Waitlist';
  var b = countdownEmail_(w, cover);
  MailApp.sendEmail(me, '[TEST 2 of 2: waitlist] ' + b.subject, b.text, b.opts);
  PropertiesService.getScriptProperties().setProperty('COUNTDOWN_TEST_SENT', new Date().toISOString());
  SpreadsheetApp.getUi().alert('Two test emails sent to ' + me + ' (ticket holder and waitlist versions).\n\nWhen they look right, use "Countdown video 2".');
}
/** Menu: Countdown video 2. Emails everyone registered or waitlisted who has not had it yet. */
function countdownSendAll() {
  var ui = SpreadsheetApp.getUi(), props = PropertiesService.getScriptProperties();
  if (!props.getProperty('COUNTDOWN_TEST_SENT')) { ui.alert('Please send yourself a test first (Countdown video 1).'); return; }
  var all = countdownTargets_(), list = all.filter(function (r) { return !r.alreadySent; });
  if (!list.length) { ui.alert('Everyone registered or waitlisted has already been sent the countdown video.'); return; }
  var wl = list.filter(function (r) { return r.status === 'Waitlist'; }).length;
  if (ui.alert('Email the countdown video to ' + list.length + ' people?',
      (list.length - wl) + ' registered (ticket holders) and ' + wl + ' on the waitlist. Cancelled rows are skipped, and each email address gets it once.' +
      '\nEmails you can still send today: ' + MailApp.getRemainingDailyQuota(), ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var cover = countdownCover_(), sentMap = countdownSent_(), sent = 0, failed = [], started = Date.now();
  for (var i = 0; i < list.length; i++) {
    var r = list[i];
    if (Date.now() - started > 300000 || MailApp.getRemainingDailyQuota() < 1) break;   // stay inside Google's 6-minute limit
    try {
      var m = countdownEmail_(r, cover);
      MailApp.sendEmail(r.email, m.subject, m.text, m.opts);
      sentMap[r.emailKey] = 1; sent++;
      if (sent % 10 === 0) props.setProperty(COUNTDOWN.PROP, JSON.stringify(sentMap));
    } catch (err) { failed.push(r.name + ' (' + r.email + '): ' + err.message); }
  }
  props.setProperty(COUNTDOWN.PROP, JSON.stringify(sentMap));
  var leftOver = list.length - sent - failed.length;
  ui.alert('Sent ' + sent + ' email(s).' + (failed.length ? '\n\nFailed:\n' + failed.join('\n') : '') +
    (leftOver ? '\n\n' + leftOver + ' not sent yet (time or daily limit). Run the same menu item again to continue.' : ''));
}
function countdownShowCounts() {
  var all = countdownTargets_();
  var c = function (f) { return all.filter(f).length; };
  SpreadsheetApp.getUi().alert('Countdown video email\n\n' +
    'Registered (unique emails): ' + c(function (r) { return r.status !== 'Waitlist'; }) + '\n' +
    'Waitlisted (unique emails): ' + c(function (r) { return r.status === 'Waitlist'; }) + '\n' +
    'Already sent: ' + c(function (r) { return r.alreadySent; }) + '\n' +
    'Still to send: ' + c(function (r) { return !r.alreadySent; }));
}

// ===================== Duplicates and manual cancel =====================
function dupKeyEmail_(s) { return String(s || '').trim().toLowerCase(); }
function dupKeyPhone_(s) { var d = String(s || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; }
function dupKeyName_(s) { return String(s || '').toLowerCase().replace(/[^a-z]/g, ''); }

/** Builds a "Duplicates" tab listing active registrations that share an email, phone or name. Changes nothing else. */
function findDuplicates() {
  var ss = SpreadsheetApp.getActive();
  var rows = rows_().map(rowObj_).filter(function (r) { return r.id && r.status !== 'Cancelled'; });
  var groups = {}, order = [];
  rows.forEach(function (r) {
    [['Email', dupKeyEmail_(r.email)], ['Phone', dupKeyPhone_(r.phone)], ['Name', dupKeyName_(r.name)]].forEach(function (k) {
      if (!k[1]) return;
      var key = k[0] + ':' + k[1];
      if (!groups[key]) { groups[key] = { by: k[0], rows: [] }; order.push(key); }
      groups[key].rows.push(r);
    });
  });
  var out = [['Group', 'Matched on', 'Sheet row', 'Ticket ID', 'Registered At', 'Name', 'Email', 'Phone', 'Party', 'Status', 'Checked In']];
  var seen = {}, g = 0, extraSeats = 0;
  order.forEach(function (key) {
    var grp = groups[key];
    if (grp.rows.length < 2) return;
    var sig = grp.rows.map(function (r) { return r.rowNum; }).join(',');
    if (seen[sig]) return;
    seen[sig] = true; g++;
    grp.rows.forEach(function (r, i) {
      if (i > 0 && r.status !== 'Waitlist') extraSeats += r.party;
      out.push([g, grp.by, r.rowNum, r.id, r.at, r.name, r.email, r.phone, r.party, r.status, r.inCount]);
    });
  });
  var sh = ss.getSheetByName('Duplicates') || ss.insertSheet('Duplicates');
  sh.clear();
  sh.getRange(1, 1, out.length, out[0].length).setValues(out);
  sh.getRange(1, 1, 1, out[0].length).setFontWeight('bold');
  sh.setFrozenRows(1);
  sh.autoResizeColumns(1, out[0].length);
  ss.setActiveSheet(sh);
  SpreadsheetApp.getUi().alert(g ? g + ' possible duplicate group(s) found. If every later row in each group is a true duplicate, ' +
    'cancelling them would free up to ' + extraSeats + ' seat(s).\n\nCheck each group by hand: the same name can be two different people, ' +
    'and one family may register twice on purpose.' : 'No duplicates found.');
}

function selectedRegistrationRows_() {
  sheet_();
  var sh = SpreadsheetApp.getActiveSheet();
  if (sh.getName() !== SETTINGS.SHEET_NAME) throw new Error('Go to the "' + SETTINGS.SHEET_NAME + '" tab and select the row(s) first.');
  var list = sh.getActiveRangeList() ? sh.getActiveRangeList().getRanges() : [sh.getActiveRange()];
  var nums = {};
  list.forEach(function (rg) { for (var i = rg.getRow(); i < rg.getRow() + rg.getNumRows(); i++) if (i >= 2) nums[i] = true; });
  return Object.keys(nums).map(Number).sort(function (a, b) { return a - b; }).map(function (n) {
    return rowObj_(sh.getRange(n, 1, 1, WIDTH).getValues()[0], n - 2);
  });
}

/** Cancels the selected row(s), then offers the freed seats to the waitlist. The cancelled person is not emailed. */
function cancelSelectedRows() {
  var ui = SpreadsheetApp.getUi();
  var rs = selectedRegistrationRows_().filter(function (r) { return r.id && r.status !== 'Cancelled'; });
  if (!rs.length) { ui.alert('Nothing to cancel in the selection.'); return; }
  var msg = rs.map(function (r) { return 'Row ' + r.rowNum + ': ' + r.id + ', ' + r.name + ', party ' + r.party + ' (' + r.status + ')' +
    (r.inCount ? '  <- ALREADY CHECKED IN' : ''); }).join('\n');
  if (ui.alert('Cancel these registrations and release their seats?', msg + '\n\nFreed seats go to the waitlist first, if anyone is on it.', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var lock = LockService.getScriptLock(); lock.waitLock(20000); var promoted = [];
  try {
    var sh = sheet_(), stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'MMM d');
    rs.forEach(function (r) {
      sh.getRange(r.rowNum, COL.status + 1).setValue('Cancelled');
      sh.getRange(r.rowNum, COL.notes + 1).setValue((r.notes ? r.notes + ' | ' : '') + 'Cancelled ' + stamp + ' (duplicate)');
    });
    SpreadsheetApp.flush();
    promoted = fillFromWaitlist_();
  } finally { lock.releaseLock(); }
  var left = capacity_() - seatsUsed_(rows_());
  ui.alert(rs.length + ' registration(s) cancelled.' +
    (promoted.length ? '\nMoved up from the waitlist and emailed: ' + promoted.map(function (r) { return r.name + ' (' + r.party + ')'; }).join(', ') : '') +
    '\nSeats left now: ' + left + (left > 0 ? '. The public site shows them as open right away.' : '.'));
}

/** Moves the selected Waitlist row(s) to Confirmed and emails each a ticket. */
function promoteSelectedWaitlist() {
  var ui = SpreadsheetApp.getUi();
  var rs = selectedRegistrationRows_().filter(function (r) { return r.status === 'Waitlist'; });
  if (!rs.length) { ui.alert('Select one or more rows whose Status is Waitlist.'); return; }
  var msg = rs.map(function (r) { return 'Row ' + r.rowNum + ': ' + r.name + ', party ' + r.party; }).join('\n');
  if (ui.alert('Confirm these waitlisted registrations and email their tickets?', msg, ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  var sh = sheet_();
  rs.forEach(function (r) {
    sh.getRange(r.rowNum, COL.status + 1).setValue('Confirmed');
    r.status = 'Confirmed';
    sendTicketEmail_(r);
  });
  SpreadsheetApp.flush();
  var left = capacity_() - seatsUsed_(rows_());
  ui.alert(rs.length + ' promoted and emailed. Seats left now: ' + left +
    (left < 0 ? '\n\nYou are ' + (-left) + ' over capacity until you cancel some registrations.' : ''));
}

// ===================== WhatsApp contacts export =====================
/** Phone number in +<country><number> form. US numbers without a country code get +1.
 *  Returns '' when the number can't be read with confidence. */
function e164_(raw) {
  var s = String(raw || '').replace(/^'/, '').trim(), d = s.replace(/\D/g, '');
  if (/^\s*(\+|00)/.test(s)) { d = d.replace(/^00/, ''); return d.length >= 8 && d.length <= 15 ? '+' + d : ''; }
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d.charAt(0) === '1') return '+' + d;
  if (d.length === 12 && d.slice(0, 2) === '91') return '+' + d;   // India number typed without +
  return '';
}

/** Menu: builds a "WhatsApp Contacts" tab and a Google Contacts CSV file in your Drive.
 *  Includes only active ticket holders (Confirmed or Pending payment), one row per phone number. */
function exportWhatsAppContacts() {
  var ui = SpreadsheetApp.getUi(), ss = SpreadsheetApp.getActive();
  var LABEL = 'Bhajan Beatz 2026';
  var seen = {}, list = [], check = [];
  rows_().map(rowObj_).filter(function (r) { return r.id && (r.status === 'Confirmed' || r.status === PENDING); })
    .sort(function (a, b) { return new Date(a.at) - new Date(b.at); })
    .forEach(function (r) {
      var ph = e164_(r.phone);
      if (!ph) { check.push(r); return; }
      if (seen[ph]) { seen[ph].tickets.push(r.id); seen[ph].party += r.party; return; }
      seen[ph] = { name: String(r.name).replace(/\s+/g, ' ').trim(), phone: ph, email: r.email, party: r.party, tickets: [r.id] };
      list.push(seen[ph]);
    });
  // Sheet tab: easy to read and copy.
  var out = [['Name', 'WhatsApp number', 'Email', 'Seats', 'Ticket IDs']];
  list.forEach(function (c) { out.push([c.name, "'" + c.phone, c.email, c.party, c.tickets.join(', ')]); });
  check.forEach(function (r) { out.push([r.name, 'CHECK: ' + r.phone, r.email, r.party, r.id]); });
  var sh = ss.getSheetByName('WhatsApp Contacts') || ss.insertSheet('WhatsApp Contacts');
  sh.clear();
  sh.getRange(1, 1, out.length, out[0].length).setValues(out);
  sh.getRange(1, 1, 1, out[0].length).setFontWeight('bold');
  sh.setFrozenRows(1);
  sh.autoResizeColumns(1, out[0].length);
  // Google Contacts import file.
  var q = function (v) { return '"' + String(v).replace(/"/g, '""') + '"'; };
  var csv = [['Name', 'Given Name', 'Family Name', 'Group Membership', 'E-mail 1 - Type', 'E-mail 1 - Value', 'Phone 1 - Type', 'Phone 1 - Value'].map(q).join(',')];
  list.forEach(function (c) {
    var parts = c.name.split(' '), given = parts.shift(), family = parts.join(' ');
    csv.push([c.name, given, family, LABEL + ' ::: * myContacts', '* Other', c.email, 'Mobile', c.phone].map(q).join(','));
  });
  var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'MMM d h.mm a');
  var file = DriveApp.createFile('Bhajan Beatz WhatsApp contacts ' + stamp + '.csv', csv.join('\r\n'), MimeType.CSV);
  ss.setActiveSheet(sh);
  ui.alert('WhatsApp contacts ready: ' + list.length + ' unique numbers.' +
    (check.length ? '\n' + check.length + ' number(s) could not be read; they are at the bottom of the tab marked CHECK.' : '') +
    '\n\nGoogle Contacts file (in your Drive):\n' + file.getUrl() +
    '\n\nImport it at contacts.google.com > Import. Everyone gets the label "' + LABEL + '".');
}

