// RAM and storage fields of a phone, with buttons for the usual sizes. Used by Stock and by second-hand purchases.
import { esc, on } from './core.js';

const RAM_SIZES = ['2 GB', '3 GB', '4 GB', '6 GB', '8 GB', '12 GB', '16 GB'];
const STORAGE_SIZES = ['32 GB', '64 GB', '128 GB', '256 GB', '512 GB', '1 TB'];

// Same rule as the server (memorySize in src/utils.js): a bare number is GB, except storage of 1 or 2, which is TB.
function withUnit(text, name) {
  const match = text.trim().match(/^(\d{1,4})\s*(gb|g|tb|t)?$/i);
  if (!match) return text.trim();
  const number = Number(match[1]);
  const terabytes = match[2] ? match[2][0].toLowerCase() === 't' : name === 'storage' && number <= 2;
  return `${number} ${terabytes ? 'TB' : 'GB'}`;
}

const field = (label, name, value, sizes) => `
  <div class="field">${label}
    <input type="text" name="${name}" value="${esc(value)}" placeholder="o escribe otro" inputmode="numeric" autocomplete="off">
    <div class="size-picks" data-sizes="${name}">
      ${sizes.map(size => `<button type="button" class="${size === value ? 'on' : ''}" data-size="${size}">${size.replace(' GB', '')}</button>`).join('')}
    </div>
  </div>`;

export const memoryFieldsHtml = ({ ram = '', storage = '' } = {}) =>
  field('RAM (GB)', 'ram', ram, RAM_SIZES) + field('Almacenamiento (GB)', 'storage', storage, STORAGE_SIZES);

// Wires the buttons inside `container`: a tap fills the field (a second tap clears it), and typing a bare number adds its unit.
export function attachMemoryFields(container) {
  const markSize = (input) => {
    for (const button of container.querySelectorAll(`[data-sizes="${input.name}"] button`)) {
      button.classList.toggle('on', button.dataset.size === withUnit(input.value, input.name));
    }
  };
  on(container, 'click', '[data-size]', (button) => {
    const input = container.querySelector(`input[name="${button.parentElement.dataset.sizes}"]`);
    input.value = button.classList.contains('on') ? '' : button.dataset.size;
    markSize(input);
  });
  on(container, 'input', 'input[name="ram"], input[name="storage"]', markSize);
  on(container, 'change', 'input[name="ram"], input[name="storage"]', (input) => {
    input.value = withUnit(input.value, input.name);
    markSize(input);
  });
}
