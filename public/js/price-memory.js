// The last sale price given to each model, so the same phone gets the same price without looking it up.
// Prices follow the competition, so this only remembers them: it never works one out.
import { api, isAdmin } from './core.js';
import { splitMemory } from './delivery-note.js';

// Colours are left out of the comparison: a black and a blue A17 usually cost the same.
const COLOURS = new Set(`black negro white blanco blue azul green verde red rojo pink rosa purple morado violet violeta lavender
  lavanda yellow amarillo gold dorado silver plata gray grey gris graphite grafito midnight starlight titanium titanio orange naranja
  mint menta cream crema ice ocean coral cyan sky light dark navy marino`.split(/\s+/));

const normalize = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const digitsOf = (size) => normalize(size).replace(/\s/g, '');

export function modelKey(device) {
  const split = device.ram || device.storage ? { model: device.model, ram: device.ram, storage: device.storage } : splitMemory(device.model || '');
  const words = normalize(`${device.brand || ''} ${split.model}`).split(/[^a-z0-9]+/).filter(word => word && !COLOURS.has(word));
  return `${words.join('')}|${digitsOf(split.ram)}|${digitsOf(split.storage)}`;
}

let recent = null;

// Loaded once per screen; only admins set prices.
export async function loadRecentPrices() {
  if (!isAdmin()) return new Map();
  if (!recent) {
    recent = new Map();
    try {
      for (const item of await api('/admin/stock/recent-prices')) {
        const key = modelKey(item);
        if (!recent.has(key)) recent.set(key, item);
      }
    } catch { recent = null; return new Map(); }
  }
  return recent;
}

export const forgetRecentPrices = () => { recent = null; };

// { price, date, brand, model } of the newest phone of the same model and memory, or undefined.
export const lastPriceOf = (prices, device) => (device.model ? prices.get(modelKey(device)) : undefined);
