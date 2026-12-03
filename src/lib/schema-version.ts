import "server-only";
import { createClient } from "@/lib/supabase/server";

/** Version du schéma de base attendue par ce code (fonction public.app_schema_version, migration 17). */
export const EXPECTED_SCHEMA_VERSION = 17;

/** Version minimale pour le dépôt de CV et de certificats (migration 17 : reçus signés par le serveur). */
export const UPLOADS_SCHEMA_VERSION = 17;

/** Vrai si la base de production a reçu la mise à jour SQL demandée (par défaut, la dernière). */
export async function isDatabaseUpToDate(minVersion = EXPECTED_SCHEMA_VERSION): Promise<boolean> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("app_schema_version");
    return !error && Number(data) >= minVersion;
  } catch {
    return false;
  }
}
