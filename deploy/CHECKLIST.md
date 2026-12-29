# Checklist de mise en ligne — codinquest.guirectalmo.com

## Avant de commencer
- [x] Contact éditeur (`sangwyss.dev@gmail.com`) renseigné dans
      `app/confidentialite/page.tsx` et `app/cgu/page.tsx`
- [ ] Vérifier `deploy/codeinquest.service` : chemin (`/opt/codeinquest`),
      user (`codeinquest`) et port (`3000`) conviennent, ou les adapter

## DNS (chez le registrar)
- [ ] Ajouter un enregistrement A `codinquest` → IP publique du VPS
      (AAAA en plus si IPv6)
- [ ] Attendre la propagation (quelques minutes à quelques heures)

## VPS — prérequis système
- [ ] Node.js 20+ LTS installé
- [ ] PostgreSQL installé
- [ ] Caddy installé

## Base de données
- [ ] Créer l'utilisateur et la base PostgreSQL (`codeinquest` / `codeinquest`)
- [ ] Choisir un mot de passe fort pour cet utilisateur (ne pas le réutiliser
      ailleurs, ne jamais le mettre dans un fichier commité)

## Code et configuration
- [ ] Cloner le repo dans `/opt/codeinquest`
- [ ] Copier `.env.example` vers `.env`
- [ ] Renseigner `DATABASE_URL` avec le vrai mot de passe DB
- [ ] Renseigner `NEXTAUTH_SECRET` (valeur générée : voir conversation,
      ne pas réutiliser le secret du `.env` local de dev)
- [ ] Vérifier `NEXTAUTH_URL` et `NEXT_PUBLIC_SITE_URL` =
      `https://codinquest.guirectalmo.com`
- [ ] Emails (Brevo) : créer/vérifier le domaine expéditeur dans Brevo et publier
      les enregistrements DNS **SPF** et **DKIM** (Brevo → Senders & domains) ;
      sans cela les emails de vérification/réinitialisation finissent en spam
- [ ] Renseigner `EMAIL_FROM` (adresse du domaine vérifié) et `EMAIL_FROM_NAME`
- [ ] Guirec pose lui-même `BREVO_API_KEY` dans `.env` sur le serveur (jamais
      dans le dépôt, ni dans une conversation). Sans elle, l'inscription crée le
      compte mais l'email échoue (erreur dans les logs) : personne ne peut jouer
- [ ] `npm ci`
- [ ] `npx prisma generate`

## Base de données — schéma et contenu
- [ ] Base **vide** (première installation) : `npx prisma migrate deploy`
      (crée les tables depuis `prisma/migrations/`)
- [ ] Base **déjà créée avant les migrations** (via `db push`) : ne PAS lancer
      `migrate deploy` en premier (erreur P3005). Vérifier l'absence d'écart :
      `npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code`
      puis adopter la baseline : `npx prisma migrate resolve --applied 00000000000000_baseline`
      et `npx prisma migrate deploy` (doit afficher « No pending migrations »)
- [ ] Chaque mise à jour ultérieure : `npx prisma migrate deploy` avant de relancer le service
      (jamais `migrate dev`, `migrate reset` ni `db push` en production)
- [ ] `NODE_ENV=production npx prisma db seed` (charge/met à jour les 360 questions / 42 quiz ;
      idempotent, ne touche à aucune donnée utilisateur)
- [ ] Ne PAS définir `SEED_ADMIN_PASSWORD` ni `SEED_RESET` : aucun compte admin
      n'est créé en production et le reset y est refusé

## Build et service
- [ ] `npm run build`
- [ ] Créer l'utilisateur système `codeinquest`
- [ ] Copier `deploy/codeinquest.service` vers `/etc/systemd/system/`
- [ ] `systemctl daemon-reload && systemctl enable --now codeinquest`
- [ ] `systemctl status codeinquest` → `active (running)`

## Reverse proxy / HTTPS
- [ ] Copier `deploy/Caddyfile` vers `/etc/caddy/Caddyfile`
- [ ] `systemctl restart caddy`
- [ ] Vérifier que le certificat Let's Encrypt est bien émis

## Firewall
- [ ] `ufw allow 80,443/tcp`
- [ ] `ufw allow OpenSSH`
- [ ] `ufw enable`
- [ ] Vérifier que le port 3000 n'est pas accessible depuis l'extérieur

## Exploitation
Détails et explications : [`deploy/OPERATIONS.md`](OPERATIONS.md).
- [ ] `apt install postgresql-client` (fournit `pg_dump` / `pg_restore`, version
      >= celle du serveur PostgreSQL)
- [ ] Dossier des sauvegardes :
      `install -d -o codeinquest -g codeinquest -m 700 /var/backups/codeinquest`
- [ ] `DATABASE_URL` au format `postgresql://user:mdp@hote:port/base` (mot de passe
      encodé URL) : c'est ce que lit `deploy/backup.sh`
- [ ] Copier `deploy/codeinquest-backup.service` et `deploy/codeinquest-backup.timer`
      vers `/etc/systemd/system/`, puis `systemctl daemon-reload` et
      `systemctl enable --now codeinquest-backup.timer`
- [ ] `systemctl list-timers codeinquest-backup.timer` affiche la prochaine exécution
- [ ] Règle sudoers : `/etc/sudoers.d/codeinquest` contenant
      `codeinquest ALL=(root) NOPASSWD: /usr/bin/systemctl restart codeinquest`,
      `chmod 440`, puis `visudo -cf /etc/sudoers.d/codeinquest` sans erreur
- [ ] Tester la sauvegarde une fois : `sudo -u codeinquest /opt/codeinquest/deploy/backup.sh`
      (un fichier `codeinquest-*.dump` apparaît dans `/var/backups/codeinquest`)
- [ ] Tester la mise à jour une fois, en tant que `codeinquest` (jamais root) :
      `/opt/codeinquest/deploy/update.sh` (`FORCE=1` s'il n'y a rien de nouveau)
- [ ] Copie des sauvegardes **hors du VPS** (rsync/ssh ou rclone chiffré, au choix
      de Guirec ; voir OPERATIONS.md § 3), puis test d'une restauration
- [ ] Supervision externe (UptimeRobot ou équivalent gratuit) sur
      `https://codinquest.guirectalmo.com/api/health`, alerte par email

## Vérifications finales
- [ ] `https://codinquest.guirectalmo.com` répond en HTTPS
- [ ] `/robots.txt` et `/sitemap.xml` pointent vers le bon domaine
- [ ] Inscription → email reçu (hors spam) → clic sur le lien → connexion → quiz jouable
- [ ] Un compte non confirmé ne peut pas se connecter (message + « Renvoyer l'email »)
- [ ] « Mot de passe oublié ? » → email reçu → nouveau mot de passe → connexion ; l'ancien
      lien est refusé
- [ ] Les comptes créés avant la migration `email_verification_tokens` sont bien vérifiés
      (`SELECT count(*) FROM "User" WHERE "emailVerified" IS NULL` → 0 juste après la migration)
- [ ] Le compte `admin@test.com` n'existe pas (`SELECT 1 FROM "User" WHERE email='admin@test.com'` → 0 ligne ; le supprimer sinon, il vient d'un ancien seed)
- [ ] Lien RGPD / CGU visibles et fonctionnels sur la landing et le signup
