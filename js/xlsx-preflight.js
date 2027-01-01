/* Excel Preflight — reads an .xlsx entirely in the browser (no library, no server),
   finds what breaks an import (merged cells, numbers stored as text, lost leading zeros,
   comma decimals, currency text, hidden rows/sheets, duplicates) and writes a clean CSV.
   Works in Chrome and in Node >= 20 (DecompressionStream 'deflate-raw'). */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.XlsxPreflight = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  /* ---------- unzip (ZIP parsing + deflate-raw via DecompressionStream) ---------- */

  function inflateRaw(bytes) {
    var ds = new DecompressionStream('deflate-raw');
    return new Response(new Blob([bytes]).stream().pipeThrough(ds)).arrayBuffer().then(function (ab) {
      return new Uint8Array(ab);
    });
  }

  async function unzip(arrayBuffer) {
    var dv = new DataView(arrayBuffer);
    var u8 = new Uint8Array(arrayBuffer);
    var eocd = -1;
    var min = Math.max(0, arrayBuffer.byteLength - 66000);
    for (var i = arrayBuffer.byteLength - 22; i >= min; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Not a valid .xlsx file (no ZIP directory found).');
    var count = dv.getUint16(eocd + 10, true);
    var cdOff = dv.getUint32(eocd + 16, true);
    var dec = new TextDecoder('utf-8');
    var files = {};
    var p = cdOff;
    for (var n = 0; n < count; n++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      var method = dv.getUint16(p + 10, true);
      var compSize = dv.getUint32(p + 20, true);
      var nameLen = dv.getUint16(p + 28, true);
      var extraLen = dv.getUint16(p + 30, true);
      var cmtLen = dv.getUint16(p + 32, true);
      var localOff = dv.getUint32(p + 42, true);
      var name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
      p += 46 + nameLen + extraLen + cmtLen;
      var lNameLen = dv.getUint16(localOff + 26, true);
      var lExtraLen = dv.getUint16(localOff + 28, true);
      var start = localOff + 30 + lNameLen + lExtraLen;
      var comp = u8.subarray(start, start + compSize);
      if (method === 0) files[name] = comp;
      else if (method === 8) {
        try { files[name] = await inflateRaw(comp); } catch (e) { files[name] = null; }
      } else files[name] = null;
    }
    return files;
  }

  /* ---------- tiny XML helpers (regex based: sheet XML is regular, no DOMParser needed) ---------- */

  function decodeEntities(s) {
    return String(s).replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, function (m, e) {
      if (e[0] === '#') {
        var cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return String.fromCodePoint(cp);
      }
      return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e];
    });
  }

  function text(node, tag) {
    var out = [];
    var re = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)<\\/' + tag + '>', 'g');
    var m;
    while ((m = re.exec(node))) out.push(decodeEntities(m[1]));
    return out.join('');
  }

  function attr(attrs, name) {
    var m = new RegExp('(?:^|\\s)' + name + '="([^"]*)"').exec(attrs);
    return m ? decodeEntities(m[1]) : null;
  }

  function colIndex(ref) {
    var m = /^([A-Z]+)/.exec(ref);
    if (!m) return 0;
    var n = 0;
    for (var i = 0; i < m[1].length; i++) n = n * 26 + (m[1].charCodeAt(i) - 64);
    return n - 1;
  }
  function colName(i) {
    var s = '';
    i += 1;
    while (i > 0) { var r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); }
    return s;
  }

  var DATE_FMT_IDS = {};
  [14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
   45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58].forEach(function (i) { DATE_FMT_IDS[i] = true; });

  function excelDate(serial) {
    var ms = Math.round((serial - 25569) * 86400 * 1000);
    var d = new Date(ms);
    if (isNaN(d.getTime())) return null;
    var y = d.getUTCFullYear(), mo = String(d.getUTCMonth() + 1).padStart(2, '0'), da = String(d.getUTCDate()).padStart(2, '0');
    var hasTime = Math.abs(serial - Math.floor(serial)) > 1e-9;
    if (!hasTime) return y + '-' + mo + '-' + da;
    return y + '-' + mo + '-' + da + ' ' + String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
  }

  function parseStyles(xml) {
    if (!xml) return [];
    var custom = {};
    var nfRe = /<numFmt[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g, m;
    while ((m = nfRe.exec(xml))) custom[m[1]] = m[2];
    var cellXfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
    var styles = [];
    if (!cellXfs) return styles;
    var xfRe = /<xf\b([^>]*)\/?>/g;
    while ((m = xfRe.exec(cellXfs[1]))) {
      var id = attr(m[1], 'numFmtId') || '0';
      var code = custom[id] || '';
      var isDate = !!DATE_FMT_IDS[id] || /[dmy]/i.test(code) && !/^[#0.,%\s"$€£]*$/.test(code);
      styles.push({ date: isDate });
    }
    return styles;
  }

  async function parseXlsx(arrayBuffer) {
    var files = await unzip(arrayBuffer);
    var dec = new TextDecoder('utf-8');
    function xml(name) { var f = files[name]; return f ? dec.decode(f) : null; }
    var wbXml = xml('xl/workbook.xml');
    if (!wbXml) throw new Error('Not a valid .xlsx file (xl/workbook.xml missing).');
    var rels = {};
    var relsXml = xml('xl/_rels/workbook.xml.rels') || '';
    var m, re = /<Relationship\b([^>]*)\/?>/g;
    while ((m = re.exec(relsXml))) {
      var id = attr(m[1], 'Id'), target = attr(m[1], 'Target');
      if (id && target) rels[id] = target.replace(/^\/?xl\//, '').replace(/^\//, '');
    }
    // shared strings
    var shared = [];
    var ssXml = xml('xl/sharedStrings.xml');
    if (ssXml) {
      var siRe = /<si>([\s\S]*?)<\/si>/g;
      while ((m = siRe.exec(ssXml))) shared.push(text(m[1], 't'));
    }
    var styles = parseStyles(xml('xl/styles.xml'));

    var sheets = [];
    var shRe = /<sheet\b([^>]*)\/?>/g;
    while ((m = shRe.exec(wbXml))) {
      var nm = attr(m[1], 'name') || 'Sheet';
      var state = attr(m[1], 'state') || 'visible';
      var rid = attr(m[1], 'r:id') || attr(m[1], 'id');
      var target = rels[rid] || '';
      if (!target) continue;
      if (target.indexOf('xl/') !== 0) target = 'xl/' + target;
      var sXml = xml(target);
      if (!sXml) continue;
      var rows = [], hiddenRows = [], merges = [], maxCol = 0, maxRow = 0;
      var rowRe = /<row\b([^>]*)(?:\/>|>([\s\S]*?)<\/row>)/g, rm;
      while ((rm = rowRe.exec(sXml))) {
        var rIdx = parseInt(attr(rm[1], 'r') || '0', 10) - 1;
        if (rIdx < 0) rIdx = rows.length;
        if (/hidden="(1|true)"/.test(rm[1])) hiddenRows.push(rIdx + 1);
        var body = rm[2] || '';
        var row = [];
        var cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, cm;
        while ((cm = cRe.exec(body))) {
          var ref = attr(cm[1], 'r') || '';
          var ci = ref ? colIndex(ref) : row.length;
          var t = attr(cm[1], 't');
          var s = parseInt(attr(cm[1], 's') || '0', 10);
          var inner = cm[2] || '';
          var val = null;
          if (t === 's') { var vi = parseInt(text(inner, 'v'), 10); val = shared[vi] != null ? shared[vi] : ''; }
          else if (t === 'inlineStr') val = text(inner, 't');
          else if (t === 'str') val = text(inner, 'v');
          else if (t === 'b') val = text(inner, 'v') === '1';
          else if (t === 'e') val = text(inner, 'v');
          else {
            var raw = text(inner, 'v');
            if (raw !== '') {
              var num = Number(raw);
              if (!isNaN(num) && styles[s] && styles[s].date) { var dd = excelDate(num); val = dd != null ? dd : num; }
              else val = isNaN(num) ? raw : num;
            }
          }
          if (val === undefined) val = null;
          row[ci] = val;
          if (ci + 1 > maxCol) maxCol = ci + 1;
        }
        for (var k = 0; k < row.length; k++) if (row[k] === undefined) row[k] = null;
        rows[rIdx] = row;
        if (rIdx + 1 > maxRow) maxRow = rIdx + 1;
      }
      for (var i2 = 0; i2 < maxRow; i2++) if (!rows[i2]) rows[i2] = [];
      var mgRe = /<mergeCell\b([^>]*)\/?>/g, gm;
      while ((gm = mgRe.exec(sXml))) {
        var rng = attr(gm[1], 'ref') || '';
        var parts = rng.split(':');
        if (parts.length !== 2) continue;
        var a = parts[0].match(/^([A-Z]+)(\d+)$/), b = parts[1].match(/^([A-Z]+)(\d+)$/);
        if (!a || !b) continue;
        merges.push({ ref: rng, r1: +a[2] - 1, c1: colIndex(a[1]), r2: +b[2] - 1, c2: colIndex(b[1]) });
      }
      sheets.push({ name: nm, hidden: state !== 'visible', state: state, rows: rows, hiddenRows: hiddenRows, merges: merges, maxCol: maxCol, maxRow: maxRow });
    }
    if (!sheets.length) throw new Error('No readable worksheet in this file.');
    return { sheets: sheets, sheet: sheets[0] };
  }

  /* ---------- checks ---------- */

  var NUM_TXT = /^[-+]?\d+([.,]\d+)?$/;
  var COMMA_DEC = /^[-+]?\d{1,3}(\.\d{3})*,\d{1,2}$|^[-+]?\d+,\d{1,2}$/;
  var CURRENCY = /^[€$£]\s?|(?:\s?(€|EUR|USD|GBP|£|\$))$/;
  var DATE_TXT = /^\d{1,2}[.\/-]\d{1,2}[.\/-]\d{2,4}$|^\d{4}-\d{2}-\d{2}$/;
  var CODE_HDR = /sku|artikel|art\.?\s?nr|artnr|bestell|barcode|ean|gtin|isbn|plz|postleitzahl|zip|postal|kundennr|kunden-?nr|kdnr|order|auftrag|code$|^id$|lieferschein|rechnung/i;

  function isBlank(v) { return v === null || v === undefined || (typeof v === 'string' && v.trim() === ''); }

  function findHeaderRow(rows) {
    for (var i = 0; i < Math.min(rows.length, 40); i++) {
      var filled = (rows[i] || []).filter(function (c) { return !isBlank(c); });
      if (filled.length >= 2 && filled.filter(function (c) { return typeof c === 'string'; }).length >= Math.ceil(filled.length * 0.7)) return i;
    }
    return 0;
  }

  function cellText(v) { return isBlank(v) ? '' : String(v).trim(); }

  async function analyze(sheet) {
    var rows = sheet.rows;
    var headerRow = findHeaderRow(rows);
    var header = (rows[headerRow] || []).map(cellText);
    var maxCol = Math.max(sheet.maxCol, header.length);
    for (var c0 = 0; c0 < maxCol; c0++) if (!header[c0]) header[c0] = colName(c0);
    var data = [];
    for (var r = headerRow + 1; r < rows.length; r++) data.push({ r: r, row: rows[r] || [] });

    var col = function (i) {
      var out = [];
      data.forEach(function (d) { out.push(isBlank(d.row[i]) ? null : d.row[i]); });
      return out;
    };

    var issues = [];
    function add(o) { issues.push(o); }

    if (headerRow > 0) {
      add({ id: 'title-rows', severity: 'warn', count: headerRow,
        title: headerRow + ' row' + (headerRow > 1 ? 's' : '') + ' above the header',
        message: 'The real header starts on row ' + (headerRow + 1) + '. Many importers treat the first row as column names and import the title as data.',
        examples: rows.slice(0, headerRow).map(function (r, i) { return 'row ' + (i + 1) + ': ' + (r || []).filter(function (c) { return !isBlank(c); }).join(' | ').slice(0, 70); }).filter(Boolean),
        fix: 'removed in the clean CSV' });
    }
    if (sheet.merges.length) {
      add({ id: 'merged', severity: 'error', count: sheet.merges.length,
        title: sheet.merges.length + ' merged cell range' + (sheet.merges.length > 1 ? 's' : ''),
        message: 'A CSV export keeps the value only in the top-left cell and blanks the rest — the data arrives with holes.',
        examples: sheet.merges.slice(0, 4).map(function (m) { return m.ref + ' → "' + cellText(rows[m.r1] && rows[m.r1][m.c1]).slice(0, 24) + '"'; }),
        fix: 'unmerged, value copied into the covered cells' });
    }
    if (sheet.hiddenRows.length) {
      add({ id: 'hidden-rows', severity: 'warn', count: sheet.hiddenRows.length,
        title: sheet.hiddenRows.length + ' hidden row' + (sheet.hiddenRows.length > 1 ? 's' : ''),
        message: 'Hidden rows are still in the file and most importers read them.',
        examples: ['row ' + sheet.hiddenRows.slice(0, 6).join(', ')], fix: 'left in — check that they belong in the import' });
    }
    if (sheet.hidden) {
      add({ id: 'hidden-sheet', severity: 'info', count: 1, title: 'Worksheet "' + sheet.name + '" is hidden',
        message: 'Hidden sheets are still exported by some tools.', examples: [], fix: '' });
    }
    var blankRuns = 0, blankList = [];
    data.forEach(function (d) {
      if (d.row.every(isBlank)) { blankRuns++; if (blankList.length < 5) blankList.push(d.r + 1); }
    });
    if (blankRuns) add({ id: 'blank-rows', severity: 'warn', count: blankRuns, title: blankRuns + ' empty row' + (blankRuns > 1 ? 's' : '') + ' inside the data',
      message: 'Empty rows can end an import early or create empty records.', examples: ['row ' + blankList.join(', ')], fix: 'dropped in the clean CSV' });

    var ragged = 0;
    data.forEach(function (d) { if (d.row.length && d.row.length !== maxCol && d.row.filter(function (x) { return !isBlank(x); }).length < maxCol - 1) ragged++; });
    if (ragged) add({ id: 'ragged', severity: 'info', count: ragged, title: ragged + ' short row' + (ragged > 1 ? 's' : ''),
      message: 'Some rows have fewer cells than the header — usually a missing value or an unquoted comma.', examples: [], fix: 'padded with empty cells' });

    // per-column checks
    for (var ci = 0; ci < maxCol; ci++) {
      var vals = col(ci), n = vals.length;
      if (!n) continue;
      var hdr = header[ci] || '';
      var textNum = [], commaDec = [], cur = [], dates = [], nums = [];
      vals.forEach(function (v, idx) {
        if (v === null) return;
        if (typeof v === 'number') { nums.push({ v: v, idx: idx }); return; }
        var s = String(v).trim();
        if (COMMA_DEC.test(s)) { commaDec.push(s); return; }
        if (NUM_TXT.test(s)) { textNum.push(s); return; }
        if (CURRENCY.test(s) && /\d/.test(s)) { cur.push(s); return; }
        if (DATE_TXT.test(s)) dates.push(s);
      });
      if (commaDec.length) add({ id: 'comma-dec-' + ci, severity: 'error', count: commaDec.length,
        title: 'Column "' + hdr + '": ' + commaDec.length + ' comma decimals stored as text',
        message: 'A price of 12,50 lands as text, or as 1250, and poisons the price column.', examples: commaDec.slice(0, 3),
        fix: 'converted to 12.50 in the clean CSV' });
      if (cur.length) add({ id: 'currency-' + ci, severity: 'warn', count: cur.length,
        title: 'Column "' + hdr + '": ' + cur.length + ' value' + (cur.length > 1 ? 's' : '') + ' with a currency symbol',
        message: 'Importers expect a bare number, not "12,50 €".', examples: cur.slice(0, 3), fix: 'symbol and comma decimal cleaned in the clean CSV' });
      if (textNum.length >= 1 && textNum.length >= Math.max(1, Math.ceil((nums.length + textNum.length) * 0.6))) {
        add({ id: 'num-as-text-' + ci, severity: 'warn', count: textNum.length,
          title: 'Column "' + hdr + '": ' + textNum.length + ' number' + (textNum.length > 1 ? 's' : '') + ' stored as text',
          message: 'Sums, sorting and price fields ignore text — "12" is not 12.', examples: textNum.slice(0, 3),
          fix: 'converted to real numbers (values with leading zeros kept as text)' });
      }
      var digitNums = nums.filter(function (o) { return Number.isInteger(o.v) && String(Math.abs(o.v)).length >= 4 && String(Math.abs(o.v)).length <= 13; });
      if (CODE_HDR.test(hdr) && digitNums.length >= Math.max(1, Math.ceil((nums.length) * 0.6))) {
        add({ id: 'leading-zero-' + ci, severity: 'error', count: digitNums.length,
          title: 'Column "' + hdr + '": possible lost leading zeros',
          message: 'Stored as numbers, so 0123456789 became 123456789. A 12-digit barcode that suddenly has 11 digits is the tell. This cannot be undone from the file.',
          examples: digitNums.slice(0, 3).map(function (o) { return String(o.v) + ' (' + String(o.v).length + ' digits)'; }),
          fix: 'flagged only — re-export with the column formatted as text' });
      }
      if (dates.length) add({ id: 'date-text-' + ci, severity: 'warn', count: dates.length,
        title: 'Column "' + hdr + '": ' + dates.length + ' date' + (dates.length > 1 ? 's' : '') + ' stored as text',
        message: 'Importers may read 03.04.2026 as text or as 3 April — order is ambiguous between US/EU.',
        examples: dates.slice(0, 3), fix: 'left as text — check the date format your importer expects' });
    }

    // duplicates
    var seen = {}, dups = [];
    data.forEach(function (d) {
      var key = d.row.map(function (c) { return cellText(c).toLowerCase().replace(/\s+/g, ' '); }).join('\u0001');
      if (!key.replace(/\u0001/g, '')) return;
      if (seen[key]) { dups.push(d.r + 1); } else seen[key] = true;
    });
    if (dups.length) add({ id: 'dup-rows', severity: 'warn', count: dups.length,
      title: dups.length + ' duplicate row' + (dups.length > 1 ? 's' : '') + ' (differ only by case or spacing)',
      message: 'Duplicates slip past a normal duplicate check and create double products or double rows.',
      examples: ['row ' + dups.slice(0, 6).join(', ')], fix: 'kept the first of each, duplicates dropped in the clean CSV' });

    if (sheet.rows.length && header.length && sheet.maxCol > header.length) {
      add({ id: 'extra-cols', severity: 'info', count: sheet.maxCol - header.length,
        title: (sheet.maxCol - header.length) + ' column' + (sheet.maxCol - header.length > 1 ? 's' : '') + ' without a header name',
        message: 'Data sits to the right of the last header cell.', examples: [], fix: 'named col' });
    }

    var score = 100;
    issues.forEach(function (it) {
      if (it.severity === 'error') score -= 22;
      else if (it.severity === 'warn') score -= 8;
      else score -= 2;
    });
    score = Math.max(0, Math.min(100, score));

    return {
      sheetName: sheet.name, headerRow: headerRow, header: header, dataRows: data.length, maxCol: maxCol,
      score: score, issues: issues,
      errors: issues.filter(function (i) { return i.severity === 'error'; }).length,
      warnings: issues.filter(function (i) { return i.severity === 'warn'; }).length
    };
  }

  /* ---------- fix → clean CSV ---------- */

  function parseLoose(s) {
    var t = String(s).trim().replace(/[€£$]/g, '').replace(/\b(EUR|USD|GBP)\b/gi, '').trim();
    if (COMMA_DEC.test(t)) t = t.replace(/\./g, '').replace(',', '.');
    else t = t.replace(/,/g, '');
    var n = Number(t);
    return isNaN(n) ? null : n;
  }

  function buildFixed(sheet, report) {
    var rows = sheet.rows.map(function (r) { return (r || []).slice(); });
    var notes = [];
    var collapsed = 0;
    sheet.merges.forEach(function (m) {
      var v = rows[m.r1] ? rows[m.r1][m.c1] : null;
      if (isBlank(v)) return;
      if (m.r1 === m.r2 && m.c1 === m.c2) return;
      if (m.c1 === m.c2) { // vertical: fill down
        for (var r = m.r1 + 1; r <= m.r2; r++) {
          if (!rows[r]) rows[r] = [];
          for (var c = m.c1; c <= m.c2; c++) if (isBlank(rows[r][c])) rows[r][c] = v;
        }
        collapsed++;
      } else if (m.r1 === m.r2) { // horizontal: fill across
        for (var c2 = m.c1 + 1; c2 <= m.c2; c2++) if (rows[m.r1] && isBlank(rows[m.r1][c2])) rows[m.r1][c2] = v;
        collapsed++;
      } else { // block: put value top-left, blank the rest
        for (var rr = m.r1; rr <= m.r2; rr++) for (var cc = m.c1; cc <= m.c2; cc++) {
          if (!rows[rr]) rows[rr] = [];
          rows[rr][cc] = (rr === m.r1 && cc === m.c1) ? v : null;
        }
      }
    });
    if (collapsed) notes.push(collapsed + ' merged range' + (collapsed > 1 ? 's' : '') + ' unmerged and filled');

    var headerRow = report ? report.headerRow : 0;
    var maxCol = sheet.maxCol;
    var out = [];
    for (var r2 = 0; r2 < rows.length; r2++) {
      var row = rows[r2] || [];
      if (r2 < headerRow) continue;
      var clean = [];
      for (var c3 = 0; c3 < maxCol; c3++) {
        var v = row[c3];
        if (typeof v === 'string') {
          var s = v.trim().replace(/[ \t]+/g, ' ');
          if (s !== '' && CURRENCY.test(s) && /\d/.test(s)) { var n1 = parseLoose(s); if (n1 !== null) { clean[c3] = n1; continue; } }
          if (COMMA_DEC.test(s)) { var n2 = parseLoose(s); if (n2 !== null) { clean[c3] = n2; continue; } }
          if (NUM_TXT.test(s) && !/^[-+]?0\d/.test(s)) { var n3 = Number(s.replace(',', '.')); if (!isNaN(n3) && String(n3) === String(s.replace(',', '.')).replace(/^\+/, '')) { clean[c3] = n3; continue; } }
          clean[c3] = s;
        } else if (v === undefined || v === null) clean[c3] = '';
        else clean[c3] = v;
      }
      out.push(clean);
    }
    // drop blank rows + exact duplicates (first kept)
    var seen = {}, finalRows = [], droppedBlank = 0, droppedDup = 0;
    out.forEach(function (row) {
      if (row.every(function (c) { return isBlank(c); })) { droppedBlank++; return; }
      var key = row.map(function (c) { return isBlank(c) ? '' : String(c).trim().toLowerCase().replace(/\s+/g, ' '); }).join('\u0001');
      if (key.replace(/\u0001/g, '') && seen[key]) { droppedDup++; return; }
      seen[key] = true;
      finalRows.push(row);
    });
    if (droppedBlank) notes.push(droppedBlank + ' empty row' + (droppedBlank > 1 ? 's' : '') + ' dropped');
    if (droppedDup) notes.push(droppedDup + ' duplicate row' + (droppedDup > 1 ? 's' : '') + ' dropped');
    return { rows: finalRows, notes: notes };
  }

  function toCSV(rows, opts) {
    opts = opts || {};
    var delim = opts.delimiter || ',';
    function cell(v) {
      if (v === null || v === undefined) return '';
      var s = typeof v === 'number' ? (Number.isInteger(v) ? String(v) : String(v)) : String(v);
      if (s.indexOf(delim) >= 0 || /["\n\r]/.test(s) || /^\s|\s$/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
      return s;
    }
    return rows.map(function (r) { return r.map(cell).join(delim); }).join('\r\n') + '\r\n';
  }

  return {
    unzip: unzip, parseXlsx: parseXlsx, analyze: analyze, buildFixed: buildFixed, toCSV: toCSV,
    findHeaderRow: findHeaderRow, colName: colName, colIndex: colIndex, excelDate: excelDate
  };
});
