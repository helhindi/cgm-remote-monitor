'use strict';

const should = require('should');
const moment = require('moment');
const pumpEvents = require('../lib/pumpcalendar/events');
const careportal = require('../lib/plugins/careportal')();

const change = (eventType, created_at, reason) => ({ _id: created_at, eventType, created_at, reason });

describe('Pump change calendar', function () {

  it('tells new cartridges, refills, cannulas and batteries apart and ignores other treatments', function () {
    pumpEvents.kindOf(change('Insulin Change', '', 'New cartridge')).should.equal('new');
    pumpEvents.kindOf(change('Insulin Change', '', 'Refill')).should.equal('refill');
    pumpEvents.kindOf(change('Insulin Change', '')).should.equal('unspecified');
    pumpEvents.kindOf(change('Site Change', '')).should.equal('cannula');
    pumpEvents.kindOf(change('Pump Battery Change', '')).should.equal('battery');
    should(pumpEvents.kindOf(change('Sensor Change', ''))).equal(null);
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

  it('starts a cartridge at a refill when nothing earlier is logged', function () {
    const [refill] = pumpEvents.build([change('Insulin Change', '2026-01-05T08:00:00Z', 'Refill')]);
    refill.cartridge.fills.should.eql([refill]);
  });

  it('does not count a future entry as the current one', function () {
    const events = pumpEvents.build([change('Site Change', '2026-01-04T08:00:00Z'), change('Site Change', '2026-01-09T08:00:00Z')]);
    pumpEvents.current(events, Date.parse('2026-01-05T08:00:00Z')).cannula.should.equal(events[0]);
  });

  it('formats durations', function () {
    const min = 60000;
    pumpEvents.duration(0, 45 * min).should.equal('45m');
    pumpEvents.duration(0, 125 * min).should.equal('2h 5m');
    pumpEvents.duration(0, 3 * 1440 * min + 61 * min).should.equal('3d 1h');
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
