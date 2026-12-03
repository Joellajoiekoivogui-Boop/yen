/**
 * Durée maximale des sessions (audit de sécurité de décembre 2026).
 *
 * Supabase Auth garde une session ouverte indéfiniment tant que son jeton de rafraîchissement est
 * utilisé (la limitation de durée « Time-box user sessions » est réservée aux offres payantes) et
 * @supabase/ssr pose des cookies valables 400 jours. Sur un ordinateur partagé (cybercafé, salle de
 * formation) ou après un vol de cookies, l'accès resterait donc ouvert sans limite.
 *
 * La date de connexion est lue dans le claim « amr » du jeton d'accès (signé par Supabase) :
 * elle ne change pas quand le jeton est rafraîchi.
 *  - toute session : 30 jours au plus, puis nouvelle connexion ;
 *  - personnel YEN (accès aux données de tous les candidats) : 12 heures au plus. Cette limite est
 *    aussi appliquée par la base (fonction _privileged_session_ok, migration 17) : les deux valeurs
 *    doivent rester identiques.
 */
export const SESSION_MAX_AGE_S = 30 * 24 * 3600;
export const STAFF_SESSION_MAX_AGE_S = 12 * 3600;

/** Date de la dernière authentification (secondes Unix) d'après le claim amr, ou null s'il est absent. */
export function authenticatedAt(claims: unknown): number | null {
  const amr = (claims as { amr?: unknown } | null | undefined)?.amr;
  if (!Array.isArray(amr)) return null;
  let latest: number | null = null;
  for (const entry of amr) {
    const ts = (entry as { timestamp?: unknown } | null)?.timestamp;
    if (typeof ts === "number" && Number.isFinite(ts) && ts > 0) latest = latest == null ? ts : Math.max(latest, ts);
  }
  return latest;
}

/** Vrai si la session ouverte à `authAt` a dépassé `maxAgeS`. Sans date connue, la session n'est pas jugée expirée. */
export function sessionExpired(authAt: number | null, maxAgeS: number, nowS = Date.now() / 1000): boolean {
  return authAt != null && nowS - authAt > maxAgeS;
}

/** Claims d'un jeton d'accès (lecture seule, SANS vérification de signature : à n'utiliser que pour fermer une session). */
export function unverifiedClaims(accessToken: string | undefined | null): Record<string, unknown> | null {
  const part = accessToken?.split(".")[1];
  if (!part) return null;
  try {
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="));
    const claims = JSON.parse(json) as unknown;
    return claims && typeof claims === "object" ? (claims as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
