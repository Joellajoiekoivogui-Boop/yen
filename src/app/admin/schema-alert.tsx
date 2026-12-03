import { Alert } from "@/components/ui";
import { isUsableSigningKey } from "@/features/documents/receipt";
import { serverEnv } from "@/lib/env";
import { isDatabaseUpToDate } from "@/lib/schema-version";

/**
 * Bandeaux affichés à l'équipe YEN tant que la mise à jour SQL n'a pas été appliquée dans Supabase,
 * ou que la clé de signature des dépôts de fichiers manque dans la configuration du serveur.
 */
export async function SchemaOutdatedAlert() {
  if (!(await isDatabaseUpToDate())) {
    return (
      <Alert tone="error" title="Base de données à mettre à jour">
        Certaines fonctions (CV, certificats, notifications) ne marcheront pas tant que la mise à jour n&apos;est pas faite. Dans Supabase : menu{" "}
        <strong>SQL Editor</strong> › <strong>New query</strong>, collez tout le contenu du fichier <code>supabase/installation/4-MISE-A-JOUR.sql</code>, puis cliquez sur{" "}
        <strong>Run</strong>. Rechargez ensuite cette page : ce message disparaît.
      </Alert>
    );
  }
  if (!isUsableSigningKey(serverEnv().uploadSigningSecret)) {
    return (
      <Alert tone="warning" title="Clé de signature des dépôts manquante">
        Les CV et certificats déposés sont enregistrés comme <em>non analysés</em> et le texte des CV n&apos;est pas conservé. Dans Supabase › <strong>SQL Editor</strong>, exécutez{" "}
        <code>select value from private.app_secrets where name = &apos;upload_signing_key&apos;;</code> puis copiez la valeur dans la variable{" "}
        <code>UPLOAD_SIGNING_SECRET</code> du serveur (Vercel › Settings › Environment Variables) et redéployez. Voir docs/DEPLOIEMENT.md.
      </Alert>
    );
  }
  return null;
}
