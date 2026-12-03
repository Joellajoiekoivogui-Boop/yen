import { createHash } from "node:crypto";

/**
 * Journal des événements de sécurité (échecs de connexion, blocages, sessions expirées…), écrit
 * dans les journaux du serveur (Vercel › Logs) sous forme d'une ligne JSON par événement :
 *   {"type":"securite","event":"connexion_echec","compte":"…","ip":"…"}
 * Jamais de mot de passe, de code, de jeton ni d'adresse e-mail en clair : le compte est
 * pseudonymisé (empreinte SHA-256 tronquée, identique d'un événement à l'autre pour suivre une
 * attaque). Les actions de l'équipe YEN sont, elles, tracées en base (journal d'audit).
 */
export type SecurityEvent =
  | "connexion_echec"
  | "connexion_bloquee"
  | "connexion_compte_desactive"
  | "code_echec"
  | "code_bloque"
  | "email_limite"
  | "mot_de_passe_modifie"
  | "mot_de_passe_actuel_errone"
  | "sessions_revoquees"
  | "session_expiree";

/** Empreinte stable d'un identifiant (adresse e-mail normalisée) : permet de corréler sans l'exposer. */
export function pseudonym(value: string): string {
  return createHash("sha256").update(`yen:${value.trim().toLowerCase()}`).digest("hex").slice(0, 16);
}

export function securityLog(event: SecurityEvent, fields: { email?: string; userId?: string; ip?: string; [key: string]: string | number | boolean | undefined } = {}): void {
  const { email, ...rest } = fields;
  const entry = { type: "securite", event, at: new Date().toISOString(), ...(email ? { compte: pseudonym(email) } : {}), ...rest };
  try {
    console.warn(JSON.stringify(entry));
  } catch {
    // la journalisation ne doit jamais interrompre la requête
  }
}
