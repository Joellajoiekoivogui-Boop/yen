import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { authenticatedAt, sessionExpired, SESSION_MAX_AGE_S, STAFF_SESSION_MAX_AGE_S, unverifiedClaims } from "@/lib/auth/session-policy";
import { isSupabaseConfigured, publicEnv } from "@/lib/env";
import { contentSecurityPolicy } from "@/lib/security/csp";
import { securityLog } from "@/lib/security/log";
import { AUTH_COOKIE_OPTIONS } from "./cookies";

const PROTECTED_PREFIXES = ["/candidat", "/admin", "/partenaire"];

/**
 * À chaque requête : nonce et politique de sécurité du contenu, rafraîchissement
 * de la session Supabase, et redirection des visiteurs non connectés hors des
 * espaces protégés (confort d'ergonomie : l'autorisation réelle est revérifiée
 * côté serveur et en base pour chaque accès).
 */
export async function updateSession(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const isProtected = PROTECTED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
  const nonce = btoa(crypto.randomUUID());
  // Cookie de session présent (vérifié plus bas) : droits d'aperçu et d'envoi de fichiers dès la première page
  const hasSession = request.cookies.getAll().some((c) => c.name.startsWith("sb-") && c.name.includes("-auth-token"));
  const csp = contentSecurityPolicy(nonce, path, hasSession);

  // Next.js lit le nonce dans l'en-tête CSP de la requête et l'applique à ses scripts
  const forward = () => {
    const headers = new Headers(request.headers);
    headers.set("x-nonce", nonce);
    headers.set("content-security-policy", csp);
    const res = NextResponse.next({ request: { headers } });
    res.headers.set("Content-Security-Policy", csp);
    return res;
  };
  const redirectTo = (pathname: string, params: Record<string, string> = {}) => {
    const url = request.nextUrl.clone();
    url.pathname = pathname;
    url.search = "";
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = NextResponse.redirect(url);
    res.headers.set("Content-Security-Policy", csp);
    return res;
  };

  if (!isSupabaseConfigured()) return isProtected ? redirectTo("/connexion", { config: "manquante" }) : forward();

  // Visiteur sans cookie de session : rien à rafraîchir ni à vérifier
  if (!hasSession) return isProtected ? redirectTo("/connexion", { suivant: path }) : forward();

  let response = forward();
  // cookies posés par Supabase (rafraîchissement ou fermeture de session), à recopier sur une redirection
  const written: { name: string; value: string; options?: Parameters<typeof response.cookies.set>[2] }[] = [];
  const supabase = createServerClient(publicEnv.supabaseUrl, publicEnv.supabaseAnonKey, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = forward();
        written.push(...cookiesToSet);
        written.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  // getSession() lit la session dans les cookies et ne contacte Supabase Auth que pour
  // rafraîchir un jeton sur le point d'expirer : aucun aller-retour réseau à chaque clic.
  // Elle ne vérifie pas la signature : cette redirection n'est qu'un confort, l'identité est
  // vérifiée dans chaque page et action (getClaims) et par la base (RLS) à chaque requête.
  let signedIn = false;
  let accessToken: string | undefined;
  try {
    const { data } = await supabase.auth.getSession();
    accessToken = data?.session?.access_token;
    signedIn = Boolean(accessToken);
  } catch {
    signedIn = false;
  }

  // Session trop ancienne (voir session-policy.ts) : fermée côté Supabase (jeton de rafraîchissement
  // révoqué, y compris pour une copie volée des cookies) puis nouvelle connexion demandée. Le jeton
  // n'est pas vérifié ici : au pire, un jeton falsifié ne ferme que sa propre session.
  if (signedIn) {
    const authAt = authenticatedAt(unverifiedClaims(accessToken));
    const staffArea = path === "/admin" || path.startsWith("/admin/");
    if (sessionExpired(authAt, SESSION_MAX_AGE_S) || (staffArea && sessionExpired(authAt, STAFF_SESSION_MAX_AGE_S))) {
      try {
        await supabase.auth.signOut({ scope: "local" });
      } catch {
        // cookies effacés quand même ci-dessous ; la base refuse déjà les droits d'une session trop ancienne
      }
      for (const c of request.cookies.getAll()) {
        if (c.name.startsWith("sb-") && !written.some((w) => w.name === c.name)) written.push({ name: c.name, value: "", options: { ...AUTH_COOKIE_OPTIONS, maxAge: 0 } });
      }
      const sub = unverifiedClaims(accessToken)?.sub;
      securityLog("session_expiree", { userId: typeof sub === "string" ? sub : undefined, zone: staffArea ? "administration" : "site" });
      const res = isProtected ? redirectTo("/connexion", { session: "expiree", suivant: path }) : forward();
      written.forEach(({ name, value, options }) => res.cookies.set(name, value, options));
      return res;
    }
  }

  if (!signedIn && isProtected) return redirectTo("/connexion", { suivant: path });
  return response;
}
