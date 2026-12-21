'use strict';

/*
 * Pure logic for the pump change calendar: turns treatments into dated pump
 * changes, works out how long each item was in use, and groups refills with
 * the cartridge they went into. No DOM and no clock, so tests can pin the time.
 */

// Stored in the treatment's `reason`. Careportal offers the same two choices.
var REASON_NEW = 'New cartridge';
var REASON_REFILL = 'Refill';

var KINDS = {
  'new': { label: 'New cartridge', letter: 'N', item: 'cartridge', eventType: 'Insulin Change', reason: REASON_NEW }
  , refill: { label: 'Cartridge refill', letter: 'R', item: 'cartridge', eventType: 'Insulin Change', reason: REASON_REFILL }
  , unspecified: { label: 'Cartridge change (new or refill not recorded)', letter: '?', item: 'cartridge', eventType: 'Insulin Change' }
  , cannula: { label: 'Cannula change', letter: 'C', item: 'cannula', eventType: 'Site Change' }
  , battery: { label: 'Battery change', letter: 'B', item: 'battery', eventType: 'Pump Battery Change' }
};

function kindOf (treatment) {
  var type = String(treatment && treatment.eventType || '');
  // Substring matches, as in lib/data/ddata.js, so uploaders' variants count.
  if (type.indexOf('Site Change') > -1) { return 'cannula'; }
  if (type.indexOf('Pump Battery Change') > -1) { return 'battery'; }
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
 *   { fills: [events], until: when the next cartridge went in, or null }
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
    if (last[e.item]) { last[e.item].until = e.mills; }
    last[e.item] = e;

    if (e.item !== 'cartridge') { return; }
    // Only a recorded refill continues a cartridge.
    if (e.kind !== 'refill' || !cartridge) {
      if (cartridge) { cartridge.until = e.mills; }
      cartridge = { fills: [], until: null };
    }
    cartridge.fills.push(e);
    e.cartridge = cartridge;
  });
  return events;
}

/** The newest event of each item at `now`; entries dated later are ignored. */
function current (events, now) {
  var latest = {};
  events.forEach(function each (e) {
    if (e.mills <= now) { latest[e.item] = e; }
  });
  return latest;
}

function duration (from, to) {
  var minutes = Math.max(0, Math.floor((to - from) / 60000));
  var days = Math.floor(minutes / 1440);
  var hours = Math.floor(minutes % 1440 / 60);
  if (days) { return days + 'd ' + hours + 'h'; }
  return hours ? hours + 'h ' + minutes % 60 + 'm' : minutes + 'm';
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
  , kindOf: kindOf
  , build: build
  , current: current
  , duration: duration
  , monthGrid: monthGrid
};
