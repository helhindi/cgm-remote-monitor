'use strict';

/*
 * Pure logic for the pump change calendar: turns treatments into dated pump
 * changes, works out how long each item was in use, and groups refills with
 * the cartridge they went into. No DOM and no clock, so tests can pin the time.
 */

// Stored in the treatment's `reason`. Careportal offers the same two choices.
var REASON_NEW = 'New cartridge';
var REASON_REFILL = 'Refill';

// Some apps log one new sensor twice: as inserted, then as started.
var SAME_SENSOR_MS = 24 * 60 * 60 * 1000;

// A cartridge must be replaced this long after it first went in. One refill is
// allowed in that time, and a refill does not restart the clock.
var CARTRIDGE_MS = 7 * 24 * 60 * 60 * 1000;

// How long the other items last, and the age at which each turns amber, then red.
var HOUR_MS = 60 * 60 * 1000;
var LIFE = {
  cannula: { lasts: 72 * HOUR_MS, soon: 48 * HOUR_MS, urgent: 72 * HOUR_MS }
  , sensor: { lasts: 360 * HOUR_MS, soon: 216 * HOUR_MS, urgent: 312 * HOUR_MS }
  , battery: { lasts: 720 * HOUR_MS, soon: 216 * HOUR_MS, urgent: 576 * HOUR_MS }
};

var KINDS = {
  'new': { label: 'New cartridge', item: 'cartridge', eventType: 'Insulin Change', reason: REASON_NEW }
  , refill: { label: 'Cartridge refill', item: 'cartridge', eventType: 'Insulin Change', reason: REASON_REFILL }
  , unspecified: { label: 'Cartridge change (new or refill not recorded)', item: 'cartridge', eventType: 'Insulin Change' }
  , cannula: { label: 'Cannula change', item: 'cannula', eventType: 'Site Change' }
  , battery: { label: 'Battery change', item: 'battery', eventType: 'Pump Battery Change' }
  , sensor: { label: 'Sensor change', item: 'sensor', eventType: 'Sensor Change' }
};

function isSensorStart (treatment) {
  return String(treatment.eventType).indexOf('Sensor Start') > -1;
}

function kindOf (treatment) {
  var type = String(treatment && treatment.eventType || '');
  // Substring matches, as in lib/data/ddata.js, so uploaders' variants count.
  if (type.indexOf('Site Change') > -1) { return 'cannula'; }
  if (type.indexOf('Pump Battery Change') > -1) { return 'battery'; }
  if (type.indexOf('Sensor Change') > -1 || type.indexOf('Sensor Start') > -1) { return 'sensor'; }
  if (type.indexOf('Insulin Change') > -1) {
    if (treatment.reason === REASON_REFILL) { return 'refill'; }
    if (treatment.reason === REASON_NEW) { return 'new'; }
    return 'unspecified';
  }
  return null;
}

/**
 * Oldest first. Each event gets `until`: when the same item was next changed,
 * or null while it is still in use. For a cartridge event that is the time to
 * the next fill of any sort. Cartridge events also share a `cartridge`:
 *   { fills: [events], until: when the next cartridge went in, or null, due: when it must be replaced }
 * A sensor start logged within a day of that sensor's insertion does not end
 * it; the start gets `inserted`, the event for the insertion.
 */
function build (treatments) {
  var events = [];
  (treatments || []).forEach(function each (t) {
    var kind = kindOf(t);
    var mills = new Date(t && t.created_at).getTime();
    if (!kind || isNaN(mills)) { return; }
    events.push({ id: t._id, kind: kind, item: KINDS[kind].item, mills: mills, until: null, treatment: t });
  });
  events.sort(function byTime (a, b) { return a.mills - b.mills; });

  var last = {};
  var cartridge = null;
  events.forEach(function each (e) {
    var previous = last[e.item];
    if (e.kind === 'sensor' && previous && isSensorStart(e.treatment) && !isSensorStart(previous.treatment)
      && e.mills - previous.mills <= SAME_SENSOR_MS) {
      e.inserted = previous;
      previous.started = e.mills;
      return;
    }
    if (previous) { previous.until = e.mills; }
    last[e.item] = e;

    if (e.item !== 'cartridge') { return; }
    // Only a recorded refill continues a cartridge.
    if (e.kind !== 'refill' || !cartridge) {
      if (cartridge) { cartridge.until = e.mills; }
      cartridge = { fills: [], until: null, due: e.mills + CARTRIDGE_MS };
    }
    cartridge.fills.push(e);
    e.cartridge = cartridge;
  });
  events.forEach(function each (e) {
    if (e.inserted) { e.until = e.inserted.until; }
  });
  return events;
}

function refills (cartridge) {
  return cartridge.fills.filter(function each (e) { return e.kind === 'refill'; }).length;
}

/** Why a refill at `mills` is not allowed, or null. `skipId` is an entry being replaced. */
function refillProblem (treatments, mills, skipId) {
  var added = { eventType: KINDS.refill.eventType, reason: REASON_REFILL, created_at: new Date(mills).toISOString() };
  var others = (treatments || []).filter(function each (t) { return !skipId || t._id !== skipId; });
  var cartridge = build(others.concat(added)).filter(function each (e) { return e.treatment === added; })[0].cartridge;
  if (refills(cartridge) > 1) { return 'This cartridge has already been refilled once. Fit a new cartridge'; }
  if (mills >= cartridge.due) { return 'This cartridge is more than 7 days old. Fit a new cartridge'; }
  return null;
}

/** The newest event of each item at `now`; entries dated later are ignored. */
function current (events, now) {
  var latest = {};
  events.forEach(function each (e) {
    if (e.mills <= now && !e.inserted) { latest[e.item] = e; }
  });
  return latest;
}

// A battery's charge, apart from any other percentage in its notes: "[[status-charge:80]] 20% when swapped"
var CHARGE = /\s*\[\[status-charge:(\d+(?:\.\d+)?)\]\]\s*/;

/**
 * How much of a cannula, sensor or battery is left at `now`:
 *   { due, percent, charge, state }, state being ok, soon or urgent
 * A sensor lasts from its start. `charge` is a battery's charge as logged, or null; when
 * logged, it decides the state instead of age.
 */
function life (e, now) {
  var rule = LIFE[e.item];
  var from = e.started || e.mills;
  var age = now - from;
  var percent = Math.max(0, Math.min(100, (1 - age / rule.lasts) * 100));
  var level = age >= rule.urgent ? 2 : age >= rule.soon ? 1 : 0;
  var notes = String(e.treatment.notes || '');
  var found = e.item === 'battery' && (notes.match(CHARGE) || notes.match(/(\d+(?:\.\d+)?)\s*%/));
  var charge = found ? Math.min(100, Number(found[1])) : null;
  if (charge !== null) { level = charge <= 20 ? 2 : charge <= 70 ? 1 : 0; }
  return { due: from + rule.lasts, percent: charge === null ? percent : charge, charge: charge, state: ['ok', 'soon', 'urgent'][level] };
}

// Amounts written at the start of the notes. New battery entries use CHARGE instead.
var AMOUNTS = { cartridge: /^\s*(\d+(?:\.\d+)?)\s*U\b\s*/, battery: /^\s*(\d+(?:\.\d+)?)\s*%\s*/ };

/** Splits a treatment's notes into { amount, notes }; amount is '' when there is none. */
function readAmount (item, treatment) {
  var notes = String(treatment.notes || '');
  var found = item === 'battery' && notes.match(CHARGE);
  if (found) { return { amount: found[1], notes: notes.replace(CHARGE, ' ').trim() }; }
  found = AMOUNTS[item] && notes.match(AMOUNTS[item]);
  // The first /status page kept the units in `insulin`
  var units = item === 'cartridge' && (treatment.cartridgeUnits || treatment.insulin);
  return { amount: String(found ? found[1] : units || ''), notes: found ? notes.slice(found[0].length) : notes };
}

/** Sets notes and, for a cartridge, units. Never `insulin`, which Nightscout counts as a dose. */
function writeAmount (item, record, amount, notes) {
  var has = AMOUNTS[item] && amount !== '';
  delete record.cartridgeUnits;
  if (item === 'cartridge') { delete record.insulin; }
  if (has && item === 'cartridge') { record.cartridgeUnits = Number(amount); }
  var written = item === 'cartridge' ? Number(amount) + 'U ' : '[[status-charge:' + Number(amount) + ']] ';
  record.notes = has ? (written + notes).trim() : notes;
  return record;
}

/** A treatment's notes for people to read. */
function notesText (treatment) {
  return String(treatment.notes || '').replace(CHARGE, ' $1% charge. ').replace(/\. $/, '').trim();
}

function duration (from, to) {
  var minutes = Math.max(0, Math.floor((to - from) / 60000));
  var days = Math.floor(minutes / 1440);
  var hours = Math.floor(minutes % 1440 / 60);
  if (days) { return days + 'd ' + hours + 'h'; }
  return hours ? hours + 'h ' + minutes % 60 + 'm' : minutes + 'm';
}

// Doubled letters count as one, so "canula" and "canulla" find "cannula".
function searchable (text) {
  return String(text).toLowerCase().replace(/([a-z])\1+/g, '$1');
}

/** Whether every word of `query` is somewhere in `text`. */
function matches (text, query) {
  var haystack = searchable(text);
  return searchable(query).split(/\s+/).every(function each (word) { return haystack.indexOf(word) > -1; });
}

/** Monday-first weeks covering the month of `month` (a moment). */
function monthGrid (month) {
  var first = month.clone().startOf('month');
  var day = first.clone().subtract((first.day() + 6) % 7, 'days');
  var end = month.clone().endOf('month');
  var days = [];
  while (!day.isAfter(end) || days.length % 7) {
    days.push(day.clone());
    day.add(1, 'day');
  }
  return days;
}

module.exports = {
  REASON_NEW: REASON_NEW
  , REASON_REFILL: REASON_REFILL
  , KINDS: KINDS
  , CARTRIDGE_MS: CARTRIDGE_MS
  , life: life
  , readAmount: readAmount
  , writeAmount: writeAmount
  , notesText: notesText
  , kindOf: kindOf
  , isSensorStart: isSensorStart
  , build: build
  , refills: refills
  , refillProblem: refillProblem
  , current: current
  , duration: duration
  , matches: matches
  , monthGrid: monthGrid
};
