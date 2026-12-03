import "server-only";
import { createHash, createHmac } from "node:crypto";
import { serverEnv } from "@/lib/env";

/**
 * Reçus de dépôt de fichiers (migration 17).
 *
 * Toutes les écritures passent par la session de l'utilisateur (aucune clé de service) : la base ne
 * peut donc pas distinguer un appel du site d'un appel direct à l'API fait avec le même jeton. Pour
 * qu'un fichier soit enregistré comme « contrôlé » (type réel, contenu actif, antivirus) et que le
 * texte extrait d'un CV soit accepté, le serveur joint un reçu signé (HMAC-SHA256) avec une clé
 * secrète qu'il partage avec la base (UPLOAD_SIGNING_SECRET = private.app_secrets.upload_signing_key).
 * Sans reçu valide, la base enregistre le fichier « non analysé » et ignore le texte fourni.
 *
 * Le contenu signé doit rester identique à celui que recalcule la base (fonctions
 * register_cv_document et attach_certificate_document).
 */

const RECEIPT_TTL_S = 10 * 60;

/** Statut d'analyse tel que la base l'enregistre. */
export const storedScanStatus = (scanStatus: string) => (scanStatus === "non_analyse" ? "non_analyse" : "controle_basique_ok");

export const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export function cvReceiptPayload(p: { userId: string; path: string; sha256: string; size: number; scanStatus: string; textStatus: string; text: string | null }): string {
  return ["cv", p.userId, p.path, p.sha256, String(p.size), storedScanStatus(p.scanStatus), p.textStatus === "extrait" ? "extrait" : "ocr_requis", sha256Hex(p.text ?? "")].join("|");
}

export function certificateReceiptPayload(p: { userId: string; path: string; sha256: string; size: number; mime: string; scanStatus: string }): string {
  return ["certificat", p.userId, p.path, p.sha256, String(p.size), p.mime, storedScanStatus(p.scanStatus)].join("|");
}

/** Reçu « <expiration unix>.<signature hexadécimale> ». */
export function signReceipt(payload: string, key: string, nowS = Math.floor(Date.now() / 1000)): string {
  const exp = nowS + RECEIPT_TTL_S;
  const sig = createHmac("sha256", key).update(`${payload}|${exp}`, "utf8").digest("hex");
  return `${exp}.${sig}`;
}

/** Reçu signé avec la clé du serveur, ou null si la clé n'est pas configurée (fichier enregistré « non analysé »). */
export function uploadReceipt(payload: string): string | null {
  const key = serverEnv().uploadSigningSecret;
  if (!isUsableSigningKey(key)) {
    console.error("[documents] UPLOAD_SIGNING_SECRET absente ou trop courte : fichier enregistré comme non analysé");
    return null;
  }
  return signReceipt(payload, key);
}

export const isUsableSigningKey = (key: string | undefined): key is string => typeof key === "string" && key.length >= 32;
