// Phone stock: add each phone with its cost, sell it with one click and let the app work out the profit.
import {
  state, esc, icon, money, fmtDate, today, toast, isAdmin, parseMoney, moneyInput, confirmDialog, modal, debounce, on, tryApi, asksPaymentMethod, paymentOptions, paymentChosen,
} from '../core.js';
import { parseDeliveryNote, splitMemory } from '../delivery-note.js';
import { printLabels } from '../labels.js';

const CONDITIONS = { new: 'Nuevo', used: 'Segunda mano' };
// Warranty proposed on the ticket for each condition; names must match Settings → Tickets y facturas.
const WARRANTY_BY_CONDITION = { new: 'Producto nuevo', used: 'Segunda mano / reacondicionado' };

const deviceName = (device) => [device.brand, device.model].filter(Boolean).join(' ');
// The usual sizes, offered as buttons under the RAM and storage fields; the field still takes any other value.
const RAM_SIZES = ['2 GB', '3 GB', '4 GB', '6 GB', '8 GB', '12 GB', '16 GB'];
const STORAGE_SIZES = ['32 GB', '64 GB', '128 GB', '256 GB', '512 GB', '1 TB'];
// Same rule as the server: a bare number is GB, except storage of 1 or 2, which is TB.
const withUnit = (text, name) => {
  const match = text.trim().match(/^(\d{1,4})\s*(gb|g|tb|t)?$/i);
  if (!match) return text.trim();
  const number = Number(match[1]);
  const terabytes = match[2] ? match[2][0].toLowerCase() === 't' : name === 'storage' && number <= 2;
  return `${number} ${terabytes ? 'TB' : 'GB'}`;
};
const memoryField = (label, name, value, sizes) => `
  <div class="field">${label}
    <input type="text" name="${name}" value="${value}" placeholder="o escribe otro" inputmode="numeric" autocomplete="off">
    <div class="size-picks" data-sizes="${name}">
      ${sizes.map(size => `<button type="button" class="${size === value ? 'on' : ''}" data-size="${size}">${size.replace(' GB', '')}</button>`).join('')}
    </div>
  </div>`;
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

function devicesTable(devices, showSold, selected) {
  if (!devices.length) {
    return `<div class="empty">${showSold ? 'Todavía no se ha vendido ningún móvil del stock' : 'No hay móviles en stock'}</div>`;
  }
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
    <tr>
      ${showSold ? '' : `<td class="m-check"><input type="checkbox" data-select="${device.id}" ${selected.has(device.id) ? 'checked' : ''} aria-label="Elegir para etiquetas"></td>`}
      <td class="m-main"><b>${esc(deviceName(device))}</b>
        ${deviceMemory(device).length ? `<div class="desc">${esc(deviceMemory(device).join(' · '))}</div>` : ''}
        ${device.notes ? `<div class="desc">${esc(device.notes)}</div>` : ''}</td>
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
        ${showSold ? '' : `<th><input type="checkbox" data-select-all ${devices.every(device => selected.has(device.id)) ? 'checked' : ''} aria-label="Elegir todos"></th>`}
        <th>Móvil</th><th>IMEI</th><th>Estado</th>${showCost ? '<th class="r">Coste</th>' : ''}
        <th class="r">Precio de venta</th><th>${showSold ? 'Vendido' : 'Comprado'}</th><th></th>
      </tr></thead>
      <tbody>${devices.map(row).join('')}</tbody>
    </table>`;
}

function summaryHtml(devices) {
  if (!devices.length || devices[0].cost === undefined) return '';
  const invested = devices.reduce((sum, device) => sum + device.cost, 0);
  return `<div class="muted" style="margin-bottom:10px">${devices.length} móvil(es) en stock · ${money(invested)} invertidos</div>`;
}

export async function stockView(root) {
  let showSold = false;
  let devices = [];
  const selected = new Set();

  root.innerHTML = `
    <div class="page-head">
      <div><h1>Stock de móviles</h1><div class="sub">Al vender un móvil, el beneficio y el IMEI se rellenan solos</div></div>
      <span class="spacer"></span>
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
        <input type="search" data-search placeholder="Buscar por marca, modelo o IMEI…" style="flex:1;min-width:200px">
        <button class="btn" data-print-labels>${icon('print')} Imprimir etiquetas</button>
      </div>
    </div>
    <div data-summary></div>
    <div class="card"><div class="table-wrap" data-list><div class="empty">Cargando…</div></div></div>`;

  const search = root.querySelector('[data-search]');
  const findDevice = (id) => devices.find(device => device.id === Number(id));

  async function load() {
    root.querySelector('[data-show="stock"]').classList.toggle('on', !showSold);
    root.querySelector('[data-show="sold"]').classList.toggle('on', showSold);
    const query = new URLSearchParams();
    if (showSold) query.set('sold', '1');
    if (search.value.trim()) query.set('q', search.value.trim());
    const loaded = await tryApi(`/stock?${query}`);
    if (!loaded) return;
    devices = loaded;
    for (const id of selected) if (!devices.some(device => device.id === id)) selected.delete(id);
    root.querySelector('[data-print-labels]').hidden = showSold;
    root.querySelector('[data-summary]').innerHTML = showSold ? '' : summaryHtml(devices);
    renderList();
  }

  function renderList() {
    root.querySelector('[data-list]').innerHTML = devicesTable(devices, showSold, selected);
    const button = root.querySelector('[data-print-labels]');
    button.innerHTML = `${icon('print')} Imprimir etiquetas${selected.size ? ` (${selected.size})` : ''}`;
  }

  // Every label needs its sale price: the admin can type the missing ones here, a worker is told which they are.
  async function printDeviceLabels(list) {
    if (!list.length) return toast('Elige los móviles con las casillas, o todos con la de arriba', 'err');
    const missing = list.filter(device => device.price == null);
    if (!missing.length) return printLabels(list.map(labelFor), state.settings.labels);
    if (!isAdmin()) {
      return toast(`Falta el precio de venta de: ${missing.map(deviceName).join(', ')}. Pídeselo al administrador.`, 'err');
    }
    openMissingPricesDialog(missing, () => printLabels(list.map(labelFor), state.settings.labels));
  }

  function openMissingPricesDialog(missing, afterSaving) {
    modal({
      title: 'Falta el precio de venta',
      body: `
        <div class="notice" style="margin-bottom:12px">Estos móviles no tienen precio de venta. Ponlo para imprimir sus etiquetas; se guarda en el stock.</div>
        <table class="t">
          <thead><tr><th>Móvil</th><th>IMEI</th><th>Precio de venta (€)</th></tr></thead>
          <tbody>${missing.map(device => `
            <tr>
              <td><b>${esc(deviceName(device))}</b><div class="desc">${esc(deviceMemory(device).join(' · '))}</div></td>
              <td class="muted">${esc(device.imei || '—')}</td>
              <td><input class="money" data-missing-price="${device.id}" inputmode="decimal" placeholder="0,00" style="width:110px"></td>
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

  // `device` is null when adding.
  function openDeviceDialog(device) {
    const value = (field) => esc(device?.[field] ?? '');
    const amount = (field) => (device?.[field] == null ? '' : moneyInput(device[field]));
    modal({
      title: device ? `Editar ${deviceName(device)}` : 'Añadir móvil al stock',
      body: `
        <form data-device-form class="settings-grid">
          <label class="field">Marca<input type="text" name="brand" value="${value('brand')}"></label>
          <label class="field">Modelo<input type="text" name="model" value="${value('model')}" placeholder="ej. Galaxy A16"></label>
          ${memoryField('RAM (GB)', 'ram', value('ram'), RAM_SIZES)}
          ${memoryField('Almacenamiento (GB)', 'storage', value('storage'), STORAGE_SIZES)}
          <label class="field">IMEI<input type="text" name="imei" value="${value('imei')}" inputmode="numeric"></label>
          <label class="field">Estado
            <select name="condition">
              ${Object.entries(CONDITIONS).map(([key, label]) => `<option value="${key}" ${device?.condition === key ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </label>
          <label class="field">Coste (€) <span class="hint">lo que te costó a ti</span>
            <input class="money" name="cost" inputmode="decimal" placeholder="0,00" value="${amount('cost')}">
          </label>
          <label class="field">Precio de venta (€) <span class="hint">sale en la etiqueta</span>
            <input class="money" name="price" inputmode="decimal" placeholder="0,00" value="${amount('price')}">
          </label>
          <label class="field">Fecha de compra<input type="date" name="purchased_on" value="${value('purchased_on') || today()}"></label>
          <label class="field">Notas <span class="hint">color, proveedor, desperfectos…</span><input type="text" name="notes" value="${value('notes')}"></label>
        </form>`,
      foot: `<button class="btn" data-close>Cancelar</button><button class="btn btn-primary" data-ok>Guardar</button>`,
      wide: true,
      onMount: (dialog, close) => {
        const markSize = (input) => {
          for (const button of dialog.querySelectorAll(`[data-sizes="${input.name}"] button`)) {
            button.classList.toggle('on', button.dataset.size === withUnit(input.value, input.name));
          }
        };
        on(dialog, 'click', '[data-size]', (button) => {
          const input = dialog.querySelector(`input[name="${button.parentElement.dataset.sizes}"]`);
          input.value = button.classList.contains('on') ? '' : button.dataset.size;
          markSize(input);
        });
        on(dialog, 'input', 'input[name="ram"], input[name="storage"]', markSize);
        on(dialog, 'change', 'input[name="ram"], input[name="storage"]', (input) => {
          input.value = withUnit(input.value, input.name);
          markSize(input);
        });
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
        <td><input type="text" data-field="cost" class="num" inputmode="decimal" value="${row.cost == null ? '' : moneyInput(row.cost)}" style="width:90px"></td>
        <td><button type="button" class="btn btn-ghost btn-icon" data-remove-row title="Quitar">${icon('trash')}</button></td>
      </tr>`;

    modal({
      title: 'Añadir un albarán al stock',
      wide: true,
      body: `
        <div class="notice" style="margin-bottom:12px">
          Pega el texto del albarán. Desde una foto: en el móvil mantén pulsado sobre el texto de la foto, elige <b>Copiar todo</b> y pégalo aquí.
          También puedes escribirlo: modelo, IMEIs y precio por unidad con €.
        </div>
        <textarea data-note-text rows="6" placeholder="2 SAMSUNG GALAXY A17 5G BLACK 351158948517330, 351158948536520. 162€ 324€"></textarea>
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
              <thead><tr><th>Marca</th><th>Modelo</th><th>RAM</th><th>Almac.</th><th>IMEI</th><th>Coste (€)</th><th></th></tr></thead>
              <tbody>${rows.map(rowHtml).join('')}</tbody>
            </table>`;
        }

        on(dialog, 'click', '[data-read-note]', () => {
          rows = parseDeliveryNote(find('[data-note-text]').value);
          if (!rows.length) toast('No he encontrado ningún IMEI (15 cifras) en el texto', 'err');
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
          const devices = rows.map(row => {
            const cost = parseMoney(row.cost);
            return {
              brand: row.brand, model: row.model, ram: row.ram, storage: row.storage, imei: row.imei,
              cost: Number.isFinite(cost) ? cost : null,
              condition: common.condition.value, purchased_on: common.purchased_on.value, notes: common.notes.value,
            };
          });
          const saved = await tryApi('/admin/stock/bulk', { method: 'POST', body: { devices } });
          if (!saved) return;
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
  on(root, 'click', '[data-add]', () => openDeviceDialog(null));
  on(root, 'change', '[data-select]', (box) => {
    const id = Number(box.dataset.select);
    if (box.checked) selected.add(id); else selected.delete(id);
    renderList();
  });
  on(root, 'change', '[data-select-all]', (box) => {
    for (const device of devices) box.checked ? selected.add(device.id) : selected.delete(device.id);
    renderList();
  });
  on(root, 'click', '[data-print-labels]', () => printDeviceLabels(devices.filter(device => selected.has(device.id))));
  on(root, 'click', '[data-label]', (button) => printDeviceLabels([findDevice(button.dataset.label)]));
  on(root, 'click', '[data-other-labels]', openOtherLabelsDialog);
  on(root, 'click', '[data-add-delivery-note]', openDeliveryNoteDialog);
  on(root, 'click', '[data-edit]', (button) => openDeviceDialog(findDevice(button.dataset.edit)));
  on(root, 'click', '[data-sell]', (button) => openSellDialog(findDevice(button.dataset.sell)));
  on(root, 'click', '[data-delete]', (button) => deleteDevice(findDevice(button.dataset.delete)));
  search.addEventListener('input', debounce(load, 300));

  await load();
}
