// Settings tab to connect a Telegram bot: paste the token from BotFather, write to the bot, pick up the chat.
import { esc, toast, confirmDialog, on, tryApi } from './core.js';

const STEPS = `
  <ol class="telegram-steps">
    <li>En Telegram, busca <b>@BotFather</b> (el que tiene la marca azul), pulsa <b>Iniciar</b> y escribe <code>/newbot</code>.</li>
    <li>Ponle un nombre, por ejemplo <i>Caja Movil City</i>, y un usuario que acabe en <i>bot</i>, por ejemplo <i>cajamovilcity_bot</i>.</li>
    <li>Te contesta con un <b>token</b> largo, del tipo <code>123456789:AAH…</code>. Cópialo entero y pégalo aquí.</li>
  </ol>`;

export async function renderTelegram(body) {
  body.innerHTML = '<div class="card card-pad" style="max-width:900px" data-telegram></div>';
  const card = body.querySelector('[data-telegram]');

  function render(status) {
    const botLink = status.bot_name ? `<a href="https://t.me/${esc(status.bot_name)}" target="_blank" rel="noopener">@${esc(status.bot_name)}</a>` : '';
    let step;
    if (!status.has_bot) {
      step = `
        ${STEPS}
        <div class="row" style="gap:10px;align-items:flex-end">
          <label class="field" style="flex:1 1 320px;margin:0">Token del bot
            <input data-telegram-token autocomplete="off" spellcheck="false" placeholder="123456789:AAH…"></label>
          <button class="btn btn-primary" data-telegram-save-token>Guardar token</button>
        </div>`;
    } else if (!status.connected) {
      step = `
        <p>Bot ${botLink} guardado. Ahora ábrelo en Telegram desde el móvil que quieres que reciba los avisos y pulsa <b>Iniciar</b>.
        Cuando lo hayas hecho, pulsa aquí:</p>
        <div class="row" style="gap:10px">
          <button class="btn btn-primary" data-telegram-connect>Ya le he escrito</button>
          <button class="btn" data-telegram-remove>Empezar de nuevo</button>
        </div>`;
    } else {
      step = `
        <p class="closing-state ok" style="margin-top:0">✓ Conectado: los mensajes llegan a <b>${esc(status.chat_name || 'tu Telegram')}</b> desde ${botLink}.</p>
        <div class="row" style="gap:10px;align-items:flex-end;margin-bottom:14px">
          <label class="field" style="margin:0">Avisar si la caja sigue sin cerrar a las
            <input type="time" data-telegram-time value="${esc(status.reminder_time)}" style="width:auto"></label>
          <button class="btn" data-telegram-save-time>Guardar hora</button>
        </div>
        <div class="row" style="gap:10px">
          <button class="btn" data-telegram-test>Mandar un mensaje de prueba</button>
          <button class="btn btn-danger" data-telegram-remove>Desconectar</button>
        </div>`;
    }
    card.innerHTML = `
      <h3 style="margin-top:0">Avisos por Telegram</h3>
      <p class="muted" style="margin-top:0">
        Al cerrar la caja te llega un resumen del día: quién cerró y cuánto se llevó, las ventas en efectivo, tarjeta y Bizum,
        el beneficio, los gastos y cuánto queda en Efectivo guardado. Y si a la hora que elijas hay ventas pero nadie ha cerrado, te avisa.
        Solo van totales: nunca clientes, teléfonos ni IMEI.
      </p>
      ${step}`;
  }

  async function act(path, options, message) {
    const status = await tryApi(path, options);
    if (status) {
      render(status);
      if (message) toast(message, 'ok');
    }
    return status;
  }

  on(card, 'click', '[data-telegram-save-token]', () => act('/admin/telegram/token', { method: 'POST', body: { token: card.querySelector('[data-telegram-token]').value } }));
  on(card, 'click', '[data-telegram-connect]', () => act('/admin/telegram/connect', { method: 'POST' }, 'Conectado: mira tu Telegram'));
  on(card, 'click', '[data-telegram-save-time]', () => act('/admin/telegram', { method: 'PUT', body: { reminder_time: card.querySelector('[data-telegram-time]').value } }, 'Hora guardada'));
  on(card, 'click', '[data-telegram-test]', async () => {
    if (await tryApi('/admin/telegram/test', { method: 'POST' })) toast('Mensaje enviado: mira tu Telegram', 'ok');
  });
  on(card, 'click', '[data-telegram-remove]', async (button) => {
    if (button.classList.contains('btn-danger') && !await confirmDialog('Dejarán de llegarte el resumen y los avisos de la caja.', { okText: 'Desconectar', danger: true })) return;
    act('/admin/telegram', { method: 'DELETE' });
  });

  const status = await tryApi('/admin/telegram');
  if (status) render(status);
}
