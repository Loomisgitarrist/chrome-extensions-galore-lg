/* Excel Preflight — shared UI wiring for the extension popup and the web page.
   Requires xlsx-preflight.js (global XlsxPreflight) loaded first. */
(function () {
  'use strict';
  var X = window.XlsxPreflight;
  var FREE_ROWS = 200;
  var state = { wb: null, sheetIdx: 0, report: null, fixed: null, paid: false, onUpgrade: null, fileName: '' };

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }
  function show(el, on) { el.classList[on ? 'remove' : 'add']('hidden'); }

  function drawSheetSelect() {
    var sel = $('sheetSel');
    if (!state.wb || state.wb.sheets.length < 2) { show($('sheetWrap'), false); return; }
    sel.innerHTML = '';
    state.wb.sheets.forEach(function (s, i) {
      var o = document.createElement('option');
      o.value = String(i);
      o.textContent = s.name + (s.hidden ? ' (hidden sheet)' : '');
      sel.appendChild(o);
    });
    sel.value = String(state.sheetIdx);
    show($('sheetWrap'), true);
  }

  function render() {
    var rep = state.report, sheet = state.wb.sheets[state.sheetIdx];
    var box = $('summary');
    var verdict = rep.errors ? rep.errors + ' thing' + (rep.errors > 1 ? 's' : '') + ' will break the import'
      : rep.warnings ? 'No hard errors, ' + rep.warnings + ' risk' + (rep.warnings > 1 ? 's' : '') + ' to check'
        : 'Looks clean for an import';
    box.innerHTML = '<div class="score"><span class="score-num">' + rep.score + '</span><span class="score-cap">/ 100 · ' +
      esc(sheet.name) + ' · ' + rep.dataRows + ' data rows × ' + rep.maxCol + ' columns</span></div>' +
      '<div class="verdict ' + (rep.errors ? 'bad' : rep.warnings ? 'warn' : 'good') + '">' + esc(verdict) + '</div>';

    var list = $('issues');
    if (!rep.issues.length) {
      list.innerHTML = '<div class="empty-note">Nothing found: no merged cells, no text numbers, no duplicates, no hidden rows. This file is ready to import.</div>';
    } else {
      list.innerHTML = rep.issues.map(function (it) {
        var ex = (it.examples && it.examples.length) ? '<div class="ex">' + it.examples.map(esc).join(' · ') + '</div>' : '';
        return '<div class="issue ' + it.severity + '"><div class="it-head"><span class="tag">' + it.severity + '</span><strong>' + esc(it.title) + '</strong></div>' +
          '<div class="it-msg">' + esc(it.message) + '</div>' + ex +
          (it.fix ? '<div class="it-fix">Fix: ' + esc(it.fix) + '</div>' : '') + '</div>';
      }).join('');
    }

    var locked = rep.dataRows > FREE_ROWS && !state.paid;
    $('btnCsv').disabled = locked || !state.fixed;
    show($('paywall'), locked);
    if (locked) {
      $('payNote').textContent = 'This file has ' + rep.dataRows + ' data rows. The free plan cleans up to ' + FREE_ROWS + ' rows at a time — split the file, or unlock unlimited (one-time payment, no subscription).';
    }
    var notes = $('fixNotes');
    if (state.fixed && state.fixed.notes.length) {
      notes.innerHTML = 'The clean CSV will: ' + state.fixed.notes.map(esc).join(' · ') + '.';
    } else notes.textContent = '';
  }

  async function loadFile(file) {
    if (!file) return;
    state.fileName = file.name;
    try {
      var buf = await file.arrayBuffer();
      state.wb = await X.parseXlsx(buf);
      state.sheetIdx = 0;
      if (state.wb.sheets[0].hidden && state.wb.sheets.length > 1) {
        for (var i = 0; i < state.wb.sheets.length; i++) if (!state.wb.sheets[i].hidden) { state.sheetIdx = i; break; }
      }
      drawSheetSelect();
      await runAnalysis();
    } catch (e) {
      $('summary').innerHTML = '<div class="verdict bad">' + esc(e && e.message ? e.message : 'Could not read that file.') + ' Only modern Excel files (.xlsx) are supported — open an old .xls in Excel and save it as .xlsx first.</div>';
      $('issues').innerHTML = '';
      $('btnCsv').disabled = true;
      show($('paywall'), false);
    }
  }

  async function runAnalysis() {
    var sheet = state.wb.sheets[state.sheetIdx];
    state.report = await X.analyze(sheet);
    state.fixed = X.buildFixed(sheet, state.report);
    var info = $('sheetInfo');
    if (info) info.textContent = state.fileName + ' — ' + state.wb.sheets.length + ' sheet' + (state.wb.sheets.length > 1 ? 's' : '') + ', header on row ' + (state.report.headerRow + 1);
    render();
  }

  function download() {
    if (!state.fixed) return;
    var csv = '\uFEFF' + X.toCSV(state.fixed.rows);
    var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.fileName || 'sheet').replace(/\.xlsx$/i, '') + '-clean.csv';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  }

  function init(opts) {
    opts = opts || {};
    state.onUpgrade = opts.onUpgrade || null;
    state.paid = !!opts.paid;
    $('file').addEventListener('change', function (e) { loadFile(e.target.files && e.target.files[0]); });
    var drop = $('drop');
    if (drop) {
      ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
      ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
      drop.addEventListener('drop', function (e) { loadFile(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]); });
    }
    $('sheetSel').addEventListener('change', function (e) { state.sheetIdx = Number(e.target.value); runAnalysis(); });
    $('btnCsv').addEventListener('click', download);
    if ($('payBtn')) $('payBtn').addEventListener('click', function () { if (state.onUpgrade) state.onUpgrade(); });
  }

  function setPaid(p) { state.paid = !!p; if (state.report) render(); }

  window.XlsxPreflightUI = { init: init, setPaid: setPaid, loadFile: loadFile, FREE_ROWS: FREE_ROWS };
})();
