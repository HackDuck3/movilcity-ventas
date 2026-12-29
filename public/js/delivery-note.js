// Turns the text of a supplier's delivery note into phones for the stock.
// The text can be typed, pasted from a PDF or copied from a photo (phones can copy text out of pictures).

const IMEI_RUN = /(?:\b\d{15}\b[\s,.;=]*)+/g;
// After the IMEIs: amounts (with or without €) and words saying which is which.
const AMOUNT_TOKENS = /(\d{1,5}(?:[.,]\d{1,2})?)\s*(€|eur(?:os?)?\b)?|([a-záéíóúñ]+)/gi;
const COST_WORDS = new Set(['compra', 'compro', 'coste', 'costo', 'cuesta']);
const SALE_WORDS = new Set(['pvp', 'venta', 'vendo', 'vender']);
const FILLER_WORDS = new Set(['precio', 'de', 'a', 'por', 'el', 'unidad', 'ud', 'uds', 'total']);
const KNOWN_BRANDS = ['Samsung', 'Apple', 'iPhone', 'Xiaomi', 'Redmi', 'Poco', 'Realme', 'Oppo', 'Motorola', 'Huawei', 'Honor',
  'Nokia', 'TCL', 'ZTE', 'Vivo', 'OnePlus', 'Google', 'Alcatel', 'Blackview', 'Ulefone', 'Doogee', 'Infinix', 'Tecno'];

const toNumber = (text) => Number(text.replace(',', '.'));
const titleCase = (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();

// RAM and storage as suppliers write them: "4GB 128GB", "4/128", "8GB+256GB", "4GB RAM 128GB" or only "128GB".
const RAM_AND_STORAGE = /\b(\d{1,2})\s*(?:GB\s*(?:RAM\s*)?[+/]?|[+/])\s*(\d{2,4}|1|2)\s*(GB|TB)?\b/i;
const STORAGE_ONLY = /\b(\d{2,4}|1|2)\s*(GB|TB)\b/i;

// "GALAXY A07 4GB 128GB LIGHT VIOLET" → { model: 'GALAXY A07 LIGHT VIOLET', ram: '4 GB', storage: '128 GB' }
export function splitMemory(model) {
  const tidy = (text) => text.replace(/\s{2,}/g, ' ').trim();
  const both = model.match(RAM_AND_STORAGE);
  if (both) return { model: tidy(model.replace(both[0], ' ')), ram: `${both[1]} GB`, storage: `${both[2]} ${(both[3] || 'GB').toUpperCase()}` };
  const storage = model.match(STORAGE_ONLY);
  if (storage) return { model: tidy(model.replace(storage[0], ' ')), ram: '', storage: `${storage[1]} ${storage[2].toUpperCase()}` };
  return { model: tidy(model), ram: '', storage: '' };
}

// "2 SAMSUNG GALAXY A17 5G BLACK=" → { brand: 'Samsung', model: 'GALAXY A17 5G BLACK', ram: '', storage: '' }
function splitBrandAndModel(description) {
  const words = description.split(/\s+/).filter(Boolean);
  const brand = KNOWN_BRANDS.find(known => known.toLowerCase() === (words[0] || '').toLowerCase());
  return { brand: brand || titleCase(words[0] || ''), ...splitMemory(words.slice(1).join(' ')) };
}

// The amounts written after a line's IMEIs, each with the role a word before it gives ('cost' or 'sale').
// A bare number only counts when no word follows it, so "2 SAMSUNG…" starting the next line is a quantity.
function amountsAfter(text) {
  const amounts = [];
  let role = null;
  let pastOtherWords = false; // after a word such as a colour, only amounts with € are taken
  const tokens = [...text.matchAll(AMOUNT_TOKENS)];
  const isRoleWord = (token) => token?.[3] && (COST_WORDS.has(token[3].toLowerCase()) || SALE_WORDS.has(token[3].toLowerCase()));
  for (const [index, token] of tokens.entries()) {
    if (token[3]) {
      const word = token[3].toLowerCase();
      if (COST_WORDS.has(word)) role = 'cost';
      else if (SALE_WORDS.has(word)) role = 'sale';
      else if (!FILLER_WORDS.has(word)) pastOtherWords = true;
      continue;
    }
    const hasEuro = !!token[2];
    const next = tokens[index + 1];
    const startsNextLine = !hasEuro && !role && next?.[3] && !isRoleWord(next);
    if (!hasEuro && (pastOtherWords || startsNextLine)) continue;
    amounts.push({ value: toNumber(token[1]), role });
    role = null;
  }
  return amounts;
}

// The description of a line is the text before its IMEIs, without the prices of the previous line or a leading quantity.
function cleanDescription(text) {
  const lastLine = text.split('\n').map(line => line.trim()).filter(Boolean).pop() || '';
  return lastLine
    .replace(/^(?:(?:\d{1,5}(?:[.,]\d{1,2})?\s*€?|pvp|venta|compra|coste|costo|precio|de)\s+)+(?=\D)/i, '')
    .replace(/[=:.\-\s]+$/, '').trim();
}

// Cost and sale price of a line. Without words, the first amount is the cost and a second one is the sale
// price, unless it is the line total (cost × units) that suppliers print.
function costAndPrice(amounts, units) {
  const plain = amounts.filter(amount => !amount.role).map(amount => amount.value);
  const cost = amounts.find(amount => amount.role === 'cost')?.value ?? plain.shift() ?? null;
  const written = amounts.find(amount => amount.role === 'sale')?.value;
  const second = plain[0];
  const isTotal = second != null && cost != null && Math.abs(second - cost * units) < 0.01;
  return { cost, price: written ?? (second != null && !isTotal ? second : null) };
}

// When text is copied from a photo the table often comes column by column: all descriptions and IMEIs first,
// then all the prices. Those prices are matched to the lines by position.
function pricesByPosition(prices, imeiCounts) {
  const comeInUnitTotalPairs = prices.length >= imeiCounts.length * 2
    && imeiCounts.every((count, index) => Math.abs(prices[index * 2] * count - prices[index * 2 + 1]) < 0.01);
  return imeiCounts.map((_, index) => (comeInUnitTotalPairs ? prices[index * 2] : prices[index]) ?? null);
}

/**
 * Returns one entry per IMEI found: [{ brand, model, ram, storage, imei, cost, price }].
 * A line is: description, then its IMEIs, then the unit cost and, optionally, the sale price
 * ("165€ 295€", "165 295", "compra 165 venta 295", "coste 165 pvp 295"). price is null when not written.
 */
export function parseDeliveryNote(text) {
  const runs = [...text.matchAll(IMEI_RUN)];
  const lines = runs.map((run, index) => {
    const previousEnd = index === 0 ? 0 : runs[index - 1].index + runs[index - 1][0].length;
    const nextStart = index + 1 < runs.length ? runs[index + 1].index : text.length;
    const imeis = run[0].match(/\d{15}/g);
    const amounts = amountsAfter(text.slice(run.index + run[0].length, nextStart));
    return {
      ...splitBrandAndModel(cleanDescription(text.slice(previousEnd, run.index))),
      imeis,
      amounts,
      ...costAndPrice(amounts, imeis.length),
    };
  });

  // Prices copied column by column from a photo all come after the last line.
  if (!lines.every(line => line.amounts.length)) {
    const trailing = lines.length ? lines[lines.length - 1].amounts.map(amount => amount.value) : [];
    pricesByPosition(trailing, lines.map(line => line.imeis.length)).forEach((cost, index) => {
      Object.assign(lines[index], { cost, price: null });
    });
  }

  return lines.flatMap(line => line.imeis.map(imei => ({
    brand: line.brand, model: line.model, ram: line.ram, storage: line.storage, imei, cost: line.cost, price: line.price,
  })));
}
