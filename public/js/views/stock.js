// Phone stock: add each phone with its cost, sell it with one click and let the app work out the profit.
import {
  state, esc, icon, money, fmtDate, today, toast, isAdmin, parseMoney, moneyInput, confirmDialog, modal, debounce, latestRequest, on, tryApi, asksPaymentMethod, paymentOptions, paymentChosen,
} from '../core.js';
import { parseDeliveryNote, splitMemory } from '../delivery-note.js';
import { printLabels } from '../labels.js';
import { memoryFieldsHtml, attachMemoryFields } from '../memory-sizes.js';
import { attachImeiField } from '../imei.js';
import { stockCountView } from './stock-count.js';
import { loadRecentPrices, forgetRecentPrices, lastPriceOf } from '../price-memory.js';

const CONDITIONS = { new: 'Nuevo', used: 'Segunda mano' };
// Warranty proposed on the ticket for each condition; names must match Settings → Tickets y facturas.
const WARRANTY_BY_CONDITION = { new: 'Producto nuevo', used: 'Segunda mano / reacondicionado' };

const deviceName = (device) => [device.brand, device.model].filter(Boolean).join(' ');
const deviceMemory = (device) => [device.ram && `${device.ram} RAM`, device.storage].filter(Boolean);
// Phones added before RAM and storage had their own fields carry them in the model, e.g. "A7 PRO 4GB/128GB".
function labelFor(device) {
  if (device.ram || device.storage) return { name: deviceName(device), details: deviceMemory(device), price: device.price };
  const { model, ram, storage } = splitMemory(device.model);
  return { name: deviceName({ ...device, model }), details: deviceMemory({ ram, storage }), price: device.price };
}

function ticketUrl(device, movementId, price) {
  const query = new URLSearchParams({
    venta: movementId,
    desc: [`Movil ${deviceName(device)}`, device.ram, device.storage].filter(Boolean).join(' '),
    precio: price,
    garantia: WARRANTY_BY_CONDITION[device.condition],
  });
  if (device.imei) query.set('detalle', `IMEI ${device.imei}`);
  return `#/tickets/nueva?${query}`;
}

// Case, accents and spacing do not matter: "iphone13", "a18 samsung", "128gb" and "4/128" all match.
const normalize = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const squeeze = (text) => text.replace(/[\s/+\-.]/g, '');

// Every word has to be in the name, memory or notes; a query of digits is looked for inside the IMEI.
function matchesSearch(device, query) {
  const text = normalize(query).trim();
  if (!text) return true;
  if (/^[\d\s]+$/.test(text) && text.replace(/\s/g, '').length >= 3 && device.imei.includes(text.replace(/\s/g, ''))) return true;
  const haystack = normalize([device.brand, device.model, device.ram, device.storage, device.notes].join(' '));
  const squeezed = squeeze(haystack);
  return text.split(/[\s/+]+/).filter(Boolean).every(word => haystack.includes(word) || squeezed.includes(squeeze(word)));
}

const labelMark = (device) => (device.label_printed_at
  ? `<div class="label-mark" title="Etiqueta impresa el ${esc(fmtDate(device.label_printed_at.slice(0, 10)))}">${icon('tag')} Etiqueta ${esc(fmtDate(device.label_printed_at.slice(0, 10)).slice(0, 5))}</div>`
  : '');

function devicesTable(devices, showSold, selected, emptyText) {
  if (!devices.length) return `<div class="empty">${emptyText}</div>`;
  const showCost = devices.some(device => device.cost !== undefined);
  const actions = (device) => (showSold ? '' : `
    <div class="row-actions">
      <button class="btn btn-ghost btn-icon" data-label="${device.id}" title="Imprimir su etiqueta">${icon('tag')}</button>
      <button class="btn btn-primary btn-sm" data-sell="${device.id}">Vender</button>
      ${isAdmin() ? `
        <button class="btn btn-ghost btn-icon" data-edit="${device.id}" title="Editar">${icon('edit')}</button>
        <button class="btn btn-ghost btn-icon btn-danger" data-delete="${device.id}" title="Borrar">${icon('trash')}</button>` : ''}
    </div>`);
  const row = (device) => `
    <tr class="${selected.has(device.id) ? 'chosen' : ''}">
      ${showSold ? '' : `<td class="m-check"><input type="checkbox" data-select="${device.id}" ${selected.has(device.id) ? 'checked' : ''} aria-label="Elegir para etiquetas"></td>`}
      <td class="m-main"><b>${esc(deviceName(device))}</b>
        ${deviceMemory(device).length ? `<div class="desc">${esc(deviceMemory(device).join(' · '))}</div>` : ''}
        ${device.notes ? `<div class="desc">${esc(device.notes)}</div>` : ''}
        ${showSold ? '' : labelMark(device)}</td>
      <td class="muted">${esc(device.imei || '—')}</td>
      <td>${CONDITIONS[device.condition]}</td>
      ${showCost ? `<td class="r num" data-m="Coste">${money(device.cost)}</td>` : ''}
      <td class="r num m-amount">${device.price == null ? '—' : money(device.price)}</td>
      <td class="num muted">${fmtDate(showSold ? device.sold_on : device.purchased_on)}</td>
      <td class="m-actions">${actions(device)}</td>
    </tr>`;
  return `
    <table class="t cards">
      <thead><tr>
        ${showSold ? '' : `<th><input type="checkbox" data-select-all ${devices.every(device => selected.has(device.id)) ? 'checked' : ''} aria-label="Elegir todos los que se ven"></th>`}
        <th>Móvil</th><th>IMEI</th><th>Estado</th>${showCost ? '<th class="r">Coste</th>' : ''}
        <th class="r">Precio de venta</th><th>${showSold ? 'Vendido' : 'Comprado'}</th><th></th>
      </tr></thead>
      <tbody>${devices.map(row).join('')}</tbody>
    </table>`;
}

function summaryHtml(devices, shown) {
  if (!devices.length) return '';
  const invested = devices[0].cost === undefined ? '' : ` · ${money(devices.reduce((sum, device) => sum + device.cost, 0))} invertidos`;
  const showing = shown === devices.length ? '' : ` · se ven ${shown}`;
  return `<div class="muted" style="margin-bottom:10px">${devices.length} móvil(es) en stock${invested}${showing}</div>`;
}

// The phones chosen for labels survive new searches, other screens and reloads, until they are printed or cleared.
const SELECTION_KEY = 'stock-label-selection';
function loadSelection() {
  try { return new Set(JSON.parse(localStorage.getItem(SELECTION_KEY) || '[]').map(Number)); } catch { return new Set(); }
}
function saveSelection(selected) {
  try { localStorage.setItem(SELECTION_KEY, JSON.stringify([...selected])); } catch { /* storage unavailable */ }
}

export async function stockView(root, params, sub) {
  if (sub === 'recuento') return stockCountView(root);
  let showSold = false;
  let stock = [];        // every phone in stock, loaded once and searched here, so typing is instant
  let devices = [];      // the ones on screen
  let view = 'all';      // 'all' | 'unlabelled' | 'chosen'
  const selected = loadSelection();
  const nextSoldRequest = latestRequest();

  root.innerHTML = `
    <div class="page-head">
      <div><h1>Stock de móviles</h1><div class="sub">Al vender un móvil, el beneficio y el IMEI se rellenan solos</div></div>
      <span class="spacer"></span>
      <a class="btn" href="#/stock/recuento">${icon('list')} Recuento</a>
      <button class="btn" data-other-labels>${icon('tag')} Etiquetas de otros productos</button>
      ${isAdmin() ? `
        <button class="btn" data-add-delivery-note>${icon('file')} Añadir albarán</button>
        <button class="btn btn-primary" data-add>${icon('plus')} Añadir móvil</button>` : ''}
    </div>
    <div class="card card-pad" style="margin-bottom:14px">
      <div class="row" style="gap:10px">
        <div class="seg">
          <button data-show="stock">En stock</button>
          <button data-show="sold">Vendidos</button>
        </div>
        <input type="search" data-search placeholder="Buscar modelo, memoria o IMEI…" title="Si solo sale un móvil, Intro lo elige para etiquetas" style="flex:1;min-width:200px" autocomplete="off">
      </div>
      <div class="seg" data-views style="margin-top:10px">
        <button data-view="all">Todos</button>
        <button data-view="unlabelled">Sin etiqueta</button>
        <button data-view="chosen">Elegidos</button>
      </div>
    </div>
    <div class="selection-bar" data-selection hidden></div>
    <div data-summary></div>
    <div class="card"><div class="table-wrap" data-list><div class="empty">Cargando…</div></div></div>`;

  const search = root.querySelector('[data-search]');
  const findDevice = (id) => devices.find(device => device.id === Number(id)) || stock.find(device => device.id === Number(id));
  const chosenDevices = () => stock.filter(device => selected.has(device.id));

  async function load() {
    root.querySelector('[data-show="stock"]').classList.toggle('on', !showSold);
    root.querySelector('[data-show="sold"]').classList.toggle('on', showSold);
    root.querySelector('[data-views]').hidden = showSold;
    if (showSold) return loadSold();
    const loaded = await tryApi('/stock');
    if (!loaded) return;
    stock = loaded;
    // A phone sold or deleted elsewhere leaves the selection.
    for (const id of selected) if (!stock.some(device => device.id === id)) selected.delete(id);
    saveSelection(selected);
    renderList();
  }

  // Sold phones can be thousands, so they are searched on the server.
  async function loadSold() {
    const isCurrent = nextSoldRequest();
    const query = search.value.trim();
    const loaded = await tryApi(`/stock?sold=1${query ? `&q=${encodeURIComponent(query)}` : ''}`);
    if (!loaded || !isCurrent() || !showSold) return;
    devices = loaded;
    root.querySelector('[data-summary]').innerHTML = '';
    root.querySelector('[data-selection]').hidden = true;
    root.querySelector('[data-list]').innerHTML = devicesTable(devices, true, selected,
      query ? 'Ningún móvil vendido coincide con la búsqueda' : 'Todavía no se ha vendido ningún móvil del stock');
  }

  function renderList() {
    if (showSold) return;
    const unlabelled = stock.filter(device => !device.label_printed_at).length;
    root.querySelectorAll('[data-view]').forEach(button => {
      button.classList.toggle('on', button.dataset.view === view);
      if (button.dataset.view === 'unlabelled') button.textContent = `Sin etiqueta (${unlabelled})`;
      if (button.dataset.view === 'chosen') button.textContent = `Elegidos (${selected.size})`;
    });
    const inView = view === 'unlabelled' ? stock.filter(device => !device.label_printed_at)
      : view === 'chosen' ? chosenDevices() : stock;
    devices = inView.filter(device => matchesSearch(device, search.value));
    const emptyText = !stock.length ? 'No hay móviles en stock'
      : view === 'chosen' && !selected.size ? 'Aún no has elegido ningún móvil'
        : view === 'unlabelled' && !unlabelled ? 'Todos los móviles tienen su etiqueta impresa'
          : 'Ningún móvil coincide con la búsqueda';
    root.querySelector('[data-list]').innerHTML = devicesTable(devices, false, selected, emptyText);
    root.querySelector('[data-summary]').innerHTML = summaryHtml(stock, devices.length);
    const bar = root.querySelector('[data-selection]');
    bar.hidden = !selected.size;
    bar.innerHTML = selected.size ? `
      <span><b>${selected.size}</b> móvil(es) elegidos para etiquetas</span>
      <span class="spacer"></span>
      <button class="btn btn-sm" data-clear-selection>Vaciar</button>
      <button class="btn btn-primary btn-sm" data-print-labels>${icon('print')} Imprimir ${selected.size} etiqueta(s)</button>` : '';
  }

  function toggle(id, chosen) {
    if (chosen) selected.add(id); else selected.delete(id);
    saveSelection(selected);
  }

  // After the print dialog: if the labels came out, they are marked as printed and the selection is emptied.
  function askIfPrinted(list) {
    const ask = async () => {
      window.removeEventListener('afterprint', ask);
      const confirmed = await confirmDialog(
        `¿Han salido bien ${list.length === 1 ? 'la etiqueta' : `las ${list.length} etiquetas`}? Las marco como impresas${list.some(device => selected.has(device.id)) ? ' y vacío la selección' : ''}.`,
        { okText: 'Sí, han salido bien' });
      if (!confirmed) return;
      await tryApi('/stock/labels-printed', { method: 'POST', body: { ids: list.map(device => device.id) } });
      for (const device of list) selected.delete(device.id);
      saveSelection(selected);
      if (view === 'chosen' && !selected.size) view = 'all';
      load();
    };
    window.addEventListener('afterprint', ask);
  }

  function print(list) {
    askIfPrinted(list);
    printLabels(list.map(labelFor), state.settings.labels);
  }

  // Every label needs its sale price: the admin can type the missing ones here, a worker is told which they are.
  async function printDeviceLabels(list) {
    if (!list.length) return toast('Elige los móviles con las casillas, o todos con la de arriba', 'err');
    const missing = list.filter(device => device.price == null);
    if (!missing.length) return print(list);
    if (!isAdmin()) {
      return toast(`Falta el precio de venta de: ${missing.map(deviceName).join(', ')}. Pídeselo al administrador.`, 'err');
    }
    openMissingPricesDialog(missing, () => print(list));
  }

  async function openMissingPricesDialog(missing, afterSaving) {
    const prices = await loadRecentPrices();
    const last = (device) => lastPriceOf(prices, device);
    modal({
      title: 'Falta el precio de venta',
      body: `
        <div class="notice" style="margin-bottom:12px">Estos móviles no tienen precio de venta. Ponlo para imprimir sus etiquetas; se guarda en el stock.
          Si ya vendiste ese mismo modelo, aparece el último precio que le pusiste: cámbialo si quieres.</div>
        <table class="t">
          <thead><tr><th>Móvil</th><th>IMEI</th><th>Precio de venta (€)</th></tr></thead>
          <tbody>${missing.map(device => `
            <tr>
              <td><b>${esc(deviceName(device))}</b><div class="desc">${esc(deviceMemory(device).join(' · '))}</div></td>
              <td class="muted">${esc(device.imei || '—')}</td>
              <td><input class="money" data-missing-price="${device.id}" inputmode="decimal" placeholder="0,00" style="width:110px" value="${last(device) ? moneyInput(last(device).price) : ''}">
                ${last(device) ? `<div class="hint">último precio de este modelo</div>` : ''}</td>
            </tr>`).join('')}</tbody>
        </table>`,
      foot: `<button class="btn" data-close>Cancelar</button><button class="btn btn-primary" data-ok>Guardar e imprimir</button>`,
      wide: true,
      onMount: (dialog, close) => {
        dialog.querySelector('[data-ok]').onclick = async () => {
          const prices = missing.map(device => [device, parseMoney(dialog.querySelector(`[data-missing-price="${device.id}"]`).value)]);
          if (prices.some(([, price]) => !Number.isFinite(price) || price <= 0)) return toast('Pon el precio de venta de todos', 'err');
          for (const [device, price] of prices) {
            const saved = await tryApi(`/admin/stock/${device.id}`, { method: 'PUT', body: { ...device, price } });
            if (!saved) return;
            device.price = price;
          }
          forgetRecentPrices();
          close();
          afterSaving();
          load();
        };
      },
    });
  }

  // Laptops, tablets, accessories…: typed here and printed with the same design, nothing is saved.
  function openOtherLabelsDialog() {
    const emptyRow = () => ({ name: '', detail1: '', detail2: '', price: '', copies: '1' });
    const rows = [emptyRow()];
    const rowHtml = (row, index) => `
      <tr data-row="${index}">
        <td><input type="text" data-field="name" value="${esc(row.name)}" placeholder="iPad 10.ª generación" style="min-width:180px"></td>
        <td><input type="text" data-field="detail1" value="${esc(row.detail1)}" placeholder="64 GB" style="width:110px"></td>
        <td><input type="text" data-field="detail2" value="${esc(row.detail2)}" placeholder="Wi-Fi" style="width:110px"></td>
        <td><input type="text" data-field="price" class="num" value="${esc(row.price)}" inputmode="decimal" placeholder="0,00" style="width:90px"></td>
        <td><input type="number" data-field="copies" value="${esc(row.copies)}" min="1" max="50" style="width:64px"></td>
        <td><button type="button" class="btn btn-ghost btn-icon" data-remove-row title="Quitar">${icon('trash')}</button></td>
      </tr>`;
    modal({
      title: 'Etiquetas de otros productos',
      wide: true,
      body: `
        <p class="muted" style="margin:0 0 12px">Escribe el nombre, hasta dos detalles (capacidad, color, tamaño…) y el precio. Salen con el mismo diseño que las de los móviles.</p>
        <div class="table-wrap">
          <table class="t">
            <thead><tr><th>Producto</th><th>Detalle</th><th>Detalle</th><th>Precio (€)</th><th>Copias</th><th></th></tr></thead>
            <tbody data-rows></tbody>
          </table>
        </div>
        <button type="button" class="btn btn-sm" data-add-row style="margin-top:10px">${icon('plus')} Añadir producto</button>`,
      foot: `<button class="btn" data-close>Cancelar</button><button class="btn btn-primary" data-ok>${icon('print')} Imprimir</button>`,
      onMount: (dialog) => {
        const render = () => { dialog.querySelector('[data-rows]').innerHTML = rows.map(rowHtml).join(''); };
        on(dialog, 'input', '[data-field]', (input) => {
          rows[Number(input.closest('[data-row]').dataset.row)][input.dataset.field] = input.value;
        });
        on(dialog, 'click', '[data-add-row]', () => { rows.push(emptyRow()); render(); });
        on(dialog, 'click', '[data-remove-row]', (button) => {
          rows.splice(Number(button.closest('[data-row]').dataset.row), 1);
          if (!rows.length) rows.push(emptyRow());
          render();
        });
        dialog.querySelector('[data-ok]').onclick = () => {
          const filled = rows.filter(row => row.name.trim() || row.price.trim());
          if (!filled.length) return toast('Escribe al menos un producto', 'err');
          if (filled.some(row => !row.name.trim())) return toast('Falta el nombre de algún producto', 'err');
          if (filled.some(row => !(parseMoney(row.price) > 0))) return toast('Falta el precio de algún producto', 'err');
          const items = filled.flatMap(row => Array.from({ length: Math.min(50, Math.max(1, Math.round(Number(row.copies)) || 1)) }, () => ({
            name: row.name.trim(), details: [row.detail1.trim(), row.detail2.trim()], price: parseMoney(row.price),
          })));
          printLabels(items, state.settings.labels);
        };
        render();
      },
    });
  }

  // `device` is null when adding; `prefill` gives starting values for a new one (an IMEI found in a stock count).
  function openDeviceDialog(device, prefill = {}) {
    const source = device || prefill;
    const value = (field) => esc(source[field] ?? '');
    const amount = (field) => (source[field] == null ? '' : moneyInput(source[field]));
    modal({
      title: device ? `Editar ${deviceName(device)}` : 'Añadir móvil al stock',
      body: `
        <form data-device-form class="settings-grid">
          <label class="field">Marca<input type="text" name="brand" value="${value('brand')}"></label>
          <label class="field">Modelo<input type="text" name="model" value="${value('model')}" placeholder="ej. Galaxy A16"></label>
          ${memoryFieldsHtml({ ram: source.ram, storage: source.storage })}
          <label class="field">IMEI<input type="text" name="imei" value="${value('imei')}" inputmode="numeric"></label>
          <label class="field">Estado
            <select name="condition">
              ${Object.entries(CONDITIONS).map(([key, label]) => `<option value="${key}" ${source.condition === key ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </label>
          <label class="field">Coste (€) <span class="hint">lo que te costó a ti</span>
            <input class="money" name="cost" inputmode="decimal" placeholder="0,00" value="${amount('cost')}">
          </label>
          <label class="field">Precio de venta (€) <span class="hint">sale en la etiqueta</span>
            <input class="money" name="price" inputmode="decimal" placeholder="0,00" value="${amount('price')}">
            <div class="hint" data-price-hint></div>
          </label>
          <label class="field">Fecha de compra<input type="date" name="purchased_on" value="${value('purchased_on') || today()}"></label>
          <label class="field">Notas <span class="hint">color, proveedor, desperfectos…</span><input type="text" name="notes" value="${value('notes')}"></label>
        </form>`,
      foot: `<button class="btn" data-close>Cancelar</button><button class="btn btn-primary" data-ok>Guardar</button>`,
      wide: true,
      onMount: (dialog, close) => {
        attachMemoryFields(dialog);
        const form = dialog.querySelector('[data-device-form]');
        attachImeiField(form.elements.imei);
        // Under the price: the last one given to this same model, to reuse it with one tap.
        const hint = dialog.querySelector('[data-price-hint]');
        let prices = new Map();
        const showPriceHint = () => {
          const { brand, model, ram, storage, price } = form.elements;
          const last = lastPriceOf(prices, { brand: brand.value, model: model.value, ram: ram.value, storage: storage.value });
          if (!last) { hint.innerHTML = ''; return; }
          const same = parseMoney(price.value) === last.price;
          hint.innerHTML = `Último precio de este modelo: <b>${money(last.price)}</b> (${esc(fmtDate(last.date))})
            ${same ? '' : `<button type="button" class="link-button" data-use-price>Usar</button>`}`;
        };
        const showPriceHintSoon = debounce(showPriceHint, 150);
        form.addEventListener('input', showPriceHintSoon);
        // The size buttons fill RAM and storage without typing.
        form.addEventListener('click', (event) => { if (event.target.closest('[data-size]')) showPriceHintSoon(); });
        on(dialog, 'click', '[data-use-price]', () => {
          const last = lastPriceOf(prices, { brand: form.elements.brand.value, model: form.elements.model.value, ram: form.elements.ram.value, storage: form.elements.storage.value });
          form.elements.price.value = moneyInput(last.price);
          showPriceHint();
        });
        loadRecentPrices().then((loaded) => { prices = loaded; showPriceHint(); });
        dialog.querySelector('[data-ok]').onclick = async () => {
          const fields = dialog.querySelector('[data-device-form]').elements;
          const cost = parseMoney(fields.cost.value);
          const price = parseMoney(fields.price.value);
          const body = {
            brand: fields.brand.value, model: fields.model.value, ram: fields.ram.value, storage: fields.storage.value, imei: fields.imei.value,
            condition: fields.condition.value, notes: fields.notes.value, purchased_on: fields.purchased_on.value,
            cost: Number.isFinite(cost) ? cost : null,
            price: Number.isFinite(price) ? price : null,
          };
          const saved = device
            ? await tryApi(`/admin/stock/${device.id}`, { method: 'PUT', body })
            : await tryApi('/admin/stock', { method: 'POST', body });
          if (!saved) return;
          forgetRecentPrices();
          toast('Móvil guardado', 'ok');
          close();
          load();
        };
      },
    });
  }

  // Paste the supplier's delivery note, check the table it produces and add every phone at once.
  function openDeliveryNoteDialog() {
    let rows = [];
    const rowHtml = (row, index) => `
      <tr data-row="${index}">
        <td><input type="text" data-field="brand" value="${esc(row.brand)}" style="width:100px"></td>
        <td><input type="text" data-field="model" value="${esc(row.model)}" style="min-width:200px"></td>
        <td><input type="text" data-field="ram" value="${esc(row.ram)}" style="width:70px"></td>
        <td><input type="text" data-field="storage" value="${esc(row.storage)}" style="width:80px"></td>
        <td><input type="text" data-field="imei" value="${esc(row.imei)}" inputmode="numeric" style="width:160px"></td>
        <td><input type="text" data-field="cost" class="num ${row.cost == null || row.cost === '' ? 'missing' : ''}" inputmode="decimal" value="${row.cost == null ? '' : moneyInput(row.cost)}" style="width:90px"></td>
        <td><input type="text" data-field="price" class="num" inputmode="decimal" value="${row.price == null ? '' : moneyInput(row.price)}" placeholder="—" style="width:90px">
          ${row.priceFromMemory ? '<div class="hint">último precio</div>' : ''}</td>
        <td><button type="button" class="btn btn-ghost btn-icon" data-remove-row title="Quitar">${icon('trash')}</button></td>
      </tr>`;

    modal({
      title: 'Añadir un albarán al stock',
      wide: true,
      body: `
        <div class="notice" style="margin-bottom:12px">
          Pega el texto del albarán. Desde una foto: en el móvil mantén pulsado sobre el texto de la foto, elige <b>Copiar todo</b> y pégalo aquí.
          También puedes escribirlo: <b>marca y modelo</b>, sus <b>IMEI</b> (15 cifras cada uno) y el <b>coste</b> por unidad.
          Si añades un segundo precio, o escribes <b>pvp</b> delante, es el precio de venta. Si no, se propone el último que pusiste a ese modelo.
        </div>
        <textarea data-note-text rows="6" placeholder="Samsung Galaxy A18 4/128 356938035643809 356938035643817 compra 165 pvp 295"></textarea>
        <div class="row" style="margin:10px 0"><button type="button" class="btn" data-read-note>Leer albarán</button><span class="muted" data-read-summary></span></div>
        <div class="table-wrap" data-note-rows></div>
        <form data-note-form class="settings-grid" style="margin-top:12px">
          <label class="field">Estado
            <select name="condition">${Object.entries(CONDITIONS).map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}</select>
          </label>
          <label class="field">Fecha de compra<input type="date" name="purchased_on" value="${today()}"></label>
          <label class="field wide">Notas <span class="hint">proveedor y número de albarán</span><input type="text" name="notes"></label>
        </form>`,
      foot: `<button class="btn" data-close>Cancelar</button><button class="btn btn-primary" data-ok disabled>Añadir al stock</button>`,
      onMount: (dialog, close) => {
        const find = (selector) => dialog.querySelector(selector);
        const okButton = find('[data-ok]');

        function renderRows() {
          okButton.disabled = !rows.length;
          okButton.textContent = rows.length ? `Añadir ${rows.length} móvil(es) al stock` : 'Añadir al stock';
          if (!rows.length) {
            find('[data-note-rows]').innerHTML = '';
            return;
          }
          const total = rows.reduce((sum, row) => sum + (parseMoney(row.cost) || 0), 0);
          find('[data-read-summary]').textContent = `${rows.length} móvil(es) · ${money(total)} en total. Revisa la tabla antes de añadir.`;
          find('[data-note-rows]').innerHTML = `
            <table class="t">
              <thead><tr><th>Marca</th><th>Modelo</th><th>RAM</th><th>Almac.</th><th>IMEI</th><th>Coste (€)</th><th>PVP (€)</th><th></th></tr></thead>
              <tbody>${rows.map(rowHtml).join('')}</tbody>
            </table>`;
        }

        on(dialog, 'click', '[data-read-note]', async () => {
          rows = parseDeliveryNote(find('[data-note-text]').value);
          if (!rows.length) {
            toast('No he encontrado ningún IMEI: cada uno tiene que tener 15 cifras seguidas', 'err');
            find('[data-read-summary]').textContent = '';
          }
          // Without a written sale price, the last one given to the same model is proposed.
          const prices = await loadRecentPrices();
          for (const row of rows) {
            const last = row.price == null ? lastPriceOf(prices, row) : null;
            if (last) Object.assign(row, { price: last.price, priceFromMemory: true });
          }
          renderRows();
        });
        on(dialog, 'input', '[data-field]', (input) => {
          rows[Number(input.closest('[data-row]').dataset.row)][input.dataset.field] = input.value;
        });
        on(dialog, 'click', '[data-remove-row]', (button) => {
          rows.splice(Number(button.closest('[data-row]').dataset.row), 1);
          renderRows();
        });
        okButton.onclick = async () => {
          const common = find('[data-note-form]').elements;
          const amount = (value) => {
            const parsed = typeof value === 'number' ? value : parseMoney(value);
            return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
          };
          const withoutCost = rows.filter(row => amount(row.cost) == null);
          if (withoutCost.length) {
            renderRows();
            return toast(`Falta el coste de ${withoutCost.length} móvil(es): escríbelo en la columna Coste`, 'err');
          }
          const devices = rows.map(row => ({
            brand: row.brand, model: row.model, ram: row.ram, storage: row.storage, imei: row.imei,
            cost: amount(row.cost), price: amount(row.price),
            condition: common.condition.value, purchased_on: common.purchased_on.value, notes: common.notes.value,
          }));
          const saved = await tryApi('/admin/stock/bulk', { method: 'POST', body: { devices } });
          if (!saved) return;
          forgetRecentPrices();
          toast(`${saved.added} móvil(es) añadidos al stock`, 'ok');
          close();
          load();
        };
      },
    });
  }

  function openSellDialog(device) {
    const { modules } = state.settings;
    const saleCategories = state.categories.filter(category => category.kind === 'sale' && category.active);
    const phoneCategory = saleCategories.find(category => category.name.toLowerCase().startsWith('movil'));
    const asksPayment = asksPaymentMethod();
    const canMakeTicket = modules.invoices;
    const showsProfit = device.cost !== undefined;

    modal({
      title: `Vender ${deviceName(device)}`,
      body: `
        <form data-sell-form class="settings-grid">
          <label class="field">Precio de venta (€)
            <input class="money" name="price" inputmode="decimal" placeholder="0,00" value="${device.price == null ? '' : moneyInput(device.price)}">
          </label>
          <div class="field">${showsProfit ? `Beneficio<div style="font-size:22px;font-weight:700" class="num" data-profit></div>` : ''}</div>
          <label class="field">Producto
            <select name="category">
              ${saleCategories.map(category => `<option value="${category.id}" ${category === phoneCategory ? 'selected' : ''}>${esc(category.name)}</option>`).join('')}
            </select>
          </label>
          ${asksPayment ? `
            <label class="field">Forma de pago
              <select name="payment">${paymentOptions()}</select>
            </label>` : ''}
        </form>`,
      foot: `
        <button class="btn" data-close>Cancelar</button>
        <button class="btn" data-sell-only>Vender</button>
        ${canMakeTicket ? `<button class="btn btn-primary" data-sell-and-ticket>${icon('receipt')} Vender y hacer ticket</button>` : ''}`,
      onMount: (dialog, close) => {
        const fields = dialog.querySelector('[data-sell-form]').elements;
        const renderProfit = () => {
          if (!showsProfit) return;
          const price = parseMoney(fields.price.value);
          const profit = Number.isFinite(price) ? price - device.cost : NaN;
          const label = dialog.querySelector('[data-profit]');
          label.textContent = Number.isFinite(profit) ? money(profit) : '—';
          label.classList.toggle('neg', profit < 0);
        };

        async function sell({ makeTicket }) {
          const price = parseMoney(fields.price.value);
          if (!Number.isFinite(price) || price <= 0) return toast('Indica el precio de venta', 'err');
          if (!paymentChosen(fields.payment)) return;
          const sold = await tryApi(`/stock/${device.id}/sell`, {
            method: 'POST',
            body: { price, category_id: Number(fields.category.value), payment_method: fields.payment ? fields.payment.value : '' },
          });
          if (!sold) return;
          toast(`Vendido: ${deviceName(device)} ${money(price)}`, 'ok');
          close();
          if (makeTicket) location.hash = ticketUrl(device, sold.movement_id, price);
          else load();
        }

        fields.price.addEventListener('input', renderProfit);
        dialog.querySelector('[data-sell-only]').onclick = () => sell({ makeTicket: false });
        const ticketButton = dialog.querySelector('[data-sell-and-ticket]');
        if (ticketButton) ticketButton.onclick = () => sell({ makeTicket: true });
        renderProfit();
      },
    });
  }

  async function deleteDevice(device) {
    const confirmed = await confirmDialog(`¿Borrar "${deviceName(device)}" del stock? Úsalo solo si lo añadiste por error.`, { okText: 'Borrar', danger: true });
    if (!confirmed) return;
    if (await tryApi(`/admin/stock/${device.id}`, { method: 'DELETE' })) toast('Borrado');
    load();
  }

  on(root, 'click', '[data-show]', (button) => {
    showSold = button.dataset.show === 'sold';
    load();
  });
  on(root, 'click', '[data-view]', (button) => {
    view = button.dataset.view;
    renderList();
  });
  on(root, 'click', '[data-add]', () => openDeviceDialog(null));
  on(root, 'change', '[data-select]', (box) => {
    toggle(Number(box.dataset.select), box.checked);
    renderList();
  });
  on(root, 'change', '[data-select-all]', (box) => {
    for (const device of devices) toggle(device.id, box.checked);
    renderList();
  });
  on(root, 'click', '[data-clear-selection]', () => {
    selected.clear();
    saveSelection(selected);
    if (view === 'chosen') view = 'all';
    renderList();
  });
  on(root, 'click', '[data-print-labels]', () => printDeviceLabels(chosenDevices()));
  on(root, 'click', '[data-label]', (button) => printDeviceLabels([findDevice(button.dataset.label)]));
  on(root, 'click', '[data-other-labels]', openOtherLabelsDialog);
  on(root, 'click', '[data-add-delivery-note]', openDeliveryNoteDialog);
  on(root, 'click', '[data-edit]', (button) => openDeviceDialog(findDevice(button.dataset.edit)));
  on(root, 'click', '[data-sell]', (button) => openSellDialog(findDevice(button.dataset.sell)));
  on(root, 'click', '[data-delete]', (button) => deleteDevice(findDevice(button.dataset.delete)));
  // In stock the search runs here on every key; sold phones are asked to the server after a short pause.
  const searchSold = debounce(loadSold, 300);
  search.addEventListener('input', () => (showSold ? searchSold() : renderList()));
  // Enter with a single phone on screen chooses it and empties the box for the next one (also with a barcode reader).
  search.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || showSold) return;
    event.preventDefault();
    if (devices.length !== 1) return toast(devices.length ? `Salen ${devices.length}: afina la búsqueda o marca la casilla` : 'No sale ningún móvil', 'err');
    toggle(devices[0].id, true);
    toast(`Elegido: ${deviceName(devices[0])} (${selected.size} en total)`, 'ok');
    search.value = '';
    renderList();
  });

  await load();
  // From the stock count: a phone found in the shop but missing in the app.
  const newImei = params?.get('nuevo');
  if (newImei && isAdmin()) {
    history.replaceState(null, '', '#/stock');
    openDeviceDialog(null, { imei: newImei, condition: 'new' });
  }
}
