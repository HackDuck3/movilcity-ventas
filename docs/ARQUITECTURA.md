# Arquitectura

Guía para entender y modificar el código. El código (nombres de archivos, funciones, variables y comentarios) está en inglés; los textos que ve el usuario están en español.

## Idea general

Es una aplicación web sin dependencias externas: solo necesita Node.js 22.13 o superior.

- **Servidor** (`server.js` + `src/`): sirve los archivos de `public/` y una API JSON bajo `/api/`. Guarda todo en un único archivo SQLite (`data/ventas.db`).
- **Navegador** (`public/`): JavaScript sin framework ni paso de compilación. Lo que editas es lo que se ejecuta.

## Mapa de carpetas

```
server.js                 Servidor HTTP: archivos estáticos, sesión, permisos y reparto a las rutas
src/
  db.js                   Conexión SQLite, tablas, migraciones y copias de seguridad
  defaults.js             Datos iniciales: productos, tipos de garantía y AJUSTES POR DEFECTO
  settings.js             Leer y guardar ajustes
  customers.js            Reconocer a un cliente por su NIF o teléfono y enlazarlo a sus documentos
  full-backup.js          Copia completa cifrada (tar + gzip + AES-256-GCM) y su lectura
  auth.js                 Contraseñas (scrypt), sesiones y límite de intentos de login
  http.js                 route(), fail() y HttpError
  utils.js                Dinero, fechas y limpieza de textos
  api.js                  Carga todos los archivos de routes/
  routes/
    session.js            Estado, primera instalación, login, logout, mi contraseña
    categories.js         Productos y motivos de gasto
    movements.js          Caja del día, ventas y gastos
    cash.js               Cierre de caja y efectivo guardado
    invoices.js           Tickets, facturas y devoluciones
    repairs.js            Resguardos de reparación
    customers.js          Clientes: listado, ficha con historial y búsqueda para el autocompletado
    stock.js              Stock de móviles
    purchases.js          Compras de móviles de segunda mano a particulares
    search.js             Buscador general
    warranty.js           Todo lo que se sabe de un IMEI: ventas con la garantía que les queda, reparaciones, stock y compra
    stats.js              Cifras del panel del dueño
    panel.js              Cifras del día y del negocio para el panel de casa, de solo lectura y con clave
    telegram.js           Resumen del cierre y aviso de caja sin cerrar por Telegram
    quarter.js            Resumen trimestral para la gestoría y sus CSV (todo, o solo facturas)
    settings.js           Guardar ajustes (con validación)
    users.js              Usuarios
    data.js               Exportar/importar CSV, descargar la base de datos y empezar de cero
    backup.js             Copia completa cifrada: descarga y recogida con token
    notices.js            Comunicados (políticas, tarifas, avisos)
    files.js              Archivos de la tienda
public/
  index.html              Página única
  css/app.css             Todos los estilos
  js/
    app.js                Arranque, login, menú y navegación
    core.js               Cliente de la API, formato de dinero/fechas, iconos, modales, avisos
    invoice.js            Plantillas imprimibles: factura A4 y ticket térmico (58 u 80 mm)
    repair-receipt.js     Resguardo de reparación: folio A4 apaisado con dos copias, o ticket térmico
    qr.js                 Generador de códigos QR (sin librerías)
    customer-picker.js    Sugerencias de clientes al escribir nombre, NIF o teléfono
    notice.js             Comunicado imprimible y el marcado sencillo de su texto (#, -, |, **)
    purchase-contract.js  Contrato imprimible de compra de segunda mano (dos copias A4)
    delivery-note.js      Lee el texto de un albarán de proveedor (modelo, RAM, almacenamiento, IMEIs y precio)
    labels.js             Etiquetas de precio del escaparate y la hoja A4 donde se imprimen
    closing.js            Barra y ventana del cierre de caja (en Caja)
    telegram-settings.js  Pestaña de Ajustes para conectar el bot de Telegram
    memory-sizes.js       Casillas de RAM y almacenamiento con botones de medidas (Stock y Compras)
    imei.js               Comprobar un IMEI (15 cifras y dígito de control) y campos IMEI para el lector de códigos
    price-memory.js       Último precio de venta de cada modelo, para reutilizarlo
    movement-form.js      Formulario de venta/gasto
    charts.js             Gráficos SVG
    views/                Una pantalla por archivo
      cash-register.js    Caja
      saved-cash.js       Efectivo guardado
      dashboard.js        Panel
      invoices.js         Tickets y facturas (listado, detalle y editor)
      repairs.js          Reparaciones (listado, detalle y editor)
      customers.js        Clientes
      quarter.js          Pestaña "Trimestre" del panel
      stock.js            Stock de móviles
      stock-count.js      Recuento de stock con el lector o a mano
      purchases.js        Compras de segunda mano
      notices.js          Comunicados
      search.js           Buscar en todo
      movements.js        Movimientos
      files.js            Archivos
      settings.js         Ajustes
scripts/                  demo-data.js, reset-password.js, release.sh, fetch-backup.sh, fetch-backup.ps1, restore-backup.js
test/api.test.js          Prueba de la API de principio a fin
atik-movilcity/           Paquete de la app para la tienda comunitaria de Umbrel
```

## Cómo viaja una petición

1. El navegador llama a `api('/invoices', { method: 'POST', body })` (`public/js/core.js`).
2. `server.js` busca la ruta, lee la cookie de sesión y comprueba el nivel de acceso de la ruta.
3. Se ejecuta el *handler* de la ruta, que valida los datos y usa `db.js` para leer o escribir.
4. Lo que devuelve el handler se envía como JSON. Si algo no es válido, el handler llama a `fail(400, 'mensaje')` y el navegador muestra ese mensaje.

Una ruta se declara así:

```js
route('POST', '/api/admin/users', 'admin', ({ body, user, params, query }) => {
  // ...
  return { ok: true };
});
```

El tercer argumento es el acceso: `'public'` (sin sesión), `'user'` (cualquier usuario) o `'admin'`.

**Los permisos se aplican siempre en el servidor.** El navegador solo oculta botones; quien decide qué datos recibe un trabajador es la ruta (ver `routes/movements.js`).

## Convenciones

| Tema | Regla |
|---|---|
| Dinero | En la base de datos, **céntimos** (enteros). En la API y el navegador, **euros**. La conversión se hace en las rutas con `cents()` y `euros()` de `utils.js`. |
| Fechas | Texto `AAAA-MM-DD` en hora local. "Hoy" lo decide el servidor. |
| Precios | Siempre con IVA incluido. El desglose (base + IVA) solo se calcula al imprimir. |
| Borrados | Los movimientos no se borran: se marcan con `deleted_at`. Las facturas se anulan con `voided`. |
| Ajustes | Cada grupo (`shop`, `invoice`, `permissions`…) es una fila JSON en la tabla `settings`, fusionada con los valores de `defaults.js`. |

## Modelo de datos

| Tabla | Contenido |
|---|---|
| `users`, `sessions` | Usuarios (rol `admin` o `worker`) y sesiones abiertas |
| `settings` | Ajustes, una fila por grupo |
| `categories` | Productos (`kind = 'sale'`) y motivos de gasto (`kind = 'expense'`). Cada producto tiene su `warranty` por defecto |
| `movements` | Una fila por venta o gasto |
| `customers` | Clientes. Los documentos guardan su propia copia de los datos con los que se emitieron y apuntan aquí con `customer_id` |
| `invoices` | Tickets (`kind = 'ticket'`) y facturas (`kind = 'factura'`). Las líneas van en `items` como JSON. Una devolución es otra fila, con `rectifies_id` y cantidades y totales en negativo |
| `repairs` | Resguardos de reparación: cliente, terminal, averías, importe, señal, coste de la pieza, fecha prevista y estado (`pending` / `collected`; con `ready_at` relleno está lista para recoger) |
| `devices` | Móviles en stock: coste, precio previsto y, al venderse, la venta (`movement_id`) |
| `purchases` | Compras de segunda mano: vendedor, móvil, precio y la foto del DNI (el archivo está en `data/id-documents/`) |
| `notices` | Comunicados: título, subtítulo y texto con marcado sencillo |
| `files` | Datos de los archivos subidos; el contenido está en `data/files/` |

El esquema completo, comentado, está al principio de `src/db.js`.

### Garantías e IVA en un documento

- Los tipos de garantía viven en el ajuste `invoice.warranties` (`[{ name, text }]`).
- Cada producto guarda el nombre de su garantía por defecto. En el editor, al escribir una línea que empieza por el nombre de un producto se propone esa garantía.
- Al guardar, el servidor copia el **texto** de la garantía dentro de cada línea (`warranty_text`). Así, cambiar un texto en Ajustes no altera documentos ya emitidos.
- Cada documento guarda `show_vat`: si se imprime el desglose de IVA o solo el total.

### Un ticket, una venta por línea

- Al guardar un ticket o factura marcando "Registrar en caja", cada línea se apunta como una venta propia, con su producto y su beneficio (`register.lines` en `POST /api/invoices`). `movements.invoice_line` guarda a qué línea corresponde.
- El descuento del documento se reparte entre las líneas en proporción a su importe y sale del beneficio de cada una.
- Los documentos anteriores a este cambio tienen una única venta con `invoice_line` vacío; las devoluciones entienden los dos casos.

### Clientes

- No hay que darlos de alta: `rememberCustomer()` (`src/customers.js`) crea o completa la ficha al guardar una factura o una reparación que lleve NIF o teléfono. Un nombre solo no basta para distinguir a dos personas.
- Se reconoce por NIF y, si no, por teléfono; el mismo teléfono con otro NIF es otra persona.

### Devoluciones

- `POST /api/invoices/:id/refund` crea el documento rectificativo en su propia serie (`invoice.refund_prefix`). Cada línea guarda el índice de la línea original (`line`) y la cantidad en negativo, y así se sabe cuántas unidades quedan por devolver.
- El dinero sale de caja como ventas con importe y beneficio negativos, una por línea devuelta y con el producto de esa línea. Las sumas bajan solas; los recuentos de ventas ignoran los importes negativos.

### Copia completa cifrada

- La contraseña y el token viven en la fila `secret:backup` de `settings`, fuera de `DEFAULT_SETTINGS`, porque los ajustes normales se envían a todos los usuarios.
- `GET /api/backup/full` es pública y solo comprueba el token: lo que entrega ya va cifrado. La guía de uso es [COPIAS.md](COPIAS.md).

### Etiquetas del escaparate

- `public/js/labels.js` dibuja cada etiqueta en milímetros con uno de los tres diseños de `LABEL_TEMPLATES` (`band`, `stamp`, `pill`) y las coloca en hojas A4 que se imprimen con `printDocument()`. Las mismas funciones dan la vista previa de *Ajustes → Etiquetas*, así que lo que se ve es lo que sale.
- El diseño es el ajuste `labels` (diseño, letra, tres colores, tamaños en mm y si van pegadas). Las letras son del sistema (`LABEL_FONTS`) para imprimir sin descargar nada.
- *Pegadas*: sin hueco ni esquinas redondeadas, con una línea discontinua para cortar varias a la vez. Sin esa opción van separadas 3 mm.
- En *Stock* se eligen móviles con las casillas (o todos los que se ven), o uno con su botón de etiqueta. La selección se guarda en el navegador (`localStorage`, clave `stock-label-selection`): sobrevive a búsquedas nuevas, a otras pantallas y a recargar, hasta que se imprime o se vacía. Con un solo móvil en pantalla, Intro en el buscador lo elige y vacía la casilla para el siguiente.
- El stock se carga entero una vez y se busca en el navegador (`matchesSearch()` en `views/stock.js`), así que escribir no espera al servidor. Los vendidos sí se buscan en el servidor.
- Tras imprimir, la app pregunta si las etiquetas han salido bien y, si es así, las marca (`devices.label_printed_at`, `POST /api/stock/labels-printed`). La marca se borra sola si cambia la marca, el modelo, la memoria o el precio. El botón *Sin etiqueta* enseña los que faltan. Si a alguno le falta el precio de venta, el administrador lo escribe en ese momento y se guarda en el móvil; un trabajador solo ve cuáles faltan.
- La RAM y el almacenamiento son columnas de `devices` (`ram`, `storage`). `splitMemory()` de `delivery-note.js` los separa del modelo al leer un albarán y, para los móviles guardados antes, al imprimir su etiqueta (sin cambiar lo guardado).
- Un número solo en RAM o almacenamiento se guarda con su unidad: «4» → «4 GB», y en almacenamiento «1» o «2» → «1 TB»/«2 TB» (`memorySize()` en `src/utils.js`; la pantalla hace lo mismo al salir de la casilla). Debajo de cada casilla hay botones con las medidas típicas (`public/js/memory-sizes.js`). Las mismas casillas están en la compra de segunda mano, que guarda la RAM y el almacenamiento en el contrato y en el móvil que pasa al stock.
- *Añadir albarán* (`parseDeliveryNote()` en `delivery-note.js`): por cada línea lee marca y modelo, los IMEI (15 cifras) y los importes que siguen, con o sin «€». El primero es el coste; un segundo importe es el precio de venta salvo que sea el total de la línea (coste × unidades), y las palabras *compra/coste* y *pvp/venta* delante lo dejan claro. Sin precio de venta escrito se propone el último del mismo modelo. Si falta algún coste, la ventana lo marca en rojo antes de enviar.
- *Etiquetas de otros productos* (portátiles, tablets, accesorios…) se escriben a mano con dos detalles libres y no se guardan.

### Recuento, garantía, precios y lector de códigos

- **Recuento de stock** (`#/stock/recuento`): se lee o escribe el IMEI de cada móvil de la tienda. El progreso se guarda en el navegador (`localStorage`, clave `stock-count`) hasta pulsar *Empezar de nuevo*. Lo que no está en el stock se apunta aparte, diciendo si consta como vendido; desde ahí se puede añadir al stock (`#/stock?nuevo=IMEI` abre la ventana con el IMEI puesto).
- **Garantía por IMEI**: `GET /api/warranty?imei=` busca el IMEI en las líneas de tickets y facturas (sin anulados ni devoluciones), en las ventas del stock sin ticket y en las reparaciones recogidas. La duración se saca del texto de la garantía que se copió en la línea al vender («3 años», «3 meses», «15 días»), así que cambiar los textos en Ajustes no altera lo ya vendido. En *Buscar*, un IMEI completo muestra esta ficha arriba.
- **Último precio de un modelo**: `GET /api/admin/stock/recent-prices` da el último precio de venta de cada marca, modelo y memoria. El navegador los compara sin colores ni espacios (`modelKey()` en `price-memory.js`), así un A17 negro y uno azul comparten precio. La app nunca calcula un precio: solo recuerda el que se puso.
- **Lector de códigos de barras**: funciona como un teclado que escribe el número y pulsa Intro. En los campos IMEI (`attachImeiField()`), Intro pasa al campo siguiente en lugar de enviar el formulario, y un aviso dice si el número no es un IMEI (por ejemplo, el código de producto de la caja).

### Cierre de caja y efectivo guardado

- **Un cierre al día para toda la tienda** (`cash_closings`, único por fecha). Se cuentan solo billetes, ya sin el fondo que se queda en los cajones, así que lo que se escribe es lo que se lleva. Se compara con `cashOfDay()`: ventas en efectivo (o sin forma de pago) menos gastos en efectivo **del cajón**. Una diferencia dentro de `closing.tolerance` cuenta como que cuadra, porque las monedas no se cuentan.
- La cuenta del trabajador puede cerrar la caja de hoy; quién cierra se elige de `closing.people`, porque varias personas comparten esa cuenta. Solo un administrador corrige o borra un cierre, y al corregirlo se recalcula lo esperado.
- El trabajador cierra a ciegas: no ve lo esperado ni la diferencia, antes ni después, salvo que tenga los permisos de ver lo vendido y todos los gastos del día. Si viera lo esperado, restándolo del efectivo vendido sacaría los gastos.
- El aviso de días sin cerrar solo mira los días con ventas desde el primer cierre hecho en la app.
- Los gastos en efectivo guardan de dónde sale el dinero (`movements.cash_source`: `drawer` o `jar`). En el navegador se eligen con `expensePaymentChoices()` de `core.js`: «Efectivo del cajón» o «Efectivo guardado». Cualquiera puede elegir las dos, porque los pedidos grandes se pagan con el dinero guardado; la cuenta de «Efectivo guardado» sí es solo para administradores.
- **Efectivo guardado** (`GET /api/admin/cash-account`) se calcula al leerlo: cierres (+), gastos pagados con efectivo guardado (−) y los apuntes a mano de `cash_entries` (ingreso en el banco, sacar, meter, ajuste al contar). Así nunca se desincroniza con la caja.

### Avisos por Telegram

- `routes/telegram.js` manda dos mensajes al Telegram del dueño: el resumen del día al cerrar la caja (escucha el evento `closed` de `closingEvents`, en `cash.js`) y un aviso si a la hora elegida (22:30 por defecto) hay ventas hoy y nadie ha cerrado. El aviso se comprueba cada minuto y sale una sola vez al día.
- Solo van totales: quién cerró, lo que se llevó frente a lo esperado, ventas por forma de pago, beneficio, gastos, el mismo día de la semana pasada, el saldo de Efectivo guardado y las reparaciones listas. Nunca clientes, teléfonos ni IMEI.
- El token del bot y el chat se guardan en la fila `secret:telegram` de `settings`, fuera de los ajustes normales, que recibe cualquier usuario. El token nunca vuelve al navegador.
- Para conectarlo: se pega el token de BotFather (se comprueba con `getMe`), se escribe al bot desde el móvil y «Ya le he escrito» toma el último chat privado de `getUpdates`.
- Las pruebas no tocan Telegram: `TELEGRAM_API_URL` apunta a un servidor falso y `TELEGRAM_CHECK_INTERVAL_MS` acorta la espera del aviso.

### Panel de casa

- `GET /api/panel/hoy` es pública y solo comprueba la cabecera `X-Panel-Clave`. Devuelve los totales de hoy (ventas, importe, beneficio, ticket medio), los del mismo día de la semana pasada, si hoy es el mejor de ese día de la semana en el mes, y cuántas reparaciones hay pendientes y listas para recoger. Solo números: nunca nombres ni datos de clientes.
- `GET /api/panel/negocio?periodo=hoy|7|30|365` (por defecto 30), con la misma clave, alimenta la pantalla «Negocio»: totales del periodo frente al anterior (hoy se compara con el mismo día de la semana pasada), la serie por día (por mes en el de 12 meses), ventas por hora y por día de la semana, categorías, formas de pago, gastos del negocio sin los personales, el mes en curso frente a los mismos días del anterior y, si el módulo de stock está activo, los móviles en stock y los que llevan 30 días o más. Solo números y nombres de categorías, marca y modelo: nunca clientes, teléfonos, NIF, IMEI, descripciones ni empleados.
- La clave la genera el administrador en *Ajustes → Datos y copias* (`POST /api/admin/panel/key`) y se ve una sola vez: en la fila `secret:panel` de `settings` solo se guarda su SHA-256, que se compara en tiempo constante. `DELETE /api/admin/panel/key` la revoca.
- Los fallos cuentan en el mismo límite de intentos que el login (`src/auth.js`), con un nombre propio para no bloquear a ningún usuario.
- Las cifras salen de `totalsFor()` (`routes/stats.js`) y los estados de reparación de `STAGE_CONDITIONS` (`routes/repairs.js`), así que coinciden con el panel del dueño.

### Diseños de la factura

- `invoice.js` construye los bloques de la factura una sola vez (`a4Blocks`: tienda, título, cliente, líneas, totales, pie) y cada diseño de `A4_DESIGNS` solo los coloca de otra forma.
- El ajuste `invoice.layout` elige el diseño (`sidebar`, `banner` o `classic`); el aspecto de cada uno está en la sección *A4 designs* de `app.css`.
- El contrato (`purchase-contract.js`) tiene sus propias colocaciones, `CONTRACT_DESIGNS`, con las mismas clases. El resguardo de reparación solo toma los colores y una cabecera, porque cada copia es un A5.
- `documentDesign()` y `documentColors()` de `invoice.js` dan a todas las plantillas el diseño y los colores elegidos.
- Para añadir un diseño: una entrada en `A4_DESIGNS`, sus estilos `.layout-nombre` y la opción en `SCHEMAS.documentos` de `views/settings.js`.
- Las paletas de *Ajustes → Apariencia* (`PALETTES` en `views/settings.js`) guardan a la vez los colores de la app (`appearance`) y los de los documentos (`invoice.color_*`).

## Cómo está escrita una pantalla

Todas las pantallas de `public/js/views/` siguen el mismo patrón:

1. **Funciones pequeñas que devuelven HTML** (`movementsTable()`, `kpiCard()`…). Reciben datos y devuelven texto; no tocan la página.
2. **Una función `render…` por pantalla**, que pinta el HTML, guarda el estado en variables locales (`let date`, `let movements`) y define las acciones (`load()`, `save()`, `deleteMovement()`…).
3. **Los eventos al final**, con `on(root, 'click', '[data-edit]', …)`. Los elementos se localizan por atributos `data-…`, nunca por clases de estilo.

Tres ayudas de `core.js` aparecen en todas partes:

| Función | Para qué |
|---|---|
| `on(root, tipo, selector, fn)` | Escuchar un evento en cualquier elemento que cumpla el selector, aunque se pinte después |
| `reloadView()` | Volver a pintar la pantalla actual desde cero tras un cambio. **No llames a la función `render…` otra vez sobre el mismo contenedor**: los eventos se duplicarían |
| `tryApi(ruta, opciones)` | Llamar a la API mostrando el error como aviso; devuelve `undefined` si falla |
| `esc(texto)` | Escapar cualquier dato antes de meterlo en HTML. **Obligatorio** con todo lo que escribe un usuario |

### Tamaños de pantalla

- **Ordenador** (más de 1100 px): menú lateral completo. **Pantalla mediana** (821–1100 px): el menú lateral se queda en iconos. **Móvil** (820 px o menos): barra de abajo con cuatro accesos y «Más»; para los administradores son Caja, Panel, Reparaciones y Buscar (`ADMIN_MOBILE_BAR_PREFERENCE` en `app.js`).
- Las tablas con la clase `cards` se convierten en fichas en el móvil (700 px o menos). Cada celda dice qué es: `m-main` (primera línea, a la izquierda), `m-amount` (primera línea, a la derecha), `m-check`, `m-actions` y `m-hide` (no se ve en el móvil). El resto va debajo en pequeño, con `data-m` como rótulo (`data-m="Beneficio"`). Para una tabla nueva basta con la clase y esas marcas; en el ordenador no cambia nada.
- En pantallas táctiles las casillas usan letra de 16 px: con menos, el iPhone amplía la página al tocarlas.
- En el móvil las ventanas salen desde abajo, con los botones siempre a la vista, y los filtros de Movimientos se pliegan (`details.collapsible-filters`).

## Dónde tocar para…

| Quiero… | Archivo |
|---|---|
| Cambiar el diseño de la factura o del ticket | `public/js/invoice.js` y la sección *invoices* de `public/css/app.css` |
| Cambiar el resguardo de reparación | Textos: *Ajustes → Reparaciones*. Diseño: `public/js/repair-receipt.js` y la sección *repairs* de `app.css` |
| Añadir un ajuste | `DEFAULT_SETTINGS` en `src/defaults.js` y una sección de `SCHEMAS` en `public/js/views/settings.js` (el formulario se genera solo) |
| Añadir una pestaña de Ajustes | `TAB_GROUPS` en `public/js/views/settings.js`, más su entrada en `SCHEMAS` o en `CUSTOM_TABS` |
| Que una tabla se vea bien en el móvil | Clase `cards` y las marcas `m-…` de sus celdas (ver *Tamaños de pantalla*) |
| Cambiar cómo buscan los buscadores | `searchFilter()` en `src/utils.js`: cada palabra puede estar en cualquier columna de texto (marca, modelo…), también sin espacios («iphone13»), y los números (IMEI, teléfono, n.º) se buscan enteros. En el navegador, `latestRequest()` de `core.js` descarta las respuestas que llegan tarde |
| Añadir una pantalla | Crear `public/js/views/mi-vista.js` y registrarla en `ROUTES` de `public/js/app.js`, indicando su grupo del menú |
| Añadir una ruta a la API | El archivo correspondiente de `src/routes/` (o uno nuevo, añadiéndolo en `src/api.js`) |
| Añadir una columna a una tabla | El `CREATE TABLE` y la función `migrate()` de `src/db.js` (la migración actualiza las bases de datos ya existentes) |
| Cambiar los productos o garantías iniciales | `src/defaults.js` (solo afecta a instalaciones nuevas) |

## Probar un cambio

```bash
npm run demo     # app con datos de ejemplo en http://localhost:3001 (admin / admin123)
npm test         # arranca el servidor con una base de datos temporal y recorre los flujos principales
```

`npm test` cubre la API (login, permisos, caja, tickets y facturas, devoluciones, reparaciones, clientes, resumen trimestral, copia cifrada, ajustes, CSV, archivos). **No cubre las pantallas**: después de tocar algo en `public/`, compruébalo a mano en la demo.

## Publicar una versión

```bash
bash scripts/release.sh 1.2.0
```

El script ejecuta las pruebas, cambia el número de versión, hace commit, crea la etiqueta `v1.2.0` y lo sube. GitHub Actions construye la imagen Docker (3-5 min) y Umbrel ofrece **Update**. Los datos no se pierden al actualizar: están fuera del contenedor y `migrate()` adapta la base de datos.

## Lo que sigue en español, y por qué

- **Textos de la interfaz y mensajes de error**: los lee el usuario.
- **Direcciones de la app** (`#/caja`, `#/facturas/nueva`…): se ven en la barra del navegador.
- **Valores ya guardados**: `kind = 'factura'`, el archivo `ventas.db` y las cabeceras del CSV. Cambiarlos obligaría a convertir las bases de datos existentes.
