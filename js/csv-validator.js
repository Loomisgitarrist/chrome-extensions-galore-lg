/* CSV Preflight — validator core.
 * Pure JS, no DOM, no network. Runs identically in the content script and in Node tests.
 */
(function (root) {
  'use strict';

  const DELIMITERS = [',', ';', '\t', '|'];
  const DELIMITER_NAMES = { ',': 'comma', ';': 'semicolon', '\t': 'tab', '|': 'pipe' };

  const NUMERIC_HEADER = /(price|amount|cost|total|qty|quantity|subtotal|tax|discount|fee|balance|salary|weight|height|width|value|revenue|profit|net|gross|units|stock|inventory)/i;
  const EMAIL_HEADER = /(e-?mail|mail)/i;

  function stripBOM(text) {
    return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
  }

  /* ---------- delimiter ---------- */

  function sniffDelimiter(text) {
    const lines = text.split(/\r?\n/).slice(0, 40).filter((l) => l.length > 0);
    if (lines.length === 0) return ',';
    const scores = {};
    for (const d of DELIMITERS) scores[d] = 0;
    for (const line of lines) {
      let inQuotes = false;
      const counts = {};
      for (const d of DELIMITERS) counts[d] = 0;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') inQuotes = !inQuotes;
        else if (!inQuotes && ch in counts) counts[ch]++;
      }
      for (const d of DELIMITERS) if (counts[d] > 0) scores[d] += counts[d];
    }
    let best = ',';
    let bestScore = 0;
    for (const d of DELIMITERS) {
      if (scores[d] > bestScore) { best = d; bestScore = scores[d]; }
    }
    return bestScore === 0 ? ',' : best;
  }

  /* ---------- RFC-4180-ish parser ---------- */

  function parseCSV(rawText, delimiter) {
    const text = stripBOM(rawText);
    const rows = [];
    const errors = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    let line = 1;
    let quoteOpenLine = 0;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else {
          if (ch === '\n') line++;
          field += ch;
        }
      } else if (ch === '"') {
        if (field.length === 0) { inQuotes = true; quoteOpenLine = line; }
        else field += '"';
      } else if (ch === delimiter) {
        row.push(field); field = '';
      } else if (ch === '\r') {
        /* swallow; \n handles the row break, a lone \r is treated as break below */
        if (text[i + 1] !== '\n') { row.push(field); field = ''; rows.push(row); row = []; line++; }
      } else if (ch === '\n') {
        row.push(field); field = ''; rows.push(row); row = []; line++;
      } else {
        field += ch;
      }
    }
    if (inQuotes) errors.push({ line: quoteOpenLine, message: 'Unterminated quote' });
    if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
    return { rows, errors, delimiter };
  }

  /* ---------- cell classifiers ---------- */

  function trim(s) { return s.replace(/^[\s\u00a0\u2007\u202f]+|[\s\u00a0\u2007\u202f]+$/g, ''); }
  function isBlankRow(r) { return r.every((c) => trim(c) === ''); }

  function isCurrencyValue(v) {
    const s = trim(v);
    return /^[-+]?\s?[$€£¥]\s?[\d.,\s]+$/.test(s) || /^[-+]?\s?[\d.,\s]+\s?[$€£¥]$/.test(s);
  }
  function isPlainNumber(v) {
    const s = trim(v);
    return /^[-+]?\d+(?:[.,]\d+)*$/.test(s);
  }
  function isNumericLike(v) { return isCurrencyValue(v) || isPlainNumber(v); }

  function isEuropeanNumber(v) {
    const s = trim(v);
    return /^[-+]?\d{1,3}(?:\.\d{3})+,\d+$/.test(s) || /^[-+]?\d+,\d{1,2}$/.test(s);
  }

  /* Returns null or one of: 'iso' | 'dmy_strong' | 'mdy_strong' | 'ambiguous' | 'other' */
  function dateKind(v) {
    const s = trim(v);
    let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/.exec(s);
    if (m) {
      const mo = +m[2], d = +m[3];
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return 'iso';
      return 'other';
    }
    m = /^(\d{1,2})([\/.\-])(\d{1,2})\2(\d{2,4})$/.exec(s);
    if (m) {
      const a = +m[1], b = +m[3];
      if (a > 12 && b >= 1 && b <= 12) return 'dmy_strong';
      if (b > 12 && a >= 1 && a <= 12) return 'mdy_strong';
      if (a >= 1 && a <= 12 && b >= 1 && b <= 12) return 'ambiguous';
      return 'other';
    }
    return null;
  }

  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  function diagChar(d) {
    if (d === ';') return ';';
    if (d === '\t') return 'tab';
    if (d === '|') return '|';
    return d;
  }

  /* ---------- analyze ---------- */

  function analyze(rawText, meta) {
    meta = meta || {};
    const text = stripBOM(rawText);
    const delimiter = sniffDelimiter(text);
    const parsed = parseCSV(text, delimiter);
    let rows = parsed.rows;
    // drop trailing fully blank rows (from final newline)
    while (rows.length && isBlankRow(rows[rows.length - 1])) rows.pop();

    const issues = [];
    const add = (o) => issues.push(o);

    const stats = {
      fileName: meta.fileName || null,
      fileSize: meta.fileSize || null,
      delimiter,
      delimiterName: DELIMITER_NAMES[delimiter] || 'comma',
      rows: 0,
      columns: 0,
      encodingOk: true,
    };

    if (rows.length === 0) {
      add({ severity: 'error', code: 'empty_file', title: 'File is empty', detail: 'No rows found at all.', count: 0, examples: [], fixable: false });
      return finalize(stats, issues);
    }

    if (text.includes('\uFFFD')) {
      stats.encodingOk = false;
      add({ severity: 'error', code: 'encoding', title: 'File text is damaged (not valid UTF-8)', detail: 'Some characters could not be read and show up as � (for example "caf�"). The file was probably saved in an old or wrong text format. Open it in Excel or Google Sheets and export it again as "CSV UTF-8".', count: 1, examples: [], fixable: false });
    }
    if (text.includes('\u0000')) {
      add({ severity: 'error', code: 'nul_bytes', title: 'File looks damaged (not a normal CSV)', detail: 'The file contains zero bytes. It is probably a different kind of file or was corrupted while saving.', count: 1, examples: [], fixable: false });
    }

    for (const e of parsed.errors) {
      add({ severity: 'error', code: 'parse_error', title: 'Broken quotes in the file', detail: `${e.message} (line ${e.line}). Rows after this point may be read wrongly.`, count: 1, examples: [], fixable: false });
    }

    const rawHeader = rows[0];
    const header = rawHeader.map((h) => trim(h).toLowerCase());
    const columns = rawHeader.length;
    const dataRows = rows.slice(1);
    stats.columns = columns;
    stats.rows = dataRows.filter((r) => !isBlankRow(r)).length;
    stats.delimiter = delimiter;
    stats.delimiterName = DELIMITER_NAMES[delimiter] || 'comma';

    if (columns <= 1 && rows.length > 1) {
      add({ severity: 'info', code: 'single_column', title: 'Only one column found', detail: 'Every row was read as one single value because no separators (commas) were found. If this is a table, the file uses an unusual separator.', count: 0, examples: [], fixable: false });
    }

    /* ---- header checks ---- */
    const seen = new Map();
    const dupHeaders = [];
    for (let i = 0; i < header.length; i++) {
      const name = header[i];
      if (name === '') continue;
      if (seen.has(name)) dupHeaders.push(name);
      else seen.set(name, i);
    }
    if (dupHeaders.length) {
      add({ severity: 'error', code: 'duplicate_headers', title: 'Two columns have the same name', detail: 'Upload forms match columns by name, so one of the two gets lost. Rename them, for example "Phone 1" and "Phone 2".', count: dupHeaders.length, examples: dupHeaders.slice(0, 3).map((n, i) => ({ row: 1, column: n, value: n })), fixable: false });
    }
    const emptyHeaders = header.filter((h) => h === '').length;
    if (emptyHeaders > 0) {
      add({ severity: 'warning', code: 'empty_header', title: 'Column with no name', detail: `${emptyHeaders} column(s) have an empty heading. Many upload forms reject the whole file for that.`, count: emptyHeaders, examples: [], fixable: false });
    }
    const spacedHeaders = rawHeader.filter((h) => trim(h) !== h && trim(h) !== '').length;
    if (spacedHeaders > 0) {
      add({ severity: 'warning', code: 'header_whitespace', title: 'Extra spaces in column names', detail: `${spacedHeaders} column name(s) start or end with a space, so " Price" does not match "Price".`, count: spacedHeaders, examples: rawHeader.filter((h) => trim(h) !== h && trim(h) !== '').slice(0, 3).map((h) => ({ row: 1, column: trim(h), value: JSON.stringify(h) })), fixable: true });
    }
    // header looks like data
    const headerNumeric = rawHeader.filter((c) => trim(c) !== '' && isNumericLike(c)).length;
    if (columns > 1 && headerNumeric >= Math.ceil(columns * 0.6)) {
      add({ severity: 'error', code: 'missing_header', title: 'The first row looks like data, not a heading', detail: 'Most of the first row is numbers. Upload forms use the first row as column names — add a heading row, or your first product becomes a column name.', count: 0, examples: [], fixable: false });
    }

    /* ---- row shape checks ---- */
    const ragged = [];
    const blankRows = [];
    const dupRowCounts = new Map();
    const cellWhitespace = [];
    let formulaCells = [];
    let leadingZeroCells = [];

    const normKey = (r) => r.map((c) => trim(c)).join('\u241f');

    const colCounts = new Array(columns).fill(0);
    const colNumericLike = new Array(columns).fill(0);
    const colCurrency = new Array(columns).fill(0);
    const colEuro = new Array(columns).fill(0);
    const colDate = new Array(columns).fill(0);
    const colDateKinds = new Array(columns).fill(null).map(() => new Set());
    const colEmailish = new Array(columns).fill(0);
    const colEmailBad = new Array(columns).fill(0);
    const colEmailBadEx = new Array(columns).fill(null).map(() => []);
    const colCurrencyEx = new Array(columns).fill(null).map(() => []);
    const colEuroEx = new Array(columns).fill(null).map(() => []);
    const colNonNumeric = new Array(columns).fill(null).map(() => []);

    const seenRows = new Set();
    let dupCount = 0;

    dataRows.forEach((r, idx) => {
      const fileRow = idx + 2;
      if (isBlankRow(r)) { blankRows.push(fileRow); return; }
      if (r.length !== columns) ragged.push({ row: fileRow, got: r.length, expected: columns });
      const key = normKey(r);
      if (seenRows.has(key)) dupCount++; else seenRows.add(key);

      for (let c = 0; c < columns; c++) {
        const raw = r[c] === undefined ? '' : r[c];
        const v = trim(raw);
        if (v === '') continue;
        colCounts[c]++;
        if (raw !== v) { if (cellWhitespace.length < 5000) cellWhitespace.push({ row: fileRow, column: rawHeader[c] || `col ${c + 1}`, value: JSON.stringify(raw).slice(0, 60) }); }
        if (isNumericLike(v)) colNumericLike[c]++;
        if (isCurrencyValue(v)) { colCurrency[c]++; if (colCurrencyEx[c].length < 3) colCurrencyEx[c].push({ row: fileRow, column: rawHeader[c] || `col ${c + 1}`, value: v.slice(0, 40) }); }
        if (isEuropeanNumber(v)) { colEuro[c]++; if (colEuroEx[c].length < 3) colEuroEx[c].push({ row: fileRow, column: rawHeader[c] || `col ${c + 1}`, value: v.slice(0, 40) }); }
        const dk = dateKind(v);
        if (dk) { colDate[c]++; colDateKinds[c].add(dk); }
        if (v.includes('@')) colEmailish[c]++;
        if (/^[=+@]/.test(v) || (/^-/.test(v) && !isPlainNumber(v))) formulaCells.push({ row: fileRow, column: rawHeader[c] || `col ${c + 1}`, value: v.slice(0, 40) });
        if (/^0\d+$/.test(v)) leadingZeroCells.push({ row: fileRow, column: rawHeader[c] || `col ${c + 1}`, value: v });
        if (!EMAIL_RE.test(v)) {
          colEmailBad[c]++;
          if (colEmailBadEx[c].length < 3) colEmailBadEx[c].push({ row: fileRow, column: rawHeader[c] || `col ${c + 1}`, value: v.slice(0, 60) });
        }
        if (colNumericLike[c] === undefined) { /* noop */ }
        if (!isNumericLike(v) && colNonNumeric[c].length < 5) colNonNumeric[c].push({ row: fileRow, column: rawHeader[c] || `col ${c + 1}`, value: v.slice(0, 60) });
      }
    });

    if (ragged.length) {
      add({ severity: 'error', code: 'ragged_rows', title: 'Rows with missing or extra values', detail: `${ragged.length} row(s) have a different number of values than there are columns (${columns}). Upload forms usually reject the file or quietly drop those rows.`, count: ragged.length, examples: ragged.slice(0, 3).map((x) => ({ row: x.row, column: '', value: `${x.got} fields (expected ${x.expected})` })), fixable: false });
    }
    if (blankRows.length) {
      add({ severity: 'warning', code: 'blank_rows', title: 'Empty rows in the middle', detail: `${blankRows.length} empty row(s) inside the data. Some upload forms stop reading at the first empty line.`, count: blankRows.length, examples: blankRows.slice(0, 3).map((r) => ({ row: r, column: '', value: '(empty row)' })), fixable: true });
    }
    if (dupCount) {
      add({ severity: 'warning', code: 'duplicate_rows', title: 'The same row appears twice', detail: `${dupCount} row(s) are exact copies of an earlier row (ignoring spaces). Importing them creates duplicate records.`, count: dupCount, examples: [], fixable: true });
    }
    if (cellWhitespace.length) {
      add({ severity: 'warning', code: 'cell_whitespace', title: 'Extra spaces around text', detail: `${cellWhitespace.length} cell(s) have a space at the start or end — a classic reason a value does not match after the import (" Widget" is not "Widget").`, count: cellWhitespace.length, examples: cellWhitespace.slice(0, 3), fixable: true });
    }
    if (delimiter !== ',') {
      add({ severity: 'warning', code: 'delimiter', title: `File uses ${stats.delimiterName === 'comma' ? 'commas' : stats.delimiterName + 's'} instead of commas`, detail: `The file separates values with "${diagChar(delimiter)}". Many upload forms expect a normal comma CSV. We can convert it for you.`, count: 0, examples: [], fixable: true });
    }

    /* ---- per-column checks ---- */
    for (let c = 0; c < columns; c++) {
      const name = rawHeader[c] || `col ${c + 1}`;
      const total = colCounts[c];
      if (total === 0) continue;
      const numericRatio = colNumericLike[c] / total;
      const headerWantsNumber = NUMERIC_HEADER.test(name);

      if (numericRatio >= 0.6) {
        if (colCurrency[c] > 0) {
          add({ severity: 'warning', code: 'currency_symbols', title: `Prices in "${name}" have a currency sign`, detail: `${colCurrency[c]} value(s) in the number column "${name}" contain $ € £ ¥. Most upload forms expect 25.00, not $25.00.`, count: colCurrency[c], examples: colCurrencyEx[c], fixable: true });
        }
        if (colEuro[c] > 0) {
          add({ severity: 'warning', code: 'european_numbers', title: `Decimal commas in "${name}" (12,50)`, detail: `${colEuro[c]} value(s) use a comma as decimal point ("12,50" or "1.234,56"). Many upload forms read "12,50" as 12 — the number would be wrong.`, count: colEuro[c], examples: colEuroEx[c], fixable: true });
        }
      } else if (headerWantsNumber && total >= 3) {
        add({ severity: 'warning', code: 'numeric_column_text', title: `Column "${name}" should be a number, but isn't`, detail: `${Math.round((1 - numericRatio) * 100)}% of its values are not numbers (for example text).`, count: total - colNumericLike[c], examples: colNonNumeric[c].slice(0, 3), fixable: false });
      }

      /* dates */
      if (colDate[c] / total >= 0.6) {
        const kinds = colDateKinds[c];
        const strong = (kinds.has('dmy_strong') ? 1 : 0) + (kinds.has('mdy_strong') ? 1 : 0);
        if (strong >= 2) {
          add({ severity: 'error', code: 'mixed_dates', title: `Two different date formats in "${name}"`, detail: 'The column mixes day-first and month-first dates (for example 13/01/2026 and 01/13/2026). An upload form can only read one of them — rows would land on the wrong date or be rejected.', count: 0, examples: [], fixable: false });
        } else if (strong === 1 || kinds.has('ambiguous')) {
          if (kinds.has('ambiguous') && strong === 0) {
            add({ severity: 'warning', code: 'ambiguous_dates', title: `Dates in "${name}" could be read the wrong way round`, detail: 'Dates like 01/02/2026 look the same day-first and month-first. The upload form may swap day and month. Writing dates as 2026-02-01 avoids it.', count: colDate[c], examples: [], fixable: false });
          }
        }
      }

      /* emails */
      if ((colEmailish[c] / total >= 0.5) || EMAIL_HEADER.test(name)) {
        if (colEmailBad[c]) {
          add({ severity: 'warning', code: 'invalid_emails', title: `Broken email addresses in "${name}"`, detail: `${colEmailBad[c]} value(s) are not valid email addresses and will be dropped.`, count: colEmailBad[c], examples: colEmailBadEx[c], fixable: false });
        }
      }
    }

    if (formulaCells.length) {
      add({ severity: 'warning', code: 'formula_injection', title: 'Cells starting with = + - @', detail: `${formulaCells.length} cell(s) start with characters spreadsheets treat as a formula. They can run as a formula when someone opens the file — check those cells before sharing it.`, count: formulaCells.length, examples: formulaCells.slice(0, 3), fixable: false });
    }

    if (leadingZeroCells.length) {
      add({ severity: 'info', code: 'leading_zeros', title: 'Numbers starting with 0 will lose their zeros in Excel', detail: `${leadingZeroCells.length} value(s) start with 0 (for example 00123). Opening the CSV in Excel turns them into numbers and "00123" becomes 123.`, count: leadingZeroCells.length, examples: leadingZeroCells.slice(0, 3), fixable: false });
    }

    if (!stats.encodingOk) { /* already flagged */ }

    return finalize(stats, issues);
  }

  function finalize(stats, issues) {
    let score = 100;
    for (const it of issues) {
      if (it.severity === 'error') score -= 15;
      else if (it.severity === 'warning') score -= 5;
    }
    score = Math.max(0, Math.min(100, score));
    const counts = {
      errors: issues.filter((i) => i.severity === 'error').length,
      warnings: issues.filter((i) => i.severity === 'warning').length,
      notices: issues.filter((i) => i.severity === 'info').length,
      fixable: issues.filter((i) => i.fixable).length,
    };
    return { stats, issues, score, counts, ok: counts.errors === 0 && counts.warnings === 0 };
  }

  /* ---------- auto-fix ---------- */

  function normalizeNumber(v) {
    let s = trim(v);
    if (!s) return v;
    let neg = false;
    if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1).trim(); }
    s = s.replace(/^[-+]?\s?[$€£¥]\s?/, (m) => (m.trim().startsWith('-') ? '-' : '')).replace(/\s?[$€£¥]$/, '');
    s = s.replace(/\s/g, '');
    if (/^\d{1,3}(\.\d{3})+,\d+$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
    else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');
    else s = s.replace(/,/g, '');
    if (neg && /^\d/.test(s)) s = '-' + s;
    return /^[-+]?\d+(\.\d+)?$/.test(s) ? s : v;
  }

  function quoteField(v, delimiter) {
    if (v === '') return '';
    const needs = v.includes(delimiter) || v.includes('"') || v.includes('\n') || v.includes('\r') || /^\s|\s$/.test(v);
    if (!needs) return v;
    return '"' + v.replace(/"/g, '""') + '"';
  }

  function serialize(rows, delimiter) {
    return rows.map((r) => r.map((c) => quoteField(c, delimiter)).join(delimiter)).join('\n') + '\n';
  }

  /**
   * Returns { text, changes: [{code, count}] } where changes describe what was done.
   */
  function autoFix(rawText) {
    const text = stripBOM(rawText);
    const delimiter = sniffDelimiter(text);
    const parsed = parseCSV(text, delimiter);
    let rows = parsed.rows;
    while (rows.length && isBlankRow(rows[rows.length - 1])) rows.pop();
    if (rows.length === 0) return { text: rawText, changes: [] };

    const changes = [];
    let header = rows[0].map((h) => trim(h));
    let data = rows.slice(1);

    const trimmedCells = data.reduce((n, r) => n + r.filter((c) => trim(c) !== c).length, 0);
    if (trimmedCells) changes.push({ code: 'cell_whitespace', count: trimmedCells });
    data = data.map((r) => r.map((c) => trim(c)));

    const beforeLen = data.length;
    data = data.filter((r) => !isBlankRow(r));
    const blankRemoved = beforeLen - data.length;
    if (blankRemoved) changes.push({ code: 'blank_rows', count: blankRemoved });

    const seen = new Set();
    const deduped = [];
    for (const r of data) {
      const k = r.join('\u241f');
      if (seen.has(k)) continue;
      seen.add(k);
      deduped.push(r);
    }
    const dupRemoved = data.length - deduped.length;
    if (dupRemoved) changes.push({ code: 'duplicate_rows', count: dupRemoved });
    data = deduped;

    // numeric column repair (only rows still matching header width)
    const cols = header.length;
    const counts = new Array(cols).fill(0);
    const numeric = new Array(cols).fill(0);
    const samples = new Array(cols).fill(null).map(() => []);
    for (const r of data) {
      if (r.length !== cols) continue;
      for (let c = 0; c < cols; c++) {
        if (r[c] === '') continue;
        counts[c]++;
        if (isNumericLike(r[c])) numeric[c]++;
        else if (samples[c].length < 2) samples[c].push(r[c]);
      }
    }
    let normalized = 0;
    data = data.map((r) => {
      if (r.length !== cols) return r;
      return r.map((cell, c) => {
        if (counts[c] === 0 || numeric[c] / counts[c] < 0.6) return cell;
        const nv = normalizeNumber(cell);
        if (nv !== cell) { normalized++; return nv; }
        return cell;
      });
    });
    if (normalized) changes.push({ code: 'numbers', count: normalized });
    if (delimiter !== ',') changes.push({ code: 'delimiter', count: 0 });

    const out = serialize([header].concat(data), ',');
    return { text: out, changes };
  }

  /* ---------- public API ---------- */

  const api = {
    parseCSV,
    sniffDelimiter,
    analyze,
    autoFix,
    serialize,
    normalizeNumber,
    dateKind,
    isNumericLike,
    isCurrencyValue,
    DELIMITER_NAMES,
  };

  root.CSVPreflight = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
