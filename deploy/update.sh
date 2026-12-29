#!/usr/bin/env bash
# Mise à jour d'une installation existante de CodeInQuest sur le VPS.
#
# À lancer en tant qu'utilisateur "codeinquest" (jamais root) :
#     /opt/codeinquest/deploy/update.sh
#
# Étapes : contrôle de .env -> git pull --ff-only -> npm ci -> prisma generate
#          -> SAUVEGARDE -> prisma migrate deploy -> (seed) -> build
#          -> redémarrage du service -> contrôle de santé.
#
# Variables (toutes facultatives) :
#   APP_DIR          dossier de l'application              (/opt/codeinquest)
#   SERVICE_NAME     unité systemd                         (codeinquest)
#   HEALTH_URL       URL locale testée après redémarrage   (http://127.0.0.1:3000/api/health)
#   HEALTH_TIMEOUT   attente maximale en secondes          (60)
#   BACKUP_SCRIPT    script de sauvegarde                  ($APP_DIR/deploy/backup.sh)
#   LOCK_FILE        fichier de verrou (flock)             (/tmp/codeinquest-update.lock)
#   FORCE=1          continue même si le code est déjà à jour (re-build, re-migration)
#   RUN_SEED=1       relance le seed (idempotent, non destructif) après la migration
#
# Jamais utilisé ici : migrate dev, migrate reset, db push, git push --force,
# git reset --hard. Le retour arrière de la base n'est JAMAIS automatique.
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/codeinquest}"
SERVICE_NAME="${SERVICE_NAME:-codeinquest}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/api/health}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-60}"
BACKUP_SCRIPT="${BACKUP_SCRIPT:-$APP_DIR/deploy/backup.sh}"
LOCK_FILE="${LOCK_FILE:-/tmp/codeinquest-update.lock}"
RUN_SEED="${RUN_SEED:-0}"
FORCE="${FORCE:-0}"

# Variables obligatoires dans .env (seuls les NOMS sont affichés, jamais les valeurs).
REQUIRED_VARS=(DATABASE_URL NEXTAUTH_SECRET NEXTAUTH_URL NEXT_PUBLIC_SITE_URL)

step="initialisation"
prev_commit=""
backup_file=""
restarted=0

log() { printf '[update] %s\n' "$*"; }
err() { printf '[update] %s\n' "$*" >&2; }

on_error() {
  local code=$?
  trap - ERR
  err ""
  err "=========================================================="
  err "ÉCHEC à l'étape : $step (code $code)"
  err "=========================================================="
  if [ "$restarted" -eq 0 ]; then
    err "Le service '$SERVICE_NAME' n'a PAS été redémarré par ce script :"
    err "  la version précédemment lancée continue de tourner en mémoire."
    err "  (Si l'échec a eu lieu pendant 'npm ci' ou 'npm run build', le dossier"
    err "   .next / node_modules peut être incohérent : ne redémarrez pas le"
    err "   service avant d'avoir corrigé ou fait le retour arrière.)"
  else
    err "Le service '$SERVICE_NAME' a été redémarré mais ne répond pas correctement."
    err "  journalctl -u $SERVICE_NAME -n 100 --no-pager"
  fi
  if [ -n "$backup_file" ]; then
    err "Sauvegarde prise avant la migration : $backup_file"
  fi
  if [ -z "$prev_commit" ] || [ "$(git rev-parse HEAD)" = "$prev_commit" ]; then
    err ""
    err "Code inchangé (HEAD toujours sur le commit précédent) : pas de retour arrière du code nécessaire."
  else
    err ""
    err "Retour arrière du CODE (commit précédent : $prev_commit) :"
    err "  cd $APP_DIR && git checkout --detach $prev_commit && npm ci && npx prisma generate && npm run build && sudo systemctl restart $SERVICE_NAME"
    err "  (puis, pour reprendre les mises à jour : git checkout <branche>)"
  fi
  case "$step" in
    migrations* | seed* | build* | redémarrage* | contrôle*)
      err ""
      err "Retour arrière de la BASE : manuel, jamais automatique."
      err "  Si des migrations ont été appliquées, restaurer la sauvegarde ci-dessus"
      err "  selon deploy/OPERATIONS.md (section « Restauration »)."
      err "  Si la migration a échoué en cours de route : 'npx prisma migrate status'"
      err "  puis voir « Migration en échec » dans deploy/OPERATIONS.md."
      ;;
  esac
  exit "$code"
}
trap on_error ERR

# --- Garde-fous -------------------------------------------------------------
step="garde-fous"
if [ "$(id -u)" -eq 0 ]; then
  err "Refus de tourner en root. Lancez ce script en tant que l'utilisateur 'codeinquest'."
  exit 1
fi
case "$HEALTH_TIMEOUT" in '' | *[!0-9]*) err "HEALTH_TIMEOUT invalide"; exit 1 ;; esac
for cmd in git npm npx curl flock sudo; do
  command -v "$cmd" >/dev/null 2>&1 || { err "commande introuvable : $cmd"; exit 1; }
done
[ -d "$APP_DIR/.git" ] || { err "$APP_DIR n'est pas un dépôt git"; exit 1; }
[ -x "$BACKUP_SCRIPT" ] || { err "script de sauvegarde introuvable ou non exécutable : $BACKUP_SCRIPT"; exit 1; }

# Verrou : une seule mise à jour à la fois (relâché à la fin du processus).
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  err "Une autre mise à jour est déjà en cours (verrou : $LOCK_FILE). Abandon."
  exit 1
fi

cd "$APP_DIR"

# --- Contrôle de .env (sans l'afficher, sans l'exécuter) --------------------
step="contrôle de .env"
[ -r .env ] || { err ".env introuvable ou illisible dans $APP_DIR"; exit 1; }
missing=()
for var in "${REQUIRED_VARS[@]}"; do
  value="$(sed -n -E "s/^[[:space:]]*(export[[:space:]]+)?${var}[[:space:]]*=[[:space:]]*//p" .env | tail -n 1)"
  value="${value%$'\r'}"; value="${value#[\"\']}"; value="${value%[\"\']}"
  if [ -z "$value" ] || [ "$value" = "CHANGE_ME" ]; then missing+=("$var"); fi
done
if [ "${#missing[@]}" -gt 0 ]; then
  err "Variables manquantes, vides ou à CHANGE_ME dans .env : ${missing[*]}"
  exit 1
fi
log ".env : ${#REQUIRED_VARS[@]} variables obligatoires présentes."

# --- Code -------------------------------------------------------------------
step="git (état du dépôt)"
if ! git diff --quiet HEAD --; then
  err "Le dépôt contient des modifications locales de fichiers suivis : abandon (aucun écrasement)."
  exit 1
fi
prev_commit="$(git rev-parse HEAD)"
log "Commit actuel : $(git log -1 --format='%h %s' HEAD)"

# Marqueur "mise à jour incomplète" : si un run précédent a échoué APRÈS le pull,
# le code est déjà à jour mais ni migré ni construit ; un nouveau run ne doit pas
# conclure "rien à faire". Supprimé uniquement en cas de succès complet.
marker="$(git rev-parse --absolute-git-dir)/codeinquest-update-incomplete"
pending=0
[ -e "$marker" ] && pending=1
: > "$marker"

step="git fetch"
git fetch --prune
step="git pull --ff-only"
git pull --ff-only
new_commit="$(git rev-parse HEAD)"
if [ "$new_commit" = "$prev_commit" ]; then
  if [ "$pending" -eq 1 ]; then
    log "Un run précédent a échoué après le pull : on reprend les étapes (npm ci, migrations, build...)."
  elif [ "$FORCE" != "1" ]; then
    rm -f "$marker"
    log "Déjà à jour ($(git rev-parse --short HEAD)). Rien à faire (FORCE=1 pour forcer)."
    exit 0
  fi
fi
if [ "$new_commit" != "$prev_commit" ]; then
  log "Mise à jour : $(git rev-parse --short "$prev_commit") -> $(git rev-parse --short "$new_commit")"
fi

step="npm ci"
npm ci --include=dev
step="prisma generate"
npx prisma generate

# --- Base : sauvegarde AVANT toute migration --------------------------------
step="sauvegarde de la base"
backup_file="$("$BACKUP_SCRIPT")"
[ -s "$backup_file" ] || { err "le script de sauvegarde n'a pas produit de fichier"; exit 1; }
log "Sauvegarde : $backup_file"

step="migrations (prisma migrate deploy)"
npx prisma migrate deploy

if [ "$RUN_SEED" = "1" ]; then
  step="seed"
  NODE_ENV=production npx prisma db seed
fi

# --- Build ------------------------------------------------------------------
step="build (npm run build)"
npm run build

# --- Redémarrage + santé ----------------------------------------------------
step="redémarrage du service"
restarted=1   # à partir d'ici, le service est (peut-être) dans un autre état
sudo -n systemctl restart "$SERVICE_NAME"

step="contrôle de santé ($HEALTH_URL)"
log "Attente de $HEALTH_URL (max ${HEALTH_TIMEOUT}s)..."
deadline=$((SECONDS + HEALTH_TIMEOUT))
until curl -fsS -o /dev/null --max-time 5 "$HEALTH_URL" 2>/dev/null; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    err "Pas de réponse HTTP correcte de $HEALTH_URL après ${HEALTH_TIMEOUT}s."
    false
  fi
  sleep 2
done

trap - ERR
rm -f "$marker"
log "OK : $SERVICE_NAME répond sur $HEALTH_URL (commit $(git rev-parse --short HEAD))."
log "Sauvegarde conservée : $backup_file"
