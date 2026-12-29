// One search box for tickets, invoices, repairs, stock and (for admins) movements.
import { esc, icon, money, fmtDate, debounce, tryApi } from '../core.js';

const MIN_QUERY_LENGTH = 2;
const REPAIR_STAGES = { pending: 'En reparación', ready: 'Lista para recoger', collected: 'Recogida' };

// How each group of results is titled and where each result links to.
const SECTIONS = [
  {
    key: 'customers', title: 'Clientes', icon: 'users',
    url: (customer) => `#/clientes/${customer.id}`,
    label: () => 'Cliente',
    note: () => '',
  },
  {
    key: 'repairs', title: 'Reparaciones', icon: 'wrench',
    url: (repair) => `#/reparaciones/${repair.id}`,
    label: (repair) => `Reparación ${repair.number}`,
    note: (repair) => (repair.voided ? 'Anulada' : REPAIR_STAGES[repair.stage]),
  },
  {
    key: 'invoices', title: 'Tickets y facturas', icon: 'receipt',
    url: (invoice) => `#/${invoice.kind === 'ticket' ? 'tickets' : 'facturas'}/${invoice.id}`,
    label: (invoice) => `${invoice.kind === 'ticket' ? 'Ticket' : 'Factura'} ${invoice.number}`,
    note: (invoice) => (invoice.voided ? 'Anulado' : ''),
  },
  {
    key: 'stock', title: 'Stock de móviles', icon: 'phone',
    url: () => '#/stock',
    label: (device) => (device.sold ? 'Vendido' : 'En stock'),
    note: () => '',
  },
  {
    key: 'purchases', title: 'Compras de segunda mano', icon: 'swap',
    url: (purchase) => `#/compras/${purchase.id}`,
    label: (purchase) => `Compra ${purchase.number}`,
    note: (purchase) => (purchase.voided ? 'Anulada' : ''),
  },
  {
    key: 'movements', title: 'Ventas y gastos', icon: 'list',
    url: (movement) => (movement.invoice_id ? `#/facturas/${movement.invoice_id}` : `#/caja?fecha=${movement.date}`),
    label: (movement) => (movement.type === 'sale' ? 'Venta' : 'Gasto'),
    note: () => '',
  },
];

// "2 años y 3 meses", "4 meses", "12 días".
function timeLeft(days) {
  if (days < 60) return `${days} día${days === 1 ? '' : 's'}`;
  const years = Math.floor(days / 365);
  const months = Math.floor((days % 365) / 30.4);
  const parts = [years && `${years} año${years === 1 ? '' : 's'}`, months && `${months} mes${months === 1 ? '' : 'es'}`].filter(Boolean);
  return parts.join(' y ');
}

function warrantyStatus(entry) {
  if (entry.returned) return '<span class="warranty-state off">Devuelto</span>';
  if (entry.days_left == null) return entry.warranty_text ? `<span class="warranty-state">${esc(entry.warranty_text)}</span>` : '<span class="warranty-state off">Sin garantía</span>';
  if (entry.days_left < 0) return `<span class="warranty-state bad">Garantía vencida el ${fmtDate(entry.ends_on)}</span>`;
  return `<span class="warranty-state ok">En garantía: quedan ${timeLeft(entry.days_left)} (hasta el ${fmtDate(entry.ends_on)})</span>`;
}

// What the shop knows about one IMEI: its sales with the warranty left, repairs, stock and second-hand purchase.
function warrantyHtml(info) {
  const sales = info.sales.map(sale => `
    <div class="warranty-line ${sale.can_open ? 'clickable' : ''}" ${sale.can_open ? `data-url="#/${sale.kind === 'factura' ? 'facturas' : 'tickets'}/${sale.invoice_id}"` : ''}>
      <div><b>${sale.source === 'stock' ? 'Venta del stock sin ticket' : `${sale.kind === 'factura' ? 'Factura' : 'Ticket'} ${esc(sale.number)}`}</b>
        · ${fmtDate(sale.date)} · ${esc(sale.description)}${sale.price == null ? '' : ` · ${money(sale.price)}`}</div>
      <div>${warrantyStatus(sale)}${sale.warranty ? ` <span class="muted">${esc(sale.warranty)}</span>` : ''}</div>
    </div>`).join('');
  const repairs = info.repairs.map(repair => `
    <div class="warranty-line clickable" data-url="#/reparaciones/${repair.id}">
      <div><b>Reparación ${esc(repair.number)}</b> · ${fmtDate(repair.date)} · ${esc(repair.description)}</div>
      <div>${repair.collected_on ? warrantyStatus(repair) : `<span class="warranty-state">${REPAIR_STAGES[repair.stage]}</span>`}</div>
    </div>`).join('');
  const notes = [
    info.in_stock && `Está en el stock, sin vender (${esc([info.in_stock.brand, info.in_stock.model].filter(Boolean).join(' '))}).`,
    info.purchase && `Se compró de segunda mano: contrato <a href="#/compras/${info.purchase.id}">${esc(info.purchase.number)}</a> del ${fmtDate(info.purchase.date)}.`,
  ].filter(Boolean).map(note => `<div class="warranty-line">${note}</div>`).join('');
  const nothing = !sales && !repairs && !notes ? '<div class="warranty-line muted">No consta ninguna venta ni reparación con este IMEI.</div>' : '';
  return `
    <div class="card warranty-card" style="margin-bottom:14px">
      <div class="card-head"><h3>${icon('receipt')} Garantía del IMEI ${esc(info.imei)}</h3></div>
      ${sales}${repairs}${notes}${nothing}
    </div>`;
}

function sectionHtml(section, results) {
  if (!results.length) return '';
  const row = (result) => `
    <tr class="clickable" data-url="${esc(section.url(result))}">
      <td style="white-space:nowrap"><b>${esc(section.label(result))}</b></td>
      <td class="num muted">${result.date ? fmtDate(result.date) : ''}</td>
      <td class="m-main">${esc(result.title || '—')}${result.customer ? `<div class="desc">${esc(result.customer)}</div>` : ''}</td>
      <td class="muted">${esc(section.note(result))}</td>
      <td class="r num m-amount">${result.amount == null ? '' : money(result.amount)}</td>
    </tr>`;
  return `
    <div class="card" style="margin-bottom:14px">
      <div class="card-head"><h3>${icon(section.icon)} ${section.title}</h3><span class="count">(${results.length})</span></div>
      <div class="table-wrap"><table class="t cards"><tbody>${results.map(row).join('')}</tbody></table></div>
    </div>`;
}

export async function searchView(root, params) {
  root.innerHTML = `
    <div class="page-head"><div><h1>Buscar</h1><div class="sub">Tickets, facturas, reparaciones, stock y movimientos en un solo sitio.</div></div></div>
    <div class="card card-pad" style="margin-bottom:14px">
      <input type="search" data-search placeholder="Nombre, teléfono, IMEI, modelo, número de ticket…" value="${esc(params.get('q') || '')}">
      <div class="hint" style="margin-top:6px">Con el IMEI completo ves también su garantía: cuándo se vendió y cuánto le queda.</div>
    </div>
    <div data-results></div>`;

  const input = root.querySelector('[data-search]');
  const resultsContainer = root.querySelector('[data-results]');

  async function search() {
    const query = input.value.trim();
    if (query.length < MIN_QUERY_LENGTH) {
      resultsContainer.innerHTML = '<div class="empty">Escribe al menos 2 letras o números</div>';
      return;
    }
    const imei = query.replace(/\s/g, '');
    const [found, warranty] = await Promise.all([
      tryApi(`/search?q=${encodeURIComponent(query)}`),
      /^\d{15}$/.test(imei) ? tryApi(`/warranty?imei=${imei}`) : null,
    ]);
    if (!found || input.value.trim() !== query) return; // a newer search is already on its way
    const html = (warranty ? warrantyHtml(warranty) : '') + SECTIONS.map(section => sectionHtml(section, found[section.key] || [])).join('');
    resultsContainer.innerHTML = html || '<div class="empty">No se ha encontrado nada</div>';
  }

  input.addEventListener('input', debounce(search, 300));
  resultsContainer.addEventListener('click', (event) => {
    const row = event.target.closest('[data-url]');
    if (row) location.hash = row.dataset.url;
  });
  setTimeout(() => input.focus(), 30);
  await search();
}
