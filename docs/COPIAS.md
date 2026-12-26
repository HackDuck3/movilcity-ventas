# Copias de seguridad fuera del servidor

La aplicación guarda cada día una copia de la base de datos en `data/backups`, pero esa copia vive en el mismo disco que los datos. Si el disco falla, o roban o se quema el equipo, se pierde todo a la vez. Esta guía deja una copia **cifrada** en otro ordenador y, de paso, en la nube.

## Qué es la copia completa

Un único archivo `.mcbackup` con todo lo necesario para reconstruir la tienda:

- `ventas.db`: ventas, documentos, reparaciones, clientes, stock y ajustes.
- `files/`: los archivos subidos a la sección Archivos.
- `id-documents/`: las fotos de documentos de identidad de las compras.

Va cifrado con AES-256 y una contraseña que eliges tú. Quien consiga el archivo sin la contraseña no puede leer nada, así que se puede guardar en un disco externo o en una carpeta sincronizada con la nube.

> **La contraseña no se puede recuperar.** Apúntala en papel o en un gestor de contraseñas, en un sitio que no sea el propio servidor. Sin ella, las copias no sirven.

## 1. Poner la contraseña

En *Ajustes → Datos y copias → Copia completa cifrada*, escribe una contraseña de al menos 10 caracteres y pulsa **Guardar contraseña**.

Desde ese momento, **Descargar copia completa** baja el archivo cuando quieras. Para una copia manual de vez en cuando, con esto basta.

## 2. Copia automática en otro ordenador

La aplicación no envía nada por su cuenta: es el otro ordenador el que viene a buscar la copia. Así el servidor no necesita contraseñas de ningún servicio externo.

En el ordenador que va a guardar las copias (un Mac o un Linux que llegue a la aplicación, por la red local o por Tailscale):

1. Copia a ese ordenador el archivo [`scripts/fetch-backup.sh`](../scripts/fetch-backup.sh), por ejemplo a `~/fetch-backup.sh`.
2. Crea el archivo `~/.movilcity-backup.env` con la dirección de la aplicación y el token que aparece en *Ajustes → Datos y copias*:

   ```bash
   APP_URL="http://DIRECCION-EN-CASA:4747 http://DIRECCION-TAILSCALE:4747"
   BACKUP_TOKEN=pega-aqui-el-token
   BACKUP_DIR="$HOME/Copias Movil City"
   KEEP=30
   ```

   `APP_URL` admite varias direcciones separadas por espacios: se usa la primera que responde. Con la de casa y la de Tailscale, un portátil saca la copia esté donde esté.
   `KEEP` son los días que se guardan: las copias más antiguas se borran por la fecha de su nombre. En un Mac, una tarea programada puede crear y borrar sus propias copias en iCloud Drive pero no ver la carpeta, así que un archivo que pongas tú a mano ahí no se borra solo.

3. Protege ese archivo y prueba el script una vez:

   ```bash
   chmod 600 ~/.movilcity-backup.env
   ```

   ```bash
   bash ~/fetch-backup.sh
   ```

   Debe aparecer `copia guardada: …` y el archivo en la carpeta.

4. Prográmalo a diario.

   **En un Mac**, mejor con `launchd` que con `cron`: `cron` se salta la copia si a esa hora el portátil está cerrado. Crea `~/Library/LaunchAgents/com.movilcity.backup.plist` que ejecute `/bin/bash ~/fetch-backup.sh --if-missing` cada hora (`StartInterval` 3600) y al iniciar sesión (`RunAtLoad`). Con `--if-missing` el script no hace nada si la copia de hoy ya está, así que sale una al día, la primera hora en que el Mac está encendido. Actívalo con:

   ```bash
   launchctl load ~/Library/LaunchAgents/com.movilcity.backup.plist
   ```

   **En Linux**, abre el programador de tareas:

   ```bash
   crontab -e
   ```

   Y añade esta línea (todos los días a las 14:00; elige una hora a la que el ordenador suela estar encendido):

   ```
   0 14 * * * /bin/bash $HOME/fetch-backup.sh >> $HOME/movilcity-backup.log 2>&1
   ```

   En macOS, la primera vez puede pedir permiso para que `cron` acceda a la carpeta de destino.

### En un ordenador con Windows 10 u 11

Lo mismo, con PowerShell en lugar de `bash` y el Programador de tareas en lugar de `cron`. No hay que instalar nada: Windows trae `curl` y PowerShell.

1. Copia a ese ordenador el archivo [`scripts/fetch-backup.ps1`](../scripts/fetch-backup.ps1) a tu carpeta de usuario (`C:\Users\TU-USUARIO\fetch-backup.ps1`).
2. Crea el archivo `C:\Users\TU-USUARIO\.movilcity-backup.env` (con el Bloc de notas; al guardar, en "Tipo" elige *Todos los archivos* para que no le añada `.txt`) con este contenido:

   ```
   APP_URL=http://umbrel.local:4747
   BACKUP_TOKEN=pega-aqui-el-token
   BACKUP_DIR=%USERPROFILE%\OneDrive\Copias Movil City
   KEEP=30
   ```

   - Si el ordenador está en la misma casa que el Umbrel, `umbrel.local` funciona. Si no lo encuentra, usa la dirección numérica del Umbrel (por ejemplo `http://192.168.1.19:4747`); puede cambiar si reinicias el router.
   - Si el ordenador está fuera de casa, necesita Tailscale y la dirección `http://100.x.y.z:4747` del Umbrel.
   - Quita la línea `BACKUP_DIR` si no usas OneDrive; las copias irán a `C:\Users\TU-USUARIO\Copias Movil City`.

3. Prueba el script una vez. Abre PowerShell (botón derecho en Inicio → *Windows PowerShell*) y ejecuta:

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\fetch-backup.ps1"
   ```

   No muestra nada si va bien. Mira el archivo `movilcity-backup.log` de la carpeta de copias: debe decir `copia guardada: …`, y en la carpeta debe estar el archivo `.mcbackup`.

4. Prográmalo a diario con el Programador de tareas. En la misma ventana de PowerShell:

   ```powershell
   $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$env:USERPROFILE\fetch-backup.ps1`""
   $trigger = New-ScheduledTaskTrigger -Daily -At 2:00PM
   $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable
   Register-ScheduledTask -TaskName 'Copia Movil City' -Action $action -Trigger $trigger -Settings $settings
   ```

   Se ejecuta todos los días a las 14:00. Si a esa hora el ordenador estaba apagado, la copia se hace en cuanto se enciende (`-StartWhenAvailable`). Para quitarla: `Unregister-ScheduledTask -TaskName 'Copia Movil City' -Confirm:$false`.

Para restaurar en Windows hace falta Node.js 22.13 o superior ([nodejs.org](https://nodejs.org)) y el código de la aplicación; el comando es el mismo que en el apartado de restaurar, de más abajo.

En *Ajustes → Datos y copias* se ve cuándo fue la última vez que otro equipo se llevó la copia, y avisa si han pasado tres días o más.

## 3. Que la copia salga de casa

Si el otro ordenador está en la misma casa que el servidor, un robo o un incendio se lleva los dos. Para evitarlo, pon `BACKUP_DIR` dentro de una carpeta sincronizada con la nube. Como el archivo ya va cifrado, el proveedor no puede leerlo:

```bash
BACKUP_DIR="$HOME/Library/Mobile Documents/com~apple~CloudDocs/Copias Movil City"
```

Ese ejemplo es iCloud Drive en un Mac; sirve igual la carpeta de Google Drive, Dropbox o OneDrive.

En Windows, con OneDrive: `BACKUP_DIR=%USERPROFILE%\OneDrive\Copias Movil City`.

## Restaurar una copia

En cualquier ordenador con Node.js 22.13 o superior y el código de la aplicación:

```bash
node scripts/restore-backup.js movilcity-2026-10-10.mcbackup carpeta-restaurada
```

Pide la contraseña y deja en `carpeta-restaurada` la base de datos y las dos carpetas de archivos. Para ponerla en marcha:

1. Detén la aplicación.
2. Sustituye el contenido de su carpeta de datos (`data/`, o el volumen `/data` en Docker y Umbrel) por el de `carpeta-restaurada`. Borra `ventas.db-wal` y `ventas.db-shm` si existen.
3. Arranca la aplicación.

**Prueba a restaurar una copia al menos una vez**, antes de necesitarla: una copia que nunca se ha abierto no es una copia comprobada.

## Si se filtra el token

El token solo permite descargar la copia cifrada, no entrar en la aplicación. Aun así, si crees que alguien lo tiene, pulsa **Cambiar el token** en Ajustes y actualiza `~/.movilcity-backup.env`.
