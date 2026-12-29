# Exploitation du VPS — CodeInQuest

Guide d'exploitation (Debian/Ubuntu, systemd, Caddy, PostgreSQL local).
La liste de contrôle de la **première mise en ligne** reste `deploy/CHECKLIST.md` ;
ce document couvre ce qui vient après : mises à jour, sauvegardes, restauration,
retour arrière, journaux, surveillance.

| Fichier | Rôle |
| --- | --- |
| `deploy/update.sh` | Mise à jour d'une installation existante |
| `deploy/backup.sh` | Sauvegarde `pg_dump -Fc` + rotation |
| `deploy/codeinquest-backup.service` / `.timer` | Sauvegarde quotidienne (systemd) |
| `deploy/codeinquest.service` | Le site (Next.js, écoute sur 127.0.0.1:3000) |
| `deploy/Caddyfile` | HTTPS + reverse proxy |

Tous les scripts s'exécutent en tant que **`codeinquest`** (jamais root) et
n'affichent jamais le contenu de `.env`.

---

## 1. Première installation (résumé des éléments d'exploitation)

Suivre `CHECKLIST.md` pour DNS, PostgreSQL, `.env`, migrations, build. Puis, pour
l'outillage décrit ici (en root, une seule fois) :

```bash
# Dossier des sauvegardes : propriété de codeinquest, illisible pour les autres
install -d -o codeinquest -g codeinquest -m 700 /var/backups/codeinquest

# Site : l'unité fixe -H 127.0.0.1 et AUTH_TRUST_HOST=true (voir § 9)
command -v npm            # doit afficher /usr/bin/npm, sinon adapter ExecStart
cp /opt/codeinquest/deploy/codeinquest.service /etc/systemd/system/
cp /opt/codeinquest/deploy/codeinquest-backup.service /opt/codeinquest/deploy/codeinquest-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now codeinquest codeinquest-backup.timer

# Droit de redémarrage pour update.sh (§ 8)
echo 'codeinquest ALL=(root) NOPASSWD: /usr/bin/systemctl restart codeinquest' > /etc/sudoers.d/codeinquest
chmod 440 /etc/sudoers.d/codeinquest && visudo -cf /etc/sudoers.d/codeinquest

# Client PostgreSQL pour pg_dump / pg_restore (version >= celle du serveur)
apt install postgresql-client
cp /opt/codeinquest/deploy/Caddyfile /etc/caddy/Caddyfile && systemctl reload caddy
```

Premier test de la sauvegarde, tout de suite : `sudo -u codeinquest /opt/codeinquest/deploy/backup.sh`.

## 2. Mise à jour

```bash
sudo -u codeinquest /opt/codeinquest/deploy/update.sh      # ou : su - codeinquest
```

Déroulé : contrôle de `.env` (noms des variables manquantes uniquement) →
`git fetch` + `git pull --ff-only` → `npm ci` → `prisma generate` →
**sauvegarde** → `prisma migrate deploy` → `npm run build` →
`sudo systemctl restart codeinquest` → contrôle HTTP de `http://127.0.0.1:3000/api/health` (200 seulement si la base répond)
(attente maximale 60 s).

Options (variables d'environnement) : `APP_DIR`, `SERVICE_NAME`, `HEALTH_URL`,
`HEALTH_TIMEOUT`, `BACKUP_SCRIPT`, `LOCK_FILE`, `FORCE=1` (relancer même sans
nouveau commit), `RUN_SEED=1` (rejouer le seed, idempotent, après la migration —
utile quand le contenu des questions change).

Garanties :
- refuse de tourner en root, ou si `.env` est incomplet (ou à `CHANGE_ME`) ;
- refuse s'il y a des modifications locales de fichiers suivis ; **jamais** de
  `--force`, `reset --hard`, `migrate dev/reset`, `db push` ;
- un verrou (`flock`, `/tmp/codeinquest-update.lock`) empêche deux mises à jour
  simultanées ;
- si la sauvegarde échoue, **rien n'est migré ni redémarré** ;
- si une étape échoue avant le redémarrage (npm ci, migration, build), le
  service n'est **pas** redémarré : l'ancienne version continue de tourner ;
- si le contrôle de santé échoue, le service est déjà redémarré : le script le
  dit, indique `journalctl`, le commit précédent et la sauvegarde ;
- un échec après le `git pull` laisse un marqueur : relancer `update.sh` reprend
  les étapes au lieu de répondre « déjà à jour ».

Si `git pull --ff-only` refuse (historique réécrit sur GitHub) : ne pas forcer,
comprendre d'abord pourquoi (`git log origin/main..HEAD`, `git status`).

## 3. Sauvegarde

Automatique : `codeinquest-backup.timer`, tous les jours à 03:30 (+ jusqu'à
10 min aléatoires, rattrapage au démarrage si le VPS était éteint).

```bash
systemctl list-timers codeinquest-backup.timer     # prochaine exécution
systemctl start codeinquest-backup.service          # lancer une sauvegarde maintenant
journalctl -u codeinquest-backup -n 30 --no-pager   # résultat
ls -lh /var/backups/codeinquest
```

Manuelle : `sudo -u codeinquest /opt/codeinquest/deploy/backup.sh`
(affiche le chemin du fichier sur la sortie standard).

Le script : lit `DATABASE_URL` dans `.env` (sans l'afficher ni la passer en
argument de commande), exécute `pg_dump --format=custom`, vérifie l'archive
avec `pg_restore --list`, la range en `codeinquest-AAAAMMJJTHHMMSSZ.dump`
(permissions `600`, dossier `700`), puis supprime les fichiers
`codeinquest-*.dump` plus vieux que `RETENTION_DAYS` (14 par défaut ; réglable
dans l'unité `codeinquest-backup.service`). Échec = code retour non nul + message
(`journalctl`, et l'unité passe en `failed` : `systemctl --failed`). La rotation
n'a lieu qu'après une sauvegarde réussie, et ne touche que les `codeinquest-*.dump`.

**Données personnelles.** Une sauvegarde contient emails et hachages de mots de
passe. Un compte supprimé depuis l'application reste donc dans les sauvegardes
jusqu'à 14 jours (plus longtemps s'il existe des copies hors VPS) : à
refléter dans la politique de confidentialité.

### Copie hors du VPS (à mettre en place par Guirec — non automatisée ici)

Une sauvegarde sur le même disque ne protège pas d'une perte du VPS. Deux options,
à lancer **depuis une autre machine** (le VPS ne détient alors aucun secret
d'accès à la copie) :

```bash
# A. rsync/ssh, depuis un poste ou un serveur de sauvegarde (clé SSH dédiée,
#    idéalement limitée à la lecture de ce dossier) :
rsync -a --ignore-existing codeinquest@VPS:/var/backups/codeinquest/ ~/sauvegardes-codinquest/

# B. rclone vers un stockage objet, avec chiffrement côté client (remote "crypt") :
rclone copy vps-sftp:/var/backups/codeinquest remote-crypt:codinquest   # "vps-sftp" = remote rclone de type sftp, "remote-crypt" = remote crypt
```

Chiffrez de préférence avant de sortir les fichiers du serveur (`rclone crypt`,
`age`, `gpg`). Ne mettez jamais de clé d'accès dans le dépôt ni dans `.env`.
Testez périodiquement une restauration à partir de la copie (§ 4).

## 4. Restauration pas à pas

> Procédure rejouée pour de bon (conteneurs Debian 12 + PostgreSQL 16,
> sauvegarde réelle de la base seedée, comparaison des comptes de lignes).

On restaure **dans une base neuve** à côté de la production, on contrôle, puis
on bascule. L'ancienne base n'est jamais écrasée.

```bash
# 0. Choisir le fichier
ls -lt /var/backups/codeinquest | head
F=/var/backups/codeinquest/codeinquest-AAAAMMJJTHHMMSSZ.dump
sudo -u codeinquest pg_restore --list "$F" | head      # l'archive est lisible ?

# 1. Base neuve, propriété du rôle applicatif (en tant que postgres)
sudo -u postgres createdb -O codeinquest codeinquest_restore

# 2. Restauration (en tant que codeinquest ; mot de passe demandé, jamais en clair dans l'historique)
sudo -u codeinquest -i
read -rs PGPASSWORD; export PGPASSWORD
pg_restore -h localhost -U codeinquest --dbname=codeinquest_restore \
  --no-owner --no-privileges --exit-on-error "$F"
echo "pg_restore rc=$?"                                # doit valoir 0

# 3. Contrôle : comptes de lignes par table, production vs restauré
cat > /tmp/counts.sql <<'SQL'
SELECT table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text::int AS lignes
FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1;
SQL
diff <(psql -h localhost -U codeinquest codeinquest -At -f /tmp/counts.sql) \
     <(psql -h localhost -U codeinquest codeinquest_restore -At -f /tmp/counts.sql) \
  && echo "IDENTIQUE"
# (un écart sur User/QuizAttempt/UserAnswer est normal si des inscriptions ont eu
#  lieu depuis la sauvegarde ; Question/Quiz/Level/Answer et _prisma_migrations
#  doivent être identiques)
unset PGPASSWORD; exit
```

Bascule (le site est interrompu le temps d'un redémarrage ; **les écritures faites
depuis la sauvegarde sont perdues**) :

```bash
# 4. Pointer l'application sur la base restaurée
sudo -u codeinquest cp /opt/codeinquest/.env /opt/codeinquest/.env.avant-restore   # contient des secrets : droits 600 conservés
sudo -u codeinquest sed -i 's#/codeinquest?schema#/codeinquest_restore?schema#' /opt/codeinquest/.env
sudo -u codeinquest bash -c 'cd /opt/codeinquest && npx prisma migrate status'      # « Database schema is up to date! »
sudo systemctl restart codeinquest      # en root (ou, en tant que codeinquest, grâce à la règle sudoers du § 8)

# 5. Vérifier : https://codinquest.guirectalmo.com, une connexion, un quiz
journalctl -u codeinquest -n 30 --no-pager
```

Retour : remettre `.env.avant-restore` en place et redémarrer. Une fois la
restauration validée (quelques jours), supprimer l'ancienne base
(`dropdb codeinquest`), supprimer `.env.avant-restore`, et renommer
proprement la base restaurée si vous le souhaitez (`ALTER DATABASE ... RENAME`,
service arrêté). Tant qu'un doute subsiste, ne supprimez rien.

Restauration pour retour arrière d'une mise à jour dont la migration a modifié
la base : même procédure, avec le fichier indiqué par `update.sh`
(« Sauvegarde prise avant la migration »), **et** retour du code (§ 5).

## 5. Retour arrière d'une mise à jour

`update.sh` n'effectue **aucun retour arrière automatique**. En cas d'échec il
affiche le commit précédent. Code seul (migration non appliquée ou compatible) :

```bash
cd /opt/codeinquest
git checkout --detach <commit précédent>
npm ci && npx prisma generate && npm run build
sudo systemctl restart codeinquest
# plus tard, pour reprendre les mises à jour :  git checkout main
```

Si une migration a été appliquée et que l'ancien code n'est pas compatible avec le
nouveau schéma : restaurer la base (§ 4) avec la sauvegarde prise avant la
migration. Tant que le dépôt est en « detached HEAD », `update.sh` échoue au
`git pull` (volontaire) : refaire `git checkout main`.

**Migration en échec.** PostgreSQL exécute chaque migration dans une
transaction : une migration qui échoue n'a normalement rien modifié, mais Prisma la
marque « failed » et refuse les suivantes (`P3009`).
```bash
npx prisma migrate status
npx prisma migrate resolve --rolled-back <nom_de_la_migration>   # après avoir vérifié que rien n'a été appliqué
# corriger la migration dans git (elle n'a jamais été appliquée), puis relancer update.sh
```
Si la migration a été partiellement appliquée (cas rare : instructions non
transactionnelles), restaurer la sauvegarde (§ 4) plutôt que de bricoler.

## 6. Journaux

```bash
journalctl -u codeinquest -f                       # le site, en direct
journalctl -u codeinquest --since "1 hour ago" --no-pager
journalctl -u codeinquest-backup -n 50 --no-pager  # dernières sauvegardes
journalctl -u caddy -n 50 --no-pager               # HTTPS / certificats
```

## 7. Surveillance minimale

- Sur le VPS : `systemctl is-active codeinquest` (doit répondre `active`),
  `systemctl --failed` (aucune unité, en particulier `codeinquest-backup`),
  `systemctl list-timers codeinquest-backup.timer`.
- Santé applicative : `curl -s -i http://127.0.0.1:3000/api/health` → `200` et
  `{"status":"ok"}` si la base répond ; `503` (corps `{"status":"unavailable"}`,
  sans détail) si la base est injoignable ou met plus de 3 s à répondre. Route
  publique, sans authentification ni donnée sensible, `Cache-Control: no-store`.
- Depuis l'extérieur : un moniteur HTTP sur
  `https://codinquest.guirectalmo.com/api/health` (réponse 200 attendue) toutes
  les 5 minutes, avec alerte email. UptimeRobot (offre gratuite), Better Stack ou
  Uptime Kuma conviennent ; à créer par Guirec, rien n'est automatisé ici. Contrairement
  à `/robots.txt`, cette URL détecte aussi une base inaccessible (et un site
  ou un Caddy tombé).
- Après une mise à jour : `ls -lt /var/backups/codeinquest | head -3` — une
  sauvegarde fraîche doit exister ; et chaque semaine, vérifier la sauvegarde
  quotidienne (date du dernier fichier).
- Disque : `df -h /var/backups` (une sauvegarde pèse quelques centaines de ko
  aujourd'hui).

## 8. Règle sudoers minimale

Seul droit donné à `codeinquest` : redémarrer son propre service, rien d'autre
(ni `stop`, ni un autre service, ni d'autres arguments).

```
# /etc/sudoers.d/codeinquest   (chmod 440 ; valider avec visudo -cf)
codeinquest ALL=(root) NOPASSWD: /usr/bin/systemctl restart codeinquest
```

Vérifié : `sudo -n systemctl restart codeinquest` passe ; `restart ssh`,
`stop codeinquest` et `restart codeinquest --now` sont refusés
(« a password is required »).

## 9. HTTPS, `AUTH_TRUST_HOST` et adresse IP du client (vérifié en réel)

Montage de test : `next build` + `next start` (NODE_ENV=production), Caddy 2
(`tls internal`, `reverse_proxy 127.0.0.1:3000`) dans le même espace réseau que
Next, client externe sur un autre conteneur.

**9.1 `AUTH_TRUST_HOST`.** Sans `AUTH_TRUST_HOST=true`, en production derrière
Caddy, Auth.js (NextAuth v5) rejette l'hôte même si `NEXTAUTH_URL` est défini :
`/api/auth/session` et `/api/auth/csrf` répondent **500**
(`[auth][error] UntrustedHost: Host must be trusted`) → connexion impossible
(`/auth/signin` s'affiche en 200 mais le formulaire échoue). Avec
`AUTH_TRUST_HOST=true` : 200, inscription → connexion (302 + cookie de session)
→ `/api/auth/session` renvoie l'utilisateur → `/dashboard` 200. La variable est
donc **obligatoire** ; elle est fixée dans `deploy/codeinquest.service`
(`Environment=AUTH_TRUST_HOST=true`) et peut aussi l'être dans `.env`.

**9.2 Adresse IP du client.** `lib/rate-limit.ts › getClientIp` prend le
**premier** élément de `x-forwarded-for`, sinon `x-real-ip`. Constats :

| Cas | Résultat |
| --- | --- |
| Via Caddy (Caddyfile par défaut), client envoie `X-Forwarded-For: 6.6.6.6` | Next reçoit `x-forwarded-for: <IP réelle du client>` : l'en-tête client est **écrasé** |
| Via Caddy, client envoie `X-Real-IP: 8.8.8.8` | Transmis tel quel (Caddy ne le touche pas). Sans effet tant que `x-forwarded-for` est présent (toujours le cas derrière Caddy), mais à neutraliser : `header_up X-Real-IP {remote_host}` (ajouté au `Caddyfile`, vérifié) |
| 8 inscriptions avec 8 `X-Forwarded-For` différents via Caddy | 5 × 400 puis **429** : la limite par IP tient |
| Mêmes requêtes directement sur le port de Next lié à `0.0.0.0` | 8 × 400, jamais de 429 : **contournement possible** |
| Connexion directe au port 3000 avec `-H 127.0.0.1` depuis une autre machine | refusée (connexion impossible) |
| Caddy avec `servers { trusted_proxies static private_ranges }` et client en réseau privé | `x-forwarded-for: 6.6.6.6, <IP réelle>` : l'en-tête client est **conservé** et le 1ᵉʳ élément est falsifiable |

Conclusions et consignes :
1. Le `Caddyfile` fourni suffit, **à condition que Next ne soit pas joignable
   sans passer par Caddy** : d'où `-H 127.0.0.1` (ajouté à l'unité, vérifié) et le
   pare-feu (`ufw`, port 3000 fermé). Si Next écoutait sur toutes les
   interfaces, il suffirait d'envoyer son propre `X-Forwarded-For` au port 3000
   pour contourner la limite d'inscription (`signup:<ip>`).
2. Ne **jamais** ajouter `trusted_proxies` au Caddy du VPS (ni placer un CDN/Cloudflare
   devant) sans adapter `getClientIp` : Caddy *ajouterait* l'IP réelle à la fin de
   la liste fournie par le client, et le code lit le début.
3. Faiblesse résiduelle de l'application (hors périmètre de cette PR, code non
   modifié) : `getClientIp` lit le premier élément de `x-forwarded-for`. Correctif
   minimal si une configuration devait un jour ajouter des proxys : lire le
   **dernier** élément (celui ajouté par le proxy de confiance le plus proche) —
   `forwardedFor.split(',').at(-1)?.trim()` — ou un en-tête que Caddy écrase
   toujours (`X-Real-IP` via `header_up`, ci-dessus). Le limiteur de connexion par
   email (`login:<email>`) ne dépend pas de l'IP.
   Le compteur est en mémoire (remis à zéro à chaque redémarrage du service, donc
   à chaque mise à jour).

**9.3 `-H 127.0.0.1`.** `next start -H 127.0.0.1 -p 3000` écoute bien uniquement
sur la boucle locale (vérifié : refus de connexion depuis un autre conteneur) et
Caddy l'atteint via `127.0.0.1:3000` ; le `Caddyfile` utilise `127.0.0.1` et non
`localhost` pour ne pas dépendre de la résolution de `localhost` (IPv4/IPv6) alors que Next
n'écoute que sur IPv4 (cette résolution n'a pas été testée).

## 10. Ce qui a été vérifié, et ce qui ne l'a pas été

Vérifié en réel (conteneurs jetables Debian 12 / Node 22 / PostgreSQL 16,
Caddy 2 réel) : première installation, mise à jour complète par `update.sh`
(y compris auto-remplacement du script par le `git pull`), sauvegarde, rotation,
restauration dans une base neuve avec comparaison des comptes, bascule par
`.env`, migration cassée, build cassé, contrôle de santé en échec, échec de
sauvegarde, verrou, refus en root, `.env` incomplet, dépôt modifié, règle sudoers,
`systemd-analyze verify` des unités, comportement NextAuth/Caddy (§ 9).

**Non vérifié** : un vrai systemd (les conteneurs n'en ont pas : `systemctl
restart` y était simulé par un script qui relance `next start` avec les mêmes
arguments que l'unité ; `systemd-analyze verify` ne contrôle que la syntaxe ;
le timer n'a pas été déclenché), Caddy sur le VPS avec un vrai certificat
Let's Encrypt, `rsync`/`rclone` vers une destination distante, `ufw`, et
un PostgreSQL installé via `apt` sur le VPS (les tests ont utilisé l'image
officielle `postgres:16` ; l'authentification `-h localhost` suppose le
`pg_hba.conf` par défaut de Debian).
