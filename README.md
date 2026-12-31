# Movil City · Ventas

Aplicación web para llevar una tienda de telefonía: caja diaria, tickets y facturas, reparaciones, stock de móviles, compras de segunda mano y un panel con los resultados del negocio.

Se instala en un servidor propio (Umbrel, Docker o una Raspberry Pi) y se usa desde el navegador de cualquier ordenador o móvil. No tiene dependencias externas: solo Node.js y un archivo SQLite.

![Panel del negocio](docs/img/panel.jpg)

## Contenido

- [Qué incluye](#qué-incluye)
- [Probarla](#probarla)
- [Instalación](#instalación)
- [Usuarios y permisos](#usuarios-y-permisos)
- [Cómo se calcula el beneficio](#cómo-se-calcula-el-beneficio)
- [Diseño de los documentos](#diseño-de-los-documentos)
- [Lector de códigos de barras](#lector-de-códigos-de-barras)
- [Datos y copias de seguridad](#datos-y-copias-de-seguridad)
- [Avisos legales](#avisos-legales)
- [Desarrollo](#desarrollo)

## Qué incluye

| Sección | Para qué sirve |
|---|---|
| **Caja** | Apuntar ventas y gastos del día en segundos. Se escribe el producto, el precio y el coste o el beneficio; el resto se calcula. Al final del día, el cierre de caja compara los billetes que os lleváis con el efectivo apuntado. |
| **Efectivo guardado** | Lo que se lleva de las cajas cada noche, como el extracto de una cuenta: los cierres suman, los gastos pagados con ese dinero y los ingresos en el banco restan. Cualquiera puede apuntar un gasto pagado con ese dinero; la cuenta solo la ven los administradores. |
| **Avisos por Telegram** | Al cerrar la caja te llega al móvil un resumen del día: lo que se llevó, ventas en efectivo y con tarjeta, beneficio, gastos y cuánto queda en Efectivo guardado. Si a la hora que elijas nadie ha cerrado, te avisa. |
| **Tickets y facturas** | Factura simplificada (ticket) y factura completa, cada una con su numeración. Tres diseños a elegir, garantía por tipo de producto, IVA desglosado opcional, conversión de ticket en factura y devoluciones con su documento rectificativo. |
| **Reparaciones** | De móviles y de portátiles. Resguardo con los datos del equipo, las averías, la fecha prevista, la señal y el coste de la pieza. Seguimiento *en reparación → lista → recogida*, aviso por WhatsApp y cobro en caja al entregar. |
| **Clientes** | Se guardan solos al hacer una factura o una reparación. Al escribir un nombre o un teléfono se rellenan sus datos, y su ficha reúne todo lo que ha comprado y reparado. |
| **Stock** | Alta de cada móvil con su IMEI, su coste, su RAM y su almacenamiento. Al venderlo, el beneficio se calcula solo. Etiquetas de precio a color para el escaparate, de todos los móviles a la vez, de uno solo o de otros productos, en una hoja A4 para recortar. Recuerda el último precio de cada modelo y permite hacer un recuento del stock con un lector de códigos de barras. |
| **Compras** | Compra de móviles usados a particulares, con contrato para firmar, foto del documento de identidad y registro exportable. |
| **Buscar** | Una sola caja para tickets, facturas, reparaciones, stock, compras y movimientos. Con un IMEI completo muestra su garantía: cuándo se vendió y cuánto le queda. |
| **Panel** | Ventas, beneficio y gastos por día, mes o año, comparados con el periodo anterior, y un resumen trimestral para la gestoría, que también saca solo las facturas completas (sin las simplificadas) en un PDF o en un listado CSV. Solo para administradores. |
| **Movimientos** | Historial completo: filtrar, corregir, recuperar borrados y exportar a CSV. |
| **Comunicados** | Políticas, tarifas y avisos de la tienda: se escriben una vez, con títulos, listas y tablas, y se imprimen con el diseño de los demás documentos. |
| **Archivos** | Documentos de la tienda (contratos, albaranes, impuestos) ordenados en carpetas. |
| **Ajustes** | Datos de la tienda, productos, usuarios, permisos, textos de los documentos y copias de seguridad. |

Las secciones que no se usen se desactivan en *Ajustes → Módulos*.

| Factura (diseño de columna lateral) | Resguardo de reparación (dos copias) |
|---|---|
| ![Factura](docs/img/factura.jpg) | ![Resguardo de reparación](docs/img/reparacion.jpg) |

## Probarla

Con [Node.js](https://nodejs.org) 22.13 o superior:

```bash
git clone https://github.com/HackDuck3/movilcity-ventas.git
cd movilcity-ventas
npm run demo
```

Abre <http://localhost:3001>. La demo crea dos meses de ventas inventadas en `data-demo/` con dos usuarios: `admin` / `admin123` (administrador) y `trabajador` / `1234`. Para empezar de cero, borra esa carpeta.

## Instalación

| Dónde | Cómo |
|---|---|
| **Umbrel** | Como app de una tienda comunitaria. Guía paso a paso en [INSTALAR-UMBREL.md](INSTALAR-UMBREL.md). |
| **Docker** | `docker compose up -d` con el [docker-compose.yml](docker-compose.yml) del repositorio. Queda en el puerto 4747. |
| **Raspberry Pi OS, Debian o Ubuntu** | `bash install.sh` instala Node.js si falta y crea un servicio que arranca con el sistema (puerto 3000). |
| **Cualquier ordenador** | `npm start` y abrir <http://localhost:3000>. |

La primera vez que se abre, la aplicación pide crear la cuenta del administrador. Después:

1. *Ajustes → Tienda*: nombre, titular, NIF y dirección. Salen en todos los documentos.
2. *Ajustes → Usuarios*: una cuenta por trabajador, para saber quién apunta cada venta.
3. *Ajustes → Tickets y facturas*: prefijos y próximo número de cada serie.

La impresora de tickets en Windows tiene su propia guía: [docs/IMPRESORA.md](docs/IMPRESORA.md).

> La aplicación no cifra la conexión. Úsala dentro de la red local o a través de una VPN; no abras su puerto directamente a internet.

## Usuarios y permisos

Hay dos tipos de cuenta:

- **Administrador**: ve y configura todo.
- **Trabajador**: usa la caja y las secciones que se le permitan. Nunca ve el panel, los movimientos de otros días fuera de su límite ni los archivos.

En *Ajustes → Permisos* se decide qué ve un trabajador (total vendido, beneficio, gastos del día, días de historial) y qué puede hacer (gastos, tickets, reparaciones, compras, y durante cuántos minutos puede corregir sus apuntes).

Los permisos se comprueban en el servidor: un trabajador no recibe los datos que no puede ver, aunque inspeccione el navegador. Los borrados no eliminan nada; quedan marcados con quién y cuándo, y el administrador puede recuperarlos.

## Cómo se calcula el beneficio

Cada venta guarda su precio y su beneficio. Para no restar dos veces el coste de la mercancía, cada motivo de gasto es de uno de tres tipos:

- **Mercancía** (compra de móviles, fundas, recambios): no resta del beneficio neto, porque su coste ya está descontado en el beneficio de cada venta.
- **Operativo** (alquiler, luz, sueldos): sí resta.
- **Personal** (lo que el dueño saca de la caja para sí o para casa): no resta del beneficio neto, porque no es un coste del negocio, pero sí cuenta en el flujo de caja. Tampoco aparece en el resumen trimestral para la gestoría.

| Indicador | Cálculo | Qué indica |
|---|---|---|
| Beneficio de ventas | Suma del beneficio de cada venta | Lo que deja el producto |
| Beneficio neto | Beneficio de ventas − gastos operativos | Lo que gana el negocio |
| Flujo de caja | Ventas − todos los gastos | El dinero que entra o sale |

## Diseño de los documentos

Los documentos en A4 comparten diseño y colores. Hay tres diseños para elegir en *Ajustes → Apariencia*:

- **Columna lateral de color**: una franja a toda la altura con los datos de la tienda y del cliente, y el documento a la derecha.
- **Cabecera de color**: un bloque de color arriba con la tienda y el título.
- **Clásico**: fondo blanco, tienda a la izquierda y título a la derecha.

La factura, el ticket en A4 y el contrato de compra usan el diseño elegido tal cual. El resguardo de reparación, que lleva dos copias pequeñas por hoja, usa una cabecera de color en lugar de la columna.

Los colores se eligen en la misma pantalla: cada paleta cambia a la vez los de la aplicación y los de los documentos.

## Lector de códigos de barras

No hace falta configurar nada en la aplicación: un lector USB o Bluetooth en modo teclado escribe el número y pulsa Intro, como si lo tecleara alguien. Sirve en el buscador de *Stock*, en el *Recuento*, en *Buscar* y en los campos IMEI.

- Que lea códigos **1D** (los IMEI de las cajas lo son); los **2D** sirven además para códigos QR.
- Que funcione en **modo teclado (HID)** y termine cada lectura con **Intro**, que es lo habitual de fábrica.
- En la caja hay varios códigos: lee el que pone **IMEI** o **IMEI 1**. Si lees otro, la aplicación avisa de que no es un IMEI.

## Datos y copias de seguridad

Todo se guarda en una carpeta de datos (`data/`, o el volumen `/data` en Docker y Umbrel):

| Ruta | Contenido |
|---|---|
| `ventas.db` | La base de datos: ventas, documentos, reparaciones, stock, ajustes |
| `files/` | Los archivos subidos a la sección Archivos |
| `id-documents/` | Las fotos de documentos de identidad de las compras |
| `backups/` | Una copia diaria de la base de datos; se conservan 30 |

- *Ajustes → Datos y copias* descarga una copia de la base de datos. No incluye `files/` ni `id-documents/`.
- *Ajustes → Datos y copias → Copia completa cifrada* genera un único archivo con todo, protegido con contraseña, para guardarlo fuera del servidor. Otro ordenador puede recogerlo cada día: [docs/COPIAS.md](docs/COPIAS.md).
- En Umbrel, las copias de seguridad de la app incluyen la carpeta completa.
- *Ajustes → Datos y copias* también exporta los movimientos a CSV e importa ventas y gastos desde un CSV con las columnas `fecha; categoria; importe` (y opcionalmente `tipo`, `beneficio`, `descripcion`, `metodo_pago`).
- *Ajustes → Datos y copias → Empezar de cero* borra los registros hechos durante las pruebas (ventas, documentos, reparaciones, clientes, stock, compras) y conserva ajustes, usuarios, productos y comunicados. Antes guarda una copia en `backups/`.
- Para restaurar: detén la aplicación, sustituye `ventas.db` por la copia, borra `ventas.db-wal` y `ventas.db-shm` si existen y arranca de nuevo.

La carpeta de datos está excluida del repositorio por `.gitignore`.

## Avisos legales

Esta aplicación es una herramienta de gestión. No sustituye al asesoramiento de una gestoría.

- **Facturación**: no es un programa de facturación certificado según el reglamento VeriFactu, cuya entrada en vigor para autónomos está prevista para julio de 2027.
- **Devoluciones**: el documento rectificativo lleva serie propia y cita el documento que corrige, pero su contenido no ha sido revisado por un asesor fiscal.
- **Resumen trimestral**: es una ayuda para la gestoría, no una declaración. Calcula la base y el IVA a partir del total con el tipo configurado.
- **IVA**: el régimen aplicable (recargo de equivalencia, bienes usados) cambia lo que debe figurar en una factura. La aplicación permite desglosar o no el IVA, pero no decide cuál corresponde.
- **Compra de objetos usados**: la Ley Orgánica 4/2015, de protección de la seguridad ciudadana, impone obligaciones de registro documental a quien comercia con objetos usados. El registro de compras exportable recoge los datos habituales; el procedimiento concreto lo indica la comisaría correspondiente.
- **Contrato de compraventa y condiciones de reparación**: los textos incluidos son borradores editables, no revisados por un abogado.
- **Datos personales**: la aplicación guarda datos de clientes y vendedores, incluidas fotos de documentos de identidad. Quien la usa es responsable de su tratamiento.

## Desarrollo

```
server.js        Servidor HTTP
src/             Base de datos, autenticación y rutas de la API (una por área en src/routes/)
public/          Aplicación web: JavaScript sin framework ni compilación
scripts/         Datos de demostración, cambio de contraseña y publicación de versiones
test/            Prueba de la API de principio a fin
atik-movilcity/  Paquete para la tienda comunitaria de Umbrel
docs/            Guías
```

```bash
npm run demo     # aplicación con datos de ejemplo
npm test         # recorre los flujos principales contra una base de datos temporal
```

[docs/ARQUITECTURA.md](docs/ARQUITECTURA.md) explica cómo está organizado el código, cómo viaja una petición, el modelo de datos y dónde tocar para cada tipo de cambio.

Para publicar una versión: `bash scripts/release.sh 1.6.0`. El script ejecuta las pruebas, actualiza el número de versión, crea la etiqueta y la sube; GitHub Actions construye la imagen Docker y Umbrel ofrece la actualización.

Si se olvida la contraseña del administrador: `node scripts/reset-password.js <usuario> <nueva-contraseña>`.

## Licencia

Sin licencia de código abierto. Todos los derechos reservados.
