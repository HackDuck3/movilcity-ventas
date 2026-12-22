// Price labels for the shop window. Every label is drawn in millimetres, so the screen preview and the
// printed A4 sheet match. Joined labels touch each other and are cut with straight lines.
import { esc } from './core.js';
import { printDocument } from './invoice.js';

export const LABEL_TEMPLATES = { band: 'Banda', stamp: 'Sello', pill: 'Píldora' };

// System fonts only: the shop computer prints without downloading anything.
export const LABEL_FONTS = {
  round: ['Redonda', '"Avenir Next", "Segoe UI", "Nunito", Roboto, Arial, sans-serif'],
  modern: ['Moderna', 'Inter, "Helvetica Neue", "Segoe UI", Roboto, Arial, sans-serif'],
  narrow: ['Estrecha', '"Arial Narrow", "Roboto Condensed", "Avenir Next Condensed", "Helvetica Neue", sans-serif'],
  elegant: ['Elegante', 'Georgia, "Times New Roman", serif'],
};

// The margin keeps labels away from the edge most printers cannot reach.
const PAGE = { width: 210, height: 297, margin: 5 };
const SEPARATE_GAP = 3;
const clamp = (value, min, max, fallback) => (Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Number(value))) : fallback);

// Black or white, whichever reads better on the given colour.
function inkOn(hex) {
  const n = parseInt(String(hex).slice(1), 16);
  if (!Number.isFinite(n)) return '#ffffff';
  return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 150 ? '#111111' : '#ffffff';
}

export function labelStyle(settings) {
  return {
    template: LABEL_TEMPLATES[settings.template] ? settings.template : 'band',
    font: (LABEL_FONTS[settings.font] || LABEL_FONTS.round)[1],
    accent: settings.color_accent,
    ink: inkOn(settings.color_accent),
    background: settings.color_background,
    text: settings.color_text,
    model: clamp(settings.model_mm, 2.5, 12, 5.5),
    specs: clamp(settings.specs_mm, 2, 8, 3.4),
    price: clamp(settings.price_mm, 4, 20, 9),
    width: clamp(settings.width_mm, 35, 100, 58),
    height: clamp(settings.height_mm, 20, 90, 40),
    radius: clamp(settings.radius_mm, 0, 10, 3),
    joined: !!settings.joined,
  };
}

export function priceText(price) {
  const amount = Number(price);
  return Number.isInteger(amount) ? `${amount} €` : `${amount.toFixed(2).replace('.', ',')} €`;
}

const TEMPLATES = {
  band: (item, s) => `
    <div class="lb-body lb-center">
      <div class="lb-name" style="font-weight:600">${item.name}</div>
      ${item.details.length ? `<div style="margin-top:1.4mm">${item.details.map(detail => `
        <span class="lb-chip" style="border:.35mm solid ${s.accent}">${detail}</span>`).join('')}</div>` : ''}
    </div>
    <div class="lb-price" style="background:${s.accent};color:${s.ink};padding:1.3mm 0">${item.price}</div>`,

  stamp: (item, s) => {
    const size = Math.min(s.price * 2.5, s.height - 5);
    return `
      <div class="lb-body" style="flex-direction:row;align-items:center;gap:2mm;padding:0 2.4mm 0 3mm">
        <div style="flex:1;min-width:0">
          <div class="lb-name" style="font-weight:600">${item.name}</div>
          ${item.details.map((detail, index) => `<div class="lb-detail" style="${index ? '' : 'margin-top:1.2mm'}">${detail}</div>`).join('')}
        </div>
        <div class="lb-stamp" style="width:${size}mm;height:${size}mm;background:${s.accent};color:${s.ink};outline:.5mm dashed ${s.accent}">
          <span style="font-size:${s.price * 0.3}mm">solo</span>
          <b style="font-size:${s.price * 0.75}mm">${item.price.replace(' ', '')}</b>
        </div>
      </div>`;
  },

  pill: (item, s) => `
    <div class="lb-body lb-center" style="gap:1.8mm">
      <div class="lb-name" style="font-weight:700">${item.name}</div>
      ${item.details.length ? `<div style="display:flex;gap:1.2mm;flex-wrap:wrap;justify-content:center">${item.details.map(detail => `
        <span class="lb-chip lb-round" style="background:color-mix(in srgb, ${s.accent} 14%, ${s.background})">${detail}</span>`).join('')}</div>` : ''}
      <span class="lb-pill" style="background:${s.accent};color:${s.ink}">${item.price}</span>
    </div>`,
};

/**
 * item: { name, details: ['4 GB RAM', '128 GB'], price: 169 }. Texts are escaped here.
 */
export function labelHtml(item, style, { joined = false } = {}) {
  const safe = { name: esc(item.name), details: item.details.filter(Boolean).map(esc), price: esc(priceText(item.price)) };
  return `
    <div class="price-label lb-${style.template}" style="width:${style.width}mm;height:${style.height}mm;font-family:${esc(style.font)};
      background:${style.background};color:${style.text};border-radius:${joined ? 0 : style.radius}mm;
      --lb-model:${style.model}mm;--lb-specs:${style.specs}mm;--lb-price:${style.price}mm">
      ${TEMPLATES[style.template](safe, style)}
    </div>`;
}

export function labelsPerPage(style) {
  const gap = style.joined ? 0 : SEPARATE_GAP;
  const fit = (room, size) => Math.max(1, Math.floor((room - 2 * PAGE.margin + gap) / (size + gap)));
  const columns = fit(PAGE.width, style.width);
  const rows = fit(PAGE.height, style.height);
  return { columns, rows, total: columns * rows };
}

// Rows are separate blocks, so every browser moves a row that does not fit to the next page instead of cutting it.
export function labelSheetsHtml(items, style) {
  const { columns } = labelsPerPage(style);
  const gap = style.joined ? 0 : SEPARATE_GAP;
  const rows = [];
  for (let start = 0; start < items.length; start += columns) rows.push(items.slice(start, start + columns));
  return `
    <div class="label-sheet ${style.joined ? 'joined' : ''}" style="width:${columns * style.width + (columns - 1) * gap}mm">
      ${rows.map(row => `
        <div class="label-row" style="gap:${gap}mm;margin-bottom:${gap}mm">
          ${row.map(item => labelHtml(item, style, { joined: style.joined })).join('')}
        </div>`).join('')}
    </div>`;
}

export function printLabels(items, settings) {
  printDocument(labelSheetsHtml(items, labelStyle(settings)), { format: 'a4', filename: 'Etiquetas', margin: `${PAGE.margin}mm` });
}
