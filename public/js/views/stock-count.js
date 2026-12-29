// Stock count: read the IMEI of every phone in the shop and see which ones the app has but were not found,
// and which ones are in the shop but not in the app. Progress is kept in the browser until it is started again.
import { esc, icon, money, fmtDate, toast, isAdmin, confirmDialog, on, tryApi } from '../core.js';
import { isValidImei } from '../imei.js';

const COUNT_KEY = 'stock-count';
const deviceName = (device) => [device.brand, device.model].filter(Boolean).join(' ');
const memory = (device) => [device.ram, device.storage].filter(Boolean).join(' · ');
const digits = (text) => String(text || '').replace(/\D/g, '');

function loadCount() {
  try {
    const saved = JSON.parse(localStorage.getItem(COUNT_KEY));
    if (saved && Array.isArray(saved.found) && Array.isArray(saved.extra)) return saved;
  } catch { /* start a new one */ }
  return { started: new Date().toISOString(), found: [], extra: [] };
}

function saveCount(count) {
  try { localStorage.setItem(COUNT_KEY, JSON.stringify(count)); } catch { /* storage unavailable */ }
}

const deviceRow = (device, action) => `
  <tr>
    <td class="m-main"><b>${esc(deviceName(device))}</b>${memory(device) ? `<div class="desc">${esc(memory(device))}</div>` : ''}</td>
    <td class="muted">${esc(device.imei || 'sin IMEI')}</td>
    <td class="r num m-amount">${device.price == null ? '—' : money(device.price)}</td>
    <td class="m-actions"><div class="row-actions">${action}</div></td>
  </tr>`;

export async function stockCountView(root) {
  let stock = [];
  const count = loadCount();

  root.innerHTML = `
    <div class="page-head">
      <a class="btn btn-icon" href="#/stock" title="Volver al stock">${icon('left')}</a>
      <div><h1>Recuento de stock</h1><div class="sub">Lee o escribe el IMEI de cada móvil que tengas en la tienda</div></div>
      <span class="spacer"></span>
      <button class="btn" data-restart>Empezar de nuevo</button>
    </div>
    <div class="card card-pad count-scan" style="margin-bottom:14px">
      <input type="text" data-scan inputmode="numeric" autocomplete="off" placeholder="IMEI y pulsa Intro" title="También con un lector de códigos de barras">
      <div class="count-last" data-last></div>
      <div class="count-progress" data-progress></div>
    </div>
    <div data-sections></div>`;

  const scan = root.querySelector('[data-scan]');
  const findByImei = (code) => stock.find(device => digits(device.imei) === code);

  function render() {
    const found = stock.filter(device => count.found.includes(device.id));
    const missing = stock.filter(device => !count.found.includes(device.id));
    const percent = stock.length ? Math.round((found.length / stock.length) * 100) : 0;
    root.querySelector('[data-progress]').innerHTML = `
      <div class="count-bar"><span style="width:${percent}%"></span></div>
      <div class="muted">Encontrados <b>${found.length}</b> de ${stock.length} · faltan <b>${missing.length}</b>
        ${count.extra.length ? ` · <b class="neg">${count.extra.length}</b> que no están en el stock` : ''}
        · empezado el ${esc(fmtDate(count.started.slice(0, 10)))}</div>`;

    const extraRows = count.extra.map(item => `
      <tr>
        <td class="m-main"><b>${esc(item.imei)}</b><div class="desc">${esc(item.status)}</div></td>
        <td class="m-actions"><div class="row-actions">
          ${isAdmin() && item.addable ? `<a class="btn btn-sm" href="#/stock?nuevo=${esc(item.imei)}">${icon('plus')} Añadir al stock</a>` : ''}
          <button class="btn btn-ghost btn-sm" data-drop-extra="${esc(item.imei)}">Quitar</button>
        </div></td>
      </tr>`).join('');
    root.querySelector('[data-sections]').innerHTML = `
      ${count.extra.length ? `
        <div class="card" style="margin-bottom:14px">
          <div class="card-head"><h3>Están en la tienda pero no en el stock</h3><span class="count">(${count.extra.length})</span></div>
          <div class="table-wrap"><table class="t cards"><tbody>${extraRows}</tbody></table></div>
        </div>` : ''}
      <div class="card" style="margin-bottom:14px">
        <div class="card-head"><h3>Faltan por encontrar</h3><span class="count">(${missing.length})</span></div>
        <div class="table-wrap">${missing.length
          ? `<table class="t cards"><tbody>${missing.map(device => deviceRow(device, `<button class="btn btn-sm" data-found="${device.id}">Lo tengo</button>`)).join('')}</tbody></table>`
          : `<div class="empty">${stock.length ? '¡Están todos! El stock cuadra con la tienda.' : 'No hay móviles en stock'}</div>`}</div>
      </div>
      ${found.length ? `
        <details class="card">
          <summary class="card-head" style="cursor:pointer"><h3>Encontrados</h3><span class="count">(${found.length})</span></summary>
          <div class="table-wrap"><table class="t cards"><tbody>${found.map(device => deviceRow(device, `<button class="btn btn-ghost btn-sm" data-unfound="${device.id}">Deshacer</button>`)).join('')}</tbody></table></div>
        </details>` : ''}`;
  }

  function showLast(text, ok) {
    const last = root.querySelector('[data-last]');
    last.className = `count-last ${ok ? 'ok' : 'bad'}`;
    last.textContent = text;
  }

  async function read(code) {
    if (!code) return;
    const device = findByImei(code);
    if (device) {
      if (count.found.includes(device.id)) return showLast(`Ya estaba contado: ${deviceName(device)}`, true);
      count.found.push(device.id);
      showLast(`✓ ${deviceName(device)}${memory(device) ? ` · ${memory(device)}` : ''}`, true);
    } else if (count.extra.some(item => item.imei === code)) {
      return showLast(`Ya estaba apuntado: ${code}`, false);
    } else {
      // Sold phones are checked first: one saved with a mistyped IMEI is still recognised.
      const sold = (await tryApi(`/stock?sold=1&q=${code}`))?.find(candidate => digits(candidate.imei) === code);
      if (!sold && !isValidImei(code)) return showLast(`${code} no es un IMEI: quizá es otro código de la caja. Lee el que pone IMEI.`, false);
      const status = sold
        ? `Consta como vendido el ${fmtDate(sold.sold_on)} (${deviceName(sold)})`
        : 'No está en la app';
      count.extra.push({ imei: code, status, addable: !sold });
      showLast(`✗ ${code}: ${status}`, false);
    }
    saveCount(count);
    render();
  }

  scan.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const code = digits(scan.value);
    scan.value = '';
    read(code);
  });
  on(root, 'click', '[data-found]', (button) => {
    count.found.push(Number(button.dataset.found));
    saveCount(count);
    render();
  });
  on(root, 'click', '[data-unfound]', (button) => {
    count.found = count.found.filter(id => id !== Number(button.dataset.unfound));
    saveCount(count);
    render();
  });
  on(root, 'click', '[data-drop-extra]', (button) => {
    count.extra = count.extra.filter(item => item.imei !== button.dataset.dropExtra);
    saveCount(count);
    render();
  });
  on(root, 'click', '[data-restart]', async () => {
    if (!await confirmDialog('¿Empezar el recuento de nuevo? Se borra lo contado hasta ahora.', { okText: 'Empezar de nuevo', danger: true })) return;
    Object.assign(count, { started: new Date().toISOString(), found: [], extra: [] });
    saveCount(count);
    showLast('', true);
    render();
    scan.focus();
  });

  const loaded = await tryApi('/stock');
  if (!loaded) return;
  stock = loaded;
  // Phones sold or deleted since the count started are no longer expected.
  count.found = count.found.filter(id => stock.some(device => device.id === id));
  saveCount(count);
  render();
  scan.focus();
  if (!stock.length) toast('No hay móviles en el stock', 'err');
}
