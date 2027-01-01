/* Supplier Repricer — shared UI wiring for the extension popup and the web page.
   Requires ../src/repricer.js (global Repricer) loaded first. */
(function () {
  'use strict';
  var R = window.Repricer;
  var FREE_CHANGES = 100;
  var state = { shop: null, sup: null, shopCols: null, supCols: null, plan: null, paid: false, onUpgrade: null };

  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); }

  function fillSelect(sel, header, picked) {
    sel.innerHTML = '';
    header.forEach(function (h, i) {
      var o = document.createElement('option');
      o.value = String(i); o.textContent = (h || '(no header)') + '  ·  col ' + (i + 1);
      sel.appendChild(o);
    });
    var none = document.createElement('option');
    none.value = '-1'; none.textContent = '— none —';
    sel.appendChild(none);
    sel.value = String(picked != null && picked >= 0 ? picked : -1);
  }

  function readFile(input, cb) {
    var f = input.files && input.files[0];
    if (!f) return;
    var fr = new FileReader();
    fr.onload = function () { cb(String(fr.result || ''), f.name); };
    fr.readAsText(f, 'utf-8');
  }

  function loadShop(text, name) {
    var p = R.parseCSV(text);
    if (!p.header.length) { $('shopInfo').textContent = 'Could not read that file — is it a CSV?'; return; }
    state.shop = p;
    state.shopCols = R.detectShopifyColumns(p.header);
    fillSelect($('colSku'), p.header, state.shopCols.sku);
    fillSelect($('colPrice'), p.header, state.shopCols.price);
    fillSelect($('colCost'), p.header, state.shopCols.cost);
    state.shopCols.handle = state.shopCols.handle;
    $('shopInfo').textContent = name + ' — ' + p.rows.length + ' rows · ' + p.header.length + ' columns · separator "' + (p.delimiter === '\t' ? 'TAB' : p.delimiter) + '"' + (state.shopCols.price < 0 ? ' · ⚠ no price column detected' : '');
    ready();
  }

  function loadSup(text, name) {
    var p = R.parseCSV(text);
    if (!p.header.length) { $('supInfo').textContent = 'Could not read that file — is it a CSV?'; return; }
    state.sup = p;
    state.supCols = R.detectSupplierColumns(p.header);
    fillSelect($('colSupSku'), p.header, state.supCols.sku);
    fillSelect($('colSupCost'), p.header, state.supCols.cost);
    fillSelect($('colSupPack'), p.header, state.supCols.pack);
    $('supInfo').textContent = name + ' — ' + p.rows.length + ' rows · separator "' + (p.delimiter === '\t' ? 'TAB' : p.delimiter) + '"';
    ready();
  }

  function ready() {
    var ok = !!(state.shop && state.sup);
    $('btnPlan').disabled = !ok;
  }

  function currentCols() {
    return {
      shopCols: {
        sku: Number($('colSku').value), price: Number($('colPrice').value), cost: Number($('colCost').value),
        compare: state.shopCols ? state.shopCols.compare : -1,
        handle: state.shopCols ? state.shopCols.handle : -1,
        title: state.shopCols ? state.shopCols.title : -1
      },
      supCols: { sku: Number($('colSupSku').value), cost: Number($('colSupCost').value), pack: Number($('colSupPack').value) }
    };
  }

  function currentRule() {
    var mode = $('ruleMode').value;
    return {
      mode: mode,
      factor: Number($('ruleFactor').value),
      marginPct: Number($('ruleMargin').value),
      rounding: $('ruleRounding').value
    };
  }

  function money(v) { return v == null || !isFinite(v) ? '—' : v.toFixed(2); }

  function render() {
    var plan = state.plan;
    $('summary').innerHTML = '';
    $('preview').innerHTML = '';
    $('exceptions').innerHTML = '';
    if (!plan) return;

    var c = plan.counts;
    var html = '<div class="sum-row"><div class="sum-num">' + c.changed + '</div><div class="sum-cap">prices ready to change</div></div>' +
      '<div class="sum-row"><div class="sum-num">' + c.unchanged + '</div><div class="sum-cap">already correct</div></div>' +
      '<div class="sum-row"><div class="sum-num">' + c.exceptions + '</div><div class="sum-cap">held / exceptions</div></div>' +
      '<div class="sum-note">' + c.storeRows + ' rows in your Shopify file · ' + c.supplierRows + ' supplier rows · ' +
      c.unmatchedStore + ' store SKUs had no supplier row · ' + c.supplierNotInStore + ' supplier SKUs are not in your store' +
      (c.noSku ? ' · ' + c.noSku + ' store rows without a SKU' : '') + '</div>';
    $('summary').innerHTML = html;

    if (plan.changes.length) {
      var rows = plan.changes.slice(0, 60).map(function (ch) {
        var dir = ch.changePct == null ? '' : (ch.changePct > 0 ? '+' : '') + ch.changePct.toFixed(1) + '%';
        return '<tr><td>' + esc(ch.sku) + '</td><td class="t">' + esc((ch.title || ch.handle || '').slice(0, 28)) + '</td><td class="n">' + money(ch.oldPrice) +
          '</td><td class="n b">' + money(ch.newPrice) + '</td><td class="n">' + esc(dir) + '</td><td class="n">' + ch.marginPct + '%</td></tr>';
      }).join('');
      $('preview').innerHTML = '<div class="tbl-title">New prices (' + plan.changes.length + (plan.changes.length > 60 ? ', first 60 shown' : '') + ')</div>' +
        '<table><thead><tr><th>SKU</th><th>Product</th><th>Old</th><th>New</th><th>Change</th><th>Margin</th></tr></thead><tbody>' + rows + '</tbody></table>';
    } else {
      $('preview').innerHTML = '<div class="empty-note">No price changes with these settings — check your rules, column picks or the exceptions below.</div>';
    }

    if (plan.exceptions.length) {
      var ex = plan.exceptions.slice(0, 60).map(function (e) {
        return '<tr><td>' + esc(e.type.replace(/_/g, ' ')) + '</td><td>' + esc(e.sku || '') + '</td><td class="t">' + esc(e.detail || '') + '</td></tr>';
      }).join('');
      $('exceptions').innerHTML = '<div class="tbl-title">Held for review / skipped (' + plan.exceptions.length + (plan.exceptions.length > 60 ? ', first 60 shown' : '') + ')</div>' +
        '<table><thead><tr><th>Why</th><th>SKU</th><th>Detail</th></tr></thead><tbody>' + ex + '</tbody></table>';
    }

    $('btnCsv').disabled = plan.changes.length === 0;
    $('btnExc').disabled = plan.exceptions.length === 0;

    if (plan.limitHit) {
      $('paywall').classList.remove('hidden');
      $('payNote').textContent = 'Free plan updates up to ' + FREE_CHANGES + ' prices at a time — you have ' + plan.allChangesCount + ' ready.';
    } else {
      $('paywall').classList.add('hidden');
    }
  }

  function runPlan() {
    var cols = currentCols();
    if (cols.shopCols.sku < 0 || cols.shopCols.price < 0) { $('summary').innerHTML = '<div class="err">Pick the SKU and the price column of your Shopify file.</div>'; return; }
    if (cols.supCols.sku < 0 || cols.supCols.cost < 0) { $('summary').innerHTML = '<div class="err">Pick the SKU and the cost column of your supplier file.</div>'; return; }
    state.plan = R.buildPlan({
      shopify: state.shop, supplier: state.sup, shopCols: cols.shopCols, supCols: cols.supCols, rule: currentRule(),
      guards: {
        minMarginPct: Number($('minMargin').value) || 0,
        flagPct: Number($('flagPct').value) || 20,
        applyFlagged: $('applyFlagged').checked,
        freeLimit: state.paid ? 0 : FREE_CHANGES
      }
    });
    render();
  }

  function download(name, text) {
    var blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 4000);
  }

  function today() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

  function init(opts) {
    opts = opts || {};
    state.onUpgrade = opts.onUpgrade || function () {};
    if (opts.paid) state.paid = !!opts.paid;
    $('shopFile').addEventListener('change', function () { readFile($('shopFile'), loadShop); });
    $('supFile').addEventListener('change', function () { readFile($('supFile'), loadSup); });
    $('ruleMode').addEventListener('change', function () {
      $('factorWrap').classList.toggle('hidden', $('ruleMode').value !== 'factor');
      $('marginWrap').classList.toggle('hidden', $('ruleMode').value !== 'margin');
    });
    $('btnPlan').addEventListener('click', runPlan);
    $('btnCsv').addEventListener('click', function () {
      if (!state.plan) return;
      var cols = currentCols();
      download('shopify-prices-' + today() + '.csv', R.applyPlan(state.shop, state.plan, cols.shopCols, { updateCost: $('updateCost').checked }));
    });
    $('btnExc').addEventListener('click', function () {
      if (!state.plan) return;
      download('repricer-exceptions-' + today() + '.csv', R.exceptionsCSV(state.plan));
    });
    var up = $('payBtn');
    if (up) up.addEventListener('click', function () { state.onUpgrade(); });
  }

  function setPaid(v) { state.paid = !!v; if (state.plan) render(); }

  window.RepricerUI = { init: init, setPaid: setPaid, FREE_CHANGES: FREE_CHANGES, state: state };
})();
