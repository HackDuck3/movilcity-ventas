#!/usr/bin/env bash
# Runs on ANOTHER computer (Mac or Linux): downloads today's encrypted full copy and keeps the latest ones.
# Settings are read from ~/.movilcity-backup.env:
#   APP_URL="http://192.168.1.x:4747 http://100.x.y.z:4747"   one or more addresses, tried in order
#   BACKUP_TOKEN=...                   from Ajustes → Datos y copias
#   BACKUP_DIR="$HOME/Copias Movil City"   optional; a folder synced to the cloud keeps a copy off-site
#   KEEP=30                            optional; copies older than this many days are removed
# With --if-missing it does nothing when today's copy is already there, so it can be run every hour.
# See docs/COPIAS.md.
set -euo pipefail
source "$HOME/.movilcity-backup.env"
BACKUP_DIR="${BACKUP_DIR:-$HOME/Copias Movil City}"
KEEP="${KEEP:-30}"

mkdir -p "$BACKUP_DIR"
target="$BACKUP_DIR/movilcity-$(date +%F).mcbackup"
[[ "${1:-}" == "--if-missing" && -s "$target" ]] && exit 0

# Old copies are removed by their date in the name, without listing the folder: on a Mac, a
# scheduled job may write into iCloud Drive but not list it.
remove_old_copies() {
  local days day
  for ((days = KEEP + 1; days <= KEEP + 400; days++)); do
    day=$(date -v-"${days}"d +%F 2>/dev/null || date -d "-${days} days" +%F)
    rm -f "$BACKUP_DIR/movilcity-$day.mcbackup"
  done
}

# The first address that answers is used: the home network when at home, Tailscale when away.
for url in $APP_URL; do
  if curl -s -o /dev/null --max-time 5 "$url/api/backup/full"; then
    curl -fsS --max-time 1800 -H "Authorization: Bearer $BACKUP_TOKEN" "$url/api/backup/full" -o "$target.part"
    mv "$target.part" "$target"
    remove_old_copies
    echo "$(date '+%F %T') copia guardada: $target ($(du -h "$target" | cut -f1))"
    exit 0
  fi
done
echo "$(date '+%F %T') no se llega a la aplicación ($APP_URL)" >&2
exit 1
