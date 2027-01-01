/* Supplier Repricer — core logic. Pure functions, no DOM, no network.
   Shared by the Chrome extension popup and the web tool (site/js/repricer.js is a byte copy). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Repricer = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function detectDelimiter(text) {
    const line = String(text || '').split(/\r?\n/).find(function (l) { return l.trim() !== ''; }) || '';
    const cands = [',', ';', '\t', '|'];
    let best = ',', bestCount = 0;
    for (const d of cands) {
      let count = 0, inQ = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') inQ = !inQ;
        else if (ch === d && !inQ) count++;
      }
      if (count > bestCount) { bestCount = count; best = d; }
    }
    return best;
  }

  // RFC 4180 parser: quotes, "" escapes, embedded newlines. Returns {header, rows, delimiter}.
  function parseCSV(text, delimiter) {
    const src = String(text || '').replace(/^\uFEFF/, '');
    const d = delimiter || detectDelimiter(src);
    const records = [];
    let row = [], field = '', inQ = false;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inQ) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i++; }
          else inQ = false;
        } else field += ch;
      } else if (ch === '"' && field === '') {
        inQ = true;
      } else if (ch === d) {
        row.push(field); field = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && src[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.length > 1 || row[0] !== '') records.push(row);
        row = [];
      } else {
        field += ch;
      }
    }
    if (field !== '' || row.length) {
      row.push(field);
      if (row.length > 1 || row[0] !== '') records.push(row);
    }
    const header = records.length ? records.shift() : [];
    return { header: header, rows: records, delimiter: d };
  }

  function csvCell(v, d) {
    const s = v == null ? '' : String(v);
    if (s.indexOf('"') >= 0 || s.indexOf(d) >= 0 || /[\r\n]/.test(s) || /^\s|\s$/.test(s)) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function toCSV(header, rows, delimiter) {
    const d = delimiter || ',';
    const out = [header.map(function (h) { return csvCell(h, d); }).join(d)];
    for (const r of rows) out.push(r.map(function (c) { return csvCell(c, d); }).join(d));
    return out.join('\r\n') + '\r\n';
  }

  // Handles 1.234,56 · 1,234.56 · 12,50 · 12.50 · € 12,50 · "12.50 EUR"
  function parseNumber(v) {
    if (typeof v === 'number') return isFinite(v) ? v : NaN;
    let s = String(v == null ? '' : v).trim();
    if (!s) return NaN;
    s = s.replace(/\u00A0/g, ' ').replace(/(eur|euro|usd|gbp|chf)/ig, '').replace(/[€$£]/g, '').replace(/\s/g, '');
    if (s === '' || s === '-') return NaN;
    const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.');
    if (lastComma >= 0 && lastDot >= 0) {
      if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');
      else s = s.replace(/,/g, '');
    } else if (lastComma >= 0) {
      if (/^-?\d{1,3}(,\d{3})+$/.test(s)) s = s.replace(/,/g, '');
      else s = s.replace(',', '.');
    } else if (lastDot >= 0) {
      if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
    }
    if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
    const n = Number(s);
    return isFinite(n) ? n : NaN;
  }

  function roundPrice(price, mode) {
    if (!isFinite(price)) return NaN;
    const eps = 1e-6;
    const r2 = function (x) { return Math.round(x * 100) / 100; };
    switch (String(mode || 'none')) {
      case '99': case '95': case '90': {
        const cents = Number(mode) / 100;
        const base = Math.floor(price + eps);
        let p = base + cents;
        if (p < price - eps) p = base + 1 + cents;
        return r2(p);
      }
      case 'whole': return Math.ceil(price - eps);
      case '10': return r2(Math.ceil(price * 10 - eps) / 10);
      case '50': return r2(Math.ceil(price * 2 - eps) / 2);
      case 'none': default: return r2(price);
    }
  }

  // rule: {mode:'factor'|'margin', factor:2.2, marginPct:55}
  function computePrice(cost, rule) {
    if (!isFinite(cost) || cost <= 0) return NaN;
    let raw;
    if (rule && rule.mode === 'margin') {
      const m = Number(rule.marginPct);
      if (!isFinite(m) || m <= 0 || m >= 100) return NaN;
      raw = cost / (1 - m / 100);
    } else {
      const f = Number(rule && rule.factor);
      if (!isFinite(f) || f <= 0) return NaN;
      raw = cost * f;
    }
    return roundPrice(raw, rule && rule.rounding);
  }

  const SHOP_ALIASES = {
    sku: [/^variant sku$/i, /^varianten-?sku$/i, /^sku$/i, /^variante sku$/i, /^artikel-?nr\.?$/i],
    price: [/^variant price$/i, /^variantenpreis$/i, /^preis( \(.*\))?$/i, /^price$/i],
    compare: [/^variant compare at price$/i, /^varianten-?vergleichspreis$/i, /^compare at price$/i],
    cost: [/^cost per item$/i, /^kosten (pro|je) artikel$/i, /^einstandspreis$/i, /^cost$/i],
    handle: [/^handle$/i, /^url handle$/i],
    title: [/^title$/i, /^titel$/i]
  };
  const SUP_ALIASES = {
    sku: [/^sku$/i, /sku/i, /artikel-?nr\.?/i, /artikelnummer/i, /^article( no\.?| number)?$/i, /^item( code| #| no\.?)?$/i, /^code$/i, /^reference$/i, /^art\.?-?nr\.?$/i],
    cost: [/^(unit )?cost( price)?$/i, /^ek( ?-?preis)?$/i, /einkaufspreis/i, /^purchase price$/i, /supplier price/i, /^net( price|to)?$/i, /cost/i, /einkauf/i, /^preis$/i, /^price$/i],
    pack: [/pack/i, /unit(s)? per/i, /^qty.?per.?pack$/i, /verpackungseinheit/i, /^inhalt$/i, /^ve$/i, /^menge/i]
  };

  function findCol(header, patterns, used) {
    for (const p of patterns) {
      for (let i = 0; i < header.length; i++) {
        if (used && used.indexOf(i) >= 0) continue;
        if (p.test(String(header[i] || '').trim())) return i;
      }
    }
    return -1;
  }

  function detectShopifyColumns(header) {
    const used = [];
    const out = {};
    ['sku', 'price', 'cost', 'compare', 'handle', 'title'].forEach(function (k) {
      const i = findCol(header, SHOP_ALIASES[k], null);
      out[k] = i;
      if (i >= 0) used.push(i);
    });
    return out;
  }

  function detectSupplierColumns(header) {
    const sku = findCol(header, SUP_ALIASES.sku, null);
    const used = sku >= 0 ? [sku] : [];
    const cost = findCol(header, SUP_ALIASES.cost, used);
    if (cost >= 0) used.push(cost);
    const pack = findCol(header, SUP_ALIASES.pack, used);
    return { sku: sku, cost: cost, pack: pack };
  }

  function normSku(v) {
    return String(v == null ? '' : v).replace(/^\uFEFF/, '').replace(/^'/, '').trim().toUpperCase();
  }

  function pct(part, whole) { return whole ? Math.round((part / whole) * 1000) / 10 : 0; }

  /* plan = buildPlan({shopify, supplier, shopCols, supCols, rule, guards, freeLimit})
     Returns { changes, exceptions, counts, limitHit } */
  function buildPlan(input) {
    const shopify = input.shopify, supplier = input.supplier;
    const sc = input.shopCols, uc = input.supCols;
    const rule = input.rule || {};
    const g = Object.assign({ minMarginPct: 0, flagPct: 20, applyFlagged: false, maxChangePct: 200, freeLimit: 0 }, input.guards || {});

    const exceptions = [];
    const changes = [];

    // index supplier costs
    const supMap = new Map();
    const dups = new Set();
    for (let i = 0; i < supplier.rows.length; i++) {
      const r = supplier.rows[i];
      const sku = normSku(r[uc.sku]);
      if (!sku) continue;
      const raw = parseNumber(r[uc.cost]);
      let pack = 1;
      if (uc.pack != null && uc.pack >= 0) {
        const p = parseNumber(r[uc.pack]);
        if (isFinite(p) && p > 0) pack = p;
      }
      const cost = raw / pack;
      if (supMap.has(sku)) {
        const prev = supMap.get(sku);
        if (Math.abs(prev.cost - cost) > 1e-9) dups.add(sku);
        prev.cost = cost; prev.raw = raw; prev.pack = pack; prev.row = i + 2;
      } else {
        supMap.set(sku, { cost: cost, raw: raw, pack: pack, row: i + 2 });
      }
    }
    dups.forEach(function (sku) {
      const e = supMap.get(sku);
      e.dup = true;
      exceptions.push({ type: 'duplicate_sku', sku: sku, detail: 'Supplier file lists this SKU more than once with different costs (row ' + e.row + ') — skipped' });
    });

    const seenInStore = new Set();
    let noSku = 0, unmatchedStore = 0, unchanged = 0, belowFloor = 0, bigChange = 0, badCost = 0;

    if (!shopify) return { changes: changes, exceptions: exceptions, counts: {}, limitHit: false };

    for (let i = 0; i < shopify.rows.length; i++) {
      const r = shopify.rows[i];
      const sku = normSku(r[sc.sku]);
      if (!sku) { noSku++; continue; }
      seenInStore.add(sku);
      const sup = supMap.get(sku);
      if (!sup) { unmatchedStore++; continue; }
      if (sup.dup) continue;
      const oldPrice = parseNumber(r[sc.price]);
      if (!isFinite(sup.cost) || sup.cost <= 0) {
        badCost++;
        exceptions.push({ type: 'invalid_cost', sku: sku, detail: 'Supplier cost is empty or not a number (' + JSON.stringify(r[uc.cost]) + ') — skipped' });
        continue;
      }
      const newPrice = computePrice(sup.cost, rule);
      if (!isFinite(newPrice) || newPrice <= 0) {
        badCost++;
        exceptions.push({ type: 'invalid_rule', sku: sku, detail: 'Rule produced no valid price — check factor / margin' });
        continue;
      }
      const change = isFinite(oldPrice) && oldPrice > 0 ? ((newPrice - oldPrice) / oldPrice) * 100 : null;
      const marginAfter = newPrice > 0 ? ((newPrice - sup.cost) / newPrice) * 100 : 0;
      let flagged = null;

      if (newPrice <= sup.cost) flagged = 'below_cost';
      else if (g.minMarginPct > 0 && marginAfter < g.minMarginPct) flagged = 'below_floor';
      else if (change !== null && Math.abs(change) > g.flagPct) flagged = 'big_change';
      else if (change !== null && Math.abs(change) > g.maxChangePct) flagged = 'big_change';

      if (flagged === 'below_cost' || flagged === 'below_floor' || flagged === 'big_change') {
        if (flagged === 'big_change') bigChange++; else belowFloor++;
        exceptions.push({
          type: flagged, sku: sku,
          detail: flagged === 'big_change'
            ? 'Price would move ' + (change > 0 ? '+' : '') + change.toFixed(1) + '% (' + (isFinite(oldPrice) ? oldPrice.toFixed(2) : '—') + ' → ' + newPrice.toFixed(2) + ') — ' + (g.applyFlagged ? 'applied anyway (you allowed flagged changes)' : 'held for review')
            : flagged === 'below_cost' ? 'New price ' + newPrice.toFixed(2) + ' is at or below cost ' + sup.cost.toFixed(2) + ' — held'
            : 'Margin ' + marginAfter.toFixed(1) + '% is under your floor ' + g.minMarginPct + '% — held',
          oldPrice: oldPrice, newPrice: newPrice, cost: sup.cost, changePct: change
        });
        if (flagged === 'big_change' && g.applyFlagged) {
          // fall through: applied
        } else continue;
      }

      if (change !== null && Math.abs(change) < 0.005) { unchanged++; continue; }

      changes.push({
        rowIdx: i, sku: sku,
        handle: sc.handle >= 0 ? r[sc.handle] : '',
        title: sc.title >= 0 ? r[sc.title] : '',
        oldPrice: isFinite(oldPrice) ? oldPrice : null,
        cost: sup.cost, rawCost: sup.raw, pack: sup.pack,
        newPrice: newPrice, changePct: change,
        marginPct: Math.round(marginAfter * 10) / 10,
        flagged: flagged || null, applied: true
      });
    }

    const supNotInStore = [];
    supMap.forEach(function (v, sku) { if (!seenInStore.has(sku)) supNotInStore.push({ sku: sku, cost: v.cost, row: v.row }); });
    for (const s of supNotInStore.slice(0, 200)) {
      exceptions.push({ type: 'supplier_sku_not_in_store', sku: s.sku, detail: 'Supplier SKU not found in your Shopify export — ignored' });
    }

    // free tier limit
    let limitHit = false;
    let appliedChanges = changes;
    if (g.freeLimit > 0 && changes.length > g.freeLimit) {
      limitHit = true;
      appliedChanges = changes.slice(0, g.freeLimit);
    }

    return {
      changes: appliedChanges,
      allChangesCount: changes.length,
      exceptions: exceptions,
      limitHit: limitHit,
      counts: {
        storeRows: shopify.rows.length,
        supplierRows: supplier.rows.length,
        matched: changes.length + unchanged,
        changed: appliedChanges.length,
        unchanged: unchanged,
        unmatchedStore: unmatchedStore,
        noSku: noSku,
        supplierNotInStore: supNotInStore.length,
        bigChange: bigChange,
        belowFloor: belowFloor,
        badCost: badCost,
        duplicates: dups.size,
        exceptions: exceptions.length
      }
    };
  }

  // Writes the applied prices back into the ORIGINAL Shopify export rows — every other column stays as exported.
  function applyPlan(shopify, plan, shopCols, opts) {
    const o = Object.assign({ updateCost: false }, opts || {});
    const rows = shopify.rows.map(function (r) { return r.slice(); });
    const maxLen = Math.max(shopify.header.length, rows.reduce(function (m, r) { return Math.max(m, r.length); }, 0));
    for (const ch of plan.changes) {
      const r = rows[ch.rowIdx];
      while (r.length < maxLen) r.push('');
      r[shopCols.price] = ch.newPrice.toFixed(2);
      if (o.updateCost && shopCols.cost >= 0) r[shopCols.cost] = ch.cost.toFixed(2);
    }
    return toCSV(shopify.header, rows, shopify.delimiter);
  }

  function exceptionsCSV(plan) {
    const header = ['type', 'sku', 'detail', 'old_price', 'new_price', 'cost'];
    const rows = plan.exceptions.map(function (e) {
      return [e.type, e.sku || '', e.detail || '', e.oldPrice != null && isFinite(e.oldPrice) ? e.oldPrice.toFixed(2) : '', e.newPrice != null ? e.newPrice.toFixed(2) : '', e.cost != null ? e.cost.toFixed(2) : ''];
    });
    return toCSV(header, rows, ',');
  }

  return {
    detectDelimiter: detectDelimiter, parseCSV: parseCSV, toCSV: toCSV, parseNumber: parseNumber,
    roundPrice: roundPrice, computePrice: computePrice, detectShopifyColumns: detectShopifyColumns,
    detectSupplierColumns: detectSupplierColumns, normSku: normSku, buildPlan: buildPlan, applyPlan: applyPlan,
    exceptionsCSV: exceptionsCSV
  };
});
