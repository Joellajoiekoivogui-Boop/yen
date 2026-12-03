# Sauvegardes de la base de données

Le plan gratuit de Supabase ne fait **aucune sauvegarde automatique** (le plan Pro conserve 7 jours de
sauvegardes quotidiennes). Le workflow GitHub `.github/workflows/sauvegarde-base.yml` exporte donc chaque
jour la base (rôles, schéma, données) avec la CLI Supabase, la **chiffre** (AES-256) puis la conserve
30 jours comme artefact du workflow.

> Le dépôt est public : les sauvegardes ne sont jamais déposées en clair, ni dans le dépôt ni dans un
> artefact. Elles contiennent des données personnelles (candidats, empreintes de mots de passe de
> `auth.users`) : la phrase secrète doit rester connue des seuls administrateurs.

## Mise en place (une fois)

1. Supabase › **Connect** › *Session pooler* : copier la chaîne de connexion (les machines GitHub n'ont
   pas d'IPv6 ; l'adresse directe `db.<ref>.supabase.co` ne fonctionne pas sans l'option IPv4).
2. GitHub › dépôt › *Settings* › *Secrets and variables* › *Actions* › **New repository secret** :
   - `SUPABASE_DB_URL` : la chaîne de connexion, mot de passe de la base compris ;
   - `BACKUP_PASSPHRASE` : une phrase secrète longue (20 caractères au moins), conservée aussi hors de
     GitHub (gestionnaire de mots de passe de l'équipe). **Sans elle, les sauvegardes sont perdues.**
3. *Actions* › **Sauvegarde de la base** › *Run workflow* : vérifier que l'exécution réussit et qu'un
   artefact `yen-base-AAAA-MM-JJTHHMMZ` apparaît.

GitHub suspend les workflows planifiés d'un dépôt public sans activité depuis 60 jours : un e-mail
prévient ; il suffit alors de les réactiver dans l'onglet *Actions*.

## Restauration (à tester au moins une fois par trimestre)

```bash
gpg --decrypt yen-base-AAAA-MM-JJTHHMMZ.tar.gz.gpg > sauvegarde.tar.gz   # demande la phrase secrète
mkdir sauvegarde && tar -xzf sauvegarde.tar.gz -C sauvegarde
# Restauration dans un projet Supabase VIERGE (jamais par-dessus la production sans décision explicite) :
psql "$URL_NOUVEAU_PROJET" --single-transaction -v ON_ERROR_STOP=1 \
  -f sauvegarde/roles.sql -f sauvegarde/schema.sql -c 'SET session_replication_role = replica' -f sauvegarde/data.sql
```

Après restauration : reporter la clé `UPLOAD_SIGNING_SECRET` (table `private.app_secrets`, voir
`docs/DEPLOIEMENT.md`), vérifier la connexion et le téléchargement d'un CV.

## Limites

- Les **fichiers** (CV, justificatifs) du stockage Supabase ne sont pas dans cette sauvegarde : seules
  leurs métadonnées le sont. Pour les fichiers, prévoir une copie périodique du bucket
  `candidate-documents` (ou le plan Pro).
- Perte de données possible jusqu'à 24 heures (une sauvegarde par jour). Pour moins, le plan Pro et la
  restauration à la seconde (PITR) de Supabase sont nécessaires.
