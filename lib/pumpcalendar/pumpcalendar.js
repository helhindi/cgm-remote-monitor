'use strict';

var Storages = require('js-storage');
var pumpEvents = require('./events');
var icons = require('./icons');
var toTextContent = require('../utils/html').toTextContent;
var treatmentTime = require('../client/treatmenttime');

var KINDS = pumpEvents.KINDS;
var LOGGABLE = ['new', 'refill', 'cannula', 'battery', 'sensor'];
var DAY = 'YYYY-MM-DD';
var PAGE = 100;

function init () {
  //for the tests window isn't the global object
  var $ = window.$;
  var client = window.Nightscout.client;
  var ready = false;

  // Runs again on every socket reconnect: set up once, then only refresh.
  client.init(function loaded () {
    if (ready) { return ready(); }

    var moment = client.ctx.moment;
    var translate = client.translate;
    var storage = Storages.localStorage;
    var timeFormat = client.settings.timeFormat === 24 ? 'HH:mm' : 'h:mm a';

    var events = [];
    var month = moment().startOf('month');
    var selectedDay = null;
    var showAll = false;
    var only = {}; // kinds to show; none means all
    var expanded = {};
    var shown = PAGE;
    var chosen = {};
    var editing = null;
    var timeSet = false; // whether the date or time was changed by hand
    var anyType = false; // whether the entry being edited may become another item

    function el (tag, className, text) {
      var node = $('<' + tag + '>').addClass(className || '');
      return text === undefined ? node : node.text(text);
    }

    function when (mills) {
      return moment(mills).format('ddd D MMM YYYY, ' + timeFormat);
    }

    function labelOf (e) {
      return e.kind === 'sensor' && pumpEvents.isSensorStart(e.treatment) ? 'Sensor start' : KINDS[e.kind].label;
    }

    function mark (kind) {
      return el('span', 'pc-mark pc-' + kind).html(icons[KINDS[kind].item]).attr('aria-hidden', 'true');
    }

    function status (text, isError) {
      $('#pc_status').text(text).toggleClass('pc-error', Boolean(isError));
    }

    function failed (what) {
      return function onFail (response) {
        var denied = response.status === 401 || response.status === 403;
        status(translate(what) + '. ' + (denied
          ? translate('Not authorized: authenticate at the bottom of this page, then try again')
          : translate('Status') + ': ' + response.status), true);
      };
    }

    function visible () {
      var query = $('#pc_search').val().trim();
      var from = $('#pc_from').val();
      var to = $('#pc_to').val();
      return events.filter(function each (e) {
        var at = moment(e.mills);
        var day = at.format(DAY);
        if (Object.keys(only).length && !only[e.kind]) { return false; }
        if ((from && day < from) || (to && day > to)) { return false; }
        return !query || pumpEvents.matches([
          labelOf(e), translate(labelOf(e)), e.cartridge ? refilled(e.cartridge).text() : '', at.format('dddd D MMMM YYYY DD/MM/YYYY YYYY-MM-DD')
          , toTextContent(pumpEvents.notesText(e.treatment)), toTextContent(e.treatment.enteredBy), e.treatment.sensorCode || ''
        ].join(' '), query);
      });
    }

    function filtering () {
      return Boolean(Object.keys(only).length || $('#pc_search').val().trim() || $('#pc_from').val() || $('#pc_to').val());
    }

    // How long this item was, or has been, in use
    function usage (e) {
      var text = e.until ? translate('Lasted') + ' ' + pumpEvents.duration(e.mills, e.until)
        : translate('In use for') + ' ' + pumpEvents.duration(e.mills, Date.now());
      return e.mills > Date.now() ? '' : text;
    }

    // Whether a cartridge has been refilled, in the colour used for that everywhere
    function refilled (cartridge) {
      var refill = cartridge.fills.filter(function each (fill) { return fill.kind === 'refill'; })[0];
      var text = refill ? translate('Refilled') + ' ' + moment(refill.mills).format('D MMM')
        : cartridge.fills[0].kind === 'unspecified' ? translate('New or refill not recorded')
          : translate(cartridge.until ? 'Not refilled' : 'Not refilled yet');
      var state = refill ? 'refill' : cartridge.fills[0].kind === 'unspecified' ? 'unknown' : 'ok';
      return el('span', 'pc-badge pc-badge-' + state, text);
    }

    // What the 7 day limit means for a cartridge: { text, state }, state being ok, refill or overdue
    function limit (cartridge) {
      var end = cartridge.until || Date.now();
      var over = end - cartridge.due;
      var notes = [];
      if (over >= 0) {
        notes.push(cartridge.until ? translate('Used past the 7 day limit by') + ' ' + pumpEvents.duration(0, over)
          : translate('Overdue by') + ' ' + pumpEvents.duration(0, over) + '. ' + translate('Fit a new cartridge now'));
      }
      if (pumpEvents.refills(cartridge) > 1) { notes.push(translate('Refilled more than once')); }
      var state = over >= 0 ? 'overdue' : pumpEvents.refills(cartridge) ? 'refill' : cartridge.fills[0].kind === 'new' ? 'ok' : 'unknown';
      if (!cartridge.until && over < 0) {
        notes.push(translate(state === 'refill' ? 'Must be replaced by' : 'Replace by') + ' ' + when(cartridge.due));
      }
      if (cartridge.fills[0].kind === 'refill') { notes.push(translate('New cartridge date not logged, so the limit may be sooner')); }
      if (cartridge.fills[0].kind === 'unspecified') { notes.push(translate('Edit the entry to set new or refill')); }
      return { state: state, text: notes.join('. ') };
    }

    // The same for a cannula, sensor or battery
    function lifeText (e) {
      var life = pumpEvents.life(e, Date.now());
      var over = Date.now() - life.due;
      life.text = life.charge !== null ? translate('Charge as logged at the change') : over >= 0 ? translate('Overdue by') + ' ' + pumpEvents.duration(0, over) : translate('Replace by') + ' ' + when(life.due);
      return life;
    }

    function details (e) {
      var box = el('div', 'pc-details');
      box.append(el('div', 'pc-details-title').append(mark(e.kind), el('b', '', translate(labelOf(e)))));
      box.append(el('div', '', when(e.mills)));
      box.append(el('div', 'pc-muted', usage(e)));
      if (e.cartridge) {
        var fills = e.cartridge.fills;
        var list = el('ul', 'pc-fills');
        fills.forEach(function each (fill) {
          list.append(el('li', fill === e ? 'pc-this' : '').append(
            mark(fill.kind), el('span', '', moment(fill.mills).format('D MMM, ' + timeFormat) + ' · ' + usage(fill))));
        });
        var total = pumpEvents.duration(fills[0].mills, e.cartridge.until || Math.max(Date.now(), fills[0].mills));
        box.append(el('div', 'pc-fills-title', translate('This cartridge') + ' (' + total + ')'), list);
        var rule = limit(e.cartridge);
        box.append(refilled(e.cartridge));
        if (rule.text) { box.append(el('div', 'pc-limit pc-limit-' + rule.state, rule.text)); }
      }
      if (e.kind === 'sensor' && e.treatment.sensorCode) {
        box.append(el('div', '', translate('Sensor Code') + ': ' + toTextContent(String(e.treatment.sensorCode))));
      }
      if (e.treatment.notes) { box.append(el('div', 'pc-notes', toTextContent(pumpEvents.notesText(e.treatment)))); }
      return box;
    }

    // Every Edit button names its entry, and opens the form in that entry
    function editButton (e) {
      return el('button', 'pc-button pc-edit', translate('Edit'))
        .attr({ type: 'button', 'aria-label': translate('Edit') + ': ' + translate(labelOf(e)) + ', ' + when(e.mills) })
        .on('click', function edit (event) {
          event.stopPropagation();
          expanded[e.id] = true;
          if ($(this).closest('#pc_log').length) { drawLog(); } else { showEntry(e); }
          startEdit(e);
        });
    }

    function drawCurrent () {
      var latest = pumpEvents.current(events, Date.now());
      var box = $('#pc_current').empty();
      [['cartridge', 'Cartridge'], ['cannula', 'Cannula'], ['battery', 'Battery'], ['sensor', 'Sensor']].forEach(function each (item) {
        var e = latest[item[0]];
        var tile = el('div', 'pc-tile pc-tile-' + item[0]).append(
          el('div', 'pc-icon').html(icons[item[0]]), el('div', 'pc-tile-name', translate(item[1])));
        if (!e) {
          tile.append(el('div', 'pc-age', '–'), el('div', 'pc-muted', translate('Nothing logged yet')));
        } else {
          var rule = e.cartridge ? limit(e.cartridge) : lifeText(e);
          var due = e.cartridge ? e.cartridge.due : rule.due;
          var left = due - Date.now();
          var percent = e.cartridge ? left / pumpEvents.CARTRIDGE_MS * 100 : rule.percent;
          tile.addClass('pc-tile-' + rule.state).append(
            el('div', 'pc-age', rule.charge !== undefined && rule.charge !== null ? rule.charge + '% ' + translate('left')
              : left > 0 ? pumpEvents.duration(0, left) + ' ' + translate('left') : translate('Overdue'))
            , el('div', 'pc-bar').attr('aria-hidden', 'true').append(el('i').css('width', Math.max(0, Math.min(100, percent)) + '%'))
            , el('div', 'pc-muted', translate(labelOf(e)) + ', ' + when(e.mills))
            , el('div', 'pc-muted', usage(e))
            , e.cartridge ? refilled(e.cartridge) : null
            , el('div', 'pc-limit pc-limit-' + rule.state, rule.text));
        }
        box.append(tile.append(e ? el('div', 'pc-tile-actions').append(editButton(e)) : null));
      });
    }

    function drawLegend () {
      var box = $('#pc_legend').empty();
      var kinds = LOGGABLE.concat(events.some(function each (e) { return e.kind === 'unspecified'; }) ? ['unspecified'] : []);
      kinds.forEach(function each (kind) {
        box.append(el('button', 'pc-chip').attr({ type: 'button', 'aria-pressed': String(Boolean(only[kind])) })
          .append(mark(kind), el('span', '', translate(KINDS[kind].label)))
          .on('click', function toggle () {
            if (only[kind]) { delete only[kind]; } else { only[kind] = true; }
            refilter();
            $('#pc_legend button').eq(kinds.indexOf(kind)).trigger('focus');
          }));
      });
    }

    // When the cartridge and sensor in use expire, leaving out what the filters leave out
    function expiries () {
      var latest = pumpEvents.current(events, Date.now());
      if ($('#pc_search').val().trim() || $('#pc_from').val() || $('#pc_to').val()) { return []; }
      return ['cartridge', 'sensor'].filter(function each (item) {
        return latest[item] && (!Object.keys(only).length || Object.keys(only).some(function eachKind (kind) { return KINDS[kind].item === item; }));
      }).map(function each (item) {
        var e = latest[item];
        return { entry: e, due: item === 'cartridge' ? e.cartridge.due : pumpEvents.life(e, Date.now()).due };
      });
    }

    function expiryText (expires) {
      return translate(expires.entry.item === 'cartridge' ? 'Cartridge expiry' : 'Sensor expiry') + ' ' + moment(expires.due).format(timeFormat);
    }

    function expiryDetails (expires) {
      var cartridge = expires.entry.cartridge;
      var box = el('div', 'pc-details').append(el('b', 'pc-limit-overdue', expiryText(expires)));
      box.append(el('div', '', translate('Fitted') + ' ' + when(cartridge ? cartridge.fills[0].mills : expires.entry.started || expires.entry.mills)), cartridge ? refilled(cartridge) : null);
      var text = cartridge ? limit(cartridge).text : lifeText(expires.entry).text;
      return text ? box.append(el('div', 'pc-limit', text)) : box;
    }

    function drawCalendar () {
      $('#pc_month').text(month.format('MMMM YYYY'));
      var byDay = {};
      visible().forEach(function each (e) {
        var key = moment(e.mills).format(DAY);
        (byDay[key] = byDay[key] || []).push(e);
      });

      var grid = $('#pc_grid').empty();
      var days = pumpEvents.monthGrid(month);
      days.slice(0, 7).forEach(function each (day) {
        grid.append(el('div', 'pc-weekday', day.format('ddd')).attr('aria-hidden', 'true'));
      });

      var today = moment().format(DAY);
      var expiring = expiries();
      days.forEach(function each (day) {
        var key = day.format(DAY);
        var items = byDay[key] || [];
        var cell = el(items.length ? 'button' : 'div', 'pc-day')
          .toggleClass('pc-out', !day.isSame(month, 'month'))
          .toggleClass('pc-today', key === today)
          .toggleClass('pc-selected', key === selectedDay)
          .append(el('span', 'pc-date', day.date()).append(key === today ? el('span', 'pc-today-text', translate('Today')) : null))
          .attr('aria-current', key === today ? 'date' : null);
        var expires = expiring.filter(function eachItem (item) { return moment(item.due).format(DAY) === key; });
        // Quiet: red words beside a bar in the item's colour, or a red icon where words do not fit
        expires.forEach(function eachItem (item) {
          cell.append(el('span', 'pc-expiry pc-expiry-' + item.entry.kind).append(
            mark(item.entry.kind), el('span', 'pc-expiry-text', expiryText(item))));
        });
        if (items.length) {
          var marks = el('span', 'pc-marks');
          var tip = el('div', 'pc-tip').attr('aria-hidden', 'true');
          items.forEach(function eachItem (e) {
            marks.append(el('span', 'pc-entry').append(mark(e.kind), el('span', 'pc-entry-text',
              translate({ 'new': 'New', refill: 'Refill', unspecified: 'Cartridge', cannula: 'Cannula', battery: 'Battery', sensor: 'Sensor' }[e.kind]))));
            if (e.kind === 'new' || e.kind === 'unspecified') { marks.append(refilled(e.cartridge)); }
            tip.append(details(e));
          });
          tip.prepend(expires.map(expiryDetails));
          cell.append(marks, tip).attr({
            type: 'button'
            , 'data-day': key
            , 'aria-pressed': String(key === selectedDay)
            , 'aria-label': day.format('D MMMM') + ': ' + items.map(function eachItem (e) {
              return moment(e.mills).format(timeFormat) + ' ' + translate(labelOf(e)) + (e.cartridge ? ' (' + refilled(e.cartridge).text() + ')' : '');
            }).concat(expires.map(expiryText)).join(', ')
          });
        } else if (expires.length) {
          cell.attr({ tabindex: 0, role: 'group', 'aria-label': day.format('D MMMM') + ': ' + expires.map(expiryText).join(', ') })
            .append(el('div', 'pc-tip').append(expires.map(expiryDetails)));
        }
        grid.append(cell);
      });
    }

    function row (e) {
      var open = Boolean(expanded[e.id]);
      var id = 'pc_row_' + e.id;
      var toggle = el('button', 'pc-expand', moment(e.mills).format('ddd D MMM YYYY, ' + timeFormat))
        .attr({ type: 'button', 'aria-expanded': String(open), 'aria-controls': id, 'data-id': e.id });
      var summary = el('tr', 'pc-row').append(
        el('td').append(toggle)
        , el('td').append(el('span', 'pc-entry').append(mark(e.kind), el('span', '', translate(labelOf(e)))), e.cartridge ? refilled(e.cartridge) : null)
        , el('td', 'pc-muted', usage(e))
        , el('td', 'pc-row-notes', toTextContent(pumpEvents.notesText(e.treatment)))
        , el('td', 'pc-row-edit').append(editButton(e)));
      var more = el('tr', 'pc-more').attr('id', id).toggle(open).append(el('td').attr('colspan', 5).append(
        details(e)
        , e.treatment.enteredBy ? el('div', 'pc-muted pc-more-by', translate('Entered By') + ': ' + toTextContent(e.treatment.enteredBy)) : null
        , el('div', 'pc-actions').append(
          el('button', 'pc-button', translate('Show on calendar')).attr('type', 'button').on('click', function show () {
            month = moment(e.mills).startOf('month');
            drawCalendar();
            $('#pc_calendar')[0].scrollIntoView();
            $('#pc_grid button[data-day="' + moment(e.mills).format(DAY) + '"]').trigger('focus');
          })
          , el('button', 'pc-button', translate('Delete')).attr('type', 'button').on('click', function del () { remove(e); }))));
      summary.on('click', function expand () {
        open = !open;
        expanded[e.id] = open;
        toggle.attr('aria-expanded', String(open));
        more.toggle(open);
      });
      return [summary, more];
    }

    function drawLog () {
      var searching = filtering();
      var list = visible().filter(function each (e) {
        var at = moment(e.mills);
        return selectedDay ? at.format(DAY) === selectedDay : showAll || searching || at.isSame(month, 'month');
      }).reverse();

      $('#pc_log_title').text(translate('Log') + ': ' + (selectedDay ? moment(selectedDay).format('ddd D MMMM YYYY')
        : searching ? translate('search results') : showAll ? translate('all entries')
          : month.format('MMMM YYYY')) + ' (' + list.length + ')');
      $('#pc_show_month').toggle(!searching && (showAll || Boolean(selectedDay)));
      $('#pc_show_all').toggle(Boolean(selectedDay) || (!searching && !showAll))
        .text(translate(searching ? 'Show all results' : 'Show all'));
      $('#pc_clear').toggle(searching);
      $('#pc_found').text(searching ? translate('Found') + ': ' + visible().length : '');

      $('#pc_table').toggle(list.length > 0);
      $('#pc_empty').toggle(!list.length).text(translate(searching ? 'Nothing matches these filters' : 'No changes logged here'));
      formHome();
      var box = $('#pc_log').empty();
      list.slice(0, shown).forEach(function each (e) { box.append(row(e)); });
      formToEntry();
      $('#pc_more').toggle(list.length > shown);
    }

    // Open an entry in the log, whatever is shown there now
    function showEntry (e) {
      only = {};
      $('#pc_filters')[0].reset();
      month = moment(e.mills).startOf('month');
      selectedDay = moment(e.mills).format(DAY);
      showAll = false;
      expanded[e.id] = true;
      drawLegend();
      drawCalendar();
      drawLog();
    }

    // A changed filter always looks through the whole history
    function refilter () {
      selectedDay = null;
      shown = PAGE;
      expanded = {};
      var found = visible();
      if (filtering() && found.length) {
        // Go to the latest match unless this month already shows one
        if (!found.some(function each (e) { return moment(e.mills).isSame(month, 'month'); })) {
          month = moment(found[found.length - 1].mills).startOf('month');
        }
        // Few enough to read at once: open them
        if (found.length <= 3) { found.forEach(function each (e) { expanded[e.id] = true; }); }
      }
      drawLegend();
      drawCalendar();
      drawLog();
    }

    function draw () {
      drawCurrent();
      drawLegend();
      drawCalendar();
      drawLog();
    }

    function load () {
      return $.ajax('/api/v1/treatments.json', {
        headers: client.headers()
        , cache: false
        , data: {
          find: { eventType: '/(Site|Insulin|Pump Battery|Sensor) Change|Sensor Start/', created_at: { $gte: '2000-01-01T00:00:00.000Z' } }
          , count: 10000
        }
      }).done(function done (treatments) {
        events = pumpEvents.build(treatments);
        draw();
      }).fail(failed('Loading pump changes failed'));
    }

    // ***** Logging form *****

    function startAmount (item) {
      var latest = editing ? editing.item === item && editing : pumpEvents.current(events, Date.now())[item];
      return latest ? pumpEvents.readAmount(item, latest.treatment).amount : '';
    }

    function setNow () {
      timeSet = false;
      $('#pc_date').val(moment().format(DAY));
      $('#pc_time').val(moment().format('HH:mm'));
    }

    // The Log tab
    function startLog () {
      if (editing) { resetForm(); }
      if (!timeSet) { setNow(); }
      status('');
      $('#pc_form')[0].scrollIntoView({ block: 'center' });
      $('#pc_choices button').first().trigger('focus');
    }

    function choosing (item) {
      return Object.keys(chosen).some(function each (kind) { return KINDS[kind].item === item; });
    }

    function drawChoices () {
      var box = $('#pc_choices').empty();
      [['cartridge', '#pc_units'], ['battery', '#pc_charge']].forEach(function each (field) {
        var on = choosing(field[0]) || Boolean(editing && editing.item === field[0] && !Object.keys(chosen).length);
        var input = $(field[1]);
        // Start from the entry's own amount, or the last one; a hidden field must not keep any
        if (!on) { input.val(''); } else if (!input.data('on')) { input.val(startAmount(field[0])); }
        input.data('on', on);
        $(field[1] + '_field').toggle(on);
      });
      // An entry keeps its type unless asked: only a cartridge has a choice, new or refill
      var kinds = LOGGABLE.filter(function each (kind) { return !editing || anyType || KINDS[kind].item === editing.item; });
      box.toggle(kinds.length > 1);
      $('#pc_any_type').toggle(Boolean(editing) && !anyType);
      kinds.forEach(function each (kind, index) {
        box.append(el('button', 'pc-chip').attr({ type: 'button', 'aria-pressed': String(Boolean(chosen[kind])) })
          .append(mark(kind), el('span', '', translate(KINDS[kind].label)))
          .on('click', function choose () {
            var on = Boolean(editing) || !chosen[kind];
            // The page may have been open for hours
            if (!editing && !timeSet) { setNow(); }
            // One entry is being edited, or: a cartridge is either new or refilled
            Object.keys(chosen).forEach(function drop (other) {
              if (editing || KINDS[other].item === KINDS[kind].item) { delete chosen[other]; }
            });
            if (on) { chosen[kind] = true; }
            drawChoices();
            $('#pc_choices button').eq(index).trigger('focus');
          }));
      });
    }

    // The form at the top only adds. It moves into the entry being edited
    function formHome () {
      $('#pc_form').insertAfter('#pc_current');
      $('#pc_log tr').removeClass('pc-editing pc-editing-row');
    }

    function formToEntry () {
      var entry = editing && $(document.getElementById('pc_row_' + editing.id));
      if (entry && entry.length) { entry.addClass('pc-editing').children('td').append($('#pc_form')); entry.prev().addClass('pc-editing-row'); }
    }

    function resetForm () {
      editing = null;
      anyType = false;
      formHome();
      chosen = {};
      $('#pc_form_title').text(translate('Add a new entry'));
      $('#pc_form_hint').text(translate('This only adds. To change a past entry, press Edit on that entry.'));
      $('#pc_save').text(translate('Add'));
      $('#pc_cancel').hide();
      setNow();
      $('#pc_notes').val('');
      $('#pc_units, #pc_charge').data('on', false);
      drawChoices();
    }

    function startEdit (e) {
      editing = e;
      anyType = false;
      chosen = {};
      if (e.kind !== 'unspecified') { chosen[e.kind] = true; }
      $('#pc_form_title').text(translate('Editing') + ': ' + translate(labelOf(e)) + ', ' + when(e.mills));
      $('#pc_form_hint').text(translate('Only this entry changes. Correct what is wrong and leave the rest as it is.'));
      $('#pc_save').text(translate('Save this entry'));
      $('#pc_cancel').show();
      $('#pc_date').val(moment(e.mills).format(DAY));
      $('#pc_time').val(moment(e.mills).format('HH:mm'));
      $('#pc_notes').val(toTextContent(pumpEvents.readAmount(e.item, e.treatment).notes));
      $('#pc_units, #pc_charge').data('on', false);
      formHome();
      formToEntry();
      drawChoices();
      status('');
      $('#pc_form')[0].scrollIntoView({ block: 'nearest' });
      $('#pc_form').find('button:visible, input:visible').first().trigger('focus');
    }

    function editedRecord (kind, at) {
      var record = Object.assign({}, editing.treatment);
      // The API reports missing carbs and insulin as null; do not store that
      ['carbs', 'insulin'].forEach(function each (key) {
        if (record[key] === null) { delete record[key]; }
      });
      // Leave the time, and its seconds, alone unless it was changed
      if (at.format(DAY + 'HH:mm') !== moment(editing.mills).format(DAY + 'HH:mm')) {
        record.eventTime = at.toISOString();
        treatmentTime.alignEditedRecord(record, record.eventTime);
        delete record.created_at;
      }
      // Keep a sensor start as a start
      if (kind !== editing.kind) { record.eventType = KINDS[kind].eventType; }
      record.reason = KINDS[kind].reason;
      return withAmount(kind, record);
    }

    function withAmount (kind, record) {
      var item = KINDS[kind].item;
      var amount = item === 'cartridge' ? $('#pc_units').val() : item === 'battery' ? $('#pc_charge').val() : '';
      return pumpEvents.writeAmount(item, record, amount, $('#pc_notes').val().trim());
    }

    function save (event) {
      event.preventDefault();
      var kinds = LOGGABLE.filter(function each (kind) { return chosen[kind]; });
      var at = moment($('#pc_date').val() + 'T' + $('#pc_time').val());

      if (!kinds.length) { return status(translate('Choose what was changed'), true); }
      if (!at.isValid()) { return status(translate('Enter a date and time'), true); }
      if (at.isAfter(moment())) { return status(translate('The time is in the future'), true); }

      var moved = !editing || kinds[0] !== editing.kind || at.format(DAY + 'HH:mm') !== moment(editing.mills).format(DAY + 'HH:mm');
      if (chosen.refill && moved) {
        var problem = pumpEvents.refillProblem(events.map(function each (e) { return e.treatment; }), at.valueOf(), editing && editing.id);
        if (problem) { return status(translate(problem), true); }
      }

      var body = editing ? editedRecord(kinds[0], at) : kinds.map(function each (kind) {
        var record = { eventType: KINDS[kind].eventType, created_at: at.toISOString() };
        if (KINDS[kind].reason) { record.reason = KINDS[kind].reason; }
        withAmount(kind, record);
        if (!record.notes) { delete record.notes; }
        var enteredBy = client.authorized ? client.authorized.sub : storage.get('enteredBy');
        if (enteredBy) { record.enteredBy = enteredBy; }
        return record;
      });

      $('#pc_save').prop('disabled', true);
      status(translate('Saving') + '…');
      $.ajax('/api/v1/treatments/', {
        method: editing ? 'PUT' : 'POST'
        , headers: client.headers()
        , contentType: 'application/json'
        , data: JSON.stringify(body)
      }).done(function done () {
        var edited = editing;
        // After an edit, stay at the entry, unless it moved to a day that is not shown
        if (!edited || !at.isSame(moment(edited.mills), 'day')) {
          month = at.clone().startOf('month');
          selectedDay = null;
          showAll = false;
        }
        resetForm();
        status(translate('Saved'));
        load().done(function shownAgain () {
          if (edited) {
            $('#pc_log .pc-expand[data-id="' + edited.id + '"]').trigger('focus')
              .after(' ', el('span', 'pc-badge pc-badge-ok', translate('Saved')));
          }
        });
      }).fail(function denied (response) {
        failed('Saving failed')(response);
        // Ask for the API secret, then save what was entered
        if (response.status === 401 || response.status === 403) {
          client.hashauth.requestAuthentication(function authenticated () { $('#pc_form').trigger('submit'); });
        }
      }).always(function always () {
        $('#pc_save').prop('disabled', false);
      });
    }

    function remove (e) {
      if (!window.confirm(translate('Delete this entry?') + '\n\n' + translate(labelOf(e)) + '\n' + when(e.mills))) { return; }
      $.ajax('/api/v1/treatments/' + encodeURIComponent(e.id), {
        method: 'DELETE'
        , headers: client.headers()
      }).done(function done () {
        if (editing && editing.id === e.id) { resetForm(); }
        status(translate('Deleted'));
        load();
      }).fail(failed('Deleting failed'));
    }

    function move (months) {
      month = months ? month.clone().add(months, 'months') : moment().startOf('month');
      selectedDay = null;
      showAll = false;
      shown = PAGE;
      drawCalendar();
      drawLog();
    }

    $('#pc_search').on('input', refilter);
    $('#pc_from, #pc_to').on('change', refilter);
    $('#pc_filters').on('submit', function stay (event) { event.preventDefault(); });
    $('#pc_clear').on('click', function clear () {
      only = {};
      $('#pc_filters')[0].reset();
      refilter();
      $('#pc_search').trigger('focus');
    });
    $('#pc_more').on('click', function more () { shown += PAGE; drawLog(); });
    $('#pc_full_table').on('click', function full () { showAll = true; selectedDay = null; drawCalendar(); drawLog(); });
    setInterval(drawCurrent, 60000);

    $('#pc_prev').on('click', function prev () { move(-1); });
    $('#pc_next').on('click', function next () { move(1); });
    $('#pc_today').on('click', function today () { move(0); });
    $('#pc_show_all').on('click', function all () { showAll = true; selectedDay = null; drawCalendar(); drawLog(); });
    $('#pc_show_month').on('click', function back () { showAll = false; selectedDay = null; drawCalendar(); drawLog(); });
    $('#pc_grid').on('click', 'button', function pick () {
      var day = $(this).attr('data-day');
      selectedDay = selectedDay === day ? null : day;
      showAll = false;
      drawCalendar();
      drawLog();
      $('#pc_grid button[data-day="' + day + '"]').trigger('focus');
    });
    $('#pc_form').on('submit', save);
    $('#pc_nav_log').on('click', function log (event) {
      event.preventDefault();
      startLog();
    });
    $('#pc_date, #pc_time').on('input', function byHand () { timeSet = true; });
    $('#pc_any_type').on('click', function any () {
      anyType = true;
      drawChoices();
      $('#pc_choices button').first().trigger('focus');
    });
    $('#pc_cancel').on('click', function cancel () { resetForm(); status(''); });

    ready = load;
    resetForm();
    load();
  });
}

module.exports = init;
