/**
 * Audit de sécurité de décembre 2026 : reçus de dépôt signés, durée maximale des sessions,
 * adresse IP du visiteur et journal de sécurité.
 */
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const headerValues = new Map<string, string>();
vi.mock("next/headers", () => ({ headers: async () => ({ get: (k: string) => headerValues.get(k.toLowerCase()) ?? null }) }));

import { certificateReceiptPayload, cvReceiptPayload, isUsableSigningKey, signReceipt, storedScanStatus, uploadReceipt } from "@/features/documents/receipt";
import { authenticatedAt, sessionExpired, SESSION_MAX_AGE_S, STAFF_SESSION_MAX_AGE_S, unverifiedClaims } from "@/lib/auth/session-policy";
import { clientIp } from "@/lib/action";
import { pseudonym, securityLog } from "@/lib/security/log";

const KEY = "k".repeat(64);
const USER = "00000000-0000-4000-8000-000000000001";

describe("Reçus de dépôt de fichiers", () => {
  afterEach(() => { delete process.env.UPLOAD_SIGNING_SECRET; });

  it("le contenu signé reprend exactement ce que la base recalcule", () => {
    const payload = cvReceiptPayload({ userId: USER, path: `${USER}/a.pdf`, sha256: "a".repeat(64), size: 12, scanStatus: "propre", textStatus: "extrait", text: "abc" });
    // sha256("abc")
    expect(payload).toBe(`cv|${USER}|${USER}/a.pdf|${"a".repeat(64)}|12|controle_basique_ok|extrait|ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`);
    expect(certificateReceiptPayload({ userId: USER, path: `${USER}/c.png`, sha256: "b".repeat(64), size: 3, mime: "image/png", scanStatus: "non_analyse" }))
      .toBe(`certificat|${USER}|${USER}/c.png|${"b".repeat(64)}|3|image/png|non_analyse`);
    expect(storedScanStatus("rejete")).toBe("controle_basique_ok");
  });

  it("un texte absent est signé comme un texte vide, et le statut « ocr_requis » est normalisé", () => {
    const p = cvReceiptPayload({ userId: USER, path: "p", sha256: "s", size: 1, scanStatus: "non_analyse", textStatus: "autre", text: null });
    expect(p.endsWith("|non_analyse|ocr_requis|e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")).toBe(true);
  });

  it("le reçu est « expiration.HMAC-SHA256(contenu|expiration) » valable 10 minutes", () => {
    const receipt = signReceipt("contenu", KEY, 1_800_000_000);
    const [exp, sig] = receipt.split(".");
    expect(Number(exp)).toBe(1_800_000_600);
    expect(sig).toBe(createHmac("sha256", KEY).update("contenu|1800000600").digest("hex"));
    expect(receipt).toMatch(/^\d{10}\.[0-9a-f]{64}$/);
  });

  it("sans clé ou avec une clé trop courte, aucun reçu (le fichier sera « non analysé »)", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(uploadReceipt("x")).toBeNull();
    process.env.UPLOAD_SIGNING_SECRET = "court";
    expect(uploadReceipt("x")).toBeNull();
    process.env.UPLOAD_SIGNING_SECRET = KEY;
    expect(uploadReceipt("x")).toMatch(/^\d{10}\.[0-9a-f]{64}$/);
    expect(isUsableSigningKey(KEY)).toBe(true);
    spy.mockRestore();
  });
});

describe("Durée maximale des sessions", () => {
  const now = 2_000_000_000;

  it("lit la date d'authentification la plus récente du claim amr", () => {
    expect(authenticatedAt({ amr: [{ method: "password", timestamp: 100 }, { method: "otp", timestamp: 300 }] })).toBe(300);
    expect(authenticatedAt({ amr: [{ method: "oauth" }] })).toBeNull();
    expect(authenticatedAt({})).toBeNull();
    expect(authenticatedAt(null)).toBeNull();
    expect(authenticatedAt({ amr: "password" })).toBeNull();
  });

  it("30 jours pour tout compte, 12 heures pour le personnel", () => {
    expect(SESSION_MAX_AGE_S).toBe(30 * 24 * 3600);
    expect(STAFF_SESSION_MAX_AGE_S).toBe(12 * 3600);
    expect(sessionExpired(now - 11 * 3600, STAFF_SESSION_MAX_AGE_S, now)).toBe(false);
    expect(sessionExpired(now - 13 * 3600, STAFF_SESSION_MAX_AGE_S, now)).toBe(true);
    expect(sessionExpired(now - 29 * 24 * 3600, SESSION_MAX_AGE_S, now)).toBe(false);
    expect(sessionExpired(now - 31 * 24 * 3600, SESSION_MAX_AGE_S, now)).toBe(true);
    // date inconnue : jamais jugée expirée (la base applique la même règle)
    expect(sessionExpired(null, STAFF_SESSION_MAX_AGE_S, now)).toBe(false);
  });

  it("décode les claims d'un jeton sans en dépendre pour autoriser", () => {
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const token = `${b64({ alg: "ES256" })}.${b64({ sub: USER, amr: [{ method: "password", timestamp: 42 }] })}.signature`;
    expect(authenticatedAt(unverifiedClaims(token))).toBe(42);
    expect(unverifiedClaims("pas-un-jeton")).toBeNull();
    expect(unverifiedClaims(`a.${Buffer.from("{").toString("base64url")}.c`)).toBeNull();
    expect(unverifiedClaims(undefined)).toBeNull();
  });
});

describe("Adresse IP du visiteur", () => {
  beforeEach(() => headerValues.clear());

  it("préfère x-real-ip, posé par l'hébergeur", async () => {
    headerValues.set("x-real-ip", "203.0.113.7");
    headerValues.set("x-forwarded-for", "1.2.3.4, 203.0.113.7");
    expect(await clientIp()).toBe("203.0.113.7");
  });

  it("sinon la dernière adresse de x-forwarded-for (la première peut être inventée par le visiteur)", async () => {
    headerValues.set("x-forwarded-for", "6.6.6.6, 198.51.100.9");
    expect(await clientIp()).toBe("198.51.100.9");
  });

  it("aucune en-tête : valeur neutre", async () => {
    expect(await clientIp()).toBe("inconnu");
  });
});

describe("Journal de sécurité", () => {
  it("n'écrit jamais l'adresse e-mail en clair", () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((l: string) => { lines.push(l); });
    securityLog("connexion_echec", { email: "Awa.Bah@Exemple.gn ", ip: "203.0.113.7" });
    spy.mockRestore();
    const entry = JSON.parse(lines[0]);
    expect(entry).toMatchObject({ type: "securite", event: "connexion_echec", ip: "203.0.113.7", compte: pseudonym("awa.bah@exemple.gn") });
    expect(lines[0]).not.toMatch(/awa|exemple/i);
  });
});
