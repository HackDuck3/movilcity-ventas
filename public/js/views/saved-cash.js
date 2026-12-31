// The cash taken from the tills every night, read like a bank statement: what came in, what went out
// and the balance after each entry. Admins only.
import { esc, icon, money, fmtDate, today, toast, parseMoney, moneyInput, confirmDialog, modal, on, tryApi } from '../core.js';

const KINDS = {
  closing: { label: 'Cierre de caja', tone: 'in' },
  expense: { label: 'Gasto pagado', tone: 'out' },
  deposit: { label: 'Ingreso en el banco', tone: 'out' },
  withdrawal: { label: 'Sacado', tone: 'out' },
  income: { label: 'Metido', tone: 'in' },
  adjustment: { label: 'Ajuste al contar', tone: 'adjust' },
};
// Buttons that add an entry by hand: [kind, button text, default concept].
const ACTIONS = [
  ['deposit', 'Ingresar en el banco', 'Ingreso en el banco'],
  ['withdrawal', 'Sacar dinero', ''],
  ['income', 'Meter dinero', ''],
];

function entryRow(entry, tolerance) {
  const kind = KINDS[entry.kind];
  const link = entry.kind === 'closing' ? `#/caja?fecha=${entry.date}` : entry.kind === 'expense' ? `#/caja?fecha=${entry.date}` : '';
  const closingState = entry.kind === 'closing' && entry.difference !== undefined
    ? `<div class="desc">${entry.balanced ? 'cuadró' : `${entry.difference > 0 ? 'sobraron' : 'faltaron'} ${money(Math.abs(entry.difference))}`}</div>` : '';
  return `
    <tr>
      <td class="num muted">${fmtDate(entry.date)}</td>
      <td class="m-main"><span class="ledger-kind ${kind.tone}">${kind.label}</span>
        ${entry.concept && entry.concept !== kind.label ? `<div class="desc">${esc(entry.concept)}</div>` : ''}${closingState}</td>
      <td class="r num m-amount ${entry.amount < 0 ? 'neg' : 'pos'}"><b>${entry.amount > 0 ? '+' : ''}${money(entry.amount)}</b></td>
      <td class="r num muted" data-m="Saldo">${money(entry.balance)}</td>
      <td class="m-actions"><div class="row-actions">
        ${link ? `<a class="btn btn-ghost btn-icon" href="${link}" title="Ver el día en Caja">${icon('eye')}</a>` : ''}
        ${entry.id ? `<button class="btn btn-ghost btn-icon btn-danger" data-delete-entry="${entry.id}" title="Borrar">${icon('trash')}</button>` : ''}
      </div></td>
    </tr>`;
}

export async function savedCashView(root) {
  root.innerHTML = `
    <div class="page-head">
      <div><h1>Efectivo guardado</h1><div class="sub">Lo que os lleváis de las cajas cada noche, con lo que entra y lo que sale</div></div>
      <span class="spacer"></span>
      ${ACTIONS.map(([kind, text]) => `<button class="btn" data-add-entry="${kind}">${text}</button>`).join('')}
      <button class="btn btn-primary" data-adjust>${icon('check')} Contar y ajustar</button>
    </div>
    <div data-balance></div>
    <div class="card"><div class="table-wrap" data-entries><div class="empty">Cargando…</div></div></div>`;

  let account = null;

  async function load() {
    account = await tryApi('/admin/cash-account');
    if (!account) return;
    root.querySelector('[data-balance]').innerHTML = `
      <div class="kpis"><div class="kpi saved-balance">
        <div class="label">${icon('wallet')} Saldo</div>
        <div class="value">${money(account.balance)}</div>
        <div class="foot">Los cierres de caja suman solos; los gastos pagados con efectivo guardado restan solos.</div>
      </div></div>`;
    root.querySelector('[data-entries]').innerHTML = account.entries.length ? `
      <table class="t cards">
        <thead><tr><th>Fecha</th><th>Concepto</th><th class="r">Importe</th><th class="r">Saldo</th><th></th></tr></thead>
        <tbody>${account.entries.map(entry => entryRow(entry, account.tolerance)).join('')}</tbody>
      </table>` : `<div class="empty">Aún no hay movimientos. Empieza con <b>Contar y ajustar</b> para poner el dinero que tenéis guardado ahora.</div>`;
  }

  function openEntryDialog(kind) {
    const [, title, concept] = ACTIONS.find(([candidate]) => candidate === kind);
    modal({
      title,
      body: `
        <form data-entry-form class="settings-grid">
          <label class="field">Importe (€)<input class="money" name="amount" inputmode="decimal" placeholder="0,00"></label>
          <label class="field">Fecha<input type="date" name="date" value="${today()}" max="${today()}"></label>
          <label class="field wide">Concepto<input type="text" name="concept" value="${esc(concept)}" placeholder="${kind === 'withdrawal' ? 'Para qué se saca' : 'De dónde viene'}"></label>
        </form>
        ${kind === 'withdrawal' ? '<div class="hint" style="margin-top:10px">Si es un gasto de la tienda (un proveedor, un sueldo…), mejor apúntalo en Caja → Añadir gasto con «Efectivo guardado»: así cuenta también como gasto.</div>' : ''}`,
      foot: `<button class="btn" data-close>Cancelar</button><button class="btn btn-primary" data-ok>Guardar</button>`,
      onMount: (dialog, close) => {
        dialog.querySelector('[data-ok]').onclick = async () => {
          const fields = dialog.querySelector('[data-entry-form]').elements;
          const amount = parseMoney(fields.amount.value);
          if (!Number.isFinite(amount) || amount <= 0) return toast('Escribe el importe', 'err');
          const saved = await tryApi('/admin/cash-account', { method: 'POST', body: { kind, amount, date: fields.date.value, concept: fields.concept.value } });
          if (!saved) return;
          toast('Apuntado', 'ok');
          close();
          load();
        };
      },
    });
  }

  function openAdjustDialog() {
    modal({
      title: 'Contar y ajustar',
      body: `
        <p style="margin-top:0">Cuenta el efectivo guardado y escribe cuánto hay. Si no coincide con el saldo, se apunta la diferencia como ajuste.</p>
        <form data-adjust-form class="settings-grid">
          <label class="field">Hay de verdad (€)<input class="money" name="balance" inputmode="decimal" placeholder="0,00"></label>
          <div class="field">Saldo en la app<div class="num" style="font-size:20px;font-weight:700">${money(account?.balance || 0)}</div></div>
        </form>`,
      foot: `<button class="btn" data-close>Cancelar</button><button class="btn btn-primary" data-ok>Ajustar</button>`,
      onMount: (dialog, close) => {
        dialog.querySelector('[data-ok]').onclick = async () => {
          const balance = parseMoney(dialog.querySelector('[name=balance]').value);
          if (!Number.isFinite(balance) || balance < 0) return toast('Escribe cuánto hay', 'err');
          const saved = await tryApi('/admin/cash-account', { method: 'POST', body: { kind: 'adjustment', balance } });
          if (!saved) return;
          toast(saved.unchanged ? 'Coincide: no hay nada que ajustar' : 'Ajustado', 'ok');
          close();
          load();
        };
      },
    });
  }

  on(root, 'click', '[data-add-entry]', (button) => openEntryDialog(button.dataset.addEntry));
  on(root, 'click', '[data-adjust]', openAdjustDialog);
  on(root, 'click', '[data-delete-entry]', async (button) => {
    if (!await confirmDialog('¿Borrar este movimiento?', { okText: 'Borrar', danger: true })) return;
    if (await tryApi(`/admin/cash-account/${button.dataset.deleteEntry}`, { method: 'DELETE' })) { toast('Borrado'); load(); }
  });

  await load();
}
