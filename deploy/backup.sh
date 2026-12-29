#!/usr/bin/env bash
# Sauvegarde de la base PostgreSQL de CodeInQuest (pg_dump, format custom).
#
# Usage : deploy/backup.sh            (en tant qu'utilisateur "codeinquest")
#
# Variables (toutes facultatives) :
#   APP_DIR         dossier de l'application, contient .env   (/opt/codeinquest)
#   BACKUP_DIR      dossier des sauvegardes                    (/var/backups/codeinquest)
#   RETENTION_DAYS  nombre de jours de sauvegardes conservées  (14)
#
# DATABASE_URL est lue dans $APP_DIR/.env sans jamais être affichée ni passée
# en argument de commande (elle contient le mot de passe, visible dans `ps`).
#
# Sortie : le chemin du fichier créé est écrit sur la SORTIE STANDARD (une
# seule ligne) ; les messages vont sur la sortie d'erreur (journalctl).
# Code retour : 0 = sauvegarde créée ET vérifiée, non nul sinon.
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/codeinquest}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/codeinquest}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

log() { printf '[backup] %s\n' "$*" >&2; }
die() { log "ERREUR : $*"; exit 1; }

case "$RETENTION_DAYS" in
  '' | *[!0-9]*) die "RETENTION_DAYS doit être un entier positif (reçu : '$RETENTION_DAYS')" ;;
esac
[ "$RETENTION_DAYS" -ge 1 ] || die "RETENTION_DAYS doit être >= 1"

command -v pg_dump >/dev/null 2>&1 || die "pg_dump introuvable (apt install postgresql-client)"
command -v pg_restore >/dev/null 2>&1 || die "pg_restore introuvable (apt install postgresql-client)"

env_file="$APP_DIR/.env"
[ -r "$env_file" ] || die "$env_file introuvable ou illisible"

# Lecture de DATABASE_URL sans exécuter le fichier (pas de `source`).
db_url="$(sed -n -E 's/^[[:space:]]*(export[[:space:]]+)?DATABASE_URL[[:space:]]*=[[:space:]]*//p' "$env_file" | tail -n 1)"
db_url="${db_url%$'\r'}"
case "$db_url" in
  \"*\") db_url="${db_url#\"}"; db_url="${db_url%\"}" ;;
  \'*\') db_url="${db_url#\'}"; db_url="${db_url%\'}" ;;
esac
[ -n "$db_url" ] || die "DATABASE_URL absente ou vide dans $env_file"
case "$db_url" in
  postgresql://* | postgres://*) ;;
  *) die "DATABASE_URL n'est pas une URL postgresql:// (valeur non affichée)" ;;
esac

# Décomposition de l'URL en variables libpq (PGHOST, PGUSER, PGPASSWORD...) :
# libpq refuse le paramètre Prisma ?schema=..., et on évite de passer l'URL (donc
# le mot de passe) en argument de commande où `ps` la montrerait.
urldecode() { printf '%b' "${1//%/\x}"; }
url_re='^postgres(ql)?://([^:@/]*)(:([^@]*))?@(\[[^]]+\]|[^:/?]+)(:([0-9]+))?/([^?]*)(\?(.*))?$'
[[ "$db_url" =~ $url_re ]] || die "DATABASE_URL illisible (format attendu : postgresql://user:motdepasse@hote:port/base ; valeur non affichée)"
export PGUSER PGHOST PGDATABASE
PGUSER="$(urldecode "${BASH_REMATCH[2]}")"
PGHOST="${BASH_REMATCH[5]#[}"; PGHOST="${PGHOST%]}"
PGDATABASE="$(urldecode "${BASH_REMATCH[8]}")"
if [ -n "${BASH_REMATCH[4]}" ]; then PGPASSWORD="$(urldecode "${BASH_REMATCH[4]}")"; export PGPASSWORD; fi
[ -z "${BASH_REMATCH[7]}" ] || export PGPORT="${BASH_REMATCH[7]}"
query="${BASH_REMATCH[10]}"
if [[ "$query" =~ (^|&)sslmode=([^&]+) ]]; then export PGSSLMODE="${BASH_REMATCH[2]}"; fi
[ -n "$PGUSER" ] && [ -n "$PGHOST" ] && [ -n "$PGDATABASE" ] || die "DATABASE_URL incomplète (utilisateur, hôte et base requis)"

umask 077
mkdir -p "$BACKUP_DIR" || die "impossible de créer $BACKUP_DIR (voir deploy/OPERATIONS.md : droits du dossier)"
[ -w "$BACKUP_DIR" ] || die "$BACKUP_DIR n'est pas inscriptible par $(id -un)"
chmod 700 "$BACKUP_DIR" 2>/dev/null || true

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
final="$BACKUP_DIR/codeinquest-$stamp.dump"
partial="$final.partial"
trap 'rm -f "$partial"' EXIT

log "pg_dump -Fc vers $final"
# Connexion via les variables PG* exportées plus haut (rien dans argv).
if ! pg_dump --format=custom --no-password --file="$partial" 2> >(sed 's/^/[pg_dump] /' >&2); then
  die "pg_dump a échoué (base injoignable, mot de passe refusé, version de pg_dump trop ancienne ?). Aucune sauvegarde créée."
fi

[ -s "$partial" ] || die "le fichier de sauvegarde est vide"
# Contrôle d'intégrité : l'archive doit être relisible et contenir des tables.
if ! pg_restore --list "$partial" >/dev/null 2>&1; then
  die "l'archive produite est illisible par pg_restore"
fi
chmod 600 "$partial"
mv "$partial" "$final"
trap - EXIT

size="$(du -h "$final" | cut -f1)"
log "OK : $final ($size)"

# Rotation : uniquement après une sauvegarde réussie, uniquement nos fichiers.
deleted=0
while IFS= read -r old; do
  rm -f -- "$old" && deleted=$((deleted + 1))
done < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'codeinquest-*.dump' -mtime +"$RETENTION_DAYS" -print)
log "rotation : $deleted ancienne(s) sauvegarde(s) supprimée(s) (> $RETENTION_DAYS jours)"

printf '%s\n' "$final"
