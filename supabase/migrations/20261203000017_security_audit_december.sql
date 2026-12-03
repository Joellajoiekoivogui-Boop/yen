-- =============================================================================
-- Migration 17 : corrections de l'audit de sécurité de décembre 2026
--  1. Dépôt de fichiers : seul le serveur du site peut déclarer un fichier « contrôlé »
--     et fournir le texte extrait d'un CV. Chaque enregistrement porte un reçu signé
--     (HMAC-SHA256) par le serveur avec une clé secrète partagée avec la base
--     (private.app_secrets, jamais exposée par l'API). Sans reçu valide, le fichier est
--     enregistré « non analysé » et le texte fourni est ignoré.
--  2. Stockage : un fichier déjà enregistré ne peut plus être supprimé puis remplacé
--     par un autre contenu au même emplacement (substitution après contrôle).
--  3. Sessions du personnel : les droits d'administration (permissions, rôle du
--     personnel) ne sont accordés qu'aux sessions ouvertes depuis moins de 12 heures.
-- Peut être exécutée plusieurs fois sans risque.
-- =============================================================================

-- 1. Clé de signature des reçus de dépôt, dans un schéma non exposé par l'API
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create table if not exists private.app_secrets (
  name text primary key,
  value text not null check (length(value) >= 32),
  updated_at timestamptz not null default now()
);
revoke all on private.app_secrets from public, anon, authenticated;

-- Clé générée une seule fois. À recopier dans la variable UPLOAD_SIGNING_SECRET du serveur :
--   select value from private.app_secrets where name = 'upload_signing_key';
insert into private.app_secrets (name, value)
values ('upload_signing_key', encode(extensions.gen_random_bytes(32), 'hex'))
on conflict (name) do nothing;

-- Vérifie un reçu « <expiration unix>.<signature hexadécimale> » pour le contenu donné.
create or replace function public._upload_receipt_ok(p_payload text, p_receipt text)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare
  v_key text;
  v_exp bigint;
  v_sig text;
begin
  if p_receipt is null or p_receipt !~ '^\d{10}\.[0-9a-f]{64}$' then return false; end if;
  select value into v_key from private.app_secrets where name = 'upload_signing_key';
  if v_key is null then return false; end if;
  v_exp := split_part(p_receipt, '.', 1)::bigint;
  v_sig := split_part(p_receipt, '.', 2);
  -- reçu valable 15 minutes au plus après sa création
  if v_exp < extract(epoch from now())::bigint or v_exp > extract(epoch from now())::bigint + 900 then return false; end if;
  return encode(extensions.hmac(convert_to(p_payload || '|' || v_exp::text, 'UTF8'), convert_to(v_key, 'UTF8'), 'sha256'), 'hex') = v_sig;
end $$;
revoke all on function public._upload_receipt_ok(text, text) from public, anon, authenticated;

-- CV : nouvelle signature (reçu du serveur). L'ancienne est supprimée : elle permettait
-- d'enregistrer n'importe quel fichier comme « contrôlé » par un appel direct à l'API.
drop function if exists public.register_cv_document(text, text, integer, text, text, text, integer, text, text);
create or replace function public.register_cv_document(
  p_storage_path text, p_filename text, p_size integer, p_sha256 text, p_scan_status text, p_scan_details text,
  p_page_count integer, p_text_status text, p_text text default null, p_receipt text default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_candidate uuid := public.auth_candidate_id();
  v_version integer;
  v_id uuid;
  v_scan text := case when p_scan_status = 'non_analyse' then 'non_analyse' else 'controle_basique_ok' end;
  v_text_status text := case when p_text_status = 'extrait' then 'extrait' else 'ocr_requis' end;
  v_trusted boolean;
begin
  if v_candidate is null then raise exception 'Action réservée aux candidats.' using errcode = '42501'; end if;
  if p_storage_path is null or split_part(p_storage_path, '/', 1) <> v_uid::text or p_storage_path !~* '^[^/]+/[^/]+\.pdf$' then
    raise exception 'Chemin de stockage invalide.' using errcode = '42501';
  end if;
  v_trusted := public._upload_receipt_ok(concat_ws('|', 'cv', v_uid::text, p_storage_path, coalesce(p_sha256, ''), coalesce(p_size, 0)::text,
                                                   v_scan, v_text_status,
                                                   encode(extensions.digest(convert_to(coalesce(p_text, ''), 'UTF8'), 'sha256'), 'hex')),
                                         p_receipt);
  if not v_trusted then
    -- fichier non vérifié par le serveur : jamais présenté comme contrôlé, texte fourni ignoré
    v_scan := 'non_analyse';
    v_text_status := 'ocr_requis';
  end if;
  perform pg_advisory_xact_lock(hashtext('cv:' || v_candidate::text));
  select coalesce(max(version), 0) + 1 into v_version from public.candidate_documents where candidate_id = v_candidate and kind = 'cv';
  update public.candidate_documents set is_current = false
   where candidate_id = v_candidate and kind = 'cv' and is_current and deleted_at is null;
  insert into public.candidate_documents (
    candidate_id, kind, storage_path, original_filename, mime_type, size_bytes, sha256, version, is_current,
    scan_status, scan_details, page_count, text_extraction_status, uploaded_by
  ) values (
    v_candidate, 'cv', p_storage_path, left(coalesce(p_filename, 'cv.pdf'), 255), 'application/pdf', p_size, p_sha256, v_version, true,
    v_scan, case when v_trusted then left(p_scan_details, 2000) else 'Fichier non vérifié par le serveur' end,
    case when v_trusted then p_page_count end, v_text_status, v_uid
  ) returning id into v_id;
  if v_trusted and v_text_status = 'extrait' and coalesce(p_text, '') <> '' then
    insert into public.candidate_document_texts (document_id, candidate_id, method, content)
    values (v_id, v_candidate, 'pdf_text', left(p_text, 200000));
  end if;
  return v_id;
end $$;
revoke all on function public.register_cv_document(text, text, integer, text, text, text, integer, text, text, text) from public, anon;
grant execute on function public.register_cv_document(text, text, integer, text, text, text, integer, text, text, text) to authenticated, service_role;

-- Justificatif de certification : même principe
drop function if exists public.attach_certificate_document(uuid, text, text, text, integer, text, text, text);
create or replace function public.attach_certificate_document(
  p_certification uuid, p_storage_path text, p_filename text, p_mime text, p_size integer, p_sha256 text,
  p_scan_status text, p_scan_details text, p_receipt text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_candidate uuid := public.auth_candidate_id();
  v_old uuid;
  v_old_path text;
  v_id uuid;
  v_ext text := lower(substring(coalesce(p_storage_path, '') from '\.([a-z]+)$'));
  v_scan text := case when p_scan_status = 'non_analyse' then 'non_analyse' else 'controle_basique_ok' end;
  v_trusted boolean;
begin
  if v_candidate is null then raise exception 'Action réservée aux candidats.' using errcode = '42501'; end if;
  select document_id into v_old from public.candidate_certifications where id = p_certification and candidate_id = v_candidate;
  if not found then raise exception 'Certification introuvable.'; end if;
  if p_storage_path is null or split_part(p_storage_path, '/', 1) <> v_uid::text or p_storage_path !~* '^[^/]+/[^/]+\.(pdf|jpe?g|png|webp)$'
     or p_mime not in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')
     or (p_mime = 'application/pdf' and v_ext <> 'pdf') or (p_mime = 'image/jpeg' and v_ext not in ('jpg', 'jpeg'))
     or (p_mime = 'image/png' and v_ext <> 'png') or (p_mime = 'image/webp' and v_ext <> 'webp') then
    raise exception 'Fichier ou chemin de stockage invalide.' using errcode = '42501';
  end if;
  v_trusted := public._upload_receipt_ok(concat_ws('|', 'certificat', v_uid::text, p_storage_path, coalesce(p_sha256, ''),
                                                   coalesce(p_size, 0)::text, p_mime, v_scan),
                                         p_receipt);
  if not v_trusted then v_scan := 'non_analyse'; end if;
  insert into public.candidate_documents (
    candidate_id, kind, storage_path, original_filename, mime_type, size_bytes, sha256, version, is_current, scan_status, scan_details, uploaded_by
  ) values (
    v_candidate, 'certification', p_storage_path, left(coalesce(p_filename, 'certificat'), 255), p_mime, p_size, p_sha256, 1, true,
    v_scan, case when v_trusted then left(p_scan_details, 2000) else 'Fichier non vérifié par le serveur' end, v_uid
  ) returning id into v_id;
  update public.candidate_certifications set document_id = v_id where id = p_certification;
  if v_old is not null then
    update public.candidate_documents set deleted_at = now(), is_current = false
     where id = v_old and deleted_at is null returning storage_path into v_old_path;
  end if;
  return jsonb_build_object('document_id', v_id, 'old_storage_path', v_old_path);
end $$;
revoke all on function public.attach_certificate_document(uuid, text, text, text, integer, text, text, text, text) from public, anon;
grant execute on function public.attach_certificate_document(uuid, text, text, text, integer, text, text, text, text) to authenticated, service_role;

-- 2. Stockage : pas de substitution du contenu d'un fichier déjà enregistré
create or replace function public._storage_path_unregistered(p_name text)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.candidate_documents d where d.storage_path = p_name)
$$;
revoke all on function public._storage_path_unregistered(text) from public, anon;
grant execute on function public._storage_path_unregistered(text) to authenticated;

create or replace function public._storage_path_deletable(p_name text)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.candidate_documents d where d.storage_path = p_name and d.deleted_at is null)
$$;
revoke all on function public._storage_path_deletable(text) from public, anon;
grant execute on function public._storage_path_deletable(text) to authenticated;

drop policy if exists "candidate_documents_insert_own" on storage.objects;
create policy "candidate_documents_insert_own" on storage.objects for insert to authenticated
  with check (bucket_id = 'candidate-documents' and (storage.foldername(name))[1] = auth.uid()::text
              and lower(name) ~ '\.(pdf|jpe?g|png|webp)$'
              and public._is_active_user() and public._storage_quota_ok()
              and public._storage_path_unregistered(name));

-- un document enregistré et non retiré ne peut pas être effacé directement (retrait d'abord)
drop policy if exists "candidate_documents_delete_own" on storage.objects;
create policy "candidate_documents_delete_own" on storage.objects for delete to authenticated
  using (bucket_id = 'candidate-documents' and (storage.foldername(name))[1] = auth.uid()::text
         and public._is_active_user() and public._storage_path_deletable(name));

-- 3. Droits du personnel : session ouverte depuis moins de 12 heures (même durée que l'application,
--    src/lib/auth/session-policy.ts). Horodatage d'authentification lu dans le jeton (claim « amr »).
create or replace function public._privileged_session_ok()
returns boolean language sql stable set search_path = public as $$
  select coalesce(
    (select max((e ->> 'timestamp')::numeric)
       from jsonb_array_elements(case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end) e
      where jsonb_typeof(e) = 'object' and (e ->> 'timestamp') ~ '^\d{1,12}(\.\d+)?$')
      >= extract(epoch from now()) - 12 * 3600,
    true)
$$;
revoke all on function public._privileged_session_ok() from public, anon;
grant execute on function public._privileged_session_ok() to authenticated, service_role;

create or replace function public.has_permission(p_code text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.user_roles ur
    join public.role_permissions rp on rp.role = ur.role
    join public.profiles p on p.id = ur.user_id
    where ur.user_id = auth.uid() and rp.permission_code = p_code and p.is_active
  ) and public._privileged_session_ok()
$$;

create or replace function public.is_staff()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.user_roles ur
    join public.profiles p on p.id = ur.user_id
    where ur.user_id = auth.uid() and p.is_active
      and ur.role in ('super_admin', 'insertion_manager', 'evaluator', 'partner_manager')
  ) and public._privileged_session_ok()
$$;

create or replace function public.current_permissions()
returns setof text language sql stable security definer set search_path = public as $$
  select distinct rp.permission_code
  from public.user_roles ur
  join public.role_permissions rp on rp.role = ur.role
  join public.profiles p on p.id = ur.user_id
  where ur.user_id = auth.uid() and p.is_active and public._privileged_session_ok()
$$;

-- 4. Version du schéma attendue par l'application
create or replace function public.app_schema_version()
returns integer language sql immutable set search_path = public as $$ select 17 $$;
revoke all on function public.app_schema_version() from public, anon;
grant execute on function public.app_schema_version() to authenticated, service_role;
