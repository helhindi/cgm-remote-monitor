'use strict';

const should = require('should');
const moment = require('moment');
const pumpEvents = require('../lib/pumpcalendar/events');
const careportal = require('../lib/plugins/careportal')();

const change = (eventType, created_at, reason) => ({ _id: created_at, eventType, created_at, reason });

describe('Pump change calendar', function () {

  it('tells new cartridges, refills, cannulas, batteries and sensors apart and ignores other treatments', function () {
    pumpEvents.kindOf(change('Insulin Change', '', 'New cartridge')).should.equal('new');
    pumpEvents.kindOf(change('Insulin Change', '', 'Refill')).should.equal('refill');
    pumpEvents.kindOf(change('Insulin Change', '')).should.equal('unspecified');
    pumpEvents.kindOf(change('Site Change', '')).should.equal('cannula');
    pumpEvents.kindOf(change('Pump Battery Change', '')).should.equal('battery');
    pumpEvents.kindOf(change('Sensor Change', '')).should.equal('sensor');
    pumpEvents.kindOf(change('Sensor Start', '')).should.equal('sensor');
    should(pumpEvents.kindOf(change('Sensor Stop', ''))).equal(null);
    should(pumpEvents.kindOf({})).equal(null);
  });

  it('groups refills with their cartridge and times each item separately', function () {
    const events = pumpEvents.build([
      change('Insulin Change', '2026-01-08T08:00:00Z', 'New cartridge')
      , change('Site Change', '2026-01-04T08:00:00Z')
      , change('Insulin Change', '2026-01-05T08:00:00Z', 'Refill')
      , change('Insulin Change', '2026-01-02T08:00:00Z', 'New cartridge')
      , change('Site Change', 'not a date')
    ]);
    events.map(e => e.kind).should.eql(['new', 'cannula', 'refill', 'new']);

    const [first, cannula, refill, second] = events;
    refill.cartridge.should.equal(first.cartridge);
    first.cartridge.fills.should.eql([first, refill]);
    first.cartridge.until.should.equal(second.mills);
    first.until.should.equal(refill.mills);
    should(cannula.until).equal(null);
    should(second.cartridge.until).equal(null);
  });

  it('counts 7 days from the new cartridge and allows one refill in them', function () {
    const day = n => `2026-01-${String(n).padStart(2, '0')}T08:00:00Z`;
    const fitted = change('Insulin Change', day(1), 'New cartridge');
    const refill = change('Insulin Change', day(4), 'Refill');
    const next = change('Insulin Change', day(9), 'New cartridge');
    const allowed = (list, at, skip) => should(pumpEvents.refillProblem(list, Date.parse(at), skip)).equal(null);
    const refused = (list, at, why) => pumpEvents.refillProblem(list, Date.parse(at)).should.match(why);

    pumpEvents.build([fitted, refill])[1].cartridge.due.should.equal(Date.parse(day(8)));
    allowed([], day(4));
    allowed([fitted], day(4));
    allowed([fitted, refill, next], day(10));
    allowed([fitted, refill], day(5), refill._id);
    refused([fitted, refill], day(5), /already/);
    refused([fitted, refill], day(2), /already/);
    refused([fitted], day(8), /7 days/);
  });

  it('starts a cartridge at a refill when nothing earlier is logged', function () {
    const [refill] = pumpEvents.build([change('Insulin Change', '2026-01-05T08:00:00Z', 'Refill')]);
    refill.cartridge.fills.should.eql([refill]);
  });

  it('treats a sensor start soon after the insertion as the same sensor', function () {
    const events = pumpEvents.build([
      change('Sensor Change', '2026-01-01T08:00:00Z')
      , change('Sensor Start', '2026-01-01T09:00:00Z')
      , change('Sensor Start', '2026-01-16T08:00:00Z')
    ]);
    const [inserted, started, next] = events;
    inserted.until.should.equal(next.mills);
    started.until.should.equal(next.mills);
    pumpEvents.current(events, started.mills + 1).sensor.should.equal(inserted);
    pumpEvents.current(events, next.mills).sensor.should.equal(next);
  });

  it('does not count a future entry as the current one', function () {
    const events = pumpEvents.build([change('Site Change', '2026-01-04T08:00:00Z'), change('Site Change', '2026-01-09T08:00:00Z')]);
    pumpEvents.current(events, Date.parse('2026-01-05T08:00:00Z')).cannula.should.equal(events[0]);
  });

  it('says how much of a cannula, sensor or battery is left', function () {
    const at = (type, hours, notes) => {
      const [e] = pumpEvents.build([Object.assign(change(type, '2026-01-01T00:00:00Z'), { notes })]);
      return pumpEvents.life(e, e.mills + hours * 3600000);
    };
    [['Site Change', 47, 'ok'], ['Site Change', 48, 'soon'], ['Site Change', 72, 'urgent']
      , ['Sensor Change', 215, 'ok'], ['Sensor Change', 216, 'soon'], ['Sensor Change', 312, 'urgent']
      , ['Pump Battery Change', 215, 'ok'], ['Pump Battery Change', 216, 'soon'], ['Pump Battery Change', 576, 'urgent']
    ].forEach(([type, hours, state]) => at(type, hours).state.should.equal(state));
    at('Site Change', 18).percent.should.equal(75);
    at('Site Change', 100).percent.should.equal(0);
    at('Pump Battery Change', 1, '60% AA').should.containEql({ charge: 60, percent: 60, state: 'soon' });
    at('Pump Battery Change', 1, '[[status-charge:80]] 20% when swapped').charge.should.equal(80);
    at('Pump Battery Change', 700, '100%').state.should.equal('ok');
    const [sensor] = pumpEvents.build([change('Sensor Change', '2026-01-01T08:00:00Z'), change('Sensor Start', '2026-01-01T10:00:00Z')]);
    pumpEvents.life(sensor, sensor.mills).due.should.equal(Date.parse('2026-01-16T10:00:00Z'));
  });

  it('keeps units and charge in the notes, and never as an insulin dose', function () {
    const cartridge = pumpEvents.writeAmount('cartridge', {}, '160', 'lot 7');
    cartridge.should.eql({ cartridgeUnits: 160, notes: '160U lot 7' });
    pumpEvents.readAmount('cartridge', cartridge).should.eql({ amount: '160', notes: 'lot 7' });
    pumpEvents.readAmount('cartridge', { insulin: 160, notes: 'lot 7' }).amount.should.equal('160');
    pumpEvents.writeAmount('cartridge', { insulin: 160 }, '160', '').should.eql({ cartridgeUnits: 160, notes: '160U' });
    pumpEvents.writeAmount('cartridge', cartridge, '', 'lot 7').should.eql({ notes: 'lot 7' });
    const battery = pumpEvents.writeAmount('battery', {}, '80', '20% when swapped');
    battery.should.eql({ notes: '[[status-charge:80]] 20% when swapped' });
    pumpEvents.readAmount('battery', battery).should.eql({ amount: '80', notes: '20% when swapped' });
    pumpEvents.notesText(battery).should.equal('80% charge. 20% when swapped');
    pumpEvents.notesText({ notes: '[[status-charge:100]]' }).should.equal('100% charge');
    pumpEvents.readAmount('battery', { notes: '80% new AA' }).should.eql({ amount: '80', notes: 'new AA' });
    pumpEvents.writeAmount('cannula', {}, '', 'left arm').should.eql({ notes: 'left arm' });
  });

  it('formats durations', function () {
    const min = 60000;
    pumpEvents.duration(0, 45 * min).should.equal('45m');
    pumpEvents.duration(0, 125 * min).should.equal('2h 5m');
    pumpEvents.duration(0, 3 * 1440 * min + 61 * min).should.equal('3d 1h');
  });

  it('finds entries by all words, in any order and with common misspellings', function () {
    const text = 'Cannula change Friday 6 March 2026 left arm lot 1100';
    ['cannula', 'canulla', 'ARM march', ''].forEach(q => pumpEvents.matches(text, q).should.equal(true));
    ['cannula april', 'lot 1000'].forEach(q => pumpEvents.matches(text, q).should.equal(false));
  });

  it('lays out whole Monday-first weeks', function () {
    [['2027-02', 28], ['2026-03', 42], ['2026-12', 35]].forEach(([month, length]) => {
      const days = pumpEvents.monthGrid(moment(month + '-01'));
      days.length.should.equal(length);
      days[0].isoWeekday().should.equal(1);
      days.filter(d => d.format('YYYY-MM') === month).length.should.equal(moment(month + '-01').daysInMonth());
    });
  });

  it('is offered as a choice in Careportal with the names the calendar reads', function () {
    const type = careportal.getEventTypes().find(e => e.val === 'Insulin Change');
    type.reasons.map(r => pumpEvents.kindOf({ eventType: type.val, reason: r.name })).should.eql(['new', 'refill']);
  });
});
