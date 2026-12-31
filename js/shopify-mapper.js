/* CSV to Shopify Import — pure logic (no DOM, no chrome.*). Node-testable. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ShopifyMapper = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Shopify product CSV columns we can fill. `header` is the exact string Shopify expects.
  const SHOPIFY_COLUMNS = [
    { key: 'handle', header: 'Handle', label: 'Shopify page name (from the product name)' },
    { key: 'title', header: 'Title', label: 'Product name' },
    { key: 'body', header: 'Body (HTML)', label: 'Product description' },
    { key: 'vendor', header: 'Vendor', label: 'Brand / maker' },
    { key: 'type', header: 'Type', label: 'Product type' },
    { key: 'tags', header: 'Tags', label: 'Tags' },
    { key: 'published', header: 'Published', label: 'Published (yes/no)' },
    { key: 'option1_name', header: 'Option1 Name', label: 'Option 1 name (e.g. Size)' },
    { key: 'option1_value', header: 'Option1 Value', label: 'Option 1 value (e.g. M)' },
    { key: 'option2_name', header: 'Option2 Name', label: 'Option 2 name (e.g. Colour)' },
    { key: 'option2_value', header: 'Option2 Value', label: 'Option 2 value' },
    { key: 'option3_name', header: 'Option3 Name', label: 'Option 3 name' },
    { key: 'option3_value', header: 'Option3 Value', label: 'Option 3 value' },
    { key: 'sku', header: 'Variant SKU', label: 'Item code (SKU)' },
    { key: 'grams', header: 'Variant Grams', label: 'Weight in grams' },
    { key: 'qty', header: 'Variant Inventory Qty', label: 'Stock quantity' },
    { key: 'price', header: 'Variant Price', label: 'Price' },
    { key: 'compare_at', header: 'Variant Compare At Price', label: 'Was-price (crossed out)' },
    { key: 'barcode', header: 'Variant Barcode', label: 'Barcode (EAN/UPC)' },
    { key: 'cost', header: 'Cost per item', label: 'Your cost per item' },
    { key: 'image', header: 'Image Src', label: 'Image link' },
    { key: 'image_alt', header: 'Image Alt Text', label: 'Image description' },
    { key: 'seo_title', header: 'SEO Title', label: 'Search title' },
    { key: 'seo_desc', header: 'SEO Description', label: 'Search description' }
  ];

  // Defaults Shopify needs on every row when the supplier file has nothing for it.
  const DEFAULTS = {
    published: 'TRUE',
    tracker: 'shopify',
    policy: 'deny',
    fulfillment: 'manual',
    requires_shipping: 'TRUE',
    taxable: 'TRUE',
    gift_card: 'FALSE',
    weight_unit: 'g',
    status: 'active'
  };

  // Header synonyms → Shopify key. Order matters (first match wins).
  const SYNONYMS = [
    ['handle', ['handle', 'url handle', 'slug', 'seo url', 'permalink', 'url slug', 'product url']],
    ['title', ['title', 'titel', 'product name', 'product title', 'name', 'item name', 'product', 'item', 'artikelname', 'artikel', 'bezeichnung', 'produktname', 'produkt']],
    ['sku', ['sku', 'variant sku', 'article number', 'article no', 'article', 'art no', 'art-nr', 'art.nr', 'art.-nr', 'art.-nr', 'artnr', 'art nr', 'artikelnummer', 'artikel-nr', 'item number', 'item code', 'itemno', 'item no', 'product code', 'code', 'mpn', 'part number', 'part no', 'model', 'model number', 'ref', 'reference', 'supplier sku', 'supplier code', 'id']],
    ['price', ['price', 'variant price', 'unit price', 'retail price', 'sale price', 'sell price', 'selling price', 'vk', 'vk preis', 'vk-preis', 'price eur', 'price (eur)', 'price euro', 'preis', 'preis eur', 'preis (eur)', 'einzelpreis', 'endpreis', 'uvp preis']],
    ['compare_at', ['compare at price', 'compare_at_price', 'compare at', 'msrp', 'rrp', 'uvp', 'list price', 'was price', 'old price', 'original price', 'originalpreis', 'streichpreis']],
    ['vendor', ['vendor', 'brand', 'manufacturer', 'maker', 'supplier', 'hersteller', 'marke', 'lieferant']],
    ['type', ['type', 'product type', 'category', 'product category', 'kategorie', 'kategorie ', 'warengruppe', 'product group']],
    ['tags', ['tags', 'tag', 'keywords', 'keyword', 'schlagworte', 'schlagwörter', 'suchbegriffe']],
    ['body', ['body', 'body (html)', 'description', 'product description', 'long description', 'details', 'detail', 'description html', 'beschreibung', 'produktbeschreibung', 'product details']],
    ['qty', ['qty', 'quantity', 'stock', 'stock quantity', 'inventory', 'inventory qty', 'inventory quantity', 'available', 'available quantity', 'on hand', 'onhand', 'vorrat', 'bestand', 'lagerbestand', 'menge', 'lager']],
    ['barcode', ['barcode', 'ean', 'ean13', 'ean-13', 'upc', 'gtin', 'gtin13', 'isbn', 'eancode', 'ean code']],
    ['image', ['image', 'image src', 'image url', 'image link', 'image 1', 'image1', 'photo', 'photo url', 'picture', 'picture url', 'img', 'img url', 'bild', 'bild url', 'bildlink', 'abbildung', 'thumbnail']],
    ['image_alt', ['image alt', 'image alt text', 'alt', 'alt text', 'image description', 'bildbeschreibung', 'alt tag']],
    ['grams', ['weight', 'weight grams', 'weight (g)', 'weight (kg)', 'weight kg', 'gewicht', 'gewicht (g)', 'gewicht (kg)', 'gewicht in g', 'gewicht in kg', 'shipping weight', 'versandgewicht']],
    ['cost', ['cost', 'cost per item', 'unit cost', 'purchase price', 'wholesale price', 'buy price', 'ek', 'ek preis', 'ek-preis', 'einkaufspreis', 'einkauf', 'cost price']],
    ['option1_name', ['option1 name', 'option 1 name', 'option name', 'option 1', 'options', 'variants name', 'variant name']],
    ['option1_value', ['option1 value', 'option 1 value', 'option value', 'option 1', 'option', 'size', 'größe', 'groesse', 'variant', 'variant title', 'variante', 'colour', 'color', 'farbe']],
    ['option2_name', ['option2 name', 'option 2 name']],
    ['option2_value', ['option2 value', 'option 2 value', 'option 2', 'second option']],
    ['option3_name', ['option3 name', 'option 3 name']],
    ['option3_value', ['option3 value', 'option 3 value', 'option 3']],
    ['seo_title', ['seo title', 'meta title', 'page title']],
    ['seo_desc', ['seo description', 'meta description', 'seo description']],
    ['published', ['published', 'publish', 'live', 'visible']]
  ];

  const KNOWN_IGNORE = ['published', 'status', 'inventory tracker', 'inventory policy', 'fulfillment service', 'requires shipping', 'taxable', 'gift card', 'variant id', 'variant inventory policy', 'variant fulfillment service', 'variant requires shipping', 'variant taxable', 'variant inventory tracker', 'variant weight unit', 'image position', 'google shopping'];

  const norm = (s) => String(s == null ? '' : s)
    .replace(/^\ufeff/, '')
    .toLowerCase()
    .replace(/[\s_]+/g, ' ')
    .replace(/[^\p{L}\p{N} .()/+-]/gu, '')
    .replace(/[.\s]+$/g, '')
    .trim();

  const cleanValue = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();

  // Split one line honouring quotes (used only to detect the separator).
  function detectDelimiter(text) {
    const sample = text.slice(0, 4000);
    const lines = sample.split(/\r?\n/).filter((l) => l.trim()).slice(0, 5);
    let best = ',';
    let bestScore = -1;
    for (const d of [',', ';', '\t', '|']) {
      // count occurrences outside quotes on the first line
      let count = 0; let inQ = false;
      const line = lines[0] || '';
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') inQ = !inQ;
        else if (ch === d && !inQ) count++;
      }
      if (count > bestScore) { bestScore = count; best = d; }
    }
    return best;
  }

  // RFC-4180-ish parser. Returns { rows: string[][], warnings: string[] }.
  function parseCsv(text) {
    let src = String(text == null ? '' : text);
    if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
    const delim = detectDelimiter(src);
    const rows = [];
    let row = [];
    let cell = '';
    let inQuotes = false;
    const warnings = [];
    let unclosed = false;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') { cell += '"'; i++; }
          else inQuotes = false;
        } else cell += ch;
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === delim) {
        row.push(cell); cell = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && src[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        rows.push(row); row = [];
      } else cell += ch;
    }
    if (inQuotes) unclosed = true;
    if (cell.length || row.length) { row.push(cell); rows.push(row); }
    if (unclosed) warnings.push('A quotation mark was never closed. Some rows may be joined together — please check the file in Excel.');

    const cleaned = rows.filter((r) => r.some((c) => String(c).trim() !== ''));
    if (!cleaned.length) return { headers: [], rows: [], delimiter: delim, warnings };
    const headers = cleaned[0].map((h, i) => cleanValue(h) || ('Column ' + (i + 1)));
    const body = cleaned.slice(1);
    let ragged = 0;
    for (const r of body) {
      if (r.length !== headers.length) ragged++;
      while (r.length < headers.length) r.push('');
      if (r.length > headers.length) r.length = headers.length;
    }
    if (ragged) warnings.push(ragged === 1 ? '1 row had a different number of columns than the first row. I filled the gaps and cut the extras.' : ragged + ' rows had a different number of columns than the first row. I filled the gaps and cut the extras.');
    return { headers, rows: body, delimiter: delim, warnings };
  }

  function guessKey(header) {
    const n = norm(header);
    if (!n) return null;
    if (KNOWN_IGNORE.includes(n)) return null;
    for (const [key, list] of SYNONYMS) {
      if (list.includes(n)) return key;
    }
    // contains-match as a second pass (longer synonyms first so "compare at price" beats "price")
    const all = [];
    SYNONYMS.forEach(([key, list], ki) => list.forEach((s) => all.push([s, key, ki])));
    all.sort((a, b) => b[0].length - a[0].length);
    for (const [syn, key] of all) {
      if (syn.length >= 3 && n.includes(syn)) return key;
    }
    return null;
  }

  // Returns array (same length as headers) of shopify keys or null.
  function autoMap(headers) {
    const used = new Set();
    return headers.map((h) => {
      const k = guessKey(h);
      if (!k || used.has(k)) return null;
      used.add(k);
      return k;
    });
  }

  function parsePrice(raw) {
    if (raw == null) return null;
    let s = String(raw).trim();
    if (!s) return null;
    const neg = /^-/.test(s) || /^\(.*\)$/.test(s);
    s = s.replace(/€|\$|£|EUR|USD|GBP|\u00a0/gi, '').replace(/\s/g, '').replace(/[()]/g, '').replace(/^-/, '');
    if (!/\d/.test(s) || /[^\d.,]/.test(s)) return null;
    const hasComma = s.includes(','); const hasDot = s.includes('.');
    if (hasComma && hasDot) {
      if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(/,/g, '.');
      else s = s.replace(/,/g, '');
    } else if (hasComma) {
      const parts = s.split(',');
      const last = parts[parts.length - 1];
      if (last.length === 3 && parts.length === 2) s = parts.join(''); else s = parts.join('.');
    } else if (hasDot) {
      const parts = s.split('.');
      if (parts.length === 2 && parts[1].length === 3 && parts[0].length <= 3) s = parts.join('');
      else if (parts.length > 2) s = parts.join('');
    }
    const n = Number(s);
    if (!isFinite(n)) return null;
    return neg ? -n : n;
  }

  const money = (n) => (Math.round(n * 100) / 100).toFixed(2);

  function parseGrams(raw, header) {
    if (raw == null) return null;
    let s = String(raw).trim();
    if (!s) return null;
    const h = norm(header || '');
    const unitKgValue = /\bkg\b|kilogramm|kilograms?/i.test(s);
    const unitGValue = /\bg\b|gramm?\b|grams?\b/i.test(s) && !unitKgValue;
    const num = parsePrice(s.replace(/\b(kg|g|gramm?|grams?|kilogramm?|kilograms?|lbs?|oz)\b/gi, ''));
    if (num == null) return null;
    let kg = false;
    if (unitKgValue) kg = true;
    else if (unitGValue) kg = false;
    else if (/\(kg\)|\bkg\b/.test(h)) kg = true;
    else if (/\(g\)|\bgrams?\b|\bgramm\b|\bg\b/.test(h)) kg = false;
    else kg = true; // plain "Weight" column is almost always kg in supplier sheets
    return Math.round(kg ? num * 1000 : num);
  }

  function slugify(s) {
    return String(s || '')
      .replace(/ß/g, 'ss').replace(/ẞ/g, 'SS')
      .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
      .replace(/&/g, ' and ')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80);
  }

  function truthy(raw) {
    const s = cleanValue(raw).toLowerCase();
    if (['yes', 'y', 'true', '1', 'ja', 'published', 'active', 'live', 'online'].includes(s)) return 'TRUE';
    if (['no', 'n', 'false', '0', 'nein', 'draft', 'hidden'].includes(s)) return 'FALSE';
    return null;
  }

  function csvEscape(v) {
    const s = String(v == null ? '' : v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function toCsv(headerList, rows) {
    const lines = [headerList.map(csvEscape).join(',')];
    for (const r of rows) lines.push(headerList.map((h) => csvEscape(r[h])).join(','));
    return lines.join('\r\n') + '\r\n';
  }

  /**
   * mapping: array (per source column) of shopify key or null.
   * Returns { csv, headers, rows, issues, stats }
   */
  function build(parsed, mapping) {
    const { headers, rows } = parsed;
    const idx = {}; // key → source column index
    mapping.forEach((k, i) => { if (k && idx[k] === undefined) idx[k] = i; });
    const has = (k) => idx[k] !== undefined;
    const val = (r, k) => (has(k) ? cleanValue(r[idx[k]]) : '');

    const issues = [];
    const stats = {
      rowsIn: rows.length,
      rowsOut: 0,
      mappedColumns: mapping.filter(Boolean).length,
      renamedColumns: mapping.filter(Boolean).length,
      pricesCleaned: 0,
      handlesBuilt: 0,
      skippedRows: 0,
      usedColumns: []
    };

    // Which Shopify columns we will write: mapped ones + the required defaults.
    const columns = [];
    for (const c of SHOPIFY_COLUMNS) {
      if (has(c.key)) columns.push(c.header);
    }
    const always = ['Handle', 'Title', 'Published', 'Variant Inventory Tracker', 'Variant Inventory Policy',
      'Variant Fulfillment Service', 'Variant Requires Shipping', 'Variant Taxable', 'Gift Card', 'Variant Weight Unit', 'Status'];
    for (const h of always) if (!columns.includes(h)) columns.push(h);
    // keep Shopify's canonical order
    const order = ['Handle', 'Title', 'Body (HTML)', 'Vendor', 'Type', 'Tags', 'Published', 'Option1 Name', 'Option1 Value',
      'Option2 Name', 'Option2 Value', 'Option3 Name', 'Option3 Value', 'Variant SKU', 'Variant Grams',
      'Variant Inventory Tracker', 'Variant Inventory Qty', 'Variant Inventory Policy', 'Variant Fulfillment Service',
      'Variant Price', 'Variant Compare At Price', 'Variant Requires Shipping', 'Variant Taxable', 'Variant Barcode',
      'Image Src', 'Image Position', 'Image Alt Text', 'Gift Card', 'Variant Weight Unit', 'Cost per item', 'Status',
      'SEO Title', 'SEO Description'];
    const ordered = order.filter((h) => columns.includes(h)).concat(columns.filter((h) => !order.includes(h)));
    stats.usedColumns = ordered;

    // Which Shopfy names the supplier columns became (for the "what I renamed" list)
    stats.renames = [];
    mapping.forEach((k, i) => {
      if (!k) return;
      const c = SHOPIFY_COLUMNS.find((x) => x.key === k);
      if (c) stats.renames.push({ from: headers[i], to: c.header });
    });

    const out = [];
    const seenHandles = new Map();
    const seenSkus = new Map();
    const noTitle = [];

    rows.forEach((r, ri) => {
      const rowNo = ri + 2; // 1 = the names row
      let title = val(r, 'title');
      if (!title) { noTitle.push(rowNo); stats.skippedRows++; return; }

      let handle = has('handle') ? slugify(val(r, 'handle')) : '';
      if (!handle) { handle = slugify(title); if (handle) stats.handlesBuilt++; }
      if (!handle) handle = 'product-' + (ri + 1);

      const rec = {};
      rec['Handle'] = handle;
      rec['Title'] = title;
      if (has('body')) rec['Body (HTML)'] = (r[idx.body] || '').trim();
      if (has('vendor')) rec['Vendor'] = val(r, 'vendor');
      if (has('type')) rec['Type'] = val(r, 'type');
      if (has('tags')) rec['Tags'] = val(r, 'tags').split(/[;,]/).map((t) => t.trim()).filter(Boolean).join(', ');
      rec['Published'] = has('published') ? (truthy(val(r, 'published')) || DEFAULTS.published) : DEFAULTS.published;

      if (has('option1_name')) rec['Option1 Name'] = val(r, 'option1_name');
      if (has('option1_value')) rec['Option1 Value'] = val(r, 'option1_value');
      if (has('option2_name')) rec['Option2 Name'] = val(r, 'option2_name');
      if (has('option2_value')) rec['Option2 Value'] = val(r, 'option2_value');
      if (has('option3_name')) rec['Option3 Name'] = val(r, 'option3_name');
      if (has('option3_value')) rec['Option3 Value'] = val(r, 'option3_value');

      if (has('sku')) {
        const sku = val(r, 'sku');
        rec['Variant SKU'] = sku;
        if (sku) {
          const prev = seenSkus.get(sku);
          if (prev && prev !== handle) issues.push({ row: rowNo, level: 'check', text: 'Item code ' + sku + ' appears on more than one product (rows ' + prev + ' and ' + rowNo + '). Shopify allows it, but stock will be split.' });
          else seenSkus.set(sku, rowNo);
        }
      }
      if (has('grams')) {
        const g = parseGrams(r[idx.grams], headers[idx.grams]);
        if (g != null) rec['Variant Grams'] = String(g);
        else if (val(r, 'grams')) issues.push({ row: rowNo, level: 'check', text: 'The weight "' + val(r, 'grams') + '" could not be read as a number — left empty.' });
      }
      rec['Variant Inventory Tracker'] = DEFAULTS.tracker;
      if (has('qty')) {
        const q = val(r, 'qty');
        const n = parsePrice(q);
        if (n != null) rec['Variant Inventory Qty'] = String(Math.round(n));
        else if (q) issues.push({ row: rowNo, level: 'check', text: 'Stock "' + q + '" on row ' + rowNo + ' is not a number — left empty.' });
      }
      rec['Variant Inventory Policy'] = DEFAULTS.policy;
      rec['Variant Fulfillment Service'] = DEFAULTS.fulfillment;

      if (has('price')) {
        const raw = val(r, 'price');
        const n = parsePrice(raw);
        if (n != null) {
          rec['Variant Price'] = money(n);
          if (!/^\d+(\.\d{1,2})?$/.test(raw)) stats.pricesCleaned++;
        } else if (raw) {
          issues.push({ row: rowNo, level: 'check', text: 'The price "' + raw + '" on row ' + rowNo + ' is not a number — this product would come in without a price. Fix it in the file or set the price in Shopify.' });
        }
      }
      if (has('compare_at')) {
        const n = parsePrice(val(r, 'compare_at'));
        if (n != null) rec['Variant Compare At Price'] = money(n);
      }
      rec['Variant Requires Shipping'] = DEFAULTS.requires_shipping;
      rec['Variant Taxable'] = DEFAULTS.taxable;
      if (has('barcode')) {
        const b = val(r, 'barcode').replace(/\s+/g, '');
        if (b) rec['Variant Barcode'] = b;
      }
      if (has('image')) {
        const img = val(r, 'image');
        if (img) rec['Image Src'] = img;
      }
      if (has('image_alt')) rec['Image Alt Text'] = val(r, 'image_alt');
      rec['Gift Card'] = DEFAULTS.gift_card;
      rec['Variant Weight Unit'] = DEFAULTS.weight_unit;
      if (has('cost')) {
        const n = parsePrice(val(r, 'cost'));
        if (n != null) rec['Cost per item'] = money(n);
      }
      rec['Status'] = DEFAULTS.status;
      if (has('seo_title')) rec['SEO Title'] = val(r, 'seo_title');
      if (has('seo_desc')) rec['SEO Description'] = val(r, 'seo_desc');

      const prevRow = seenHandles.get(handle);
      if (prevRow) {
        // same product, second row: keep the handle, drop the title (Shopify wants the title once)
        rec['Title'] = '';
        if (!has('option1_value')) {
          issues.push({ row: rowNo, level: 'check', text: 'Row ' + rowNo + ' has the same product name as row ' + prevRow + '. If these are sizes or colours, add an "Option1 Value" column so Shopify knows they are variants.' });
        }
      } else seenHandles.set(handle, rowNo);

      out.push(rec);
    });

    if (noTitle.length === 1) {
      issues.unshift({ row: noTitle[0], level: 'check', text: 'Row ' + noTitle[0] + ' has no product name — Shopify cannot create a product without one, so I left that row out.' });
    } else if (noTitle.length > 1) {
      const list = noTitle.slice(0, 6).join(', ') + (noTitle.length > 6 ? '…' : '');
      issues.unshift({ row: noTitle[0], level: 'check', text: noTitle.length + ' rows have no product name (rows ' + list + ') — Shopify cannot create a product without one, so I left them out.' });
    }
    if (!has('title')) {
      issues.unshift({ row: 1, level: 'check', text: 'No column is set as the product name. Shopify needs a Title on every product — pick the column that holds the product name.' });
    }
    if (!has('price')) {
      issues.unshift({ row: 1, level: 'check', text: 'No column is set as the price. The file will import, but every product will have no price until you set it.' });
    }
    stats.rowsOut = out.length;
    const csv = toCsv(ordered, out);
    return { csv, headers: ordered, rows: out, issues, stats };
  }

  function signature(headers) {
    return headers.map((h) => norm(h)).filter(Boolean).sort().join('|').slice(0, 400);
  }

  return { SHOPIFY_COLUMNS, DEFAULTS, parseCsv, detectDelimiter, autoMap, guessKey, parsePrice, parseGrams, slugify, toCsv, build, signature, norm };
});
