// Closing the till at the end of the day, from the Caja screen. See src/routes/cash.js for the sums.
import { esc, icon, money, fmtDate, fmtTime, toast, isAdmin, parseMoney, moneyInput, confirmDialog, modal, on, tryApi } from './core.js';

const LAST_CLOSER_KEY = 'closing-last-person';
const OTHER = '__other__';

function differenceText(difference, tolerance) {
  if (Math.abs(difference) <= tolerance) {
    return `<span class="closing-state ok">Cuadra${difference ? ` (${difference > 0 ? 'sobran' : 'faltan'} ${money(Math.abs(difference))}, dentro del margen)` : ''}</span>`;
  }
  return `<span class="closing-state bad">${difference > 0 ? 'Sobran' : 'Faltan'} ${money(Math.abs(difference))}</span>`;
}

// A slim bar at the top of Caja, always in sight, and a notice when a recent day with sales was not closed.
export async function renderClosing({ card, notice, date, onChange }) {
  const info = await tryApi(`/closing?date=${date}`);
  if (!info) return;
  notice.innerHTML = info.unclosed.length ? `
    <div class="notice warn" style="margin-bottom:14px">
      ${icon('warn')} No se cerró la caja ${info.unclosed.length === 1 ? 'del' : 'de los días'} ${info.unclosed.map(day => `<a href="#/caja?fecha=${day}">${fmtDate(day).slice(0, 5)}</a>`).join(', ')}.
      ${isAdmin() ? 'Puedes cerrarla ahora desde ese día.' : 'Avisa a un administrador.'}
    </div>` : '';

  const closing = info.closing;
  card.innerHTML = closing ? `
    <div class="closing-bar closed">
      <div class="closing-text">
        <b>${icon('check')} Caja cerrada</b> por ${esc(closing.closed_by)} a las ${esc(fmtTime(closing.created_at))}
        · se llevó <b>${money(closing.taken)}</b>${closing.expected === undefined ? '' : ` de ${money(closing.expected)} · ${differenceText(closing.difference, info.tolerance)}`}
        ${closing.notes ? `<span class="muted">· ${esc(closing.notes)}</span>` : ''}
      </div>
      ${isAdmin() ? `
        <button class="btn btn-sm" data-edit-closing>Corregir</button>
        <button class="btn btn-sm btn-ghost btn-danger" data-delete-closing>Borrar</button>` : ''}
    </div>` : `
    <div class="closing-bar">
      <div class="closing-text">${info.expected === undefined ? 'Al terminar el día, cierra la caja con los billetes que te llevas.'
        : `Efectivo del día: <b>${money(info.expected)}</b> <span class="muted">(ventas ${money(info.cash_sales)} − gastos del cajón ${money(info.cash_expenses)})</span>`}</div>
      <button class="btn btn-primary btn-sm" data-close-till>${icon('check')} Cerrar caja</button>
    </div>`;

  const open = () => openClosingDialog(info, onChange);
  card.querySelector('[data-close-till]')?.addEventListener('click', open);
  card.querySelector('[data-edit-closing]')?.addEventListener('click', open);
  card.querySelector('[data-delete-closing]')?.addEventListener('click', async () => {
    if (!await confirmDialog('¿Borrar este cierre? Lo que se llevó dejará de sumarse al efectivo guardado.', { okText: 'Borrar', danger: true })) return;
    if (await tryApi(`/admin/closing/${closing.id}`, { method: 'DELETE' })) { toast('Cierre borrado'); onChange(); }
  });
}

function openClosingDialog(info, onChange) {
  const editing = info.closing;
  let lastCloser = '';
  try { lastCloser = localStorage.getItem(LAST_CLOSER_KEY) || ''; } catch { /* storage unavailable */ }
  const chosen = editing?.closed_by ?? lastCloser;
  const knownName = info.people.includes(chosen);
  const whoField = info.people.length ? `
    <label class="field">¿Quién cierra?
      <select name="who">
        <option value="">Elige…</option>
        ${info.people.map(name => `<option ${name === chosen ? 'selected' : ''}>${esc(name)}</option>`).join('')}
        <option value="${OTHER}" ${chosen && !knownName ? 'selected' : ''}>Otra persona…</option>
      </select>
      <input type="text" name="other" placeholder="Nombre" value="${chosen && !knownName ? esc(chosen) : ''}" ${chosen && !knownName ? '' : 'hidden'}>
    </label>` : `
    <label class="field">¿Quién cierra? <span class="hint">pon los nombres en Ajustes → Cierre de caja para elegirlos de una lista</span>
      <input type="text" name="other" value="${esc(chosen)}" placeholder="Nombre">
    </label>`;
  const counted = editing?.counted || {};

  modal({
    title: editing ? `Corregir el cierre del ${fmtDate(info.date)}` : `Cerrar la caja del ${fmtDate(info.date)}`,
    body: `
      ${info.float_text ? `<div class="notice" style="margin-bottom:12px">${icon('warn')} Antes de contar, deja el fondo: <b>${esc(info.float_text)}</b>.</div>` : ''}
      <form data-closing-form class="settings-grid">
        ${whoField}
        <label class="field">Dinero que te llevas (€) <span class="hint">solo billetes, ya sin el fondo</span>
          <input class="money" name="taken" inputmode="decimal" placeholder="0,00" value="${editing ? moneyInput(editing.taken) : ''}">
        </label>
        <details class="field wide closing-notes-count" ${Object.keys(counted).length ? 'open' : ''}>
          <summary>Contar por billetes</summary>
          <div class="note-grid">
            ${info.note_values.map(value => `
              <label class="note-input"><span>${value} €</span>
                <input type="number" min="0" step="1" inputmode="numeric" data-note="${value}" value="${counted[value] || ''}" placeholder="0">
              </label>`).join('')}
          </div>
        </details>
        <div class="wide closing-comparison" data-comparison></div>
        <label class="field wide">Nota <span class="hint">opcional: un pago del cajón sin apuntar, un billete roto…</span>
          <input type="text" name="notes" value="${esc(editing?.notes || '')}">
        </label>
      </form>`,
    foot: `<button class="btn" data-close>Cancelar</button><button class="btn btn-primary" data-ok>${editing ? 'Guardar' : 'Cerrar caja'}</button>`,
    onMount: (dialog, close) => {
      const form = dialog.querySelector('[data-closing-form]');
      const comparison = dialog.querySelector('[data-comparison]');
      const noteInputs = [...dialog.querySelectorAll('[data-note]')];

      const showComparison = () => {
        const taken = parseMoney(form.elements.taken.value);
        const expected = editing ? editing.expected : info.expected;
        if (expected === undefined || !Number.isFinite(taken)) { comparison.innerHTML = ''; return; }
        comparison.innerHTML = `Esperado <b>${money(expected)}</b> · te llevas <b>${money(taken)}</b> · ${differenceText(Math.round((taken - expected) * 100) / 100, info.tolerance)}`;
      };
      // Counting note by note fills in the total.
      on(dialog, 'input', '[data-note]', () => {
        const total = noteInputs.reduce((sum, input) => sum + (parseInt(input.value, 10) || 0) * Number(input.dataset.note), 0);
        form.elements.taken.value = total ? moneyInput(total) : '';
        showComparison();
      });
      form.elements.taken.addEventListener('input', showComparison);
      form.elements.who?.addEventListener('change', () => {
        form.elements.other.hidden = form.elements.who.value !== OTHER;
        if (!form.elements.other.hidden) form.elements.other.focus();
      });
      showComparison();

      dialog.querySelector('[data-ok]').onclick = async () => {
        const who = form.elements.who && form.elements.who.value !== OTHER ? form.elements.who.value : form.elements.other.value.trim();
        if (!who) return toast('Elige quién cierra la caja', 'err');
        const taken = parseMoney(form.elements.taken.value);
        if (!Number.isFinite(taken) || taken < 0) return toast('Escribe el dinero que te llevas', 'err');
        const body = {
          date: info.date, closed_by: who, taken, notes: form.elements.notes.value,
          counted: Object.fromEntries(noteInputs.map(input => [input.dataset.note, parseInt(input.value, 10) || 0])),
        };
        const saved = editing
          ? await tryApi(`/admin/closing/${editing.id}`, { method: 'PUT', body })
          : await tryApi('/closing', { method: 'POST', body });
        if (!saved) return;
        try { localStorage.setItem(LAST_CLOSER_KEY, who); } catch { /* storage unavailable */ }
        toast(editing ? 'Cierre corregido' : 'Caja cerrada', 'ok');
        close();
        onChange();
      };
    },
  });
}
