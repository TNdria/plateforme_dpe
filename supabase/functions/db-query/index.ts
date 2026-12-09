// DPE Edge Function - v31 2026-02-17 - Added login action
// Schema: fpe_e1 student columns (T1_F, T1_G, etc.) are character varying, need ::text cast
// Structural columns (SECTEUR, CODE_ZAP, CODE_DREN) are integer - no cast needed
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { Client } from "https://deno.land/x/postgres@v0.17.0/mod.ts";
import { executeDiagnosticDataset } from "./diagnostic.ts";
import { saveDashboardYears } from './dashboardSettings.ts';
import {
  MIN_DONNEES_ANNEE,
  buildDonneesRecentSql,
  type DataRecentLevel,
} from "../_shared/donneesRecent.ts";
import { executeTdbDrenNiveau, type NiveauDren } from "./tdbDrenNiveau.ts";
import { ensureRefTables, CE_SRC, popSource, importReference } from "./refImport.ts";
import { repairReferenceBatch } from "./refBatch.ts";
import { canDownloadTdb, issueTdbSession, verifyTdbSession, passwordMatchesSession } from './tdbDownloadAuth.ts';
import { authorizeDiagnosticRequest } from './diagnosticRequestAuth.ts';
import {
  importTdbRows, latestTdbRow, ensureTdbTables, isTdbTable, updateTdbRow, insertTdbRow, listTdbRows,
  type TdbTable,
} from "./tdbStore.ts";
const VERSION = "v70-20261209-scoped-data-exports";

// Année scolaire de repli (libellé 2025-2026) pour les appels sans `annee`.
const DEFAULT_ANNEE_SCOLAIRE = 2026;

function parseAnneeScolaire(raw: string | null): number {
  const value = parseInt(raw || String(DEFAULT_ANNEE_SCOLAIRE));
  return Number.isFinite(value) && value >= 2000 && value <= 2100
    ? value
    : DEFAULT_ANNEE_SCOLAIRE;
}

// Aménagements accessibles aux élèves en situation de handicap (fiche j2).
const ACCES_ESH_COLS = [
  'BUREAU_PROV_DIR_ACCES_ESH', 'BUREAU_PROV_DIR_ADJOINT_ACCES_ESH', 'BUREAU_SURVEILLANT_GENERAL_ACCES_ESH',
  'BUREAU_SURVEILLANT_ACCES_ESH', 'SALLES_PROFESSEURS_ACCES_ESH', 'BIBLIOTHEQUE_ACCES_ESH', 'INFIRMERIE_ACCES_ESH',
  'CANTINE_REFECTOIRE_ACCES_ESH', 'MAGASIN_STOCKAGE_ACCES_ESH', 'CUISINE_ACCES_ESH', 'LOGEMENT_ACCES_ESH',
  'SALLES_INFORMATIQUES_ACCES_ESH', 'LABORATOIRE_ACCES_ESH', 'TERRAIN_SPORT_ACCES_ESH', 'ESPACE_COIN_COUR_JEUX_ACCES_ESH',
  'WC_LATRINES_FILLES_ACCES_ESH', 'WC_LATRINES_GARCONS_ACCES_ESH', 'WC_LATRINES_COMMUNES_ACCES_ESH',
  'WC_LATRINES_PERSONNEL_ACCES_ESH', 'POINT_EAU_ACCES_ESH',
];

// PBKDF2-SHA256 password verification for Django auth
async function verifyDjangoPassword(password: string, encoded: string): Promise<boolean> {
  try {
    const parts = encoded.split('$');
    if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') return false;
    const iterations = parseInt(parts[1]);
    const salt = parts[2];
    const storedHash = parts[3];
    
    const enc = new TextEncoder();
    const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    const derivedBits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: enc.encode(salt), iterations, hash: 'SHA-256' },
      keyMaterial,
      256
    );
    const derivedHash = btoa(String.fromCharCode(...new Uint8Array(derivedBits)));
    return derivedHash === storedHash;
  } catch (e) {
    console.error('Password verification error:', e);
    return false;
  }
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

async function ensureResetRequestsTable(client: any): Promise<void> {
  await client.queryObject(`
    CREATE TABLE IF NOT EXISTS public.password_reset_requests (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      username TEXT NOT NULL,
      message TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      resolved_by TEXT,
      resolved_at TIMESTAMPTZ
    )
  `);
}

function serializeData(data: any): any {
  if (data === null || data === undefined) return data;
  if (typeof data === 'bigint') return Number(data);
  if (Array.isArray(data)) return data.map(serializeData);
  if (typeof data === 'object') {
    const result: Record<string, any> = {};
    for (const key in data) result[key] = serializeData(data[key]);
    return result;
  }
  return data;
}

const dbConfig = {
  hostname: "102.16.234.114",
  port: 5453,
  database: "dpeapp",
  user: "dpeapp",
  password: "s3cret!",
};

// Safe integer cast helper - handles varchar, integer, or null columns
function si(col: string): string {
  return `COALESCE(NULLIF(${col}::text, '')::integer, 0)`;
}

// Resolve the year used for examen_cepe queries. If the requested year has no
// examen_cepe rows (e.g. 2025 not yet imported in Django), fall back to the
// most recent year with data so the TDB exam tables aren't empty.
async function resolveExamenYear(client: any, requested: number): Promise<number> {
  try {
    const r1 = await client.queryObject(
      `SELECT 1 FROM examen_cepe WHERE "id_annee_scolaire" = ${requested} LIMIT 1`
    );
    if (r1.rows.length > 0) return requested;
    try {
      const rExamCandidates = await client.queryObject(
        `SELECT 1 FROM examen_cepe_candidates WHERE "ANNEE_SCOLAIRE" = $1 LIMIT 1`,
        [requested],
      );
      if (rExamCandidates.rows.length > 0) return requested;
    } catch (_) { /* table may not exist */ }
    try {
      const rBepcCandidates = await client.queryObject(
        `SELECT 1 FROM examen_bepc_candidates WHERE "ANNEE_SCOLAIRE" = $1 LIMIT 1`,
        [requested],
      );
      if (rBepcCandidates.rows.length > 0) return requested;
    } catch (_) { /* table may not exist */ }
    const r2 = await client.queryObject(
      `SELECT MAX("id_annee_scolaire")::int AS y FROM examen_cepe WHERE "id_annee_scolaire" <= ${requested}`
    );
    const y = (r2.rows[0] as any)?.y;
    return Number.isFinite(y) && y > 0 ? Number(y) : requested;
  } catch (_) {
    return requested;
  }
}

function pickNumber(row: any, keys: string[]): number | null {
  if (!row) return null;
  const lowerMap = new Map<string, any>();
  const norm = (s: string) => s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\s\-\/]+/g, '_')
    .replace(/[^a-z0-9_]/g, '');
  Object.keys(row).forEach((k) => {
    lowerMap.set(k.toLowerCase(), row[k]);
    lowerMap.set(norm(k), row[k]);
  });
  for (const key of keys) {
    const raw = row[key] ?? lowerMap.get(key.toLowerCase()) ?? lowerMap.get(norm(key));
    if (raw === null || raw === undefined || raw === '') continue;
    const n = typeof raw === 'number' ? raw : Number(String(raw).trim().replace(/\s/g, '').replace('%', '').replace(',', '.'));
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function preferPercentOrCount(row: any, aliases: string[]): number | null {
  return pickNumber(row, aliases);
}

function averagePresent(values: Array<number | null>): number | null {
  const present = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (!present.length) return null;
  return Math.round((present.reduce((a, b) => a + b, 0) / present.length) * 10) / 10;
}

function sumPresent(values: Array<number | null>): number | null {
  const present = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (!present.length) return null;
  return present.reduce((a, b) => a + b, 0);
}

function normalizeImportedCepe(row: any): any | null {
  if (!row) return null;
  const smMlg = pickNumber(row, ['sm_mlg', 'SM_MALAGASY', 'score_moyen_malagasy']);
  const supMlg = preferPercentOrCount(row, ['sup_10_mlg', 'mlg_sup10', 'SUP_10_MALAGASY', 'pct_10_mlg', 'pourcentage_10_malagasy']);
  const smFr = pickNumber(row, ['sm_fr', 'sm_frs', 'SM_FRANCAIS', 'score_moyen_francais']);
  const supFr = preferPercentOrCount(row, ['sup_10_fr', 'frs_sup10', 'SUP_10_FRANCAIS', 'pct_10_fr', 'pourcentage_10_francais']);
  const smOp = pickNumber(row, ['sm_op', 'sm_mths_operation', 'SM_OP', 'sm_operation']);
  const supOp = preferPercentOrCount(row, ['sup_10_op', 'op_sup10', 'SUP_10_OP', 'pct_10_op', 'sup_10_operation']);
  const smProb = pickNumber(row, ['sm_probleme', 'sm_mths_probleme', 'SM_PROBLEME']);
  const supProb = preferPercentOrCount(row, ['sup_10_probleme', 'prob_sup10', 'SUP_10_PROBLEME', 'pct_10_probleme']);
  const smMaths = pickNumber(row, ['sm_maths', 'sm_mths', 'SM_MATHS', 'score_moyen_mathématiques', 'score_moyen_mathematiques']) ?? averagePresent([smOp, smProb]);
  const supMaths = preferPercentOrCount(row, ['sup_10_maths', 'mths_sup10', 'SUP_10_MATHS', 'pct_10_maths']) ?? averagePresent([supOp, supProb]);
  const smTfm = pickNumber(row, ['sm_tfm', 'sm_histoire', 'SM_TFM', 'SM_HISTOIRE']);
  const supTfm = pickNumber(row, ['sup_10_tfm', 'histoire_sup10', 'SUP_10_TFM', 'SUP_10_HISTOIRE']);
  const smGeo = pickNumber(row, ['sm_geo', 'sm_geographie', 'SM_GEOGRAPHIE']);
  const supGeo = pickNumber(row, ['sup_10_geo', 'geographie_sup10', 'SUP_10_GEOGRAPHIE']);
  const smSvt = pickNumber(row, ['sm_svt', 'SM_SVT']);
  const supSvt = pickNumber(row, ['sup_10_svt', 'SUP_10_SVT']);
  const txG = pickNumber(row, ['tx_admis_g', 'taux_admis_g', 'pourcentage_admis_garcons']);
  const txF = pickNumber(row, ['tx_admis_f', 'taux_admis_f', 'pourcentage_admis_filles']);
  const tx = pickNumber(row, ['tx_admis', 'taux_admis', 'pourcentage_admis']);
  const nbrG = pickNumber(row, ['nbr_g', 'nbrG', 'NBR_G', 'G', 'garcons', 'garçons']);
  const nbrF = pickNumber(row, ['nbr_f', 'nbrF', 'NBR_F', 'F', 'filles']);
  const total = pickNumber(row, ['total_candidats', 'Nbre', 'NBRE', 'inscrits_cepe', 'nb_candidats']) ?? sumPresent([nbrG, nbrF]);
  const admisG = pickNumber(row, ['admis_g', 'admisG', 'ADMIS_G']);
  const admisF = pickNumber(row, ['admis_f', 'admisF', 'ADMIS_F']);

  const hasCepe = [smMlg, supMlg, smFr, supFr, smMaths, supMaths, txG, txF, tx].some((v) => v !== null);
  if (!hasCepe) return null;

  // `sm_total` d'un snapshot importé est la moyenne générale ; la moyenne des
  // « autres matières » ne doit pas la remplacer, sinon la ligne « Ensemble »
  // du CEPE affiche une moyenne qui n'en est pas une.
  const smAutres = pickNumber(row, ['sm_autres']) ?? averagePresent([smTfm, smGeo, smSvt]);
  const supAutres = preferPercentOrCount(row, ['autres_sup10', 'sup_10_autres']) ?? averagePresent([supTfm, supGeo, supSvt]);
  return {
    source: 'csv_import',
    total_candidats: total,
    nbr_g: nbrG,
    nbr_f: nbrF,
    admis_g: admisG ?? (nbrG !== null && txG !== null ? Math.round(nbrG * txG / 100) : null),
    admis_f: admisF ?? (nbrF !== null && txF !== null ? Math.round(nbrF * txF / 100) : null),
    tx_admis_g: txG, tx_admis_f: txF, tx_admis: tx,
    sm_mlg: smMlg, mlg_sup10: supMlg,
    sm_mlg_fahazoana: pickNumber(row, ['sm_mlg_fahazoana', 'SM_FAHALALANA', 'sm_fahazoana_lahatsoratra']) ?? smMlg,
    mlg_compo_sup10: preferPercentOrCount(row, ['mlg_compo_sup10', 'sup_10_mlg_fahazoana', 'sup_10_fahazoana_lahatsoratra']) ?? supMlg,
    sm_mlg_fitsipika: pickNumber(row, ['sm_mlg_fitsipika']) ?? smMlg,
    mlg_gram_sup10: preferPercentOrCount(row, ['mlg_gram_sup10', 'sup_10_mlg_fitsipika']) ?? supMlg,
    sm_mlg_fanazarana: pickNumber(row, ['sm_mlg_fanazarana']) ?? smMlg,
    mlg_exp_sup10: preferPercentOrCount(row, ['mlg_exp_sup10', 'sup_10_mlg_fanazarana']) ?? supMlg,
    sm_frs: smFr, frs_sup10: supFr,
    sm_frs_comprehension: pickNumber(row, ['sm_frs_comprehension']) ?? smFr,
    frs_compo_sup10: preferPercentOrCount(row, ['frs_compo_sup10', 'sup_10_frs_comprehension']) ?? supFr,
    sm_frs_grammaire: pickNumber(row, ['sm_frs_grammaire']) ?? smFr,
    frs_gram_sup10: preferPercentOrCount(row, ['frs_gram_sup10', 'sup_10_frs_grammaire']) ?? supFr,
    sm_frs_expression: pickNumber(row, ['sm_frs_expression']) ?? smFr,
    frs_exp_sup10: preferPercentOrCount(row, ['frs_exp_sup10', 'sup_10_frs_expression']) ?? supFr,
    sm_mths: smMaths, mths_sup10: supMaths,
    sm_mths_operation: smOp, op_sup10: supOp,
    sm_mths_probleme: smProb, prob_sup10: supProb,
    sm_histoire: smTfm, histoire_sup10: supTfm,
    sm_geographie: smGeo, geographie_sup10: supGeo,
    sm_svt: smSvt, svt_sup10: supSvt,
    sm_total: pickNumber(row, ['sm_total', 'sm_moyenne', 'score_moyen_total']),
    sm_autres: smAutres, autres_sup10: supAutres,
  };
}

function completeCepe(row: any): any {
  if (!row || typeof row !== 'object') return row;
  const total = pickNumber(row, ['total_candidats', 'Nbre', 'NBRE', 'inscrits_cepe', 'nb_candidats']);
  const smAutres = pickNumber(row, ['sm_autres', 'sm_total']);
  const supAutres = pickNumber(row, ['autres_sup10', 'sup_10_autres', 'autres_sup_10']);
  const withValue = (key: string, value: number | null) => row[key] === null || row[key] === undefined ? value : row[key];
  return {
    ...row,
    total_candidats: total ?? row.total_candidats,
    sm_histoire: withValue('sm_histoire', pickNumber(row, ['sm_tfm', 'SM_TFM', 'SM_HISTOIRE']) ?? smAutres),
    histoire_sup10: withValue('histoire_sup10', pickNumber(row, ['sup_10_tfm', 'SUP_10_TFM', 'SUP_10_HISTOIRE']) ?? supAutres),
    sm_geographie: withValue('sm_geographie', pickNumber(row, ['sm_geo', 'SM_GEOGRAPHIE']) ?? smAutres),
    geographie_sup10: withValue('geographie_sup10', pickNumber(row, ['sup_10_geo', 'SUP_10_GEOGRAPHIE']) ?? supAutres),
    sm_svt: withValue('sm_svt', pickNumber(row, ['SM_SVT']) ?? smAutres),
    svt_sup10: withValue('svt_sup10', pickNumber(row, ['sup_10_svt', 'SUP_10_SVT']) ?? supAutres),
  };
}

// The df_*.csv imports are already-calculated TDB snapshots.  The live SQL
// queries remain the primary source, but imported values must fill fields that
// are absent from the survey tables (or whose source table is unavailable).
function mergeImportedTdbSnapshot(level: any, imported: any): any {
  if (!level || !imported) return level;
  const fill = (current: any, aliases: string[]) => {
    const importedValue = pickNumber(imported, aliases);
    if (current !== null && current !== undefined && current !== '' && Number(current) !== 0) return current;
    return importedValue ?? current;
  };

  const ressources = level.ressources || {};
  const personnel = level.personnel || {};
  const sections = level.sections || {};
  const places = level.places || {};
  const caisse = level.caisse || {};
  const finances = level.finances || {};

  return {
    ...level,
    ressources: {
      ...ressources,
      nbr_eleve: fill(ressources.nbr_eleve, ['nombre_eleves', 'nbr_eleve']),
      nbr_etab: fill(ressources.nbr_etab, ['nbr_etab']),
      tpa: fill(ressources.tpa, ['TPA', 'tpa']),
      // Ne remplis jamais un effectif (redoublants, élèves à 2 km, établissements
      // avec eau/électricité, écoles continues) avec un pourcentage importé :
      // ces taux restent disponibles dans `indicateurs` et sont lus séparément.
    },
    personnel: {
      ...personnel,
      nbr_pers: fill(personnel.nbr_pers, ['nbr_pers']),
      pers_en_classe: fill(personnel.pers_en_classe, ['ens_classe', 'pers_en_classe']),
      fonctionnaire: fill(personnel.fonctionnaire, ['ens_im', 'fonctionnaire']),
      sub: fill(personnel.sub, ['fram_sub', 'sub']),
      non_sub: fill(personnel.non_sub, ['fram_nonsub', 'non_sub']),
      sans_diplome_ped: fill(personnel.sans_diplome_ped, ['sans_diplome_ped']),
    },
    sections: {
      ...sections,
      nbr_section: fill(sections.nbr_section, ['nombre_section', 'nbr_section']),
      nbr_sdc: fill(sections.nbr_sdc, ['nbr_sdc']),
    },
    places: {
      ...places,
      places_assises: fill(places.places_assises, ['places_assises']),
      latrines: fill(places.latrines, ['latrines']),
      latrines_fille: fill(places.latrines_fille, ['latrines_fille']),
    },
    caisse: {
      ...caisse,
      total_fce: fill(caisse.total_fce, ['montant_ce', 'total_fce']),
      total_a_doter: fill(caisse.total_a_doter, ['total_a_doter']),
    },
    finances: {
      ...finances,
      subvention: fill(finances.subvention, ['montant_ce', 'subvention', 'total_fce']),
      total: fill(finances.total, ['montant_ce', 'total', 'total_fce']),
      total_a_doter: fill(finances.total_a_doter, ['total_a_doter']),
    },
    indicateurs: { ...(level.indicateurs || {}), ...imported },
  };
}

// Merge candidate-aggregated counts into CSV-imported cepe row so frontend can
// compute Note>=10 percentages. CSV imports miss nbr_g/nbr_f/total_candidats;
// the candidates aggregation provides them.
// Les scores « public » ne doivent pas être empruntés au snapshot tous secteurs :
// les candidats du secteur priment, le CSV ne comble que les champs absents.
function preferCandidateCepe(candidate: any, fallback: any): any | null {
  if (!candidate) return fallback || null;
  if (!fallback) return candidate;
  const out = { ...candidate };
  for (const [key, value] of Object.entries(fallback)) {
    if (out[key] === null || out[key] === undefined) out[key] = value;
  }
  return out;
}

function mergeCepeWithCounts(csvCepe: any, candCepe: any): any | null {
  if (!csvCepe && !candCepe) return null;
  if (!csvCepe) return candCepe;
  if (!candCepe) return csvCepe;
  const fill = (k: string) => (csvCepe[k] === null || csvCepe[k] === undefined || csvCepe[k] === 0) && candCepe[k] != null
    ? candCepe[k] : csvCepe[k];
  return {
    ...csvCepe,
    total_candidats: fill('total_candidats'),
    nbr_g: fill('nbr_g'),
    nbr_f: fill('nbr_f'),
    admis_g: fill('admis_g'),
    admis_f: fill('admis_f'),
    tx_admis: fill('tx_admis'),
    tx_admis_g: fill('tx_admis_g'),
    tx_admis_f: fill('tx_admis_f'),
  };
}

/**
 * Dernier snapshot TDB importé. Source de vérité : la base du ministère
 * (tables tdb_* créées par tdbStore). Repli en lecture seule sur Supabase pour
 * les imports antérieurs, tant qu'aucune ligne locale n'existe.
 */
async function getLatestImportedTdbRow(
  client: any,
  table: TdbTable,
  filters: Record<string, number>,
): Promise<any | null> {
  try {
    const local = await latestTdbRow(client, table, filters);
    if (local) return local;
  } catch (e) {
    console.error('getLatestImportedTdbRow (ministère) error:', table, (e as Error)?.message);
  }
  if (table === 'tdb_ref' || table === 'tdb_ueas') return null;
  return await getLatestImportedTdbRowSupabase(table, filters);
}

async function getLatestImportedTdbRowSupabase(
  table: 'tdb_zap' | 'tdb_cisco' | 'tdb_dren' | 'tdb_ecole' | 'tdb_mada',
  filters: Record<string, number>,
): Promise<any | null> {
  const sbUrl = Deno.env.get('SUPABASE_DB_URL');
  if (!sbUrl) return null;
  const sb = new Client(sbUrl);
  try {
    await sb.connect();
    const conds: string[] = [];
    const params: any[] = [];
    Object.entries(filters).forEach(([col, value]) => {
      if (Number(value) > 0) { params.push(Number(value)); conds.push(`"${col}" = $${params.length}`); }
    });
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const res = await sb.queryObject(`SELECT * FROM public.${table} ${where} ORDER BY imported_at DESC, id DESC LIMIT 1`, params);
    await sb.end();
    const row: any = res.rows[0];
    if (!row) return null;
    const data = row.data && typeof row.data === 'object' ? row.data : {};
    const flat: Record<string, any> = { ...data };
    Object.keys(row).forEach((k) => { if (k !== 'data' && k !== 'id' && flat[k] === undefined) flat[k] = row[k]; });
    return flat;
  } catch (e) {
    try { await sb.end(); } catch (_) { /* noop */ }
    console.error('getLatestImportedTdbRow error:', table, e);
    return null;
  }
}

// Résultats de l'évaluation nationale des acquis scolaires (UEAS) déjà importés
// pour une DREN, plus la ligne nationale (CODE_DREN = 0). Ces scores ne se
// déduisent pas des effectifs : sans import, le tableau reste vide côté rapport.
async function loadUeasRows(client: any, codeDren: number): Promise<any[]> {
  try {
    await ensureTdbTables(client);
    const dren = Number(codeDren) > 0 ? Number(codeDren) : 0;
    const res = await client.queryObject(
      `SELECT * FROM public.tdb_ueas WHERE "CODE_DREN" IN (${dren}, 0) ORDER BY "CODE_DREN", "NIVEAU", "MATIERE", "SECTEUR"`,
    );
    return (res.rows as any[]).map((row) => {
      const data = row.data && typeof row.data === 'object' ? row.data : {};
      const flat: any = { ...data };
      for (const k of Object.keys(row)) {
        if (k !== 'data' && k !== 'id' && (flat[k] === undefined || flat[k] === null)) flat[k] = row[k];
      }
      return flat;
    });
  } catch (e) {
    console.error('tdb_ueas unavailable', e);
    return [];
  }
}

// Clé de rapprochement d'un libellé DREN/CISCO : l'import d'examen écrit
// « AMORON'IMANIA » là où la vue de référence écrit « AMORON'I MANIA ».
const labelKey = (expr: string) =>
  `regexp_replace(translate(upper(COALESCE(${expr}::text,'')), 'ÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ-''.', 'AAAAEEEEIIOOUUUC'), '[^A-Z0-9]', '', 'g')`;

// Aggregate per-candidate CEPE results (stored in Supabase examen_cepe_candidates)
// into the same shape as normalizeImportedCepe — used as a fallback when the
// official Django examen_cepe table is empty for the requested year (e.g. 2025).
async function aggregateCandidatesCepe(
  djangoClient: any,
  annee: number,
  scope: { type: 'mada' | 'dren' | 'cisco' | 'zap' | 'ecole'; codeDren?: number; codeCisco?: number; codeZap?: number; codeEtab?: number; secteur?: number | null },
): Promise<any | null> {
  // Now reads from Django DB (table examen_cepe_candidates is auto-created on import).
  try {
    // Probe — table may not exist yet on a fresh server.
    let probe;
    try {
      probe = await djangoClient.queryObject(
        `SELECT 1 FROM examen_cepe_candidates WHERE "ANNEE_SCOLAIRE"=$1 LIMIT 1`,
        [annee],
      );
    } catch (_e) {
      return null;
    }
    if (probe.rows.length === 0) return null;

    let etabFilter: string | null = '';
    const params: any[] = [annee];
    if (scope.type === 'ecole' && scope.codeEtab && scope.codeEtab > 0) {
      params.push(scope.codeEtab);
      etabFilter = `AND "CODE_ETAB" = $${params.length}`;
    } else if (scope.type !== 'mada') {
      const secteur = scope.secteur === undefined ? 0 : scope.secteur;
      const conds: string[] = [`"ANNEE_SCOLAIRE"=${annee}`, `"EXISTE_PRIMAIRE"=1`];
      if (secteur !== null) conds.push(`"SECTEUR"=${secteur}`);
      if (scope.codeDren && scope.codeDren > 0) conds.push(`"CODE_DREN"=${scope.codeDren}`);
      if (scope.codeCisco && scope.codeCisco > 0) conds.push(`"CODE_CISCO"=${scope.codeCisco}`);
      if (scope.codeZap && scope.codeZap > 0) conds.push(`"CODE_ZAP"=${scope.codeZap}`);
      let etabs: number[] = [];
      try {
        const ar = await djangoClient.queryObject(
          `SELECT DISTINCT "CODE_ETAB" FROM fpe_a1 WHERE ${conds.join(' AND ')}`,
        );
        etabs = (ar.rows as any[]).map((r) => Number(r.CODE_ETAB)).filter((n) => Number.isFinite(n));
      } catch (_) { /* fall back to all */ }
      // Aucun établissement apparié : ne pas interroger sans filtre, cela
      // ramènerait les candidats de tout Madagascar.
      if (etabs.length === 0) etabFilter = null;
      else {
        params.push(etabs);
        etabFilter = `AND "CODE_ETAB" = ANY($${params.length}::bigint[])`;
      }
    }

    const aggregate = async (filter: string, queryParams: any[]): Promise<any | null> => {
      const sql = `
        WITH scoped AS (
          SELECT * FROM examen_cepe_candidates WHERE "ANNEE_SCOLAIRE"=$1 ${filter}
        ), scales AS (
          -- Les notes du fichier d'examen ne sont pas toutes sur 20 (PROBLEME et
          -- SVT y sont sur 40). Le diviseur est déduit du maximum observé pour
          -- compter les notes >= 10/20 sans supposer une échelle fixe.
          SELECT
            GREATEST(1, ROUND(COALESCE(MAX("MALAGASY"), 20) / 20.0)) AS d_mlg,
            GREATEST(1, ROUND(COALESCE(MAX("FRANCAIS"), 20) / 20.0)) AS d_frs,
            GREATEST(1, ROUND(COALESCE(MAX("OP"), 20) / 20.0)) AS d_op,
            GREATEST(1, ROUND(COALESCE(MAX("PROBLEME"), 20) / 20.0)) AS d_prob,
            GREATEST(1, ROUND(COALESCE(MAX("SVT"), 20) / 20.0)) AS d_svt,
            GREATEST(1, ROUND(COALESCE(MAX("TFM"), 20) / 20.0)) AS d_tfm,
            GREATEST(1, ROUND(COALESCE(MAX("GEOGRAPHIE"), 20) / 20.0)) AS d_geo
          FROM scoped
        ), per_etab AS (
          SELECT
            COALESCE("CODE_ETAB", 0) AS etab,
            COUNT(*) AS total,
            COUNT(*) FILTER (WHERE upper("GENRE")='G') AS nbr_g,
            COUNT(*) FILTER (WHERE upper("GENRE")='F') AS nbr_f,
            COUNT(*) FILTER (WHERE upper("GENRE")='G' AND upper("CEPE")='A') AS admis_g,
            COUNT(*) FILTER (WHERE upper("GENRE")='F' AND upper("CEPE")='A') AS admis_f,
            ROUND(AVG("MALAGASY" / s.d_mlg)::numeric, 1) AS sm_mlg,
            ROUND(AVG("FRANCAIS" / s.d_frs)::numeric, 1) AS sm_frs,
            ROUND(AVG("OP" / s.d_op)::numeric, 1) AS sm_op,
            ROUND(AVG("PROBLEME" / s.d_prob)::numeric, 1) AS sm_prob,
            ROUND(AVG("SVT" / s.d_svt)::numeric, 1) AS sm_svt,
            ROUND(AVG("TFM" / s.d_tfm)::numeric, 1) AS sm_histoire,
            ROUND(AVG("GEOGRAPHIE" / s.d_geo)::numeric, 1) AS sm_geographie,
            ROUND(AVG("MOYENNE")::numeric, 1) AS sm_total,
            COUNT(*) FILTER (WHERE "MALAGASY" / s.d_mlg >= 10) AS mlg_sup10,
            COUNT(*) FILTER (WHERE "FRANCAIS" / s.d_frs >= 10) AS frs_sup10,
            COUNT(*) FILTER (WHERE "OP" / s.d_op >= 10) AS op_sup10,
            COUNT(*) FILTER (WHERE "PROBLEME" / s.d_prob >= 10) AS prob_sup10,
            COUNT(*) FILTER (WHERE "SVT" / s.d_svt >= 10) AS svt_sup10,
            COUNT(*) FILTER (WHERE "TFM" / s.d_tfm >= 10) AS histoire_sup10,
            COUNT(*) FILTER (WHERE "GEOGRAPHIE" / s.d_geo >= 10) AS geographie_sup10
          FROM scoped, scales s
          GROUP BY 1
        )
        SELECT
          SUM(total) AS total, SUM(nbr_g) AS nbr_g, SUM(nbr_f) AS nbr_f,
          SUM(admis_g) AS admis_g, SUM(admis_f) AS admis_f,
          AVG(sm_mlg)::numeric AS sm_mlg, AVG(sm_frs)::numeric AS sm_frs,
          AVG(sm_op)::numeric AS sm_op, AVG(sm_prob)::numeric AS sm_prob,
          AVG((sm_op + sm_prob) / 2.0)::numeric AS sm_mths,
          AVG(sm_total)::numeric AS sm_total,
          AVG(sm_svt)::numeric AS sm_svt, AVG(sm_histoire)::numeric AS sm_histoire, AVG(sm_geographie)::numeric AS sm_geographie,
          SUM(mlg_sup10) AS mlg_sup10, SUM(frs_sup10) AS frs_sup10,
          SUM(op_sup10) AS op_sup10, SUM(prob_sup10) AS prob_sup10, SUM(op_sup10) + SUM(prob_sup10) AS mths_sup10,
          SUM(svt_sup10) + SUM(histoire_sup10) + SUM(geographie_sup10) AS autres_sup10,
          SUM(svt_sup10) AS svt_sup10, SUM(histoire_sup10) AS histoire_sup10, SUM(geographie_sup10) AS geographie_sup10
        FROM per_etab
      `;
      const r = await djangoClient.queryObject(sql, queryParams);
      const a: any = r.rows[0];
      if (!a || Number(a.total) === 0) return null;
      const round = (v: any) => v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10;
      const total = Number(a.total) || 0;
      const nbrG = Number(a.nbr_g) || 0;
      const nbrF = Number(a.nbr_f) || 0;
      const admisG = Number(a.admis_g) || 0;
      const admisF = Number(a.admis_f) || 0;
      return {
        source: 'candidates',
        total_candidats: total,
        nbr_g: nbrG, nbr_f: nbrF,
        admis_g: admisG, admis_f: admisF,
        tx_admis_g: nbrG ? Math.round((admisG * 1000) / nbrG) / 10 : null,
        tx_admis_f: nbrF ? Math.round((admisF * 1000) / nbrF) / 10 : null,
        tx_admis: total ? Math.round(((admisG + admisF) * 1000) / total) / 10 : null,
        sm_mlg: round(a.sm_mlg), mlg_sup10: Number(a.mlg_sup10) || 0,
        sm_mlg_fahazoana: round(a.sm_mlg), mlg_compo_sup10: Number(a.mlg_sup10) || 0,
        sm_mlg_fitsipika: round(a.sm_mlg), mlg_gram_sup10: Number(a.mlg_sup10) || 0,
        sm_mlg_fanazarana: round(a.sm_mlg), mlg_exp_sup10: Number(a.mlg_sup10) || 0,
        sm_frs: round(a.sm_frs), frs_sup10: Number(a.frs_sup10) || 0,
        sm_frs_comprehension: round(a.sm_frs), frs_compo_sup10: Number(a.frs_sup10) || 0,
        sm_frs_grammaire: round(a.sm_frs), frs_gram_sup10: Number(a.frs_sup10) || 0,
        sm_frs_expression: round(a.sm_frs), frs_exp_sup10: Number(a.frs_sup10) || 0,
        sm_mths: round(a.sm_mths), mths_sup10: Number(a.mths_sup10) || 0,
        sm_mths_operation: round(a.sm_op), op_sup10: Number(a.op_sup10) || 0,
        sm_mths_probleme: round(a.sm_prob), prob_sup10: Number(a.prob_sup10) || 0,
        sm_svt: round(a.sm_svt), svt_sup10: Number(a.svt_sup10) || 0,
        sm_histoire: round(a.sm_histoire), histoire_sup10: Number(a.histoire_sup10) || 0,
        sm_geographie: round(a.sm_geographie), geographie_sup10: Number(a.geographie_sup10) || 0,
        sm_total: round(a.sm_total), autres_sup10: Number(a.autres_sup10) || 0,
      };
    };

    let result = etabFilter === null ? null : await aggregate(etabFilter, params);

    // Les imports d'examen antérieurs (ex. CEPE 2024) n'ont ni CODE_ETAB ni
    // ECOLE_ORIGINE : plus aucun candidat ne se rattache à un établissement et
    // toutes les colonnes du rapport tombaient à « — ». Le périmètre « tous
    // secteurs » reste déductible du libellé DREN/CISCO porté par les candidats ;
    // la répartition public/privé, elle, n'est pas déductible et reste vide.
    if (!result && scope.secteur === null && (scope.type === 'dren' || scope.type === 'cisco')) {
      const labelOf = async (sql: string) => {
        try { return String(((await djangoClient.queryObject(sql)).rows[0] as any)?.k || ''); }
        catch (_) { return ''; }
      };
      const key = scope.type === 'dren' && scope.codeDren && scope.codeDren > 0
        ? await labelOf(`SELECT ${labelKey('"DREN"')} AS k FROM v_dren WHERE "CODE_DREN"=${scope.codeDren}`)
        : scope.type === 'cisco' && scope.codeCisco && scope.codeCisco > 0
          ? await labelOf(`SELECT ${labelKey('"CISCO"')} AS k FROM v_cisco WHERE "CODE_CISCO"=${scope.codeCisco}`)
          : '';
      const column = scope.type === 'dren' ? '"DREN"' : '"CISCO"';
      if (key) result = await aggregate(`AND ${labelKey(column)}='${key.replace(/'/g, "''")}'`, [annee]);
    }

    return result;
  } catch (e) {
    console.error('aggregateCandidatesCepe error:', e);
    return null;
  }
}

async function aggregateCandidatesBepc(
  djangoClient: any,
  annee: number,
  scope: { type: 'mada' | 'dren' | 'cisco' | 'zap' | 'ecole'; codeDren?: number; codeCisco?: number; codeZap?: number; codeEtab?: number },
): Promise<any | null> {
  try {
    let probe;
    try {
      probe = await djangoClient.queryObject(
        `SELECT 1 FROM examen_bepc_candidates WHERE "ANNEE_SCOLAIRE"=$1 LIMIT 1`,
        [annee],
      );
    } catch (_e) {
      return null;
    }
    if (probe.rows.length === 0) return null;

    let etabFilter = '';
    const params: any[] = [annee];
    if (scope.type === 'ecole' && scope.codeEtab && scope.codeEtab > 0) {
      params.push(scope.codeEtab);
      etabFilter = `AND "CODE_ETAB" = $${params.length}`;
    } else if (scope.type !== 'mada') {
      const conds: string[] = [`"ANNEE_SCOLAIRE"=${annee}`, `"SECTEUR"=0`, `"EXISTE_COLLEGE"=1`];
      if (scope.codeDren && scope.codeDren > 0) conds.push(`"CODE_DREN"=${scope.codeDren}`);
      if (scope.codeCisco && scope.codeCisco > 0) conds.push(`"CODE_CISCO"=${scope.codeCisco}`);
      if (scope.codeZap && scope.codeZap > 0) conds.push(`"CODE_ZAP"=${scope.codeZap}`);
      let etabs: number[] = [];
      try {
        const ar = await djangoClient.queryObject(
          `SELECT DISTINCT "CODE_ETAB" FROM fpe_a1 WHERE ${conds.join(' AND ')}`,
        );
        etabs = (ar.rows as any[]).map((r) => Number(r.CODE_ETAB)).filter((n) => Number.isFinite(n));
      } catch (_) { /* fall back */ }
      if (etabs.length === 0) return null;
      params.push(etabs);
      etabFilter = `AND "CODE_ETAB" = ANY($${params.length}::bigint[])`;
    }

    // Les notes BEPC sont stockées en "points" (note/20 × coefficient).
    // On déduit le coefficient de chaque matière à partir du maximum observé sur l'année
    // (max_points / 20, arrondi, minimum 1) pour ramener tous les scores sur 20.
    const sql = `
      WITH coefs AS (
        SELECT
          GREATEST(1, ROUND(MAX("MALAGASY"::numeric)/20.0)) AS c_mlg,
          GREATEST(1, ROUND(MAX("FRANCAIS"::numeric)/20.0)) AS c_frs,
          GREATEST(1, ROUND(MAX("ANGLAIS"::numeric)/20.0)) AS c_ang,
          GREATEST(1, ROUND(MAX("MATHEMATIQUE"::numeric)/20.0)) AS c_math,
          GREATEST(1, ROUND(MAX("PHYSIQUE"::numeric)/20.0)) AS c_phys,
          GREATEST(1, ROUND(MAX("SVT"::numeric)/20.0)) AS c_svt,
          GREATEST(1, ROUND(MAX("HISTO_GEO"::numeric)/20.0)) AS c_hg
        FROM examen_bepc_candidates WHERE "ANNEE_SCOLAIRE"=$1
      )
      SELECT
        COUNT(*) AS total,
        COUNT(*) FILTER (WHERE upper(c."GENRE")='G') AS nbr_g,
        COUNT(*) FILTER (WHERE upper(c."GENRE")='F') AS nbr_f,
        COUNT(*) FILTER (WHERE upper(c."GENRE")='G' AND upper(c."BEPC")='A') AS admis_g,
        COUNT(*) FILTER (WHERE upper(c."GENRE")='F' AND upper(c."BEPC")='A') AS admis_f,
        AVG(c."MALAGASY"::numeric / k.c_mlg) AS sm_mlg,
        AVG(c."FRANCAIS"::numeric / k.c_frs) AS sm_frs,
        AVG(c."ANGLAIS"::numeric / k.c_ang) AS sm_ang,
        AVG(c."MATHEMATIQUE"::numeric / k.c_math) AS sm_math,
        AVG(c."PHYSIQUE"::numeric / k.c_phys) AS sm_phys,
        AVG(c."SVT"::numeric / k.c_svt) AS sm_svt,
        AVG(c."HISTO_GEO"::numeric / k.c_hg) AS sm_hg,
        COUNT(*) FILTER (WHERE c."MALAGASY"::numeric / k.c_mlg >= 10) AS mlg_sup10,
        COUNT(*) FILTER (WHERE c."FRANCAIS"::numeric / k.c_frs >= 10) AS frs_sup10,
        COUNT(*) FILTER (WHERE c."ANGLAIS"::numeric / k.c_ang >= 10) AS ang_sup10,
        COUNT(*) FILTER (WHERE c."MATHEMATIQUE"::numeric / k.c_math >= 10) AS math_sup10,
        COUNT(*) FILTER (WHERE c."PHYSIQUE"::numeric / k.c_phys >= 10) AS phys_sup10,
        COUNT(*) FILTER (WHERE c."SVT"::numeric / k.c_svt >= 10) AS svt_sup10,
        COUNT(*) FILTER (WHERE c."HISTO_GEO"::numeric / k.c_hg >= 10) AS hg_sup10
      FROM examen_bepc_candidates c CROSS JOIN coefs k
      WHERE c."ANNEE_SCOLAIRE"=$1 ${etabFilter}
    `;
    const r = await djangoClient.queryObject(sql, params);
    const a: any = r.rows[0];
    if (!a || Number(a.total) === 0) return null;
    const round = (v: any) => v === null || v === undefined ? null : Math.round(Number(v) * 10) / 10;
    const total = Number(a.total) || 0;
    const nbrG = Number(a.nbr_g) || 0;
    const nbrF = Number(a.nbr_f) || 0;
    const admisG = Number(a.admis_g) || 0;
    const admisF = Number(a.admis_f) || 0;
    return {
      source: 'candidates',
      examen: 'BEPC',
      total_candidats: total,
      nbr_g: nbrG, nbr_f: nbrF,
      admis_g: admisG, admis_f: admisF,
      tx_admis_g: nbrG ? Math.round((admisG * 1000) / nbrG) / 10 : null,
      tx_admis_f: nbrF ? Math.round((admisF * 1000) / nbrF) / 10 : null,
      tx_admis: total ? Math.round(((admisG + admisF) * 1000) / total) / 10 : null,
      sm_mlg: round(a.sm_mlg), mlg_sup10: Number(a.mlg_sup10) || 0,
      sm_frs: round(a.sm_frs), frs_sup10: Number(a.frs_sup10) || 0,
      sm_ang: round(a.sm_ang), ang_sup10: Number(a.ang_sup10) || 0,
      sm_math: round(a.sm_math), math_sup10: Number(a.math_sup10) || 0,
      sm_phys: round(a.sm_phys), phys_sup10: Number(a.phys_sup10) || 0,
      sm_svt: round(a.sm_svt), svt_sup10: Number(a.svt_sup10) || 0,
      sm_hg: round(a.sm_hg), hg_sup10: Number(a.hg_sup10) || 0,
    };
  } catch (e) {
    console.error('aggregateCandidatesBepc error:', e);
    return null;
  }
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const client = new Client(dbConfig);

  try {
    const url = new URL(req.url);
    const action = url.searchParams.get("action") || "";
    const codeDren = parseInt(url.searchParams.get("code_dren") || "0");
    const codeCisco = parseInt(url.searchParams.get("code_cisco") || "0");
    const codeCommune = parseInt(url.searchParams.get("code_commune") || "0");
    const codeZap = parseInt(url.searchParams.get("code_zap") || "0");
    const secteur = parseInt(url.searchParams.get("secteur") || "2");

    console.log(`[${VERSION}] Action: ${action}, DREN: ${codeDren}, CISCO: ${codeCisco}, Secteur: ${secteur}`);

    if (action === "health") {
      return new Response(
        JSON.stringify({ ok: true, function: "db-query", version: VERSION, dbHost: dbConfig.hostname, dbPort: dbConfig.port }),
        { headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-cache" } },
      );
    }

    // Connect to user's PostgreSQL server with timeout — return clean error instead of hanging
    try {
      await Promise.race([
        client.connect(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("DB_CONNECT_TIMEOUT")), 8000)),
      ]);
      await ensureRefTables(client);
    } catch (connErr: any) {
      console.error("DB connection failed:", connErr?.message || connErr);
      try { await client.end(); } catch (_e) { /* ignore */ }
      return new Response(
        JSON.stringify({
          error: `Impossible de joindre la base de données (${dbConfig.hostname}:${dbConfig.port}). Vérifiez que votre serveur PostgreSQL est démarré et accessible.`,
          code: "DB_UNREACHABLE",
          retryable: true,
          version: VERSION,
        }),
        { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }
    let result: any;


    switch (action) {
      case 'saveDashboardYears': {
        try { return await saveDashboardYears(req, client); }
        finally { await client.end(); }
      }
      // Contrôle commun aux exports TDB, Données et Besoins. Le niveau
      // NATIONAL (code 0) est réservé aux administrateurs par canDownloadTdb.
      case "authorizeTdbDownload": {
        const body = await req.json();
        const session = await verifyTdbSession(typeof body.sessionToken === 'string' ? body.sessionToken : '', Deno.env.get('TDB_SESSION_SECRET') || '');
        let account: any = null;
        if (session) {
          // Colonnes de rattachement optionnelles (ZAP / École) si le schéma les possède.
          const colRows = await client.queryObject(
            `SELECT column_name FROM information_schema.columns WHERE table_name = 'login_customuser' AND column_name IN ('zap','code_zap','etab','code_etab','ecole')`);
          const cols = new Set((colRows.rows as any[]).map(r => r.column_name));
          const zapCol = cols.has('zap') ? 'zap' : cols.has('code_zap') ? 'code_zap' : null;
          const etabCol = cols.has('etab') ? 'etab' : cols.has('code_etab') ? 'code_etab' : cols.has('ecole') ? 'ecole' : null;
          const users = await client.queryObject(
            `SELECT password, is_active, is_staff, is_superuser, dren, cisco${zapCol ? `, "${zapCol}"::text AS zap` : ''}${etabCol ? `, "${etabCol}"::text AS etab` : ''} FROM login_customuser WHERE id = $1`,
            [session.sub]);
          const candidate: any = users.rows[0];
          if (candidate && await passwordMatchesSession(candidate.password, session.fingerprint)) account = candidate;
        }
        const target = { level: String(body.level), code: Number(body.code) };
        let parents: any = {};
        if (account && !account.is_superuser && !account.is_staff && Number.isSafeInteger(target.code) && target.code > 0) {
          const col = target.level === 'CISCO' ? 'CODE_CISCO' : target.level === 'ZAP' ? 'CODE_ZAP' : target.level === 'ÉCOLE' ? 'CODE_ETAB' : 'CODE_DREN';
          // Filiation de l'entité demandée dans la collecte la plus récente où elle figure ; ambiguïté = refus.
          const rel = await client.queryObject(
            `SELECT DISTINCT "CODE_DREN"::bigint AS dren, ${target.level === 'DREN' ? 'NULL' : '"CODE_CISCO"::bigint'} AS cisco,
                    ${['ZAP','ÉCOLE'].includes(target.level) ? '"CODE_ZAP"::bigint' : 'NULL'} AS zap
               FROM fpe_a1 WHERE "${col}" = $1
                AND "ANNEE_SCOLAIRE" = (SELECT MAX("ANNEE_SCOLAIRE") FROM fpe_a1 WHERE "${col}" = $1)`,
            [target.code]);
          const rows = rel.rows as any[];
          if (rows.length === 1) parents = { dren: Number(rows[0].dren), cisco: Number(rows[0].cisco), zap: Number(rows[0].zap) };
        }
        const allowed = canDownloadTdb(account, target, parents);
        await client.end();
        return new Response(JSON.stringify({ allowed }), { status: allowed ? 200 : 403, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
      }
      case "getDrens":
        result = await client.queryObject('SELECT DISTINCT "CODE_DREN", "DREN" FROM v_dren WHERE "CODE_DREN" IS NOT NULL ORDER BY "DREN"');
        break;

      case "getCiscos":
        // Référentiel + CISCO réellement présentes dans la collecte de l'année
        // la plus récente : une CISCO créée après la dernière mise à jour de
        // `v_cisco` (ex. 622 ANTANIMORA SUD) doit rester sélectionnable.
        result = await client.queryObject(`
          WITH referentiel AS (
            SELECT "CODE_CISCO"::int AS code_cisco, "CODE_DREN"::int AS code_dren, btrim("CISCO") AS cisco
            FROM v_cisco WHERE "CODE_DREN" > 0 AND "CODE_CISCO" IS NOT NULL
            UNION ALL
            SELECT "CODE_CISCO"::int, "CODE_DREN"::int, btrim("CISCO")
            FROM fpe_a1
            WHERE "ANNEE_SCOLAIRE" = (SELECT MAX("ANNEE_SCOLAIRE") FROM fpe_a1)
              AND "CODE_DREN" > 0 AND "CODE_CISCO" IS NOT NULL
          )
          SELECT code_cisco AS "CODE_CISCO", MAX(NULLIF(cisco, '')) AS "CISCO", code_dren AS "CODE_DREN"
          FROM referentiel
          ${!codeDren || codeDren === 0 ? "WHERE code_dren > 0" : `WHERE code_dren = ${Number(codeDren)}`}
          GROUP BY code_cisco, code_dren
          ORDER BY 2`);
        break;

      case "getLayerEtabN0":
        result = await executeLayerEtab(client, codeDren, codeCisco, 'v_fiche_ecole_n0');
        break;
      case "getLayerEtabN1":
        result = await executeLayerEtab(client, codeDren, codeCisco, 'v_fiche_ecole_n1');
        break;
      case "getLayerEtabN2":
        result = await executeLayerEtab(client, codeDren, codeCisco, 'v_fiche_ecole_n2');
        break;
      case "getLayerEtabN3":
        result = await executeLayerEtab(client, codeDren, codeCisco, 'v_fiche_ecole_n3');
        break;
      case "getLayerVillageN1":
        result = await executeLayerVillage(client, codeDren, codeCisco, 'v_village_n1');
        break;
      case "getLayerVillageN2":
        result = await executeLayerVillage(client, codeDren, codeCisco, 'v_village_n2');
        break;
      case "getLayerVillageN3":
        result = await executeLayerVillage(client, codeDren, codeCisco, 'v_village_n3');
        break;
      case "getVillagesExclus":
        result = await executeVillagesExclus(client, codeDren, codeCisco, 'v_village_exclu_n1');
        break;
      case "getVillagesExclusN3":
        result = await executeVillagesExclus(client, codeDren, codeCisco, 'v_village_exclu_n3');
        break;

      // ============ ORS Layer actions ============
      case "getLayerBesoinsN1": {
        const w = codeDren > 0 && codeCisco === 0 ? `WHERE "CODE_DREN" = ${codeDren}` : `WHERE "CODE_CISCO" = ${codeCisco}`;
        result = await client.queryObject(`SELECT * FROM v_layer_besoins_n1 ${w}`);
        break;
      }
      case "getLayerBesoinsN2": {
        const w = codeDren > 0 && codeCisco === 0 ? `WHERE "CODE_DREN" = ${codeDren}` : `WHERE "CODE_CISCO" = ${codeCisco}`;
        result = await client.queryObject(`SELECT * FROM v_layer_besoins_n2 ${w}`);
        break;
      }
      case "getLayerBesoinsN3": {
        const w = codeDren > 0 && codeCisco === 0 ? `WHERE "CODE_DREN" = ${codeDren}` : `WHERE "CODE_CISCO" = ${codeCisco}`;
        result = await client.queryObject(`SELECT * FROM v_layer_besoins_n3 ${w}`);
        break;
      }
      case "getLayerN2": {
        const w = codeDren > 0 && codeCisco === 0 ? `WHERE "CODE_DREN" = ${codeDren}` : `WHERE "CODE_CISCO" = ${codeCisco}`;
        result = await client.queryObject(`SELECT * FROM v_layer_n2 ${w}`);
        break;
      }
      case "getLayerN3": {
        const w = codeDren > 0 && codeCisco === 0 ? `WHERE "CODE_DREN" = ${codeDren}` : `WHERE "CODE_CISCO" = ${codeCisco}`;
        result = await client.queryObject(`SELECT * FROM v_layer_n3 ${w}`);
        break;
      }
      // ============ Besoins (Primaire / Collège / Lycée) - jointure avec fpe_a1 ============
      case "getBesoinsPrimaire":
      case "getBesoinsCollege":
      case "getBesoinsLycee": {
        const tableMap: Record<string, string> = {
          getBesoinsPrimaire: "besoins_primaire",
          getBesoinsCollege: "besoins_college",
          getBesoinsLycee: "besoins_lycee",
        };
        const table = tableMap[action];
        const annee = parseInt(url.searchParams.get("annee") || "2025");
        const conds: string[] = [`a1."ANNEE_SCOLAIRE" = ${annee}`];
        if (codeDren > 0) conds.push(`a1."CODE_DREN" = ${codeDren}`);
        if (codeCisco > 0) conds.push(`a1."CODE_CISCO" = ${codeCisco}`);
        if (codeZap > 0) conds.push(`a1."CODE_ZAP" = ${codeZap}`);
        const where = `WHERE ${conds.join(" AND ")}`;
        const sql = `
          SELECT a1."DREN", a1."CISCO", a1."ZAP", a1."NOM_ETAB", b.*
          FROM public.${table} b
          INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB" = b."CODE_ETAB"
          ${where}
        `;
        result = await client.queryObject(sql);
        break;
      }
      case "getLayerDren": {
        const q = `SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r."REGION_NAM",'code',r."CODE_DREN"),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_dren r WHERE CAST(r."CODE_DREN" AS INTEGER) = ${codeDren}`;
        result = await client.queryObject(q);
        break;
      }
      case "getLayerCisco": {
        const ciscoW = codeCisco === 0 ? `WHERE CAST(r."CODE_DREN" AS INTEGER) = ${codeDren}` : `WHERE CAST(r."CODE_CISCO" AS INTEGER) = ${codeCisco}`;
        const q = `SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r.cisco,'code',r."CODE_CISCO"),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_cisco r ${ciscoW}`;
        result = await client.queryObject(q);
        break;
      }
      case "getLayerCommune": {
        const communeW = codeCisco === 0 ? `WHERE CAST(r.code_dren AS INTEGER) = ${codeDren}` : `WHERE CAST(r.code_cisco AS INTEGER) = ${codeCisco}`;
        const q = `SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r.commune_na,'code',r.code_commune),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_commune r ${communeW}`;
        result = await client.queryObject(q);
        break;
      }
      case "getLayerFokontany": {
        const fktW = codeCisco === 0 ? `WHERE CAST(r.dren AS INTEGER) = ${codeDren}` : `WHERE CAST(r.cisco AS INTEGER) = ${codeCisco}`;
        const q = `SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r."FOKONTANY_",'code_dren',r.dren,'code_cisco',r.cisco),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_fokontany r ${fktW}`;
        result = await client.queryObject(q);
        break;
      }
      case "getVillages": {
        const vW = codeDren > 0 && codeCisco === 0 ? `WHERE dren = ${codeDren}` : `WHERE cisco = ${codeCisco}`;
        result = await client.queryObject(`SELECT name, dren as code_dren, cisco as code_cisco, population, longitude, latitude FROM sig_village ${vW} ORDER BY name`);
        break;
      }
      case "getNouvelleCreation": {
        result = await client.queryObject(`SELECT * FROM v_layer_ncn1`);
        break;
      }
      case "getNouvelleCreationN3": {
        result = await client.queryObject(`SELECT * FROM v_layer_ncn3`);
        break;
      }
      case "getLayerNcN2": {
        const ncW = codeDren > 0 && codeCisco === 0 ? `WHERE "CODE_DREN" = ${codeDren}` : `WHERE "CODE_CISCO" = ${codeCisco}`;
        result = await client.queryObject(`SELECT * FROM v_layer_ncn2 ${ncW}`);
        break;
      }

      case "getStatsEtablissements":
        result = await executeStatsEtablissements(client, codeDren, codeCisco, secteur);
        break;
      case "getStatsElevesN0N1":
        result = await executeStatsElevesN0N1(client, codeDren, codeCisco, secteur);
        break;
      case "getStatsElevesN2N3":
        result = await executeStatsElevesN2N3(client, codeDren, codeCisco, secteur);
        break;
      case "getStatsEnseignants":
        result = await executeStatsEnseignants(client, codeDren, codeCisco, secteur);
        break;
      case "getStatsPlacesAssises":
        result = await executeStatsPlaces(client, codeDren, codeCisco, secteur);
        break;

      // Diagnostic : lecture autorisée par jeton de session signé, avec
      // relecture du compte en base à chaque appel (les droits serveur font foi).
      case "authorizeDiagnostic": {
        const body = await req.json().catch(() => ({}));
        const auth = await authorizeDiagnosticRequest(client, body);
        try { await client.end(); } catch (_e) { /* ignore */ }
        return new Response(
          JSON.stringify(auth.ok
            ? { allowed: true, scope: auth.scope, level: auth.level }
            : { allowed: false, error: auth.error }),
          { status: auth.ok ? 200 : auth.status, headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" } },
        );
      }
      case "getDiagnosticDataset": {
        const body = await req.json().catch(() => ({}));
        const auth = await authorizeDiagnosticRequest(client, body);
        if (!auth.ok) {
          try { await client.end(); } catch (_e) { /* ignore */ }
          return new Response(JSON.stringify({ error: auth.error }), {
            status: auth.status,
            headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
          });
        }
        const dataset = await executeDiagnosticDataset(client, auth.scope);
        try { await client.end(); } catch (_e) { /* ignore */ }
        return new Response(JSON.stringify(serializeData(dataset)), {
          headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      }

      case "getZaps":
        result = await executeGetZaps(client, codeDren, codeCisco, codeCommune);
        break;
      case "getCommunes":
        result = await executeGetCommunes(client, codeDren, codeCisco, codeZap);
        break;
      case "getDataPrescolaire": {
        const annee = parseAnneeScolaire(url.searchParams.get("annee"));
        result = await executeGetDataN0(client, codeDren, codeCisco, codeCommune, codeZap, secteur, annee);
        break;
      }
      case "getDataPrimaire": {
        const annee = parseAnneeScolaire(url.searchParams.get("annee"));
        result = await executeGetDataN1(client, codeDren, codeCisco, codeCommune, codeZap, secteur, annee);
        break;
      }
      case "getDataCollege": {
        const annee = parseAnneeScolaire(url.searchParams.get("annee"));
        result = await executeGetDataN2(client, codeDren, codeCisco, codeCommune, codeZap, secteur, annee);
        break;
      }
      case "getDataLycee": {
        const annee = parseAnneeScolaire(url.searchParams.get("annee"));
        result = await executeGetDataN3(client, codeDren, codeCisco, codeCommune, codeZap, secteur, annee);
        break;
      }

      case "getTdbNbrStdDren": {
        const tdbResult = await executeTdbNbrStdDren(client, codeDren);
        await client.end();
        return new Response(JSON.stringify(serializeData(tdbResult.rows)), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }
      case "getTdbZapsByCisco":
        result = await executeTdbZapsByCisco(client, codeCisco);
        break;
      case "getTdb111":
        result = await executeTdb111(client, codeDren);
        break;

      // ============ DataViz actions ============
      case "getHeatmapN0":
        result = await client.queryObject(`SELECT * FROM v_heatmap WHERE "SECTEUR" = 0 AND "EXISTE_PRESCO" = 1`);
        break;
      case "getHeatmapN1":
        result = await client.queryObject(`SELECT * FROM v_heatmap WHERE "SECTEUR" = 0 AND "EXISTE_PRIMAIRE" = 1`);
        break;
      case "getHeatmapN2":
        result = await client.queryObject(`SELECT * FROM v_heatmap WHERE "SECTEUR" = 0 AND "EXISTE_COLLEGE" = 1`);
        break;
      case "getHeatmapN3":
        result = await client.queryObject(`SELECT * FROM v_heatmap WHERE "SECTEUR" = 0 AND "EXISTE_LYCEE" = 1`);
        break;
      case "getDatavizLayerDren": {
        const q = `SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('NAME',r."REGION_NAM",'CODE',r."CODE_DREN"),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_dren r WHERE CAST(r."CODE_DREN" AS INTEGER) > 0`;
        result = await client.queryObject(q);
        break;
      }
      case "getDatavizLayerCisco": {
        const q = `SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('NAME',r.cisco,'CODE',r."CODE_CISCO"),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_cisco r`;
        result = await client.queryObject(q);
        break;
      }
      case "getDatavizLayerCommune": {
        const code = parseInt(url.searchParams.get("code") || "0");
        let communeWhere = '';
        if (code > 0) {
          communeWhere = code < 70 ? `WHERE CAST(r.code_dren AS INTEGER) = ${code}` : `WHERE CAST(r.code_cisco AS INTEGER) = ${code}`;
        }
        const q = `SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('NAME',r.commune_na,'CODE',r.code_commune),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_commune r ${communeWhere}`;
        result = await client.queryObject(q);
        break;
      }
      case "getDatavizDataDren": {
        const niveauParam = parseInt(url.searchParams.get("niveau") || "1");
        const niveau = [1, 2, 3].includes(niveauParam) ? niveauParam : 1;
        result = await client.queryObject(`SELECT * FROM v_ct_n${niveau}_dren`);
        break;
      }
      case "getDatavizDataCisco": {
        const niveauParam = parseInt(url.searchParams.get("niveau") || "1");
        const niveau = [1, 2, 3].includes(niveauParam) ? niveauParam : 1;
        result = await client.queryObject(`SELECT * FROM v_ct_n${niveau}_cisco`);
        break;
      }
      case "getDatavizDataCommune": {
        const code = parseInt(url.searchParams.get("code") || "0");
        const niveauParam = parseInt(url.searchParams.get("niveau") || "1");
        const niveau = [1, 2, 3].includes(niveauParam) ? niveauParam : 1;
        let cWhere = '';
        if (code > 0) {
          cWhere = code < 70 ? `WHERE "CODE_DREN" = ${code}` : `WHERE "CODE_CISCO" = ${code}`;
        }
        result = await client.queryObject(`SELECT * FROM v_ct_n${niveau}_commune ${cWhere}`);
        break;
      }
      case "getDatavizDataEtab": {
        const code = parseInt(url.searchParams.get("code") || "0");
        const niveauParam = parseInt(url.searchParams.get("niveau") || "1");
        const niveau = [1, 2, 3].includes(niveauParam) ? niveauParam : 1;
        let eWhere = '';
        if (code > 0) {
          eWhere = code < 70 ? `WHERE "CODE_DREN" = ${code}` : `WHERE "CODE_CISCO" = ${code}`;
        }
        result = await client.queryObject(`SELECT * FROM v_ct_n${niveau}_ecole ${eWhere}`);
        break;
      }

      // ============ Dashboard diploma stats ============
      case "getStatsDiplomes": {
        const diplomesResult = await executeStatsDiplomes(client, codeDren, codeCisco, secteur);
        await client.end();
        return new Response(
          JSON.stringify(serializeData(diplomesResult.rows)),
          { headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      // ============ ZAP count ============
      case "getZapCount": {
        // v_zap contient une ligne par couple ZAP/commune : compter les codes
        // distincts pour ne pas gonfler le nombre de ZAP de la page d'accueil.
        result = await client.queryObject(
          `SELECT COUNT(DISTINCT "CODE_ZAP") AS total FROM v_zap WHERE "CODE_ZAP" > 0`,
        );
        break;
      }

      // ============ Available years ============
      case "getAvailableYears": {
        const codeZapParam = parseInt(url.searchParams.get("code_zap") || "0");
        const codeEtabParam = parseInt(url.searchParams.get("code_etab") || "0");
        const niveau = (url.searchParams.get("niveau") || "").toLowerCase();
        const niveauCol = niveau === "college" ? "EXISTE_COLLEGE" : niveau === "lycee" ? "EXISTE_LYCEE" : niveau === "primaire" ? "EXISTE_PRIMAIRE" : null;
        const scope = [
          codeDren > 0 ? `"CODE_DREN" = ${codeDren}` : '',
          codeCisco > 0 ? `"CODE_CISCO" = ${codeCisco}` : '',
          codeZapParam > 0 ? `"CODE_ZAP" = ${codeZapParam}` : '',
          codeEtabParam > 0 ? `"CODE_ETAB" = ${codeEtabParam}` : '',
          niveauCol ? `"${niveauCol}" = 1` : '("EXISTE_PRIMAIRE" = 1 OR "EXISTE_COLLEGE" = 1 OR "EXISTE_LYCEE" = 1)',
        ].filter(Boolean).join(' AND ');
        result = await client.queryObject(`
          SELECT DISTINCT "ANNEE_SCOLAIRE" AS annee
          FROM fpe_a1
          WHERE "ANNEE_SCOLAIRE" > 2000
            AND ${scope}
          ORDER BY "ANNEE_SCOLAIRE" DESC
        `);
        break;
      }

      case "getTdbCiscoData": {
        let annee = parseInt(url.searchParams.get("annee") || "2025");
        annee = await resolveExamenYear(client, annee);
        try {
          const rawData: any = await executeTdbCiscoData(client, codeCisco, codeDren, annee);
          const [csvCisco, csvDren, csvMada, candCisco, candDren, candMada] = await Promise.all([
            getLatestImportedTdbRow(client, 'tdb_cisco', { CODE_CISCO: codeCisco, CODE_DREN: codeDren }),
            getLatestImportedTdbRow(client, 'tdb_dren', { CODE_DREN: codeDren }),
            getLatestImportedTdbRow(client, 'tdb_mada', {}),
            aggregateCandidatesCepe(client, annee, { type: 'cisco', codeCisco, codeDren }),
            aggregateCandidatesCepe(client, annee, { type: 'dren', codeDren }),
            aggregateCandidatesCepe(client, annee, { type: 'mada' }),
          ]);
          rawData.cisco.cepe = completeCepe(mergeCepeWithCounts(normalizeImportedCepe(csvCisco), candCisco) ?? rawData.cisco.cepe);
          rawData.dren.cepe = completeCepe(mergeCepeWithCounts(normalizeImportedCepe(csvDren), candDren) ?? rawData.dren.cepe);
          rawData.mada.cepe = completeCepe(mergeCepeWithCounts(normalizeImportedCepe(csvMada), candMada) ?? rawData.mada.cepe);
          rawData.cisco = mergeImportedTdbSnapshot(rawData.cisco, csvCisco);
          rawData.dren = mergeImportedTdbSnapshot(rawData.dren, csvDren);
          rawData.mada = mergeImportedTdbSnapshot(rawData.mada, csvMada);
          const currentEfficience = Array.isArray(rawData.efficience)
            ? rawData.efficience.find((row: any) => Number(row.CODE_CISCO ?? row.code_cisco) === codeCisco)
            : null;
          if (currentEfficience && rawData.cisco?.cepe) {
            currentEfficience.admis = Number(rawData.cisco.cepe.admis_g || 0) + Number(rawData.cisco.cepe.admis_f || 0);
            currentEfficience.inscrits_cepe = Number(rawData.cisco.cepe.nbr_g || 0) + Number(rawData.cisco.cepe.nbr_f || 0);
            currentEfficience.tpa = Number(rawData.cisco.ressources?.tpa || rawData.cisco.indicateurs?.TPA || 0);
          }
          await client.end();
          return new Response(
            JSON.stringify({ ...serializeData(rawData), examen_annee: annee }),
            { headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        } catch (tdbErr: any) {
          console.error("getTdbCiscoData error:", tdbErr);
          await client.end();
          return new Response(
            JSON.stringify({ error: `TDB Error: ${tdbErr.message}`, version: VERSION }),
            { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
      }

      case "getTdbDrenNiveau": {
        const annee = parseInt(url.searchParams.get("annee") || "2025");
        const niv = (url.searchParams.get("niveau") || "college") as NiveauDren;
        if (!['presco', 'college', 'lycee'].includes(niv)) {
          await client.end();
          return new Response(JSON.stringify({ error: "niveau invalide" }), { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        try {
          const data: any = await executeTdbDrenNiveau(client, codeDren, annee, niv);
          if (niv === 'college') {
            const [bd, bm] = await Promise.all([
              aggregateCandidatesBepc(client, annee, { type: 'dren', codeDren }),
              aggregateCandidatesBepc(client, annee, { type: 'mada' }),
            ]);
            data.bepc_dren = bd || {}; data.bepc_mada = bm || {};
          }
          if (niv === 'college') data.ueas = await loadUeasRows(client, codeDren);
          await client.end();
          return new Response(JSON.stringify(serializeData(data)), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        } catch (e: any) {
          await client.end();
          return new Response(JSON.stringify({ error: `TDB DREN ${niv}: ${e.message}`, version: VERSION }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }

      case "getTdbDrenData": {
        const annee = parseInt(url.searchParams.get("annee") || "2025");
        const examYear = await resolveExamenYear(client, annee);
        try {
          const rawData: any = await executeTdbDrenData(client, codeDren, annee);
          rawData.dren_prive = rawData.dren_prive || {};
          const [csvDren, csvMada, candDren, candMada, candDrenPriv, candDrenEns] = await Promise.all([
            getLatestImportedTdbRow(client, 'tdb_dren', { CODE_DREN: codeDren }),
            getLatestImportedTdbRow(client, 'tdb_mada', {}),
            aggregateCandidatesCepe(client, examYear, { type: 'dren', codeDren, secteur: 0 }),
            aggregateCandidatesCepe(client, examYear, { type: 'mada', secteur: 0 }),
            aggregateCandidatesCepe(client, examYear, { type: 'dren', codeDren, secteur: 1 }),
            aggregateCandidatesCepe(client, examYear, { type: 'dren', codeDren, secteur: null }),
          ]);
          rawData.dren.cepe = completeCepe(preferCandidateCepe(candDren, normalizeImportedCepe(csvDren)) ?? rawData.dren.cepe);
          rawData.mada.cepe = completeCepe(preferCandidateCepe(candMada, normalizeImportedCepe(csvMada)) ?? rawData.mada.cepe);
          rawData.dren_prive.cepe = completeCepe(candDrenPriv ?? rawData.dren_prive.cepe);
          rawData.dren_ensemble = { cepe: completeCepe(candDrenEns ?? normalizeImportedCepe(csvDren)) };
          rawData.dren = mergeImportedTdbSnapshot(rawData.dren, csvDren);
          rawData.mada = mergeImportedTdbSnapshot(rawData.mada, csvMada);
          rawData.ueas = await loadUeasRows(client, codeDren);
          await client.end();
          return new Response(JSON.stringify({ ...serializeData(rawData), examen_annee: examYear }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        } catch (tdbErr: any) {
          console.error("getTdbDrenData error:", tdbErr);
          await client.end();
          return new Response(JSON.stringify({ error: `TDB DREN Error: ${tdbErr.message}`, version: VERSION }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }

      case "getTdbZapData": {
        let annee = parseInt(url.searchParams.get("annee") || "2025");
        annee = await resolveExamenYear(client, annee);
        const codeZap = parseInt(url.searchParams.get("code_zap") || "0");
        try {
          const rawData = await executeTdbZapData(client, codeZap, codeCisco, codeDren, annee);
          const [csvZap, csvCisco, csvDren, candZap, candCisco, candDren] = await Promise.all([
            getLatestImportedTdbRow(client, 'tdb_zap', { CODE_ZAP: codeZap, CODE_CISCO: codeCisco, CODE_DREN: codeDren }),
            getLatestImportedTdbRow(client, 'tdb_cisco', { CODE_CISCO: codeCisco, CODE_DREN: codeDren }),
            getLatestImportedTdbRow(client, 'tdb_dren', { CODE_DREN: codeDren }),
            aggregateCandidatesCepe(client, annee, { type: 'zap', codeZap, codeCisco, codeDren }),
            aggregateCandidatesCepe(client, annee, { type: 'cisco', codeCisco, codeDren }),
            aggregateCandidatesCepe(client, annee, { type: 'dren', codeDren }),
          ]);
          rawData.zap.cepe = completeCepe(mergeCepeWithCounts(normalizeImportedCepe(csvZap), candZap) ?? rawData.zap.cepe);
          rawData.cisco.cepe = completeCepe(mergeCepeWithCounts(normalizeImportedCepe(csvCisco), candCisco) ?? rawData.cisco.cepe);
          rawData.dren.cepe = completeCepe(mergeCepeWithCounts(normalizeImportedCepe(csvDren), candDren) ?? rawData.dren.cepe);
          rawData.zap = mergeImportedTdbSnapshot(rawData.zap, csvZap);
          rawData.cisco = mergeImportedTdbSnapshot(rawData.cisco, csvCisco);
          rawData.dren = mergeImportedTdbSnapshot(rawData.dren, csvDren);
          await client.end();
          return new Response(
            JSON.stringify({ ...serializeData(rawData), examen_annee: annee }),
            { headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        } catch (tdbErr: any) {
          console.error("getTdbZapData error:", tdbErr);
          await client.end();
          return new Response(
            JSON.stringify({ error: `TDB ZAP Error: ${tdbErr.message}`, version: VERSION }),
            { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
          );
        }
      }

      case "getEcolesByZap": {
        const annee = parseInt(url.searchParams.get("annee") || "2025");
        const codeZapParam = parseInt(url.searchParams.get("code_zap") || "0");
        const niveau = (url.searchParams.get("niveau") || "primaire").toLowerCase();
        const niveauCol = niveau === "college" ? "EXISTE_COLLEGE" : niveau === "lycee" ? "EXISTE_LYCEE" : "EXISTE_PRIMAIRE";
        const q = `
          SELECT a1."CODE_ETAB", MIN(a1."NOM_ETAB") AS "NOM_ETAB", MIN(a1."SECTEUR") AS "SECTEUR", MIN(a1."CODE_ZAP") AS "CODE_ZAP"
          FROM fpe_a1 a1
          WHERE a1."ANNEE_SCOLAIRE" = ${annee} AND a1."CODE_ZAP" = ${codeZapParam} AND a1."${niveauCol}" = 1 AND a1."SECTEUR" = 0
          GROUP BY a1."CODE_ETAB"
          ORDER BY MIN(a1."NOM_ETAB")
        `;
        result = await client.queryObject(q);
        break;
      }

      case "getTdbEcoleData": {
        let annee = parseInt(url.searchParams.get("annee") || "2025");
        annee = await resolveExamenYear(client, annee);
        const codeEtab = parseInt(url.searchParams.get("code_etab") || "0");
        const codeZapParam = parseInt(url.searchParams.get("code_zap") || "0");
        const niveau = (url.searchParams.get("niveau") || "primaire").toLowerCase();
        try {
          const rawData: any = await executeTdbEcoleData(client, codeEtab, codeZapParam, codeCisco, codeDren, annee, niveau);
          const [csvEcole, csvZap, csvCisco, candEcole, candZap, candCisco] = await Promise.all([
            getLatestImportedTdbRow(client, 'tdb_ecole', { CODE_ETAB: codeEtab, CODE_ZAP: codeZapParam, CODE_CISCO: codeCisco, CODE_DREN: codeDren }),
            getLatestImportedTdbRow(client, 'tdb_zap', { CODE_ZAP: codeZapParam, CODE_CISCO: codeCisco, CODE_DREN: codeDren }),
            getLatestImportedTdbRow(client, 'tdb_cisco', { CODE_CISCO: codeCisco, CODE_DREN: codeDren }),
            aggregateCandidatesCepe(client, annee, { type: 'ecole', codeEtab }),
            aggregateCandidatesCepe(client, annee, { type: 'zap', codeZap: codeZapParam, codeCisco, codeDren }),
            aggregateCandidatesCepe(client, annee, { type: 'cisco', codeCisco, codeDren }),
          ]);
          rawData.ecole.cepe = completeCepe(mergeCepeWithCounts(normalizeImportedCepe(csvEcole), candEcole) ?? rawData.ecole.cepe);
          rawData.zap.cepe = completeCepe(mergeCepeWithCounts(normalizeImportedCepe(csvZap), candZap) ?? rawData.zap.cepe);
          rawData.cisco.cepe = completeCepe(mergeCepeWithCounts(normalizeImportedCepe(csvCisco), candCisco) ?? rawData.cisco.cepe);
          rawData.ecole = mergeImportedTdbSnapshot(rawData.ecole, csvEcole);
          rawData.zap = mergeImportedTdbSnapshot(rawData.zap, csvZap);
          rawData.cisco = mergeImportedTdbSnapshot(rawData.cisco, csvCisco);

          if (niveau === 'college') {
            const [bepcE, bepcZ, bepcC] = await Promise.all([
              aggregateCandidatesBepc(client, annee, { type: 'ecole', codeEtab }),
              aggregateCandidatesBepc(client, annee, { type: 'zap', codeZap: codeZapParam, codeCisco, codeDren }),
              aggregateCandidatesBepc(client, annee, { type: 'cisco', codeCisco, codeDren }),
            ]);
            rawData.ecole.bepc = bepcE || {};
            rawData.zap.bepc = bepcZ || {};
            rawData.cisco.bepc = bepcC || {};
          } else if (niveau === 'lycee') {
            rawData.ecole.bac = {};
            rawData.zap.bac = {};
            rawData.cisco.bac = {};
          }
          rawData.niveau = niveau;
          await client.end();
          return new Response(JSON.stringify({ ...serializeData(rawData), examen_annee: annee }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        } catch (tdbErr: any) {
          console.error("getTdbEcoleData error:", tdbErr);
          await client.end();
          return new Response(JSON.stringify({ error: `TDB Ecole Error: ${tdbErr.message}`, version: VERSION }), { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }

      // ============ SIG actions ============
      case "getSigVillages": {
        const q = `SELECT id, name, dren as code_dren, cisco as code_cisco, longitude, latitude, population, is_airtel, is_orange, is_telma, is_elec, is_eau FROM sig_village ${codeDren > 0 && codeCisco === 0 ? `WHERE dren = ${codeDren}` : codeCisco > 0 ? `WHERE cisco = ${codeCisco}` : 'WHERE dren > 0'} ORDER BY name`;
        result = await client.queryObject(q);
        break;
      }
      case "getSigLayerDren": {
        const q = `SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r."REGION_NAM",'code',r."CODE_DREN"),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_dren r WHERE CAST(r."CODE_DREN" AS INTEGER) = ${codeDren}`;
        result = await client.queryObject(q);
        break;
      }
      case "getSigLayerCisco": {
        const ciscoWhere = codeCisco === 0 ? `WHERE CAST(r."CODE_DREN" AS INTEGER) = ${codeDren}` : `WHERE CAST(r."CODE_CISCO" AS INTEGER) = ${codeCisco}`;
        const q = `SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r.cisco,'code',r."CODE_CISCO"),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_cisco r ${ciscoWhere}`;
        result = await client.queryObject(q);
        break;
      }
      case "getSigLayerCommune": {
        const communeWhere2 = codeCisco === 0 ? `WHERE CAST(r.code_dren AS INTEGER) = ${codeDren}` : `WHERE CAST(r.code_cisco AS INTEGER) = ${codeCisco}`;
        const q = `SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r.commune_na,'code',r.code_commune),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_commune r ${communeWhere2}`;
        result = await client.queryObject(q);
        break;
      }
      case "getSigLayerFokontany": {
        const fktWhere = codeCisco === 0 ? `WHERE CAST(r.dren AS INTEGER) = ${codeDren}` : `WHERE CAST(r.cisco AS INTEGER) = ${codeCisco}`;
        const q = `SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r."FOKONTANY_",'code_dren',r.dren,'code_cisco',r.cisco),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_fokontany r ${fktWhere}`;
        result = await client.queryObject(q);
        break;
      }
      case "getSigEtabNonGeolocalise": {
        const ngWhere = codeDren > 0 && codeCisco === 0 ? `WHERE v."CODE_DREN" = ${codeDren}` : `WHERE v."CODE_CISCO" = ${codeCisco}`;
        result = await client.queryObject(`SELECT v.* FROM v_etablissement_non_geolocalise v ${ngWhere}`);
        break;
      }
      case "sigGeolocaliserEtab": {
        const body = await req.json();
        const q = `INSERT INTO sig_etablissement (id, code, longitude, latitude, is_valid) VALUES ((SELECT COALESCE(MAX(id),0) FROM sig_etablissement) + 1, ${body.code_etab}, ${body.longitude}, ${body.latitude}, 0)`;
        await client.queryObject(q);
        await client.end();
        return new Response(JSON.stringify({status:'success',message:"Géolocalisation effectuée avec succès"}), {headers:{...corsHeaders,"Content-Type":"application/json"}});
      }
      case "sigUpdatePositionEtab": {
        const body2 = await req.json();
        await client.queryObject(`UPDATE sig_etablissement SET longitude=${body2.longitude}, latitude=${body2.latitude} WHERE code = ${body2.code_etab}`);
        await client.end();
        return new Response(JSON.stringify({status:'success',message:"Position mise à jour avec succès"}), {headers:{...corsHeaders,"Content-Type":"application/json"}});
      }
      case "sigGeolocaliserVillage": {
        const bv = await req.json();
        const q = `INSERT INTO sig_village (id,name,dren,cisco,population,is_airtel,is_orange,is_telma,is_elec,is_eau,latitude,longitude) VALUES ((SELECT COALESCE(MAX(id),0) FROM sig_village) + 1,'${(bv.name||'').toUpperCase().replace(/'/g,"''")}',${bv.dren},${bv.cisco},${bv.population||0},${bv.airtel?1:0},${bv.orange?1:0},${bv.telma?1:0},${bv.elec?1:0},${bv.eau?1:0},${bv.latitude},${bv.longitude})`;
        await client.queryObject(q);
        await client.end();
        return new Response(JSON.stringify({status:'success',message:`Village ${bv.name} ajouté avec succès`}), {headers:{...corsHeaders,"Content-Type":"application/json"}});
      }
      case "sigUpdatePositionVillage": {
        const bv2 = await req.json();
        await client.queryObject(`UPDATE sig_village SET longitude=${bv2.longitude}, latitude=${bv2.latitude} WHERE id = ${bv2.id}`);
        await client.end();
        return new Response(JSON.stringify({status:'success',message:"Position du village mise à jour"}), {headers:{...corsHeaders,"Content-Type":"application/json"}});
      }

      // ============ Authentication ============
      case "login": {
        const body = await req.json();
        const { username, password } = body;
        if (!username || !password) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Nom d'utilisateur et mot de passe requis" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        const userResult = await client.queryObject(`SELECT id, username, password, first_name, last_name, is_active, is_staff, is_superuser, email, dren, cisco FROM login_customuser WHERE username = '${username.replace(/'/g, "''")}'`);
        if (userResult.rows.length === 0) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Identifiants invalides ou compte pas encore activé, veuillez réessayer ou contacter l'administrateur" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        const user = userResult.rows[0] as any;
        if (!user.is_active) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: `Le compte de ${user.username} n'est pas encore activé, veuillez contacter l'administrateur` }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        const passwordValid = await verifyDjangoPassword(password, user.password);
        if (!passwordValid) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Identifiants invalides ou compte pas encore activé, veuillez réessayer ou contacter l'administrateur" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        // Check for custom user model fields (dren, cisco)
        const dren = user.dren;
        const cisco = user.cisco;
        const redirect = user.username === 'eager' ? '/eager' : '/donnees/prescolaire';
        const sessionToken = await issueTdbSession(Number(user.id), user.password, Deno.env.get('TDB_SESSION_SECRET') || '', {
          admin: !!user.is_staff || !!user.is_superuser,
          dren: user.dren,
          cisco: user.cisco,
        });
        await client.end();
        return new Response(JSON.stringify({
          success: true,
          sessionToken,
          redirect,
          user: { username: user.username, first_name: user.first_name, last_name: user.last_name, is_active: user.is_active, is_staff: user.is_staff, is_superuser: user.is_superuser, dren, cisco }
        }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // ============ Update password ============
      case "updatePassword": {
        const body = await req.json();
        const { username, current_password, new_password, first_name, last_name } = body;
        const uResult = await client.queryObject(`SELECT id, password FROM login_customuser WHERE username = '${username.replace(/'/g, "''")}'`);
        if (uResult.rows.length === 0) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Utilisateur non trouvé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        const u = uResult.rows[0] as any;
        const cpValid = await verifyDjangoPassword(current_password, u.password);
        if (!cpValid) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Le mot de passe actuel est incorrect" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        const salt = crypto.randomUUID().replace(/-/g, '').substring(0, 22);
        const enc = new TextEncoder();
        const keyMat = await crypto.subtle.importKey('raw', enc.encode(new_password || current_password), 'PBKDF2', false, ['deriveBits']);
        const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode(salt), iterations: 600000, hash: 'SHA-256' }, keyMat, 256);
        const newHash = `pbkdf2_sha256$600000$${salt}$${btoa(String.fromCharCode(...new Uint8Array(bits)))}`;
        
        let updateQuery = `UPDATE login_customuser SET`;
        const updates: string[] = [];
        if (first_name) updates.push(` first_name = '${first_name.replace(/'/g, "''")}'`);
        if (last_name) updates.push(` last_name = '${last_name.replace(/'/g, "''")}'`);
        if (new_password) updates.push(` password = '${newHash}'`);
        if (updates.length === 0) {
          await client.end();
          return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        updateQuery += updates.join(',') + ` WHERE id = ${u.id}`;
        await client.queryObject(updateQuery);
        await client.end();
        return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // ============ Admin: List all users ============
      case "listUsers": {
        const body = await req.json();
        const { adminUsername } = body;
        // Verify admin
        const adminCheck = await client.queryObject(`SELECT is_superuser FROM login_customuser WHERE username = '${(adminUsername||'').replace(/'/g, "''")}'`);
        if (adminCheck.rows.length === 0 || !(adminCheck.rows[0] as any).is_superuser) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Accès refusé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 });
        }
        const users = await client.queryObject(`SELECT id, username, first_name, last_name, email, is_active, is_staff, is_superuser, dren, cisco, date_joined, last_login FROM login_customuser ORDER BY date_joined DESC`);
        await client.end();
        return new Response(JSON.stringify({ success: true, users: serializeData(users.rows) }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // ============ Admin: Create user ============
      case "createUser": {
        const body = await req.json();
        const { adminUsername, username: newUsername, password: newPwd, first_name: fn, last_name: ln, email: em, is_active: active, is_staff: staff, is_superuser: su, dren: d, cisco: c } = body;
        // Verify admin
        const adminCheck2 = await client.queryObject(`SELECT is_superuser FROM login_customuser WHERE username = '${(adminUsername||'').replace(/'/g, "''")}'`);
        if (adminCheck2.rows.length === 0 || !(adminCheck2.rows[0] as any).is_superuser) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Accès refusé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 });
        }
        // Check if user exists
        const existCheck = await client.queryObject(`SELECT id FROM login_customuser WHERE username = '${(newUsername||'').replace(/'/g, "''")}'`);
        if (existCheck.rows.length > 0) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: `L'utilisateur ${newUsername} existe déjà` }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        // Hash password
        const salt2 = crypto.randomUUID().replace(/-/g, '').substring(0, 22);
        const enc2 = new TextEncoder();
        const keyMat2 = await crypto.subtle.importKey('raw', enc2.encode(newPwd || 'changeme'), 'PBKDF2', false, ['deriveBits']);
        const bits2 = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc2.encode(salt2), iterations: 600000, hash: 'SHA-256' }, keyMat2, 256);
        const hash2 = `pbkdf2_sha256$600000$${salt2}$${btoa(String.fromCharCode(...new Uint8Array(bits2)))}`;
        
        await client.queryObject(`INSERT INTO login_customuser (id, password, last_login, is_superuser, username, first_name, last_name, email, is_staff, is_active, date_joined, dren, cisco) VALUES ((SELECT COALESCE(MAX(id),0)+1 FROM login_customuser), '${hash2}', NULL, ${su || false}, '${(newUsername||'').replace(/'/g, "''")}', '${(fn||'').replace(/'/g, "''")}', '${(ln||'').replace(/'/g, "''")}', '${(em||'').replace(/'/g, "''")}', ${staff || false}, ${active !== false}, NOW(), ${parseInt(d) || 0}, ${parseInt(c) || 0})`);
        await client.end();
        return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // ============ Admin: Update user ============
      case "updateUser": {
        const body = await req.json();
        const { adminUsername, userId, first_name: ufn, last_name: uln, email: uem, is_active: uactive, is_staff: ustaff, is_superuser: usu, dren: ud, cisco: uc, newPassword: unp } = body;
        const adminCheck3 = await client.queryObject(`SELECT is_superuser FROM login_customuser WHERE username = '${(adminUsername||'').replace(/'/g, "''")}'`);
        if (adminCheck3.rows.length === 0 || !(adminCheck3.rows[0] as any).is_superuser) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Accès refusé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 });
        }
        const uUpdates: string[] = [];
        if (ufn !== undefined) uUpdates.push(`first_name = '${ufn.replace(/'/g, "''")}'`);
        if (uln !== undefined) uUpdates.push(`last_name = '${uln.replace(/'/g, "''")}'`);
        if (uem !== undefined) uUpdates.push(`email = '${uem.replace(/'/g, "''")}'`);
        if (uactive !== undefined) uUpdates.push(`is_active = ${uactive}`);
        if (ustaff !== undefined) uUpdates.push(`is_staff = ${ustaff}`);
        if (usu !== undefined) uUpdates.push(`is_superuser = ${usu}`);
        if (ud !== undefined) uUpdates.push(`dren = ${parseInt(ud) || 0}`);
        if (uc !== undefined) uUpdates.push(`cisco = ${parseInt(uc) || 0}`);
        if (unp) {
          const salt3 = crypto.randomUUID().replace(/-/g, '').substring(0, 22);
          const enc3 = new TextEncoder();
          const keyMat3 = await crypto.subtle.importKey('raw', enc3.encode(unp), 'PBKDF2', false, ['deriveBits']);
          const bits3 = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc3.encode(salt3), iterations: 600000, hash: 'SHA-256' }, keyMat3, 256);
          const hash3 = `pbkdf2_sha256$600000$${salt3}$${btoa(String.fromCharCode(...new Uint8Array(bits3)))}`;
          uUpdates.push(`password = '${hash3}'`);
        }
        if (uUpdates.length > 0) {
          await client.queryObject(`UPDATE login_customuser SET ${uUpdates.join(', ')} WHERE id = ${parseInt(userId)}`);
        }
        await client.end();
        return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // ============ Admin: Delete user ============
      case "deleteUser": {
        const body = await req.json();
        const { adminUsername, userId } = body;
        const adminCheck4 = await client.queryObject(`SELECT is_superuser FROM login_customuser WHERE username = '${(adminUsername||'').replace(/'/g, "''")}'`);
        if (adminCheck4.rows.length === 0 || !(adminCheck4.rows[0] as any).is_superuser) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Accès refusé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 });
        }
        // Don't allow deleting yourself
        const targetUser = await client.queryObject(`SELECT username FROM login_customuser WHERE id = ${parseInt(userId)}`);
        if (targetUser.rows.length > 0 && (targetUser.rows[0] as any).username === adminUsername) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Impossible de supprimer votre propre compte" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        await client.queryObject(`DELETE FROM login_customuser_groups WHERE customuser_id = ${parseInt(userId)}`);
        await client.queryObject(`DELETE FROM login_customuser_user_permissions WHERE customuser_id = ${parseInt(userId)}`);
        await client.queryObject(`DELETE FROM login_customuser WHERE id = ${parseInt(userId)}`);
        await client.end();
        return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // ============ Public: Request password reset ============
      case "requestPasswordReset": {
        const body = await req.json();
        const { username: ru, message: rm } = body;
        const cleanUsername = (ru || '').trim();
        const cleanMessage = (rm || '').toString().substring(0, 500);
        if (!cleanUsername) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Nom d'utilisateur requis" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        await ensureResetRequestsTable(client);
        const uCheck = await client.queryObject(`SELECT id, is_active FROM login_customuser WHERE username = '${cleanUsername.replace(/'/g, "''")}'`);
        // Do not reveal whether the account exists — always return success
        if (uCheck.rows.length > 0 && (uCheck.rows[0] as any).is_active) {
          const pendingCheck = await client.queryObject(`SELECT id FROM public.password_reset_requests WHERE username = '${cleanUsername.replace(/'/g, "''")}' AND status = 'pending'`);
          if (pendingCheck.rows.length === 0) {
            await client.queryObject(`INSERT INTO public.password_reset_requests (username, message) VALUES ('${cleanUsername.replace(/'/g, "''")}', '${cleanMessage.replace(/'/g, "''")}')`);
          }
        }
        await client.end();
        return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // ============ Admin: List password reset requests ============
      case "listPasswordResetRequests": {
        const body = await req.json();
        const { adminUsername } = body;
        const adminCheckR = await client.queryObject(`SELECT is_superuser FROM login_customuser WHERE username = '${(adminUsername||'').replace(/'/g, "''")}'`);
        if (adminCheckR.rows.length === 0 || !(adminCheckR.rows[0] as any).is_superuser) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Accès refusé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 });
        }
        await ensureResetRequestsTable(client);
        const reqs = await client.queryObject(`SELECT id, username, message, status, created_at, resolved_by, resolved_at FROM public.password_reset_requests ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 100`);
        await client.end();
        return new Response(JSON.stringify({ success: true, requests: serializeData(reqs.rows) }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // ============ Admin: Resolve password reset request ============
      case "resolvePasswordReset": {
        const body = await req.json();
        const { adminUsername, requestId, action: resolveAction } = body;
        const adminCheckRes = await client.queryObject(`SELECT is_superuser FROM login_customuser WHERE username = '${(adminUsername||'').replace(/'/g, "''")}'`);
        if (adminCheckRes.rows.length === 0 || !(adminCheckRes.rows[0] as any).is_superuser) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Accès refusé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 });
        }
        await ensureResetRequestsTable(client);
        const reqRow = await client.queryObject(`SELECT id, username, status FROM public.password_reset_requests WHERE id = '${(requestId||'').replace(/'/g, "''")}'`);
        if (reqRow.rows.length === 0) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Demande introuvable" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        const reqData = reqRow.rows[0] as any;
        if (reqData.status !== 'pending') {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Cette demande a déjà été traitée" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        if (resolveAction === 'reject') {
          await client.queryObject(`UPDATE public.password_reset_requests SET status = 'rejected', resolved_by = '${(adminUsername||'').replace(/'/g, "''")}', resolved_at = NOW() WHERE id = '${reqData.id}'`);
          await client.end();
          return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        // Approve: generate a temporary password and set it on the account
        const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
        const randBytes = new Uint8Array(10);
        crypto.getRandomValues(randBytes);
        const tempPassword = Array.from(randBytes).map(b => charset[b % charset.length]).join('');
        const saltR = crypto.randomUUID().replace(/-/g, '').substring(0, 22);
        const encR = new TextEncoder();
        const keyMatR = await crypto.subtle.importKey('raw', encR.encode(tempPassword), 'PBKDF2', false, ['deriveBits']);
        const bitsR = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: encR.encode(saltR), iterations: 600000, hash: 'SHA-256' }, keyMatR, 256);
        const hashR = `pbkdf2_sha256$600000$${saltR}$${btoa(String.fromCharCode(...new Uint8Array(bitsR)))}`;
        await client.queryObject(`UPDATE login_customuser SET password = '${hashR}' WHERE username = '${reqData.username.replace(/'/g, "''")}'`);
        await client.queryObject(`UPDATE public.password_reset_requests SET status = 'resolved', resolved_by = '${(adminUsername||'').replace(/'/g, "''")}', resolved_at = NOW() WHERE id = '${reqData.id}'`);
        await client.end();
        return new Response(JSON.stringify({ success: true, username: reqData.username, tempPassword }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // ============ Admin: Import data (insert rows into a table) ============
      case "importReference": {
        const body = await req.json();
        const chk = await client.queryObject(`SELECT is_superuser FROM login_customuser WHERE username = $1`, [body.adminUsername || '']);
        if (chk.rows.length === 0 || !(chk.rows[0] as any).is_superuser) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Accès refusé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 });
        }
        const out = await importReference(client, body);
        await client.end();
        return new Response(JSON.stringify(out), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      case "importData": {
        const body = await req.json();
        const { adminUsername, tableName, columns, rows: dataRows } = body;
        const adminCheck5 = await client.queryObject(`SELECT is_superuser FROM login_customuser WHERE username = '${(adminUsername||'').replace(/'/g, "''")}'`);
        if (adminCheck5.rows.length === 0 || !(adminCheck5.rows[0] as any).is_superuser) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Accès refusé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 });
        }

        // ---- examen_cepe_candidates / examen_bepc_candidates live in the Django DB ----
        // Auto-create the table on first import with structural cols + flexible `data jsonb`.
        if (tableName === 'examen_cepe_candidates' || tableName === 'examen_bepc_candidates') {
          const isBepc = tableName === 'examen_bepc_candidates';

          try {
            if (isBepc) {
              await client.queryObject(`
                CREATE TABLE IF NOT EXISTS public.examen_bepc_candidates (
                  id BIGSERIAL PRIMARY KEY,
                  "ANNEE_SCOLAIRE" INTEGER,
                  "DREN" TEXT,
                  "CISCO" TEXT,
                  "MATRICULE" TEXT,
                  "CODE_ETAB" BIGINT,
                  "ECOLE_ORIGINE" TEXT,
                  "CODE_CENTRE" TEXT,
                  "GENRE" TEXT,
                  "OPTION" TEXT,
                  "MALAGASY" NUMERIC,
                  "FRANCAIS" NUMERIC,
                  "ANGLAIS" NUMERIC,
                  "MATHEMATIQUE" NUMERIC,
                  "PHYSIQUE" NUMERIC,
                  "BONUS" NUMERIC,
                  "SVT" NUMERIC,
                  "HISTO_GEO" NUMERIC,
                  "TOTAL" NUMERIC,
                  "MOYENNE" NUMERIC,
                  "BEPC" TEXT,
                  data JSONB NOT NULL DEFAULT '{}'::jsonb,
                  imported_at TIMESTAMPTZ NOT NULL DEFAULT now()
                );
                CREATE INDEX IF NOT EXISTS idx_examen_bepc_candidates_annee ON public.examen_bepc_candidates ("ANNEE_SCOLAIRE");
                CREATE INDEX IF NOT EXISTS idx_examen_bepc_candidates_etab ON public.examen_bepc_candidates ("CODE_ETAB");
                CREATE INDEX IF NOT EXISTS idx_examen_bepc_candidates_annee_etab ON public.examen_bepc_candidates ("ANNEE_SCOLAIRE","CODE_ETAB");
              `);
              await client.queryObject(`
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "DREN" TEXT;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "CISCO" TEXT;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "MATRICULE" TEXT;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "ECOLE_ORIGINE" TEXT;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "CODE_CENTRE" TEXT;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "GENRE" TEXT;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "OPTION" TEXT;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "MALAGASY" NUMERIC;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "FRANCAIS" NUMERIC;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "ANGLAIS" NUMERIC;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "MATHEMATIQUE" NUMERIC;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "PHYSIQUE" NUMERIC;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "BONUS" NUMERIC;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "SVT" NUMERIC;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "HISTO_GEO" NUMERIC;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "TOTAL" NUMERIC;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "MOYENNE" NUMERIC;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS "BEPC" TEXT;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS data JSONB NOT NULL DEFAULT '{}'::jsonb;
                ALTER TABLE public.examen_bepc_candidates ADD COLUMN IF NOT EXISTS imported_at TIMESTAMPTZ NOT NULL DEFAULT now();
                ALTER TABLE public.examen_bepc_candidates ALTER COLUMN "CODE_ETAB" TYPE BIGINT USING CASE WHEN "CODE_ETAB"::text ~ '^[[:space:]]*[0-9]+[[:space:]]*$' THEN trim("CODE_ETAB"::text)::bigint ELSE NULL END;
                DO $do$
                DECLARE col text;
                BEGIN
                  FOREACH col IN ARRAY ARRAY['MALAGASY','FRANCAIS','ANGLAIS','MATHEMATIQUE','PHYSIQUE','BONUS','SVT','HISTO_GEO','TOTAL','MOYENNE'] LOOP
                    IF EXISTS (
                      SELECT 1 FROM information_schema.columns
                      WHERE table_schema='public' AND table_name='examen_bepc_candidates'
                        AND column_name=col AND data_type <> 'numeric'
                    ) THEN
                      EXECUTE format($fmt$ALTER TABLE public.examen_bepc_candidates ALTER COLUMN %I TYPE NUMERIC USING CASE WHEN replace(%I::text, ',', '.') ~ '^[[:space:]]*-?[0-9]+([.][0-9]+)?[[:space:]]*$' THEN replace(trim(%I::text), ',', '.')::numeric ELSE NULL END$fmt$, col, col, col);
                    END IF;
                  END LOOP;
                END $do$;
              `);
            } else {
              await client.queryObject(`
                CREATE TABLE IF NOT EXISTS public.examen_cepe_candidates (
                  id BIGSERIAL PRIMARY KEY,
                  "ANNEE_SCOLAIRE" INTEGER,
                  "DREN" TEXT,
                  "CISCO" TEXT,
                  "OPTION" TEXT,
                  "CODE_CENTRE" TEXT,
                  "CODE_ETAB" BIGINT,
                  "ECOLE_ORIGINE" TEXT,
                  "GENRE" TEXT,
                  "OP" NUMERIC,
                  "PROBLEME" NUMERIC,
                  "SVT" NUMERIC,
                  "TFM" NUMERIC,
                  "MALAGASY" NUMERIC,
                  "FRANCAIS" NUMERIC,
                  "GEOGRAPHIE" NUMERIC,
                  "TOTAL" NUMERIC,
                  "MOYENNE" NUMERIC,
                  "CEPE" TEXT,
                  data JSONB NOT NULL DEFAULT '{}'::jsonb,
                  imported_at TIMESTAMPTZ NOT NULL DEFAULT now()
                );
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "DREN" TEXT;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "CISCO" TEXT;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "OPTION" TEXT;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "CODE_CENTRE" TEXT;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "ECOLE_ORIGINE" TEXT;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "GENRE" TEXT;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "OP" NUMERIC;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "PROBLEME" NUMERIC;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "SVT" NUMERIC;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "TFM" NUMERIC;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "MALAGASY" NUMERIC;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "FRANCAIS" NUMERIC;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "GEOGRAPHIE" NUMERIC;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "TOTAL" NUMERIC;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "MOYENNE" NUMERIC;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS "CEPE" TEXT;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS data JSONB NOT NULL DEFAULT '{}'::jsonb;
                ALTER TABLE public.examen_cepe_candidates ADD COLUMN IF NOT EXISTS imported_at TIMESTAMPTZ NOT NULL DEFAULT now();
                ALTER TABLE public.examen_cepe_candidates ALTER COLUMN "CODE_ETAB" TYPE BIGINT USING CASE WHEN "CODE_ETAB"::text ~ '^[[:space:]]*[0-9]+[[:space:]]*$' THEN trim("CODE_ETAB"::text)::bigint ELSE NULL END;
                DO $do$
                DECLARE col text;
                BEGIN
                  FOREACH col IN ARRAY ARRAY['OP','PROBLEME','SVT','TFM','MALAGASY','FRANCAIS','GEOGRAPHIE','TOTAL','MOYENNE'] LOOP
                    IF EXISTS (
                      SELECT 1 FROM information_schema.columns
                      WHERE table_schema='public' AND table_name='examen_cepe_candidates'
                        AND column_name=col AND data_type <> 'numeric'
                    ) THEN
                      EXECUTE format($fmt$ALTER TABLE public.examen_cepe_candidates ALTER COLUMN %I TYPE NUMERIC USING CASE WHEN replace(%I::text, ',', '.') ~ '^[[:space:]]*-?[0-9]+([.][0-9]+)?[[:space:]]*$' THEN replace(trim(%I::text), ',', '.')::numeric ELSE NULL END$fmt$, col, col, col);
                    END IF;
                  END LOOP;
                END $do$;
                CREATE INDEX IF NOT EXISTS idx_examen_cepe_candidates_annee ON public.examen_cepe_candidates ("ANNEE_SCOLAIRE");
                CREATE INDEX IF NOT EXISTS idx_examen_cepe_candidates_etab ON public.examen_cepe_candidates ("CODE_ETAB");
                CREATE INDEX IF NOT EXISTS idx_examen_cepe_candidates_annee_etab ON public.examen_cepe_candidates ("ANNEE_SCOLAIRE","CODE_ETAB");
              `);
            }
          } catch (e: any) {
            await client.end();
            return new Response(JSON.stringify({ success: false, error: `Création table Django: ${e.message}` }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          const structural = isBepc
            ? ['ANNEE_SCOLAIRE','DREN','CISCO','MATRICULE','CODE_ETAB','ECOLE_ORIGINE','CODE_CENTRE','GENRE','OPTION','MALAGASY','FRANCAIS','ANGLAIS','MATHEMATIQUE','PHYSIQUE','BONUS','SVT','HISTO_GEO','TOTAL','MOYENNE','BEPC']
            : ['ANNEE_SCOLAIRE','DREN','CISCO','OPTION','CODE_CENTRE','CODE_ETAB','ECOLE_ORIGINE','GENRE','OP','PROBLEME','SVT','TFM','MALAGASY','FRANCAIS','GEOGRAPHIE','TOTAL','MOYENNE','CEPE'];
          const intCols = ['ANNEE_SCOLAIRE','CODE_ETAB'];
          const numericCols = new Set(structural.filter((s) => !intCols.includes(s) && !['DREN','CISCO','MATRICULE','ECOLE_ORIGINE','CODE_CENTRE','GENRE','OPTION','CEPE','BEPC'].includes(s)));
          // Normalize file header → strip accents/spaces/punct and resolve common aliases
          const normHdr = (s: string) => String(s ?? '')
            .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
            .toUpperCase().replace(/[^A-Z0-9]+/g, '');
          const ALIASES: Record<string, string> = {
            ANNEESCOLAIRE: 'ANNEE_SCOLAIRE', ANNEE: 'ANNEE_SCOLAIRE',
            CODEETAB: 'CODE_ETAB', CODEETABLISSEMENT: 'CODE_ETAB', CODEETABLISSMEENT: 'CODE_ETAB', CODEECOLE: 'CODE_ETAB',
            CODECENTRE: 'CODE_CENTRE', CODECENTREEXAMEN: 'CODE_CENTRE', CENTRE: 'CODE_CENTRE',
            ECOLEORIGINE: 'ECOLE_ORIGINE', ECOLEDORIGINE: 'ECOLE_ORIGINE', ETABLISSEMENTORIGINE: 'ECOLE_ORIGINE',
            SEXE: 'GENRE', GENRE: 'GENRE',
            OPERATION: 'OP', OPS: 'OP', OP: 'OP',
            PROBLEME: 'PROBLEME', PROBLEMES: 'PROBLEME',
            HISTOIRE: 'TFM', HISTOIREGEO: 'HISTO_GEO', HISTOGEO: 'HISTO_GEO',
            MLG: 'MALAGASY', MALAGASY: 'MALAGASY',
            FRS: 'FRANCAIS', FRANCAIS: 'FRANCAIS',
            GEO: 'GEOGRAPHIE', GEOGRAPHIE: 'GEOGRAPHIE',
            MOYENNE: 'MOYENNE', TOTAL: 'TOTAL',
            RESULTAT: isBepc ? 'BEPC' : 'CEPE', DECISION: isBepc ? 'BEPC' : 'CEPE', STATUT: isBepc ? 'BEPC' : 'CEPE',
            MATHS: 'MATHEMATIQUE', MATHEMATIQUE: 'MATHEMATIQUE', MATHEMATIQUES: 'MATHEMATIQUE',
            DREN: 'DREN', CISCO: 'CISCO', OPTION: 'OPTION', SVT: 'SVT', TFM: 'TFM',
            CEPE: 'CEPE', BEPC: 'BEPC', ANGLAIS: 'ANGLAIS', PHYSIQUE: 'PHYSIQUE', BONUS: 'BONUS',
            MATRICULE: 'MATRICULE',
          };
          const headerToIdx = new Map<string, number>();
          (columns as string[]).forEach((c, i) => {
            const u = String(c).toUpperCase();
            headerToIdx.set(u, i);
            const n = normHdr(c);
            const target = ALIASES[n];
            if (target && !headerToIdx.has(target)) headerToIdx.set(target, i);
          });
          const structuralIdx: Record<string, number> = {};
          structural.forEach(s => {
            const i = headerToIdx.get(s.toUpperCase());
            if (i !== undefined) structuralIdx[s] = i;
          });


          const batchStartRes = await client.queryObject<{ now: string }>(`SELECT now() AT TIME ZONE 'UTC' AS now`);
          const batchTs = body.importBatchTs || (batchStartRes.rows[0] as any).now;
          const coerce = (v: any) => {
            if (v === null || v === undefined || v === '') return null;
            if (typeof v === 'number') return v;
            const s = String(v).trim().replace(/\s/g, '');
            if (/^-?\d+([\.,]\d+)?$/.test(s)) return Number(s.replace(',', '.'));
            return s;
          };
          const coerceNumeric = (v: any) => {
            const coerced = coerce(v);
            if (coerced === null) return null;
            const n = typeof coerced === 'number' ? coerced : Number(String(coerced).replace(',', '.'));
            return Number.isFinite(n) ? n : null;
          };
          const coerceGenre = (v: any) => {
            if (v === null || v === undefined || v === '') return null;
            const s = String(v).trim().toUpperCase();
            if (['G', 'GARCON', 'GARCONS', 'M', 'MASCULIN', 'H'].includes(s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))) return 'G';
            if (['F', 'FILLE', 'FILLES', 'FEMININ'].includes(s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))) return 'F';
            return s.slice(0, 1);
          };
          const coerceDecision = (v: any) => {
            if (v === null || v === undefined || v === '') return null;
            const s = String(v).trim().toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            if (['A', 'ADMIS', 'ADMISE', 'RECU', 'RECUE', 'OUI', '1', 'TRUE'].includes(s)) return 'A';
            if (['NA', 'N', 'NONADMIS', 'NON ADMIS', 'REFUSE', 'REFUSEE', 'NON', '0', 'FALSE'].includes(s)) return 'N';
            return s;
          };

          // ---- Dedup-by-year: on the FIRST chunk of an import session, delete any
          // existing rows for the same ANNEE_SCOLAIRE so re-imports REPLACE instead of
          // duplicating. Detected by checking whether the batchId already exists.
          let deletedBeforeInsert = 0;
          try {
            const yrIdx = structuralIdx['ANNEE_SCOLAIRE'];
            let yr: number | null = null;
            if (yrIdx !== undefined && dataRows.length > 0) {
              const raw = coerce((dataRows[0] as any[])[yrIdx]);
              const n = Number(raw);
              if (Number.isFinite(n)) yr = Math.trunc(n);
            }
            const batchIdProbe = body.importBatchId;
            let isFirstChunk = body.isFirstChunk === true || !batchIdProbe;
            if (batchIdProbe) {
              try {
                await ensureTdbTables(client);
                const ex = await client.queryObject<{ c: number }>(
                  `SELECT COUNT(*)::int AS c FROM public.tdb_import_batches WHERE id = $1`,
                  [batchIdProbe],
                );
                isFirstChunk = body.isFirstChunk === true || ((ex.rows[0] as any)?.c ?? 0) === 0;
              } catch (_) { /* non-fatal */ }
            }
            if (isFirstChunk && yr !== null) {
              const delRes = await client.queryObject(
                `DELETE FROM public.${tableName} WHERE "ANNEE_SCOLAIRE" = $1`,
                [yr],
              );
              deletedBeforeInsert = (delRes as any).rowCount ?? 0;
            }
          } catch (_) { /* non-fatal */ }

          const colsList = ['data', 'imported_at', ...structural.map(s => `"${s}"`)].join(', ');
          const colCount = 2 + structural.length;
          let inserted = 0;
          const errors: string[] = [];
          // Build all row tuples first
          const tuples: any[][] = [];
          for (let i = 0; i < dataRows.length; i++) {
            try {
              const row = dataRows[i] as any[];
              const dataObj: Record<string, any> = {};
              (columns as string[]).forEach((c, idx) => { dataObj[c] = coerce(row[idx]); });
              const structVals = structural.map(s => {
                const idx = structuralIdx[s];
                if (idx === undefined) return null;
                const v = coerce(row[idx]);
                if (intCols.includes(s) && v !== null) {
                  const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : null;
                }
                if (numericCols.has(s)) return coerceNumeric(row[idx]);
                if (s === 'GENRE') return coerceGenre(row[idx]);
                if (s === 'CEPE' || s === 'BEPC') return coerceDecision(row[idx]);
                return v;
              });
              tuples.push([JSON.stringify(dataObj), batchTs, ...structVals]);
            } catch (e: any) {
              if (errors.length < 5) errors.push(`Ligne ${i + 1}: ${e.message}`);
            }
          }
          // Bulk insert in sub-batches
          const SUB = 500;
          for (let off = 0; off < tuples.length; off += SUB) {
            const chunk = tuples.slice(off, off + SUB);
            const valuesSql = chunk.map((_, r) => {
              const ph = Array.from({ length: colCount }, (_, c) => `$${r * colCount + c + 1}`).join(', ');
              return `(${ph})`;
            }).join(', ');
            const flat: any[] = [];
            for (const t of chunk) flat.push(...t);
            try {
              await client.queryObject(`INSERT INTO public.${tableName} (${colsList}) VALUES ${valuesSql}`, flat);
              inserted += chunk.length;
            } catch (e: any) {
              // Fallback per-row to skip bad rows
              for (let k = 0; k < chunk.length; k++) {
                try {
                  const ph = Array.from({ length: colCount }, (_, c) => `$${c + 1}`).join(', ');
                  await client.queryObject(`INSERT INTO public.${tableName} (${colsList}) VALUES (${ph})`, chunk[k]);
                  inserted++;
                } catch (e2: any) {
                  if (errors.length < 5) errors.push(`Ligne ${off + k + 1}: ${e2.message}`);
                }
              }
            }
          }
          // Track batch dans la base du ministère (tdb_import_batches)
          let batchId: string | null = null;
          if (inserted > 0) {
            try {
              await ensureTdbTables(client);
              const batchIdInput = body.importBatchId || crypto.randomUUID();
              const batchRes = await client.queryObject<{ id: string }>(
                `INSERT INTO public.tdb_import_batches (id, table_name, file_name, row_count, imported_by, batch_ts_start, batch_ts_end, status)
                 VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $6::timestamptz, 'completed')
                 ON CONFLICT (id) DO UPDATE SET
                   row_count = public.tdb_import_batches.row_count + EXCLUDED.row_count,
                   batch_ts_start = LEAST(public.tdb_import_batches.batch_ts_start, EXCLUDED.batch_ts_start),
                   batch_ts_end = GREATEST(public.tdb_import_batches.batch_ts_end, EXCLUDED.batch_ts_end),
                   status = 'completed'
                 RETURNING id`,
                [batchIdInput, tableName, body.fileName || null, inserted, adminUsername || 'unknown', batchTs],
              );
              batchId = (batchRes.rows[0] as any)?.id ?? null;
            } catch (_) { /* non-fatal */ }
          }
          await client.end();
          return new Response(JSON.stringify({ success: true, inserted, total: dataRows.length, errors, targetTable: `${tableName} (Django)`, batchId, batchTs, deletedBeforeInsert }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }



        // ---- TDB tables (tdb_*) : stockées dans la base du ministère (pas Supabase) ----
        // Toutes les colonnes du fichier sont conservées dans `data jsonb` ; les colonnes
        // structurelles (CODE_DREN, CODE_CISCO, CODE_ZAP, CODE_ETAB, CODE_MADA) servent aux filtres.
        const tdbTargets = ['tdb_ecole', 'tdb_zap', 'tdb_cisco', 'tdb_dren', 'tdb_mada', 'tdb_ref', 'tdb_ueas'];
        if (tdbTargets.includes(tableName)) {
          if (!isTdbTable(tableName)) {
            await client.end();
            return new Response(JSON.stringify({ success: false, error: `Table '${tableName}' non supportée pour l'import` }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          const imported = await importTdbRows(client, {
            table: tableName,
            columns: columns as string[],
            rows: dataRows as any[][],
            fileName: body.fileName || null,
            importedBy: adminUsername || 'unknown',
            batchId: body.importBatchId || null,
            batchTs: body.importBatchTs || null,
          });
          await client.end();
          if (!imported.success) {
            return new Response(JSON.stringify({ ...imported, targetTable: tableName }), {
              status: imported.retryable ? 409 : 500,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            });
          }
          return new Response(JSON.stringify({
            success: true,
            inserted: imported.inserted,
            total: dataRows.length,
            errors: [],
            targetTable: tableName,
            batchId: imported.batchId,
            batchTs: imported.batchTs,
            replacedOld: imported.replacedOld,
          }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }

        // Map TDB views (read-only) to their underlying source tables for INSERT
        // Reference: docs/python-reference/create_df_all.py + Django models
        const tdbViewToTable: Record<string, string> = {
          'tdb_v_a1': 'fpe_a1',
          'tdb_v_d1': 'fpe_d1',
          'tdb_v_e1': 'fpe_e1',
          'tdb_v_e4': 'fpe_e4',
          'tdb_v_g1_section': 'fpe_g1',
          'tdb_v_h1_cantine': 'fpe_h1',
          'tdb_v_j1_sdc': 'fpe_j1',
          'tdb_v_j2_latrine': 'fpe_j2',
          'tdb_v_k1_place': 'fpe_k1',
          'tdb_v_l1_manuel': 'fpe_l1',
          'tdb_v_p1': 'fpe_p1',
          'tdb_v_ce': 'caisse_ecole',
        };
        const targetTable = tdbViewToTable[tableName] || tableName;

        // Whitelist allowed tables (real source tables)
        const allowedTables = ['examen_cepe_candidates', 'examen_bepc_candidates', 'examen_cepe_old', 'caisse_ecole', 'fpe_a1', 'fpe_e1', 'fpe_e4', 'fpe_p1', 'fpe_d1', 'fpe_f1', 'fpe_g1', 'fpe_h1', 'fpe_j1', 'fpe_j2', 'fpe_k1', 'fpe_l1', 'population', 'population_2025', 'sig_village', 'sig_etablissement', 'screening_categorized', 'screening_commentaires', 'cepe', 'v_cepe_2025', 'tdb_mada', 'tdb_dren', 'tdb_cisco', 'tdb_zap', 'tdb_ecole'];
        if (!allowedTables.includes(targetTable)) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: `Table '${tableName}' non autorisée pour l'import` }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }

        // Filter columns: only keep columns that actually exist in the target table
        // (the view may expose computed columns that don't exist in the source table)
        const targetColsRes = await client.queryObject(
          `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${targetTable.replace(/'/g, "''")}'`
        );
        const targetColsSet = new Set((targetColsRes.rows as any[]).map(r => r.column_name));
        const keepIdx: number[] = [];
        const keepCols: string[] = [];
        const ignoredCols: string[] = [];
        columns.forEach((c: string, i: number) => {
          if (targetColsSet.has(c)) { keepIdx.push(i); keepCols.push(c); }
          else ignoredCols.push(c);
        });
        if (keepCols.length === 0) {
          await client.end();
          return new Response(JSON.stringify({
            success: false,
            error: `Aucune colonne du fichier ne correspond aux colonnes de la table cible '${targetTable}'.`,
            ignoredColumns: ignoredCols,
            targetTable,
          }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }

        let inserted = 0;
        const errors: string[] = [];
        const colList = keepCols.map((c: string) => `"${c}"`).join(', ');

        for (let i = 0; i < dataRows.length; i++) {
          try {
            const row = dataRows[i];
            const vals = keepIdx.map((idx) => {
              const v = row[idx];
              if (v === null || v === undefined || v === '') return 'NULL';
              if (typeof v === 'number') return v;
              const s = String(v).trim();
              // numeric auto-detect
              if (/^-?\d+(\.\d+)?$/.test(s)) return s;
              return `'${s.replace(/'/g, "''")}'`;
            }).join(', ');
            await client.queryObject(`INSERT INTO ${targetTable} (${colList}) VALUES (${vals})`);
            inserted++;
          } catch (e: any) {
            if (errors.length < 5) errors.push(`Ligne ${i+1}: ${e.message}`);
          }
        }
        await client.end();
        return new Response(JSON.stringify({
          success: true,
          inserted,
          total: dataRows.length,
          errors,
          targetTable,
          ignoredColumns: ignoredCols,
        }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // ============ Admin: Get table list ============
      case "getTableList": {
        const body = await req.json();
        const { adminUsername } = body;
        const adminCheck6 = await client.queryObject(`SELECT is_superuser FROM login_customuser WHERE username = '${(adminUsername||'').replace(/'/g, "''")}'`);
        if (adminCheck6.rows.length === 0 || !(adminCheck6.rows[0] as any).is_superuser) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Accès refusé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 });
        }
        const tables = await client.queryObject(`SELECT table_name, pg_total_relation_size(quote_ident(table_name))::bigint as size_bytes FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`);
        await client.end();
        return new Response(JSON.stringify({ success: true, tables: serializeData(tables.rows) }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // ============ Admin: Get table columns ============
      case "getTableColumns": {
        const body = await req.json();
        const { adminUsername, tableName } = body;
        const adminCheck7 = await client.queryObject(`SELECT is_superuser FROM login_customuser WHERE username = '${(adminUsername||'').replace(/'/g, "''")}'`);
        if (adminCheck7.rows.length === 0 || !(adminCheck7.rows[0] as any).is_superuser) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Accès refusé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 });
        }
        // Les tables tdb_* vivent dans la base du ministère : on les crée au besoin
        // avant de lire information_schema.
        if (isTdbTable(tableName)) await ensureTdbTables(client);
        if (tableName === 'app_settings') {
          await client.end();
          const sbUrl = Deno.env.get("SUPABASE_DB_URL");
          if (!sbUrl) return new Response(JSON.stringify({ success: false, error: "SUPABASE_DB_URL non configuré" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          const sb = new Client(sbUrl);
          await sb.connect();
          const cols2 = await sb.queryObject(`SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`, [tableName]);
          await sb.end();
          return new Response(JSON.stringify({ success: true, columns: cols2.rows }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        const cols = await client.queryObject(`SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${(tableName||'').replace(/'/g, "''")}' ORDER BY ordinal_position`);
        await client.end();
        return new Response(JSON.stringify({ success: true, columns: cols.rows }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // ============ Admin: CRUD on tdb_* tables (base du ministère) ============
      case "crudTdb": {
        const body = await req.json();
        const { adminUsername, op, table, id: rowId, data: rowData } = body;
        const adminCheckTdb = await client.queryObject(`SELECT is_superuser FROM login_customuser WHERE username = '${(adminUsername||'').replace(/'/g, "''")}'`);
        if (adminCheckTdb.rows.length === 0 || !(adminCheckTdb.rows[0] as any).is_superuser) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Accès refusé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 });
        }
        if (!isTdbTable(table)) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: `Table '${table}' non autorisée` }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        try {
          if (op === "list") {
            const limit = parseInt(url.searchParams.get("limit") || "500");
            const offset = parseInt(url.searchParams.get("offset") || "0");
            const rows = await listTdbRows(client, table, limit, offset);
            await client.end();
            return new Response(JSON.stringify({ success: true, data: serializeData(rows.rows) }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          if (op === "delete") {
            await ensureTdbTables(client);
            await client.queryObject(`DELETE FROM public."${table}" WHERE id = $1`, [rowId]);
            await client.end();
            return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          if (op === "update") {
            const res = await updateTdbRow(client, table, rowId, rowData || {});
            await client.end();
            return new Response(JSON.stringify(res), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          if (op === "insert") {
            const res = await insertTdbRow(client, table, rowData || {});
            await client.end();
            return new Response(JSON.stringify(res), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          if (op === "truncate") {
            await ensureTdbTables(client);
            await client.queryObject(`DELETE FROM public."${table}"`);
            await client.end();
            return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          await client.end();
          return new Response(JSON.stringify({ success: false, error: `Opération '${op}' inconnue` }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        } catch (e: any) {
          try { await client.end(); } catch { /* ignore */ }
          return new Response(JSON.stringify({ success: false, error: e.message }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }
      // ============ TDB Pre-calculated data (base du ministère) ============
      case "getTdbMada":
      case "getTdbDren":
      case "getTdbCisco":
      case "getTdbZap":
      case "getTdbEcole": {
        const tableMap: Record<string, TdbTable> = {
          getTdbMada: 'tdb_mada',
          getTdbDren: 'tdb_dren',
          getTdbCisco: 'tdb_cisco',
          getTdbZap: 'tdb_zap',
          getTdbEcole: 'tdb_ecole',
        };
        const tbl = tableMap[action];
        await ensureTdbTables(client);
        const conds: string[] = [];
        const params: any[] = [];
        const addCond = (col: string, val: number) => {
          if (val > 0) { params.push(val); conds.push(`"${col}" = $${params.length}`); }
        };
        if (action === 'getTdbDren' || action === 'getTdbCisco' || action === 'getTdbZap' || action === 'getTdbEcole') addCond('CODE_DREN', codeDren);
        if (action === 'getTdbCisco' || action === 'getTdbZap' || action === 'getTdbEcole') addCond('CODE_CISCO', codeCisco);
        if (action === 'getTdbZap' || action === 'getTdbEcole') addCond('CODE_ZAP', codeZap);
        const codeEtabParam = url.searchParams.get('code_etab');
        if (codeEtabParam && action === 'getTdbEcole') addCond('CODE_ETAB', parseInt(codeEtabParam));
        const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
        const rows = await client.queryObject(`SELECT * FROM public."${tbl}" ${where} ORDER BY id ASC`, params);
        await client.end();
        return new Response(JSON.stringify({ success: true, data: serializeData(rows.rows), version: VERSION }), {
          headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "public, max-age=300" },
        });
      }

      // ============ TDB Snapshot (dernière ligne importée, data aplati) ============
      case "getTdbMadaSnapshot":
      case "getTdbDrenSnapshot":
      case "getTdbCiscoSnapshot":
      case "getTdbZapSnapshot":
      case "getTdbEcoleSnapshot": {
        const tableMap: Record<string, TdbTable> = {
          getTdbMadaSnapshot: 'tdb_mada',
          getTdbDrenSnapshot: 'tdb_dren',
          getTdbCiscoSnapshot: 'tdb_cisco',
          getTdbZapSnapshot: 'tdb_zap',
          getTdbEcoleSnapshot: 'tdb_ecole',
        };
        const tbl = tableMap[action];
        const codeEtab = parseInt(url.searchParams.get('code_etab') || '0');
        const filters: Record<string, number> = {};
        if (tbl === 'tdb_dren' || tbl === 'tdb_cisco' || tbl === 'tdb_zap' || tbl === 'tdb_ecole') filters.CODE_DREN = codeDren;
        if (tbl === 'tdb_cisco' || tbl === 'tdb_zap' || tbl === 'tdb_ecole') filters.CODE_CISCO = codeCisco;
        if (tbl === 'tdb_zap' || tbl === 'tdb_ecole') filters.CODE_ZAP = codeZap;
        if (tbl === 'tdb_ecole') filters.CODE_ETAB = codeEtab;
        try {
          const row = await latestTdbRow(client, tbl, filters);
          await client.end();
          if (!row) {
            return new Response(JSON.stringify({ success: true, found: false, data: null, version: VERSION }), { headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "public, max-age=120" } });
          }
          return new Response(JSON.stringify({ success: true, found: true, data: row, imported_at: row.imported_at, version: VERSION }), { headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "public, max-age=120" } });
        } catch (e: any) {
          try { await client.end(); } catch (_) { /* ignore */ }
          return new Response(JSON.stringify({ success: false, error: e.message }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }
      // ============ Batch action - multiple queries in one connection ============
      case "batch": {
        const body = await req.json();
        const actions: Array<{ key: string; action: string; params?: Record<string, any> }> = body.actions || [];
        const batchResults: Record<string, any> = {};
        
        for (const item of actions) {
          try {
            const { key, action: batchAction, params: p } = item;
            const bDren = parseInt(p?.code_dren || "0");
            const bCisco = parseInt(p?.code_cisco || "0");
            const bSecteur = parseInt(p?.secteur || "2");
            
            let bResult: any;
            switch (batchAction) {
              case "getLayerEtabN0": bResult = await executeLayerEtab(client, bDren, bCisco, 'v_fiche_ecole_n0'); break;
              case "getLayerEtabN1": bResult = await executeLayerEtab(client, bDren, bCisco, 'v_fiche_ecole_n1'); break;
              case "getLayerEtabN2": bResult = await executeLayerEtab(client, bDren, bCisco, 'v_fiche_ecole_n2'); break;
              case "getLayerEtabN3": bResult = await executeLayerEtab(client, bDren, bCisco, 'v_fiche_ecole_n3'); break;
              case "getLayerBesoinsN1": {
                const w = bDren > 0 && bCisco === 0 ? `WHERE "CODE_DREN" = ${bDren}` : `WHERE "CODE_CISCO" = ${bCisco}`;
                bResult = await client.queryObject(`SELECT * FROM v_layer_besoins_n1 ${w}`); break;
              }
              case "getLayerBesoinsN2": {
                const w = bDren > 0 && bCisco === 0 ? `WHERE "CODE_DREN" = ${bDren}` : `WHERE "CODE_CISCO" = ${bCisco}`;
                bResult = await client.queryObject(`SELECT * FROM v_layer_besoins_n2 ${w}`); break;
              }
              case "getLayerBesoinsN3": {
                const w = bDren > 0 && bCisco === 0 ? `WHERE "CODE_DREN" = ${bDren}` : `WHERE "CODE_CISCO" = ${bCisco}`;
                bResult = await client.queryObject(`SELECT * FROM v_layer_besoins_n3 ${w}`); break;
              }
              case "getLayerN2": {
                const w = bDren > 0 && bCisco === 0 ? `WHERE "CODE_DREN" = ${bDren}` : `WHERE "CODE_CISCO" = ${bCisco}`;
                bResult = await client.queryObject(`SELECT * FROM v_layer_n2 ${w}`); break;
              }
              case "getLayerN3": {
                const w = bDren > 0 && bCisco === 0 ? `WHERE "CODE_DREN" = ${bDren}` : `WHERE "CODE_CISCO" = ${bCisco}`;
                bResult = await client.queryObject(`SELECT * FROM v_layer_n3 ${w}`); break;
              }
              case "getLayerDren": {
                bResult = await client.queryObject(`SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r."REGION_NAM",'code',r."CODE_DREN"),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_dren r WHERE CAST(r."CODE_DREN" AS INTEGER) = ${bDren}`);
                break;
              }
              case "getLayerCisco": {
                const ciscoW = bCisco === 0 ? `WHERE CAST(r."CODE_DREN" AS INTEGER) = ${bDren}` : `WHERE CAST(r."CODE_CISCO" AS INTEGER) = ${bCisco}`;
                bResult = await client.queryObject(`SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r.cisco,'code',r."CODE_CISCO"),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_cisco r ${ciscoW}`);
                break;
              }
              case "getLayerCommune": {
                const communeW = bCisco === 0 ? `WHERE CAST(r.code_dren AS INTEGER) = ${bDren}` : `WHERE CAST(r.code_cisco AS INTEGER) = ${bCisco}`;
                bResult = await client.queryObject(`SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r.commune_na,'code',r.code_commune),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_commune r ${communeW}`);
                break;
              }
              case "getLayerFokontany": {
                const fktW = bCisco === 0 ? `WHERE CAST(r.dren AS INTEGER) = ${bDren}` : `WHERE CAST(r.cisco AS INTEGER) = ${bCisco}`;
                bResult = await client.queryObject(`SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r."FOKONTANY_",'code_dren',r.dren,'code_cisco',r.cisco),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_fokontany r ${fktW}`);
                break;
              }
              case "getVillages": {
                const vW = bDren > 0 && bCisco === 0 ? `WHERE dren = ${bDren}` : `WHERE cisco = ${bCisco}`;
                bResult = await client.queryObject(`SELECT name, dren as code_dren, cisco as code_cisco, population, longitude, latitude FROM sig_village ${vW} ORDER BY name`);
                break;
              }
              case "getSigVillages": {
                const q = `SELECT id, name, dren as code_dren, cisco as code_cisco, longitude, latitude, population, is_airtel, is_orange, is_telma, is_elec, is_eau FROM sig_village ${bDren > 0 && bCisco === 0 ? `WHERE dren = ${bDren}` : bCisco > 0 ? `WHERE cisco = ${bCisco}` : 'WHERE dren > 0'} ORDER BY name`;
                bResult = await client.queryObject(q);
                break;
              }
              case "getSigLayerDren": {
                bResult = await client.queryObject(`SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r."REGION_NAM",'code',r."CODE_DREN"),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_dren r WHERE CAST(r."CODE_DREN" AS INTEGER) = ${bDren}`);
                break;
              }
              case "getSigLayerCisco": {
                const ciscoWhere = bCisco === 0 ? `WHERE CAST(r."CODE_DREN" AS INTEGER) = ${bDren}` : `WHERE CAST(r."CODE_CISCO" AS INTEGER) = ${bCisco}`;
                bResult = await client.queryObject(`SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r.cisco,'code',r."CODE_CISCO"),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_cisco r ${ciscoWhere}`);
                break;
              }
              case "getSigLayerCommune": {
                const communeWhere2 = bCisco === 0 ? `WHERE CAST(r.code_dren AS INTEGER) = ${bDren}` : `WHERE CAST(r.code_cisco AS INTEGER) = ${bCisco}`;
                bResult = await client.queryObject(`SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r.commune_na,'code',r.code_commune),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_commune r ${communeWhere2}`);
                break;
              }
              case "getSigLayerFokontany": {
                const fktWhere = bCisco === 0 ? `WHERE CAST(r.dren AS INTEGER) = ${bDren}` : `WHERE CAST(r.cisco AS INTEGER) = ${bCisco}`;
                bResult = await client.queryObject(`SELECT json_build_object('type','FeatureCollection','features',json_agg(json_build_object('type','Feature','properties',json_build_object('name',r."FOKONTANY_",'code_dren',r.dren,'code_cisco',r.cisco),'geometry',ST_AsGeoJSON(ST_SimplifyPreserveTopology(r.geom, 0.001))::json))) AS shape FROM shape_fokontany r ${fktWhere}`);
                break;
              }
              default:
                batchResults[key] = { error: `Unknown batch action: ${batchAction}` };
                continue;
            }
            batchResults[key] = serializeData(bResult.rows);
          } catch (batchErr: any) {
            batchResults[item.key] = { error: batchErr.message };
          }
        }
        
        await client.end();
        return new Response(JSON.stringify(batchResults), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      // ============ Admin: List CSV import batches (base du ministère) ============
      case "listImportBatches": {
        const body = await req.json().catch(() => ({}));
        const { adminUsername } = body;
        const adminCheckLB = await client.queryObject(`SELECT is_superuser FROM login_customuser WHERE username = '${(adminUsername||'').replace(/'/g, "''")}'`);
        if (adminCheckLB.rows.length === 0 || !(adminCheckLB.rows[0] as any).is_superuser) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Accès refusé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 });
        }
        try {
          await ensureTdbTables(client);
          const r = await client.queryObject(
            `SELECT id, table_name, file_name, row_count, imported_by, status, batch_ts_start, batch_ts_end, created_at, notes
             FROM public.tdb_import_batches WHERE status = 'completed' ORDER BY created_at DESC LIMIT 200`,
          );
          await client.end();
          return new Response(JSON.stringify({ success: true, batches: serializeData(r.rows) }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        } catch (e: any) {
          try { await client.end(); } catch (_) { /* ignore */ }
          return new Response(JSON.stringify({ success: false, error: e.message }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }

      // ============ Admin: Preview rows of an import batch (base du ministère) ============
      case "getImportBatchRows": {
        const body = await req.json();
        const { adminUsername, batchId, limit = 100, offset = 0 } = body;
        const adminCheckGR = await client.queryObject(`SELECT is_superuser FROM login_customuser WHERE username = '${(adminUsername||'').replace(/'/g, "''")}'`);
        if (adminCheckGR.rows.length === 0 || !(adminCheckGR.rows[0] as any).is_superuser) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Accès refusé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 });
        }
        const allowedTablesGR = new Set(['tdb_ecole','tdb_zap','tdb_cisco','tdb_dren','tdb_mada','tdb_ref','tdb_ueas','tdb_population_dren','tdb_population_cisco','tdb_caisse_ecole_import','examen_cepe_candidates','examen_bepc_candidates']);
        try {
          await ensureTdbTables(client);
          const refBatch = await client.queryObject<{ table_name: string }>('SELECT table_name FROM public.tdb_import_batches WHERE id = $1', [batchId]);
          if (refBatch.rows[0]) await repairReferenceBatch(client, refBatch.rows[0].table_name, batchId);
          const b = await client.queryObject<{ table_name: string; batch_ts_start: string; batch_ts_end: string }>(
            `SELECT table_name, batch_ts_start::text AS batch_ts_start, batch_ts_end::text AS batch_ts_end FROM public.tdb_import_batches WHERE id = $1`,
            [batchId],
          );
          if (b.rows.length === 0) {
            await client.end();
            return new Response(JSON.stringify({ success: false, error: "Batch introuvable" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          const { table_name, batch_ts_start, batch_ts_end } = b.rows[0] as any;
          if (!allowedTablesGR.has(table_name)) {
            await client.end();
            return new Response(JSON.stringify({ success: false, error: `Table '${table_name}' non supportée` }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          const safeLimit = Math.min(Math.max(parseInt(String(limit)) || 100, 1), 500);
          const safeOffset = Math.max(parseInt(String(offset)) || 0, 0);
          const cnt = await client.queryObject<{ c: number }>(
            `SELECT COUNT(*)::int AS c FROM public."${table_name}" WHERE imported_at BETWEEN $1::timestamptz AND $2::timestamptz`,
            [batch_ts_start, batch_ts_end],
          );
          const rows = await client.queryObject(
            `SELECT * FROM public."${table_name}" WHERE imported_at BETWEEN $1::timestamptz AND $2::timestamptz ORDER BY id LIMIT ${safeLimit} OFFSET ${safeOffset}`,
            [batch_ts_start, batch_ts_end],
          );
          await client.end();
          return new Response(JSON.stringify({
            success: true,
            table: table_name,
            total: (cnt.rows[0] as any)?.c ?? 0,
            limit: safeLimit,
            offset: safeOffset,
            rows: serializeData(rows.rows),
          }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        } catch (e: any) {
          try { await client.end(); } catch (_) { /* ignore */ }
          return new Response(JSON.stringify({ success: false, error: e.message }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }

      // ============ Admin: Undo a CSV import batch (base du ministère) ============
      case "deleteImportBatch": {
        const body = await req.json();
        const { adminUsername, batchId } = body;
        const adminCheckDB = await client.queryObject(`SELECT is_superuser FROM login_customuser WHERE username = '${(adminUsername||'').replace(/'/g, "''")}'`);
        if (adminCheckDB.rows.length === 0 || !(adminCheckDB.rows[0] as any).is_superuser) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Accès refusé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 });
        }
        const allowedTables = new Set(['tdb_ecole','tdb_zap','tdb_cisco','tdb_dren','tdb_mada','tdb_ref','tdb_ueas','tdb_population_dren','tdb_population_cisco','tdb_caisse_ecole_import','examen_cepe_candidates','examen_bepc_candidates']);
        try {
          await ensureTdbTables(client);
          const refBatch = await client.queryObject<{ table_name: string }>('SELECT table_name FROM public.tdb_import_batches WHERE id = $1', [batchId]);
          if (refBatch.rows[0]) await repairReferenceBatch(client, refBatch.rows[0].table_name, batchId);
          const b = await client.queryObject<{ table_name: string; batch_ts_start: string; batch_ts_end: string }>(
            `SELECT table_name, batch_ts_start::text AS batch_ts_start, batch_ts_end::text AS batch_ts_end FROM public.tdb_import_batches WHERE id = $1`,
            [batchId],
          );
          if (b.rows.length === 0) {
            await client.end();
            return new Response(JSON.stringify({ success: false, error: "Batch introuvable" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          const { table_name, batch_ts_start, batch_ts_end } = b.rows[0] as any;
          if (!allowedTables.has(table_name)) {
            await client.end();
            return new Response(JSON.stringify({ success: false, error: `Table '${table_name}' non supportée pour l'annulation` }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          const del = await client.queryObject(
            `DELETE FROM public."${table_name}" WHERE imported_at BETWEEN $1::timestamptz AND $2::timestamptz`,
            [batch_ts_start, batch_ts_end],
          );
          const deletedCount = (del as any).rowCount ?? 0;
          await client.queryObject(
            `UPDATE public.tdb_import_batches SET status = 'reverted', notes = COALESCE(notes,'') || ' | reverted at ' || now() WHERE id = $1`,
            [batchId],
          );
          await client.end();
          return new Response(JSON.stringify({ success: true, deleted: deletedCount, table: table_name }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        } catch (e: any) {
          try { await client.end(); } catch (_) { /* ignore */ }
          return new Response(JSON.stringify({ success: false, error: e.message }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }
      // ============ Admin: Generic CRUD on whitelisted PostgreSQL tables ============
      case "crudAny": {
        const body = await req.json();
        const { adminUsername, op, table, id: rowId, idColumn, data: rowData, search, limit, offset, orderBy, orderDir } = body;
        const adminCheckAny = await client.queryObject(`SELECT is_superuser FROM login_customuser WHERE username = '${(adminUsername||'').replace(/'/g, "''")}'`);
        if (adminCheckAny.rows.length === 0 || !(adminCheckAny.rows[0] as any).is_superuser) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: "Accès refusé" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 403 });
        }

        // Whitelist of editable tables (Postgres source of truth)
        const allowedAny = [
          'tdb_mada','tdb_dren','tdb_cisco','tdb_zap','tdb_ecole',
          'fpe_a1','fpe_e1','fpe_e4','fpe_p1','fpe_d1','fpe_f1','fpe_g1','fpe_h1','fpe_j1','fpe_j2','fpe_k1','fpe_l1',
          'besoins_primaire','besoins_college','besoins_lycee',
          'population','population_2025','caisse_ecole','examen_cepe_old',
          'sig_village','sig_etablissement',
          'screening_categorized','screening_commentaires',
          'cepe','login_customuser','examen_cepe','examen_bepc_candidates','examen_cepe_candidates'
        ];
        if (!allowedAny.includes(table)) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: `Table '${table}' non autorisée` }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        if (isTdbTable(table)) await ensureTdbTables(client);

        // Resolve PK column (default id), validate it exists
        const colRes = await client.queryObject(`SELECT column_name, data_type FROM information_schema.columns WHERE table_schema='public' AND table_name='${table}' ORDER BY ordinal_position`);
        const colNames = (colRes.rows as any[]).map(c => c.column_name);
        if (colNames.length === 0) {
          await client.end();
          return new Response(JSON.stringify({ success: false, error: `Table '${table}' introuvable` }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
        const pk = idColumn && colNames.includes(idColumn) ? idColumn : (colNames.includes('id') ? 'id' : colNames[0]);
        const escVal = (v: any): string => {
          if (v === null || v === undefined || v === '') return 'NULL';
          if (typeof v === 'number') return String(v);
          if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
          // Les colonnes `data` des tables tdb_* sont du JSONB : sérialiser les objets
          // au lieu d'écrire « [object Object] ».
          if (typeof v === 'object') return `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
          return `'${String(v).replace(/'/g, "''")}'`;
        };

        try {
          if (op === 'columns') {
            await client.end();
            return new Response(JSON.stringify({ success: true, columns: colRes.rows, pk }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          if (op === 'count') {
            const r = await client.queryObject(`SELECT COUNT(*)::bigint AS n FROM "${table}"`);
            await client.end();
            return new Response(JSON.stringify({ success: true, count: Number((r.rows[0] as any).n) }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          if (op === 'list') {
            const lim = Math.min(parseInt(String(limit || 50)), 500);
            const off = Math.max(parseInt(String(offset || 0)), 0);
            const ob = orderBy && colNames.includes(orderBy) ? orderBy : pk;
            const od = String(orderDir || 'asc').toLowerCase() === 'desc' ? 'DESC' : 'ASC';
            let where = '';
            if (search && String(search).trim().length > 0) {
              const s = String(search).replace(/'/g, "''");
              const textCols = (colRes.rows as any[]).filter(c => /char|text/i.test(c.data_type)).map(c => `"${c.column_name}"::text ILIKE '%${s}%'`);
              if (textCols.length > 0) where = `WHERE ${textCols.join(' OR ')}`;
            }
            const total = await client.queryObject(`SELECT COUNT(*)::bigint AS n FROM "${table}" ${where}`);
            const data = await client.queryObject(`SELECT * FROM "${table}" ${where} ORDER BY "${ob}" ${od} LIMIT ${lim} OFFSET ${off}`);
            await client.end();
            return new Response(JSON.stringify({ success: true, data: serializeData(data.rows), total: Number((total.rows[0] as any).n), pk, columns: colRes.rows }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          if (op === 'insert') {
            const entries = Object.entries(rowData || {}).filter(([k]) => colNames.includes(k));
            if (entries.length === 0) { await client.end(); return new Response(JSON.stringify({ success: false, error: 'Aucun champ valide' }), { headers: { ...corsHeaders, "Content-Type": "application/json" } }); }
            const cols = entries.map(([k]) => `"${k}"`).join(', ');
            const vals = entries.map(([, v]) => escVal(v)).join(', ');
            const r = await client.queryObject(`INSERT INTO "${table}" (${cols}) VALUES (${vals}) RETURNING *`);
            await client.end();
            return new Response(JSON.stringify({ success: true, data: serializeData(r.rows[0]) }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          if (op === 'update') {
            const entries = Object.entries(rowData || {}).filter(([k]) => colNames.includes(k) && k !== pk);
            if (entries.length === 0) { await client.end(); return new Response(JSON.stringify({ success: false, error: 'Aucun champ à modifier' }), { headers: { ...corsHeaders, "Content-Type": "application/json" } }); }
            const setSql = entries.map(([k, v]) => `"${k}" = ${escVal(v)}`).join(', ');
            const r = await client.queryObject(`UPDATE "${table}" SET ${setSql} WHERE "${pk}" = ${escVal(rowId)} RETURNING *`);
            await client.end();
            return new Response(JSON.stringify({ success: true, data: serializeData(r.rows[0]) }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          if (op === 'delete') {
            await client.queryObject(`DELETE FROM "${table}" WHERE "${pk}" = ${escVal(rowId)}`);
            await client.end();
            return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          if (op === 'truncate') {
            await client.queryObject(`TRUNCATE TABLE "${table}" RESTART IDENTITY CASCADE`);
            await client.end();
            return new Response(JSON.stringify({ success: true }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
          }
          await client.end();
          return new Response(JSON.stringify({ success: false, error: `Opération '${op}' inconnue` }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        } catch (e: any) {
          try { await client.end(); } catch { /* ignore */ }
          return new Response(JSON.stringify({ success: false, error: e.message }), { headers: { ...corsHeaders, "Content-Type": "application/json" } });
        }
      }

      default:
        await client.end();
        return new Response(
          JSON.stringify({ error: "Unknown action", requested: action, version: VERSION }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
    }

    await client.end();
    // Add cache headers for GeoJSON layer actions (heavy data)
    const isLayerAction = action.startsWith('getLayer') || action.startsWith('getDataviz') || action.startsWith('getSig') || action === 'getVillages';
    const cacheControl = isLayerAction ? "public, max-age=300" : "no-cache";
    return new Response(
      JSON.stringify(serializeData(result.rows)),
      { headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": cacheControl } }
    );
  } catch (error: any) {
    console.error("Database error:", error);
    try { await client.end(); } catch (_e) { /* ignore */ }
    const errorMessage = error instanceof Error ? error.message : "Unknown error";
    return new Response(
      JSON.stringify({ error: errorMessage, version: VERSION }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});

// ============ Stats functions ============

// Helper: get available years from DB
async function getAvailableYearsFromDB(client: Client): Promise<number[]> {
  const result = await client.queryObject<{annee: number}>(`SELECT DISTINCT "ANNEE_SCOLAIRE" AS annee FROM fpe_a1 WHERE "ANNEE_SCOLAIRE" > 2000 ORDER BY "ANNEE_SCOLAIRE" ASC`);
  return result.rows.map((r: any) => Number(r.annee)).filter((y: number) => !isNaN(y));
}

async function executeStatsEtablissements(client: Client, codeDren: number, codeCisco: number, secteur: number) {
  const sect = secteur > 1 ? ">= 0" : `= ${secteur}`;
  let selectPrefix = "", whereClause = "", groupBy = "";
  if (codeDren > 0 && codeCisco === 0) {
    selectPrefix = 'a1."CODE_DREN",'; whereClause = `AND a1."CODE_DREN" = ${codeDren}`; groupBy = 'GROUP BY a1."CODE_DREN"';
  } else if (codeCisco > 0) {
    selectPrefix = 'a1."CODE_CISCO",'; whereClause = `AND a1."CODE_CISCO" = ${codeCisco}`; groupBy = 'GROUP BY a1."CODE_CISCO"';
  }
  
  const years = await getAvailableYearsFromDB(client);
  const yearCols = years.map(y => `
    SUM(CASE WHEN a1."EXISTE_PRESCO"=1 AND a1."ANNEE_SCOLAIRE" = ${y} THEN 1 ELSE 0 END) AS "N0_${y}",
    SUM(CASE WHEN a1."EXISTE_PRIMAIRE"=1 AND a1."ANNEE_SCOLAIRE" = ${y} THEN 1 ELSE 0 END) AS "N1_${y}",
    SUM(CASE WHEN a1."EXISTE_COLLEGE"=1 AND a1."ANNEE_SCOLAIRE" = ${y} THEN 1 ELSE 0 END) AS "N2_${y}",
    SUM(CASE WHEN a1."EXISTE_LYCEE"=1 AND a1."ANNEE_SCOLAIRE" = ${y} THEN 1 ELSE 0 END) AS "N3_${y}",
    -- Un établissement peut porter plusieurs niveaux : compter les codes distincts
    -- pour obtenir le vrai nombre d'établissements, sans double comptage.
    COUNT(DISTINCT CASE WHEN a1."ANNEE_SCOLAIRE" = ${y}
      AND (a1."EXISTE_PRIMAIRE"=1 OR a1."EXISTE_COLLEGE"=1 OR a1."EXISTE_LYCEE"=1)
      THEN a1."CODE_ETAB" END) AS "ETABTOTAL_${y}"`
  ).join(',');

  const query = `
    SELECT ${selectPrefix} ${yearCols}
    FROM fpe_a1 a1 WHERE a1."SECTEUR" ${sect} ${whereClause} ${groupBy}
  `;
  return await client.queryObject(query);
}

async function executeStatsElevesN0N1(client: Client, codeDren: number, codeCisco: number, secteur: number) {
  const sect = secteur > 1 ? ">= 0" : `= ${secteur}`;
  let selectPrefix = "", whereClause = "", groupBy = "";
  if (codeDren > 0 && codeCisco === 0) {
    selectPrefix = 'eff."CODE_DREN",'; whereClause = `AND eff."CODE_DREN" = ${codeDren}`; groupBy = 'GROUP BY eff."CODE_DREN"';
  } else if (codeCisco > 0) {
    selectPrefix = 'eff."CODE_CISCO",'; whereClause = `AND eff."CODE_CISCO" = ${codeCisco}`; groupBy = 'GROUP BY eff."CODE_CISCO"';
  }
  
  const years = await getAvailableYearsFromDB(client);
  const yearCols = years.map(y => `
    SUM(CASE WHEN ${si('eff."EXISTE_PRESCO"')} = 1 AND eff."ANNEE_SCOLAIRE" = ${y} THEN (
      ${si('eff."PS_G"')}+${si('eff."PS_F"')}+
      ${si('eff."MS_G"')}+${si('eff."MS_F"')}+
      ${si('eff."GS_G"')}+${si('eff."GS_F"')}
    ) ELSE 0 END) AS "N0_${y}",
    SUM(CASE WHEN ${si('eff."EXISTE_PRIMAIRE"')} = 1 AND eff."ANNEE_SCOLAIRE" = ${y} THEN (
      ${si('eff."T1_F"')}+${si('eff."T1_G"')}+
      ${si('eff."T2_F"')}+${si('eff."T2_G"')}+
      ${si('eff."T3_F"')}+${si('eff."T3_G"')}+
      ${si('eff."T4_F"')}+${si('eff."T4_G"')}+
      ${si('eff."T5_F"')}+${si('eff."T5_G"')}
    ) ELSE 0 END) AS "N1_${y}"`
  ).join(',');

  const query = `
    SELECT ${selectPrefix} ${yearCols}
    FROM fpe_e1 eff WHERE ${si('eff."SECTEUR"')} ${sect} ${whereClause} ${groupBy}
  `;
  return await client.queryObject(query);
}

async function executeStatsElevesN2N3(client: Client, codeDren: number, codeCisco: number, secteur: number) {
  const sect = secteur > 1 ? ">= 0" : `= ${secteur}`;
  let selectPrefix = "", whereClause = "", groupBy = "";
  if (codeDren > 0 && codeCisco === 0) {
    selectPrefix = 'eff."CODE_DREN",'; whereClause = `AND eff."CODE_DREN" = ${codeDren}`; groupBy = 'GROUP BY eff."CODE_DREN"';
  } else if (codeCisco > 0) {
    selectPrefix = 'eff."CODE_CISCO",'; whereClause = `AND eff."CODE_CISCO" = ${codeCisco}`; groupBy = 'GROUP BY eff."CODE_CISCO"';
  }
  
  const years = await getAvailableYearsFromDB(client);
  const yearCols = years.map(y => `
    SUM(CASE WHEN ${si('eff."EXISTE_COLLEGE"')} = 1 AND eff."ANNEE_SCOLAIRE" = ${y} THEN (
      COALESCE(eff."T6_F",0)+COALESCE(eff."T6_G",0)+
      COALESCE(eff."T7_F",0)+COALESCE(eff."T7_G",0)+
      COALESCE(eff."T8_F",0)+COALESCE(eff."T8_G",0)+
      COALESCE(eff."T9_F",0)+COALESCE(eff."T9_G",0)
    ) ELSE 0 END) AS "N2_${y}",
    SUM(CASE WHEN ${si('eff."EXISTE_LYCEE"')} = 1 AND eff."ANNEE_SCOLAIRE" = ${y} THEN (
      COALESCE(eff."_2NDE_G",0)+COALESCE(eff."_2NDE_F",0)+
      COALESCE(eff."_1A_G",0)+COALESCE(eff."_1A_F",0)+
      COALESCE(eff."_1C_G",0)+COALESCE(eff."_1C_F",0)+
      COALESCE(eff."_1D_G",0)+COALESCE(eff."_1D_F",0)+
      COALESCE(eff."_1L_G",0)+COALESCE(eff."_1L_F",0)+
      COALESCE(eff."_1S_G",0)+COALESCE(eff."_1S_F",0)+
      COALESCE(eff."_1OSE_G",0)+COALESCE(eff."_1OSE_F",0)+
      COALESCE(eff."TA_G",0)+COALESCE(eff."TA_F",0)+
      COALESCE(eff."TC_G",0)+COALESCE(eff."TC_F",0)+
      COALESCE(eff."TD_G",0)+COALESCE(eff."TD_F",0)+
      COALESCE(eff."TL_G",0)+COALESCE(eff."TL_F",0)+
      COALESCE(eff."TS_G",0)+COALESCE(eff."TS_F",0)+
      COALESCE(eff."TOSE_G",0)+COALESCE(eff."TOSE_F",0)
    ) ELSE 0 END) AS "N3_${y}"`
  ).join(',');

  const query = `
    SELECT ${selectPrefix} ${yearCols}
    FROM fpe_e4 eff WHERE ${si('eff."SECTEUR"')} ${sect} ${whereClause} ${groupBy}
  `;
  return await client.queryObject(query);
}

async function executeStatsEnseignants(client: Client, codeDren: number, codeCisco: number, secteur: number) {
  const sect = secteur > 1 ? ">= 0" : `= ${secteur}`;
  let selectPrefix = "", whereClause = "", groupBy = "";
  if (codeDren > 0 && codeCisco === 0) {
    selectPrefix = 'p1."CODE_DREN",'; whereClause = `AND p1."CODE_DREN" = ${codeDren}`; groupBy = 'GROUP BY p1."CODE_DREN"';
  } else if (codeCisco > 0) {
    selectPrefix = 'p1."CODE_CISCO",'; whereClause = `AND p1."CODE_CISCO" = ${codeCisco}`; groupBy = 'GROUP BY p1."CODE_CISCO"';
  }
  
  const years = await getAvailableYearsFromDB(client);
  const yearCols = years.map(y => `
    SUM(CASE WHEN p1."NIVEAU_TENU_PRESCO"='1' AND p1."ANNEE_SCOLAIRE" = ${y} THEN 1 ELSE 0 END) AS "N0_${y}",
    SUM(CASE WHEN p1."NIVEAU_TENU_PRIMAIRE"='1' AND p1."ANNEE_SCOLAIRE" = ${y} THEN 1 ELSE 0 END) AS "N1_${y}",
    SUM(CASE WHEN p1."NIVEAU_TENU_COLLEGE"='1' AND p1."ANNEE_SCOLAIRE" = ${y} THEN 1 ELSE 0 END) AS "N2_${y}",
    SUM(CASE WHEN p1."NIVEAU_TENU_LYCEE"='1' AND p1."ANNEE_SCOLAIRE" = ${y} THEN 1 ELSE 0 END) AS "N3_${y}"`
  ).join(',');

  const query = `
    SELECT ${selectPrefix} ${yearCols}
    FROM fpe_p1 p1 WHERE p1."SECTEUR" ${sect} AND ${si('p1."EN_SALLE"')} = 1 ${whereClause} ${groupBy}
  `;
  return await client.queryObject(query);
}

async function executeStatsPlaces(client: Client, codeDren: number, codeCisco: number, secteur: number) {
  const years = await getAvailableYearsFromDB(client);
  const latestYear = years.length > 0 ? Math.max(...years) : DEFAULT_ANNEE_SCOLAIRE;
  let whereClause = `WHERE v."ANNEE_SCOLAIRE" = ${latestYear}`;
  if (codeDren > 0 && codeCisco === 0) { whereClause += ` AND v."CODE_DREN" = ${codeDren}`; }
  else if (codeCisco > 0) { whereClause += ` AND v."CODE_CISCO" = ${codeCisco}`; }
  const query = `
    SELECT 
      COALESCE(SUM(v."places_n0"), 0) AS "N0_${latestYear}",
      COALESCE(SUM(v."places_n1"), 0) AS "N1_${latestYear}",
      COALESCE(SUM(v."places_n2"), 0) AS "N2_${latestYear}",
      COALESCE(SUM(v."places_n3"), 0) AS "N3_${latestYear}"
    FROM v_place_assises v ${whereClause}
  `;
  return await client.queryObject(query);
}

// ============ ORS helper functions ============

async function executeLayerEtab(client: Client, codeDren: number, codeCisco: number, tableName: string) {
  const opDren = codeDren === 0 ? ">" : "="; const valDren = codeDren === 0 ? 0 : codeDren;
  const opCisco = codeCisco === 0 ? ">" : "="; const valCisco = codeCisco === 0 ? 0 : codeCisco;
  return await client.queryObject(`SELECT * FROM ${tableName} WHERE "CODE_DREN" ${opDren} ${valDren} AND "CODE_CISCO" ${opCisco} ${valCisco} AND "ANNEE_SCOLAIRE" = 2025 ORDER BY "NOM_ETAB"`);
}

async function executeLayerVillage(client: Client, codeDren: number, codeCisco: number, tableName: string) {
  const opDren = codeDren === 0 ? ">" : "="; const valDren = codeDren === 0 ? 0 : codeDren;
  const opCisco = codeCisco === 0 ? ">" : "="; const valCisco = codeCisco === 0 ? 0 : codeCisco;
  return await client.queryObject(`SELECT * FROM ${tableName} WHERE "CODE_DREN" ${opDren} ${valDren} AND "CODE_CISCO" ${opCisco} ${valCisco} ORDER BY "VILLAGE"`);
}

async function executeVillagesExclus(client: Client, codeDren: number, codeCisco: number, tableName: string) {
  const opDren = codeDren === 0 ? ">" : "="; const valDren = codeDren === 0 ? 0 : codeDren;
  const opCisco = codeCisco === 0 ? ">" : "="; const valCisco = codeCisco === 0 ? 0 : codeCisco;
  return await client.queryObject(`SELECT * FROM ${tableName} WHERE "CODE_DREN" ${opDren} ${valDren} AND "CODE_CISCO" ${opCisco} ${valCisco} ORDER BY "VILLAGE"`);
}

async function executeGetZaps(client: Client, codeDren: number, codeCisco: number, codeCommune: number) {
  const opDren = codeDren === 0 ? ">" : "="; const valDren = codeDren === 0 ? 0 : codeDren;
  const opCisco = codeCisco === 0 ? ">" : "="; const valCisco = codeCisco === 0 ? 0 : codeCisco;
  const opCommune = codeCommune === 0 ? ">" : "="; const valCommune = codeCommune === 0 ? 0 : codeCommune;
  return await client.queryObject(`SELECT * FROM v_zap WHERE "CODE_DREN" ${opDren} ${valDren} AND "CODE_CISCO" ${opCisco} ${valCisco} AND "CODE_COMMUNE" ${opCommune} ${valCommune} ORDER BY "ZAP"`);
}

async function executeGetCommunes(client: Client, codeDren: number, codeCisco: number, codeZap: number) {
  const opDren = codeDren === 0 ? ">" : "="; const valDren = codeDren === 0 ? 0 : codeDren;
  const opCisco = codeCisco === 0 ? ">" : "="; const valCisco = codeCisco === 0 ? 0 : codeCisco;
  const opZap = codeZap === 0 ? ">" : "="; const valZap = codeZap === 0 ? 0 : codeZap;
  return await client.queryObject(`SELECT * FROM v_commune WHERE "CODE_DREN" ${opDren} ${valDren} AND "CODE_CISCO" ${opCisco} ${valCisco} AND "CODE_ZAP" ${opZap} ${valZap} ORDER BY "COMMUNE"`);
}

async function executeGetDataRecent(
  client: Client,
  level: DataRecentLevel,
  codeDren: number,
  codeCisco: number,
  codeCommune: number,
  codeZap: number,
  secteur: number,
  annee: number,
) {
  // SQL partagé avec l'endpoint Vercel `api/donnees` (voir _shared/donneesRecent.ts)
  return await client.queryObject(
    buildDonneesRecentSql(level, { codeDren, codeCisco, codeCommune, codeZap, secteur, annee }),
  );
}

async function executeGetDataN0(client: Client, codeDren: number, codeCisco: number, codeCommune: number, codeZap: number, secteur: number, annee: number) {
  // Toutes les années servies par l'application passent par le SQL reconstruit :
  // les vues `v_fiche_ecole_n*` ne sont valides que pour leur propre millésime.
  if (annee >= MIN_DONNEES_ANNEE) return executeGetDataRecent(client, "n0", codeDren, codeCisco, codeCommune, codeZap, secteur, annee);
  const opDren = codeDren === 0 ? ">" : "="; const valDren = codeDren === 0 ? 0 : codeDren;
  const opCisco = codeCisco === 0 ? ">" : "="; const valCisco = codeCisco === 0 ? 0 : codeCisco;
  const opCommune = codeCommune === 0 ? ">" : "="; const valCommune = codeCommune === 0 ? 0 : codeCommune;
  const opZap = codeZap === 0 ? ">" : "="; const valZap = codeZap === 0 ? 0 : codeZap;
  const sect = secteur > 1 ? ">= 0" : `= ${secteur}`;
  const cols = `vf."CODE_ETAB", vf."DREN", vf."CISCO", vf."COMMUNE", vf."ZAP", vf."FOKONTANY",
    vf."NOM_ETAB", vf."CATEGORIE_COMMUNE", vf."CODE_DREN", vf."CODE_CISCO", vf."CODE_COMMUNE", vf."CODE_ZAP",
    vf."SECTEUR", vf.places, vf.sdc_be, vf.sdc_me,
    vf."TYPE_SOURCE_EAU", vf."TYPE_SOURCE_ELECTRICITE",
    vf.eff_2022, vf.eff_2023, vf.eff_2024, vf.eff_2025,
    vf.pers_total, vf.en_classe, vf.fonctionnaire, vf.fram_sub, vf.fram_nonsub,
    vf.bepc, vf.bacc, vf.qualifiee`;
  // Les vues historiques s'arrêtent à eff_2025 : pour l'année en cours, on
  // expose l'effectif total de l'année sous la même clé `eff_<annee>`.
  const currentEffCol = annee > 2025 ? `, v.eff_total AS "eff_${annee}"` : "";
  return await client.queryObject(`
    SELECT ${cols}, v.eff_ps, v.eff_ms, v.eff_gs${currentEffCol}, v."ANNEE_SCOLAIRE" AS "ANNEE_SCOLAIRE"
    FROM v_fiche_ecole_n0 vf
    INNER JOIN v_effectif_n0 v ON v."CODE_ETAB" = vf."CODE_ETAB" AND v."ANNEE_SCOLAIRE" = ${annee}
    WHERE vf."CODE_DREN" ${opDren} ${valDren} AND vf."CODE_CISCO" ${opCisco} ${valCisco} 
    AND vf."CODE_COMMUNE" ${opCommune} ${valCommune} AND vf."CODE_ZAP" ${opZap} ${valZap} 
    AND vf."SECTEUR" ${sect} AND vf."ANNEE_SCOLAIRE" = (SELECT MAX("ANNEE_SCOLAIRE") FROM v_fiche_ecole_n0)
  `);
}

async function executeGetDataN1(client: Client, codeDren: number, codeCisco: number, codeCommune: number, codeZap: number, secteur: number, annee: number) {
  if (annee >= MIN_DONNEES_ANNEE) return executeGetDataRecent(client, "n1", codeDren, codeCisco, codeCommune, codeZap, secteur, annee);
  const opDren = codeDren === 0 ? ">" : "="; const valDren = codeDren === 0 ? 0 : codeDren;
  const opCisco = codeCisco === 0 ? ">" : "="; const valCisco = codeCisco === 0 ? 0 : codeCisco;
  const opCommune = codeCommune === 0 ? ">" : "="; const valCommune = codeCommune === 0 ? 0 : codeCommune;
  const opZap = codeZap === 0 ? ">" : "="; const valZap = codeZap === 0 ? 0 : codeZap;
  const sect = secteur > 1 ? ">= 0" : `= ${secteur}`;
  const cols = `vf."CODE_ETAB", vf."DREN", vf."CISCO", vf."COMMUNE", vf."ZAP", vf."FOKONTANY",
    vf."NOM_ETAB", vf."CATEGORIE_COMMUNE", vf."CODE_DREN", vf."CODE_CISCO", vf."CODE_COMMUNE", vf."CODE_ZAP",
    vf."SECTEUR", vf.places, vf.sdc_be, vf.sdc_me,
    vf."TYPE_SOURCE_EAU", vf."TYPE_SOURCE_ELECTRICITE",
    vf.eff_2022, vf.eff_2023, vf.eff_2024, vf.eff_2025,
    vf.pers_total, vf.en_classe, vf.fonctionnaire, vf.fram_sub, vf.fram_nonsub,
    vf.bepc, vf.bacc, vf.qualifiee`;
  const currentEffCol = annee > 2025 ? `, v.eff_total AS "eff_${annee}"` : "";
  return await client.queryObject(`
    SELECT ${cols}, v.eff_t1, v.eff_t2, v.eff_t3, v.eff_t4, v.eff_t5${currentEffCol}, v."ANNEE_SCOLAIRE" AS "ANNEE_SCOLAIRE"
    FROM v_fiche_ecole_n1 vf
    INNER JOIN v_effectif_n1 v ON v."CODE_ETAB" = vf."CODE_ETAB" AND v."ANNEE_SCOLAIRE" = ${annee}
    WHERE vf."CODE_DREN" ${opDren} ${valDren} AND vf."CODE_CISCO" ${opCisco} ${valCisco} 
    AND vf."CODE_COMMUNE" ${opCommune} ${valCommune} AND vf."CODE_ZAP" ${opZap} ${valZap} 
    AND vf."SECTEUR" ${sect} AND vf."ANNEE_SCOLAIRE" = (SELECT MAX("ANNEE_SCOLAIRE") FROM v_fiche_ecole_n1)
  `);
}

async function executeGetDataN2(client: Client, codeDren: number, codeCisco: number, codeCommune: number, codeZap: number, secteur: number, annee: number) {
  if (annee >= MIN_DONNEES_ANNEE) return executeGetDataRecent(client, "n2", codeDren, codeCisco, codeCommune, codeZap, secteur, annee);
  const opDren = codeDren === 0 ? ">" : "="; const valDren = codeDren === 0 ? 0 : codeDren;
  const opCisco = codeCisco === 0 ? ">" : "="; const valCisco = codeCisco === 0 ? 0 : codeCisco;
  const opCommune = codeCommune === 0 ? ">" : "="; const valCommune = codeCommune === 0 ? 0 : codeCommune;
  const opZap = codeZap === 0 ? ">" : "="; const valZap = codeZap === 0 ? 0 : codeZap;
  const sect = secteur > 1 ? ">= 0" : `= ${secteur}`;
  const cols = `vf."CODE_ETAB", vf."DREN", vf."CISCO", vf."COMMUNE", vf."ZAP", vf."FOKONTANY",
    vf."NOM_ETAB", vf."CATEGORIE_COMMUNE", vf."CODE_DREN", vf."CODE_CISCO", vf."CODE_COMMUNE", vf."CODE_ZAP",
    vf."SECTEUR", vf.places, vf.sdc_be, vf.sdc_me,
    vf."TYPE_SOURCE_EAU", vf."TYPE_SOURCE_ELECTRICITE",
    vf.eff_2022, vf.eff_2023, vf.eff_2024, vf.eff_2025,
    vf.pers_total, vf.en_classe, vf.fonctionnaire, vf.fram_sub, vf.fram_nonsub,
    vf.bepc, vf.bacc, vf.qualifiee`;
  const currentEffCol = annee > 2025 ? `, v.eff_total AS "eff_${annee}"` : "";
  return await client.queryObject(`
    SELECT ${cols}, v.eff_t6, v.eff_t7, v.eff_t8, v.eff_t9${currentEffCol}, v."ANNEE_SCOLAIRE" AS "ANNEE_SCOLAIRE"
    FROM v_fiche_ecole_n2 vf
    INNER JOIN v_effectif_n2 v ON v."CODE_ETAB" = vf."CODE_ETAB" AND v."ANNEE_SCOLAIRE" = ${annee}
    WHERE vf."CODE_DREN" ${opDren} ${valDren} AND vf."CODE_CISCO" ${opCisco} ${valCisco}
    AND vf."CODE_COMMUNE" ${opCommune} ${valCommune} AND vf."CODE_ZAP" ${opZap} ${valZap} 
    AND vf."SECTEUR" ${sect} AND vf."ANNEE_SCOLAIRE" = (SELECT MAX("ANNEE_SCOLAIRE") FROM v_fiche_ecole_n2)
  `);
}

async function executeGetDataN3(client: Client, codeDren: number, codeCisco: number, codeCommune: number, codeZap: number, secteur: number, annee: number) {
  if (annee >= MIN_DONNEES_ANNEE) return executeGetDataRecent(client, "n3", codeDren, codeCisco, codeCommune, codeZap, secteur, annee);
  const opDren = codeDren === 0 ? ">" : "="; const valDren = codeDren === 0 ? 0 : codeDren;
  const opCisco = codeCisco === 0 ? ">" : "="; const valCisco = codeCisco === 0 ? 0 : codeCisco;
  const opCommune = codeCommune === 0 ? ">" : "="; const valCommune = codeCommune === 0 ? 0 : codeCommune;
  const opZap = codeZap === 0 ? ">" : "="; const valZap = codeZap === 0 ? 0 : codeZap;
  const sect = secteur > 1 ? ">= 0" : `= ${secteur}`;
  const cols = `vf."CODE_ETAB", vf."DREN", vf."CISCO", vf."COMMUNE", vf."ZAP", vf."FOKONTANY",
    vf."NOM_ETAB", vf."CATEGORIE_COMMUNE", vf."CODE_DREN", vf."CODE_CISCO", vf."CODE_COMMUNE", vf."CODE_ZAP",
    vf."SECTEUR", vf.places, vf.sdc_be, vf.sdc_me,
    vf."TYPE_SOURCE_EAU", vf."TYPE_SOURCE_ELECTRICITE",
    vf.eff_2022, vf.eff_2023, vf.eff_2024, vf.eff_2025,
    vf.pers_total, vf.en_classe, vf.fonctionnaire, vf.fram_sub, vf.fram_nonsub,
    vf.bepc, vf.bacc, vf.qualifiee`;
  const currentEffCol = annee > 2025 ? `, v.eff_total AS "eff_${annee}"` : "";
  return await client.queryObject(`
    SELECT ${cols}, v._2nde, v._1re, v.tle${currentEffCol}, v."ANNEE_SCOLAIRE" AS "ANNEE_SCOLAIRE"
    FROM v_fiche_ecole_n3 vf
    INNER JOIN v_effectif_n3 v ON v."CODE_ETAB" = vf."CODE_ETAB" AND v."ANNEE_SCOLAIRE" = ${annee}
    WHERE vf."CODE_DREN" ${opDren} ${valDren} AND vf."CODE_CISCO" ${opCisco} ${valCisco} 
    AND vf."CODE_COMMUNE" ${opCommune} ${valCommune} AND vf."CODE_ZAP" ${opZap} ${valZap} 
    AND vf."SECTEUR" ${sect} AND vf."ANNEE_SCOLAIRE" = (SELECT MAX("ANNEE_SCOLAIRE") FROM v_fiche_ecole_n3)
  `);
}

// ============ TDB functions ============

async function executeTdbNbrStdDren(client: Client, codeDren: number) {
  const cd = codeDren || 11;
  const ciscoResult = await client.queryObject(`SELECT * FROM v_cisco WHERE "CODE_DREN" = ${cd} ORDER BY "CISCO"`);
  const zapResult = await client.queryObject(`SELECT * FROM v_zap WHERE "CODE_DREN" = ${cd} ORDER BY "CISCO"`);
  return { rows: [{ cisco: ciscoResult.rows, zap: zapResult.rows }] };
}

async function executeTdbZapsByCisco(client: Client, codeCisco: number) {
  return await client.queryObject(`SELECT DISTINCT "CODE_ZAP", "ZAP", "CODE_CISCO" FROM v_zap WHERE "CODE_CISCO" = ${codeCisco || 101} ORDER BY "ZAP"`);
}

async function executeTdb111(client: Client, codeDren: number) {
  const cd = codeDren || 11;
  return await client.queryObject(`
    SELECT 
      SUM(CASE WHEN a1."EXISTE_COLLEGE" = 1 THEN 1 ELSE 0 END) AS nbr_ceg_ens,
      SUM(CASE WHEN a1."EXISTE_COLLEGE" = 1 AND a1."SECTEUR" = 0 THEN 1 ELSE 0 END) AS nbr_ceg_pub
    FROM fpe_a1 a1
    WHERE a1."CODE_DREN" = ${cd} AND a1."ANNEE_SCOLAIRE" = 2025 AND a1."EXISTE_COLLEGE" = 1
  `);
}

// ============ TDB DREN ============
async function executeTdbDrenData(client: Client, codeDren: number, annee: number) {
  const whereDren = `AND a1."CODE_DREN" = ${codeDren}`;
  const whereMada = '';
  // TNS / TNA : effectifs par âge officiel (colonnes T*_G/F_<âge>ANS de fpe_e1).
  // Le croisement « nouveau entrant × âge » n'existe pas : le TNA utilise donc
  // les élèves de CP1 âgés de 6 ans (redoublants de 6 ans compris).
  const AGE_6_10 = [1, 2, 3, 4, 5].flatMap((grade) => [6, 7, 8, 9, 10].flatMap((age) => [`T${grade}_G_${age}ANS`, `T${grade}_F_${age}ANS`]));
  const elevesAges = (alias: string) => AGE_6_10.map((col) => si(`${alias}."${col}"`)).join('+');

  // Reuse same helpers as CISCO but with DREN vs MADA
  async function getRessources(where: string, year = annee, secteur: 0 | 1 | null = 0) {
    const q = `SELECT COUNT(DISTINCT CASE WHEN a1."EXISTE_PRIMAIRE"=1 THEN a1."CODE_ETAB" END) AS nbr_etab,
      COUNT(DISTINCT CASE WHEN a1."EXISTE_PRIMAIRE"=1 AND a1."EXISTE_PRESCO"=1 THEN a1."CODE_ETAB" END) AS etab_avec_cap,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')}+${si('e1."T1_F"')}+${si('e1."T2_G"')}+${si('e1."T2_F"')}+${si('e1."T3_G"')}+${si('e1."T3_F"')}+${si('e1."T4_G"')}+${si('e1."T4_F"')}+${si('e1."T5_G"')}+${si('e1."T5_F"')} ELSE 0 END) AS nbr_eleve,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')}+${si('e1."T2_G"')}+${si('e1."T3_G"')}+${si('e1."T4_G"')}+${si('e1."T5_G"')} ELSE 0 END) AS nbr_eleve_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_F"')}+${si('e1."T2_F"')}+${si('e1."T3_F"')}+${si('e1."T4_F"')}+${si('e1."T5_F"')} ELSE 0 END) AS nbr_eleve_f,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G_REDOUBLANT"')}+${si('e1."T1_F_REDOUBLANT"')} ELSE 0 END) AS red_t1,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T2_G_REDOUBLANT"')}+${si('e1."T2_F_REDOUBLANT"')} ELSE 0 END) AS red_t2,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T3_G_REDOUBLANT"')}+${si('e1."T3_F_REDOUBLANT"')} ELSE 0 END) AS red_t3,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T4_G_REDOUBLANT"')}+${si('e1."T4_F_REDOUBLANT"')} ELSE 0 END) AS red_t4,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_G_REDOUBLANT"')}+${si('e1."T5_F_REDOUBLANT"')} ELSE 0 END) AS red_t5,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G_REDOUBLANT"')}+${si('e1."T2_G_REDOUBLANT"')}+${si('e1."T3_G_REDOUBLANT"')}+${si('e1."T4_G_REDOUBLANT"')}+${si('e1."T5_G_REDOUBLANT"')} ELSE 0 END) AS red_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_F_REDOUBLANT"')}+${si('e1."T2_F_REDOUBLANT"')}+${si('e1."T3_F_REDOUBLANT"')}+${si('e1."T4_F_REDOUBLANT"')}+${si('e1."T5_F_REDOUBLANT"')} ELSE 0 END) AS red_f,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')}+${si('e1."T1_F"')} ELSE 0 END) AS eff_t1,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T2_G"')}+${si('e1."T2_F"')} ELSE 0 END) AS eff_t2,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T3_G"')}+${si('e1."T3_F"')} ELSE 0 END) AS eff_t3,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T4_G"')}+${si('e1."T4_F"')} ELSE 0 END) AS eff_t4,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_G"')}+${si('e1."T5_F"')} ELSE 0 END) AS eff_t5,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')} ELSE 0 END) AS eff_t1_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_F"')} ELSE 0 END) AS eff_t1_f,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T2_G"')} ELSE 0 END) AS eff_t2_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T2_F"')} ELSE 0 END) AS eff_t2_f,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T3_G"')} ELSE 0 END) AS eff_t3_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T3_F"')} ELSE 0 END) AS eff_t3_f,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T4_G"')} ELSE 0 END) AS eff_t4_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T4_F"')} ELSE 0 END) AS eff_t4_f,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_G"')} ELSE 0 END) AS eff_t5_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_F"')} ELSE 0 END) AS eff_t5_f,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G_REDOUBLANT"')} ELSE 0 END) AS red_t1_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_F_REDOUBLANT"')} ELSE 0 END) AS red_t1_f,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T2_G_REDOUBLANT"')} ELSE 0 END) AS red_t2_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T2_F_REDOUBLANT"')} ELSE 0 END) AS red_t2_f,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T3_G_REDOUBLANT"')} ELSE 0 END) AS red_t3_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T3_F_REDOUBLANT"')} ELSE 0 END) AS red_t3_f,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T4_G_REDOUBLANT"')} ELSE 0 END) AS red_t4_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T4_F_REDOUBLANT"')} ELSE 0 END) AS red_t4_f,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_G_REDOUBLANT"')} ELSE 0 END) AS red_t5_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_F_REDOUBLANT"')} ELSE 0 END) AS red_t5_f,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')}+${si('e1."T2_G"')}+${si('e1."T3_G"')}+${si('e1."T4_G"')}+${si('e1."T5_G"')}+${si('e1."T1_F"')}+${si('e1."T2_F"')}+${si('e1."T3_F"')}+${si('e1."T4_F"')}+${si('e1."T5_F"')} ELSE 0 END) AS nbr_eleve_total,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')}+${si('e1."T1_F"')}+${si('e1."T2_G"')}+${si('e1."T2_F"')} ELSE 0 END) AS nbr_eleve_t1_t2,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T3_G"')}+${si('e1."T3_F"')} ELSE 0 END) AS nbr_eleve_t3,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T4_G"')}+${si('e1."T4_F"')}+${si('e1."T5_G"')}+${si('e1."T5_F"')} ELSE 0 END) AS nbr_eleve_t4_t5,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G_CRAN"')}+${si('e1."T1_F_CRAN"')}+${si('e1."T2_G_CRAN"')}+${si('e1."T2_F_CRAN"')}+${si('e1."T3_G_CRAN"')}+${si('e1."T3_F_CRAN"')}+${si('e1."T4_G_CRAN"')}+${si('e1."T4_F_CRAN"')}+${si('e1."T5_G_CRAN"')}+${si('e1."T5_F_CRAN"')} ELSE 0 END) AS reinseres,
      COUNT(DISTINCT CASE WHEN a1."EXISTE_PRIMAIRE"=1 AND a1."EST_ALIMENTE_EAU"='1' THEN a1."CODE_ETAB" END) AS etab_eau,
      COUNT(DISTINCT CASE WHEN a1."EXISTE_PRIMAIRE"=1 AND a1."EST_ELECTRIFIE"='1' THEN a1."CODE_ETAB" END) AS etab_elec,
      COUNT(DISTINCT CASE WHEN a1."EXISTE_PRIMAIRE"=1 AND (
        COALESCE(NULLIF(btrim(COALESCE(d1."CANTINE_1"::text,'')),''),'0') NOT IN ('0','NON','N')
        OR COALESCE(NULLIF(btrim(COALESCE(d1."CANTINE_2"::text,'')),''),'0') NOT IN ('0','NON','N')
        OR COALESCE(NULLIF(btrim(COALESCE(d1."CANTINE_3"::text,'')),''),'0') NOT IN ('0','NON','N')
        OR COALESCE(NULLIF(btrim(COALESCE(d1."CANTINE_4"::text,'')),''),'0') NOT IN ('0','NON','N')
        OR COALESCE(NULLIF(btrim(COALESCE(d1."CANTINE_5"::text,'')),''),'0') NOT IN ('0','NON','N')
      ) THEN a1."CODE_ETAB" END) AS etab_cantine,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G_2KM"')}+${si('e1."T1_F_2KM"')}+${si('e1."T2_G_2KM"')}+${si('e1."T2_F_2KM"')}+${si('e1."T3_G_2KM"')}+${si('e1."T3_F_2KM"')}+${si('e1."T4_G_2KM"')}+${si('e1."T4_F_2KM"')}+${si('e1."T5_G_2KM"')}+${si('e1."T5_F_2KM"')} ELSE 0 END) AS eleve_2km,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 AND (${si('e1."T4_G"')}+${si('e1."T4_F"')}) > 0 AND (${si('e1."T5_G"')}+${si('e1."T5_F"')}) > 0 THEN 1 ELSE 0 END) AS ecole_continue
    FROM fpe_a1 a1 LEFT JOIN fpe_e1 e1 ON e1."CODE_ETAB"=a1."CODE_ETAB" AND e1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND e1."SECTEUR"=a1."SECTEUR"
    LEFT JOIN fpe_d1 d1 ON d1."CODE_ETAB"=a1."CODE_ETAB" AND d1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND d1."SECTEUR"=a1."SECTEUR"
    WHERE a1."ANNEE_SCOLAIRE"=${year} AND ${secteur === null ? '1=1' : `a1."SECTEUR"=${secteur}`} AND a1."EXISTE_PRIMAIRE"=1 ${where}`;
    try { return (await client.queryObject(q)).rows[0] || {}; }
    catch (e) { console.error('DREN ressources unavailable', e); return {}; }
  }
  async function getPersonnel(where: string, secteur: 0 | 1 | null = 0) {
    const q = `SELECT SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2','3','4') THEN 1 ELSE 0 END) AS nbr_pers,
      SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2','3','4') AND ${si('p1."EN_SALLE"')}=1 THEN 1 ELSE 0 END) AS pers_en_classe,
      SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2') THEN 1 ELSE 0 END) AS fonctionnaire,
      SUM(CASE WHEN p1."CODE_STATUT"='3' THEN 1 ELSE 0 END) AS sub,
      SUM(CASE WHEN p1."CODE_STATUT"='4' THEN 1 ELSE 0 END) AS non_sub,
      SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2','3','4') AND ${si('p1."EN_SALLE"')}=1 AND COALESCE(p1."DIPLOME_PEDAGOGIQUE",'')<>'' AND upper(p1."DIPLOME_PEDAGOGIQUE")<>'AUTRES' THEN 1 ELSE 0 END) AS qualifies_classe,
      SUM(CASE WHEN COALESCE(p1."DIPLOME_PEDAGOGIQUE",'')='' THEN 1 ELSE 0 END) AS sans_diplome_ped
    FROM fpe_p1 p1 INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB"=p1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=p1."ANNEE_SCOLAIRE" AND p1."SECTEUR"=a1."SECTEUR"
    WHERE p1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND ${secteur === null ? '1=1' : `a1."SECTEUR"=${secteur}`} AND p1."NIVEAU_TENU_PRIMAIRE"='1' ${where}`;
    try { return (await client.queryObject(q)).rows[0] || {}; }
    catch (e) { console.error('DREN personnel unavailable', e); return {}; }
  }
  async function getSections(where: string, secteur: 0 | 1 | null = 0) {
    try { const q = `SELECT SUM(${si('g1."T1_SECTION"')}+${si('g1."T2_SECTION"')}+${si('g1."T3_SECTION"')}+${si('g1."T4_SECTION"')}+${si('g1."T5_SECTION"')}) AS nbr_section, SUM(${si('j1."SDC_PRIMAIRE_BON_ETAT"')}+${si('j1."SDC_PRIMAIRE_MAUVAIS_ETAT"')}) AS nbr_sdc FROM fpe_a1 a1 LEFT JOIN fpe_g1 g1 ON g1."CODE_ETAB"=a1."CODE_ETAB" AND g1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND g1."SECTEUR"=a1."SECTEUR" LEFT JOIN fpe_j1 j1 ON j1."CODE_ETAB"=a1."CODE_ETAB" AND j1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND j1."SECTEUR"=a1."SECTEUR" WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND ${secteur === null ? '1=1' : `a1."SECTEUR"=${secteur}`} ${where}`; return (await client.queryObject(q)).rows[0] || {}; } catch(e) { return { nbr_section: 0, nbr_sdc: 0 }; }
  }
  async function getPlaces(where: string, secteur: 0 | 1 | null = 0) {
    try { const q = `SELECT SUM((${si('k1."PRIMAIRE_TABLES_BANCS_1PL_BON_ETAT"')}+${si('k1."PRIMAIRE_TABLES_BANCS_1PL_MAUVAIS_ETAT"')})+(${si('k1."PRIMAIRE_TABLES_BANCS_2PL_BON_ETAT"')}+${si('k1."PRIMAIRE_TABLES_BANCS_2PL_MAUVAIS_ETAT"')})*2+(${si('k1."PRIMAIRE_TABLES_BANCS_3PL_BON_ETAT"')}+${si('k1."PRIMAIRE_TABLES_BANCS_3PL_MAUVAIS_ETAT"')})*3+(${si('k1."PRIMAIRE_TABLES_BANCS_4PL_BON_ETAT"')}+${si('k1."PRIMAIRE_TABLES_BANCS_4PL_MAUVAIS_ETAT"')})*4+(${si('k1."PRIMAIRE_TABLES_BANCS_5PL_PLUS_BON_ETAT"')}+${si('k1."PRIMAIRE_TABLES_BANCS_5PL_PLUS_MAUVAIS_ETAT"')})*5) AS places_assises, SUM(${si('j2."WC_LATRINES_COMMUNES_BON_ETAT"')}+${si('j2."WC_LATRINES_COMMUNES_MAUVAIS_ETAT"')}+${si('j2."WC_LATRINES_FILLES_BON_ETAT"')}+${si('j2."WC_LATRINES_FILLES_MAUVAIS_ETAT"')}+${si('j2."WC_LATRINES_GARCONS_BON_ETAT"')}+${si('j2."WC_LATRINES_GARCONS_MAUVAIS_ETAT"')}) AS latrines, SUM(${si('j2."WC_LATRINES_FILLES_BON_ETAT"')}+${si('j2."WC_LATRINES_FILLES_MAUVAIS_ETAT"')}) AS latrines_fille, COUNT(DISTINCT CASE WHEN ${si('j2."WC_LATRINES_FILLES_BON_ETAT"')}+${si('j2."WC_LATRINES_FILLES_MAUVAIS_ETAT"')} > 0 THEN a1."CODE_ETAB" END) AS etab_latrine_f, COUNT(DISTINCT CASE WHEN ${ACCES_ESH_COLS.map((col) => si(`j2."${col}"`)).join('+')} > 0 THEN a1."CODE_ETAB" END) AS etab_handicap FROM fpe_a1 a1 LEFT JOIN fpe_k1 k1 ON k1."CODE_ETAB"=a1."CODE_ETAB" AND k1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND k1."SECTEUR"=a1."SECTEUR" LEFT JOIN fpe_j2 j2 ON j2."CODE_ETAB"=a1."CODE_ETAB" AND j2."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND j2."SECTEUR"=a1."SECTEUR" WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND ${secteur === null ? '1=1' : `a1."SECTEUR"=${secteur}`} ${where}`; return (await client.queryObject(q)).rows[0] || {}; } catch(e) { return { places_assises: 0, latrines: 0, latrines_fille: 0 }; }
  }
  async function getCepe(where: string, secteur: 0 | 1 | null = 0) {
    try { const q = `SELECT SUM(COALESCE(c."Nbre",0)) AS total_candidats, SUM(COALESCE(c."nbrG",0)) AS nbr_g, SUM(COALESCE(c."nbrF",0)) AS nbr_f, SUM(COALESCE(c."admisG",0)) AS admis_g, SUM(COALESCE(c."admisF",0)) AS admis_f, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."mlg"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_mlg, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."ml_fahazoana_lahatsoratra"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_mlg_fahazoana, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."ml_fitsipika"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_mlg_fitsipika, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."ml_fanazarana_hanoratra"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_mlg_fanazarana, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."frs"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_frs, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."fr_comprehension"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_frs_comprehension, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."fr_grammaire"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_frs_grammaire, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."fr_expression_ecrite"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_frs_expression, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."operation"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_mths_operation, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."probleme"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_mths_probleme, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM((COALESCE(c."operation",0)+COALESCE(c."probleme",0))/2.0*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_mths, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."moyenne"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_total, SUM(COALESCE(c."malagasy_sup_10",0)) AS mlg_sup10, SUM(COALESCE(c."malagasy_compo_sup_10",0)) AS mlg_compo_sup10, SUM(COALESCE(c."malagasy_gram_sup_10",0)) AS mlg_gram_sup10, SUM(COALESCE(c."malagasy_exp_10",0)) AS mlg_exp_sup10, SUM(COALESCE(c."francais_sup_10",0)) AS frs_sup10, SUM(COALESCE(c."francais_compo_sup_10",0)) AS frs_compo_sup10, SUM(COALESCE(c."francais_gram_sup_10",0)) AS frs_gram_sup10, SUM(COALESCE(c."francais_exp_10",0)) AS frs_exp_sup10, SUM(COALESCE(c."math_sup_10",0)) AS mths_sup10, SUM(COALESCE(c."op_sup_10",0)) AS op_sup10, SUM(COALESCE(c."probleme_sup_10",0)) AS prob_sup10, SUM(COALESCE(c."autres_sup_10",0)) AS autres_sup10 FROM examen_cepe c INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB"=c."code_etab" AND a1."ANNEE_SCOLAIRE"=c."id_annee_scolaire" WHERE c."id_annee_scolaire"=${annee} AND ${secteur === null ? '1=1' : `a1."SECTEUR"=${secteur}`} ${where}`; return (await client.queryObject(q)).rows[0] || {}; } catch(e) { return {}; }
  }
  async function getCaisseEcole(where: string, secteur: 0 | 1 | null = 0) {
    try { const q = `SELECT SUM(COALESCE(ce."FCE",0)) AS total_fce FROM ${CE_SRC} ce INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB"=ce."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=${annee} WHERE ce."ANNEE_SCOLAIRE"=(SELECT MAX("ANNEE_SCOLAIRE") FROM ${CE_SRC} cx WHERE "ANNEE_SCOLAIRE"<=${annee}) AND a1."EXISTE_PRIMAIRE"=1 AND ${secteur === null ? '1=1' : `a1."SECTEUR"=${secteur}`} ${where}`; return (await client.queryObject(q)).rows[0] || {}; } catch(e) { return {}; }
  }
  async function getManuels(where: string, secteur: 0 | 1 | null = 0) {
    try { const q = `SELECT SUM(${si('l1."MALAGASY_T1"')}+${si('l1."MALAGASY_T2"')}+${si('l1."MALAGASY_T3"')}+${si('l1."MALAGASY_T4"')}+${si('l1."MALAGASY_T5"')}) AS malagasy, SUM(${si('l1."MATHS_T1"')}+${si('l1."MATHS_T2"')}+${si('l1."MATHS_T3"')}+${si('l1."MATHS_T4"')}+${si('l1."MATHS_T5"')}) AS maths, SUM(${si('l1."FRANCAIS_T1"')}+${si('l1."FRANCAIS_T2"')}+${si('l1."FRANCAIS_T3"')}+${si('l1."FRANCAIS_T4"')}+${si('l1."FRANCAIS_T5"')}) AS francais, SUM(${si('l1."MALAGASY_T1"')}+${si('l1."MATHS_T1"')}+${si('l1."FRANCAIS_T1"')}+${si('l1."MALAGASY_T2"')}+${si('l1."MATHS_T2"')}+${si('l1."FRANCAIS_T2"')}) AS manuel_t1_t2, SUM(${si('l1."MALAGASY_T3"')}+${si('l1."MATHS_T3"')}+${si('l1."FRANCAIS_T3"')}) AS manuel_t3, SUM(${si('l1."MALAGASY_T4"')}+${si('l1."MATHS_T4"')}+${si('l1."FRANCAIS_T4"')}+${si('l1."MALAGASY_T5"')}+${si('l1."MATHS_T5"')}+${si('l1."FRANCAIS_T5"')}) AS manuel_t4_t5 FROM fpe_l1 l1 INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB"=l1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=l1."ANNEE_SCOLAIRE" AND l1."SECTEUR"=a1."SECTEUR" WHERE l1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND ${secteur === null ? '1=1' : `a1."SECTEUR"=${secteur}`} ${where}`; return (await client.queryObject(q)).rows[0] || {}; } catch(e) { return {}; }
  }
  async function getEfficience() {
    // examen_cepe n'existe plus sur le serveur ; les admis/inscrits CEPE sont
    // agrégés depuis examen_cepe_candidates (une ligne par candidat).
    // Trois sous-requêtes séparées pour éviter le produit cartésien élèves × enseignants × candidats.
    try {
      const qEleve = `SELECT a1."CODE_CISCO" AS code, SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')}+${si('e1."T1_F"')}+${si('e1."T2_G"')}+${si('e1."T2_F"')}+${si('e1."T3_G"')}+${si('e1."T3_F"')}+${si('e1."T4_G"')}+${si('e1."T4_F"')}+${si('e1."T5_G"')}+${si('e1."T5_F"')} ELSE 0 END) AS nbr_eleve FROM fpe_a1 a1 LEFT JOIN fpe_e1 e1 ON e1."CODE_ETAB"=a1."CODE_ETAB" AND e1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND e1."SECTEUR"=a1."SECTEUR" WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."SECTEUR"=0 AND a1."EXISTE_PRIMAIRE"=1 AND a1."CODE_DREN"=${codeDren} GROUP BY a1."CODE_CISCO"`;
      const qPers = `SELECT a1."CODE_CISCO" AS code, COUNT(*) AS pers_en_classe FROM fpe_a1 a1 JOIN fpe_p1 p1 ON p1."CODE_ETAB"=a1."CODE_ETAB" AND p1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."SECTEUR"=0 AND a1."EXISTE_PRIMAIRE"=1 AND a1."CODE_DREN"=${codeDren} AND p1."NIVEAU_TENU_PRIMAIRE"='1' AND p1."CODE_STATUT" IN ('1','2','3','4') AND ${si('p1."EN_SALLE"')}=1 GROUP BY a1."CODE_CISCO"`;
      const qCepe = `SELECT a1."CODE_CISCO" AS code, COUNT(*) AS inscrits_cepe, COUNT(*) FILTER (WHERE upper(ce."CEPE")='A') AS admis FROM fpe_a1 a1 JOIN examen_cepe_candidates ce ON ce."CODE_ETAB"=a1."CODE_ETAB" AND ce."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."SECTEUR"=0 AND a1."EXISTE_PRIMAIRE"=1 AND a1."CODE_DREN"=${codeDren} GROUP BY a1."CODE_CISCO"`;
      const qNoms = `SELECT "CISCO", "CODE_CISCO" FROM v_cisco WHERE "CODE_DREN"=${codeDren} ORDER BY "CISCO"`;
      const safe = async (q: string) => { try { return (await client.queryObject(q)).rows as any[]; } catch (e) { console.error('getEfficience part', e); return [] as any[]; } };
      const [rEleve, rPers, rCepe, rNoms] = await Promise.all([safe(qEleve), safe(qPers), safe(qCepe), safe(qNoms)]);
      const idx = (rows: any[]) => Object.fromEntries(rows.map((r: any) => [String(r.code), r]));
      const el = idx(rEleve), pe = idx(rPers), cp = idx(rCepe);
      return rNoms.map((c: any) => ({
        CISCO: c.CISCO,
        CODE_CISCO: c.CODE_CISCO,
        nbr_eleve: Number(el[String(c.CODE_CISCO)]?.nbr_eleve || 0),
        pers_en_classe: Number(pe[String(c.CODE_CISCO)]?.pers_en_classe || 0),
        admis: Number(cp[String(c.CODE_CISCO)]?.admis || 0),
        inscrits_cepe: Number(cp[String(c.CODE_CISCO)]?.inscrits_cepe || 0),
      }));
    } catch(e) { console.error('getEfficience error:', e); return []; }
  }

  // Effectifs par âge : TNS (élèves de 6-10 ans) et TNA (nouveaux de 6 ans en T1).
  // La ventilation par âge est facultative à la collecte : quand les colonnes
  // T*_*_NANS sont mal saisies (2026 : 3 168 enfants de 6 ans pour 72 514 élèves
  // de CP1 à Alaotra-Mangoro, et 34 000 « moins de 6 ans » en T2-T5), le TNA tombe
  // à 4 % et le TNS à 75 % sans qu'aucun effectif n'ait bougé. Ces taux sont alors
  // des artefacts de saisie : mieux vaut « — » qu'un pourcentage faux.
  // Références validées : 43 à 44 % des élèves de CP1 ont 6 ans (2024, 2025).
  const CP1_AGE6_MIN_SHARE = 0.2;
  const MOINS6_MAX_SHARE_HORS_CP1 = 0.05;
  async function getAges(where: string) {
    try {
      const ages610 = [1, 2, 3, 4, 5].flatMap((k) => ['G', 'F'].flatMap((g) => [6, 7, 8, 9, 10].map((a) => si(`e1."T${k}_${g}_${a}ANS"`)))).join('+');
      const horsCp1 = [2, 3, 4, 5].flatMap((k) => ['G', 'F'].map((g) => si(`e1."T${k}_${g}"`))).join('+');
      const horsCp1Moins6Expr = [2, 3, 4, 5].flatMap((k) => ['G', 'F'].map((g) => si(`e1."T${k}_${g}_MOINS_6ANS"`))).join('+');
      const q = `SELECT SUM(${ages610}) AS eleves_6_10ans,
        GREATEST(SUM(${si('e1."T1_G_6ANS"')}+${si('e1."T1_F_6ANS"')}) - SUM(${si('e1."T1_G_RED_6ANS"')}+${si('e1."T1_F_RED_6ANS"')}), 0) AS nouveaux_cp1_6ans,
        SUM(${si('e1."T1_G"')}+${si('e1."T1_F"')}) AS eff_cp1,
        SUM(${si('e1."T1_G_6ANS"')}+${si('e1."T1_F_6ANS"')}) AS cp1_6ans,
        SUM(${horsCp1}) AS eff_hors_cp1,
        SUM(${horsCp1Moins6Expr}) AS hors_cp1_moins_6ans
        FROM fpe_a1 a1 JOIN fpe_e1 e1 ON e1."CODE_ETAB"=a1."CODE_ETAB" AND e1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND e1."SECTEUR"=a1."SECTEUR"
        WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND e1."EXISTE_PRIMAIRE"=1 ${where}`;
      const row: any = (await client.queryObject(q)).rows[0] || {};
      const cp1 = Number(row.eff_cp1 || 0), cp1Age6 = Number(row.cp1_6ans || 0);
      const horsCp1Total = Number(row.eff_hors_cp1 || 0), horsCp1Moins6 = Number(row.hors_cp1_moins_6ans || 0);
      const plausible = cp1 > 0
        && cp1Age6 / cp1 >= CP1_AGE6_MIN_SHARE
        && (horsCp1Total === 0 || horsCp1Moins6 / horsCp1Total <= MOINS6_MAX_SHARE_HORS_CP1);
      if (!plausible) {
        console.warn('DREN age breakdown implausible: TNS/TNA hidden', { annee, cp1, cp1Age6, horsCp1Total, horsCp1Moins6 });
        return { eleves_6_10ans: null, nouveaux_cp1_6ans: null };
      }
      return { eleves_6_10ans: row.eleves_6_10ans, nouveaux_cp1_6ans: row.nouveaux_cp1_6ans };
    } catch (e) { console.error('DREN age breakdown unavailable', e); return {}; }
  }

  // Efficience de TOUTES les DRENs (23 points) — requêtes légères agrégées en JS
  async function getEfficienceDrens() {
    const safe = async (q: string) => {
      try { return (await client.queryObject(q)).rows as any[]; }
      catch (e) { console.error('getEfficienceDrens part', e); return [] as any[]; }
    };
    const qRes = `SELECT a1."CODE_DREN" AS code,
      COUNT(DISTINCT a1."CODE_ETAB") AS nbr_etab,
      SUM(${si('e1."T1_G"')}+${si('e1."T1_F"')}+${si('e1."T2_G"')}+${si('e1."T2_F"')}+${si('e1."T3_G"')}+${si('e1."T3_F"')}+${si('e1."T4_G"')}+${si('e1."T4_F"')}+${si('e1."T5_G"')}+${si('e1."T5_F"')}) AS nbr_eleve,
      SUM(${si('e1."T1_G_REDOUBLANT"')}+${si('e1."T2_G_REDOUBLANT"')}+${si('e1."T3_G_REDOUBLANT"')}+${si('e1."T4_G_REDOUBLANT"')}+${si('e1."T5_G_REDOUBLANT"')}) AS red_g,
      SUM(${si('e1."T1_F_REDOUBLANT"')}+${si('e1."T2_F_REDOUBLANT"')}+${si('e1."T3_F_REDOUBLANT"')}+${si('e1."T4_F_REDOUBLANT"')}+${si('e1."T5_F_REDOUBLANT"')}) AS red_f,
      SUM(${si('e1."T1_G"')}+${si('e1."T1_F"')}) AS eff_t1,
      SUM(${si('e1."T5_G"')}+${si('e1."T5_F"')}) AS eff_t5,
      COUNT(DISTINCT CASE WHEN a1."EST_ALIMENTE_EAU"='1' THEN a1."CODE_ETAB" END) AS etab_eau,
      COUNT(DISTINCT CASE WHEN a1."EST_ELECTRIFIE"='1' THEN a1."CODE_ETAB" END) AS etab_elec
      FROM fpe_a1 a1 LEFT JOIN fpe_e1 e1 ON e1."CODE_ETAB"=a1."CODE_ETAB" AND e1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND e1."SECTEUR"=a1."SECTEUR" AND e1."EXISTE_PRIMAIRE"=1
      WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."SECTEUR"=0 AND a1."EXISTE_PRIMAIRE"=1
      GROUP BY a1."CODE_DREN"`;
    const qPers = `SELECT a1."CODE_DREN" AS code, COUNT(*) AS pers_en_classe
      FROM fpe_a1 a1 JOIN fpe_p1 p1 ON p1."CODE_ETAB"=a1."CODE_ETAB" AND p1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE"
      WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."SECTEUR"=0 AND a1."EXISTE_PRIMAIRE"=1
        AND p1."NIVEAU_TENU_PRIMAIRE"='1' AND p1."CODE_STATUT" IN ('1','2','3','4')
      GROUP BY a1."CODE_DREN"`;
    const qNoms = `SELECT "CODE_DREN", "DREN" FROM v_dren ORDER BY "DREN"`;
    const [rRes, rPers, rNoms] = await Promise.all([safe(qRes), safe(qPers), safe(qNoms)]);
    if (!rNoms.length) return [];
    const idx = (rows: any[]) => Object.fromEntries(rows.map((r: any) => [String(r.code), r]));
    const res = idx(rRes), pers = idx(rPers);
    return rNoms.map((d: any) => {
      const k = String(d.CODE_DREN);
      const r = res[k] || {};
      return {
        DREN: d.DREN,
        CODE_DREN: d.CODE_DREN,
        nbr_etab: Number(r.nbr_etab || 0),
        nbr_eleve: Number(r.nbr_eleve || 0),
        red_g: Number(r.red_g || 0),
        red_f: Number(r.red_f || 0),
        eff_t1: Number(r.eff_t1 || 0),
        eff_t5: Number(r.eff_t5 || 0),
        etab_eau: Number(r.etab_eau || 0),
        etab_elec: Number(r.etab_elec || 0),
        pers_en_classe: Number(pers[k]?.pers_en_classe || 0),
      };
    }).filter((d: any) => d.nbr_eleve > 0);
  }

  // Agrège un périmètre (public ou privé) en une seule passe.
  async function collectSecteur(where: string, secteur: 0 | 1) {
    const [ressources, personnel, sections, places, cepe, caisse, manuels] = await Promise.all([
      getRessources(where, annee, secteur),
      getPersonnel(where, secteur),
      getSections(where, secteur),
      getPlaces(where, secteur),
      getCepe(where, secteur),
      getCaisseEcole(where, secteur),
      getManuels(where, secteur),
    ]);
    return { ressources, personnel, sections, places, cepe, caisse, manuels };
  }

  // Couverture fokontany : le dénominateur vient des limites administratives,
  // le numérateur des codes fokontany réellement portés par les EPP.
  async function getFokontany(where: string, code?: number) {
    try {
      // P_CODE est alphanumérique (ex. « MDG22203090008 ») : on compare les chiffres en texte.
      const drenNum = `NULLIF(regexp_replace(dren::text, '\\D', '', 'g'), '')::bigint`;
      const scope = code ? `WHERE ${drenNum}=${code}` : `WHERE ${drenNum}>0`;
      const exists = `EXISTS (SELECT 1 FROM shape_fokontany f WHERE ltrim(regexp_replace(f."P_CODE"::text, '\\D', '', 'g'), '0')=ltrim(regexp_replace(a1."CODE_FOKONTANY"::text, '\\D', '', 'g'), '0') ${code ? `AND NULLIF(regexp_replace(f.dren::text, '\\D', '', 'g'), '')::bigint=${code}` : ''})`;
      const [total, withSchool] = await Promise.all([
        client.queryObject(`SELECT COUNT(DISTINCT "P_CODE") AS fokontany FROM shape_fokontany ${scope}`),
        client.queryObject(`SELECT COUNT(DISTINCT a1."CODE_FOKONTANY") AS fokontany_ecole FROM fpe_a1 a1 WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."SECTEUR"=0 AND a1."EXISTE_PRIMAIRE"=1 ${where} AND ${exists}`),
      ]);
      const fokontany = Number((total.rows[0] as any)?.fokontany || 0);
      const fokontanyEcole = Number((withSchool.rows[0] as any)?.fokontany_ecole || 0);
      return {
        fokontany: fokontany > 0 ? fokontany : null,
        // Un 0 peut trahir un code fokontany non appariable : mieux vaut « — »
        // qu'un taux de couverture faussement nul.
        fokontany_ecole: fokontanyEcole > 0 ? fokontanyEcole : null,
      };
    } catch (e) { console.error('DREN fokontany coverage unavailable', e); return {}; }
  }

  const [drenPub, drenPriv, madaPub, efficience, efficienceDrens] = await Promise.all([
    collectSecteur(whereDren, 0), collectSecteur(whereDren, 1),
    collectSecteur(whereMada, 0),
    getEfficience(), getEfficienceDrens(),
  ]);

  async function getPopulation(code?: number) {
    // Do not apply the 2025 projection to other survey years.
    const imported = await popSource(client, annee);
    if (annee !== 2025 && !imported) return {};
    const POP = imported || 'population_2025';
    try {
      const ages = [6, 7, 8, 9, 10];
      const cast = (age: number) => `NULLIF(pop_${age}_ans::text, '')::numeric`;
      const q = `SELECT ${ages.map(age => `SUM(${cast(age)}) AS pop_${age}ans`).join(',')},
        SUM(${ages.map(cast).join('+')}) AS pop_6_10
        FROM ${POP} px WHERE ${code ? `code_dren=${code}` : 'TRUE'}`;
      return (await client.queryObject(q)).rows[0] || {};
    } catch (e) { console.error('DREN population unavailable', e); return {}; }
  }
  async function getNextYear(where: string, secteur: 0 | 1) {
    try { return { ressources: await getRessources(where, annee + 1, secteur) }; }
    catch (e) { console.error('DREN next-year flows unavailable', e); return {}; }
  }
  async function getPreviousYear(where: string, secteur: 0 | 1) {
    try { return { ressources: await getRessources(where, annee - 1, secteur) }; }
    catch (e) { console.error('DREN previous-year retention unavailable', e); return {}; }
  }
  async function getAllSectorPupils(where: string) {
    try {
      const pupils = [1,2,3,4,5].flatMap(k => ['G','F'].map(g => si(`e1."T${k}_${g}"`))).join('+');
      // TNS/TNA portent sur l'ensemble des secteurs, comme le TBS : les effectifs
      // par âge sont donc lus sans filtre de secteur.
      return (await client.queryObject(`SELECT SUM(${pupils}) AS nombre_eleves_tous_secteurs,
        NULLIF(SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${elevesAges('e1')} ELSE 0 END), 0) AS eleves_6_10ans,
        NULLIF(SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G_6ANS"')}+${si('e1."T1_F_6ANS"')}-${si('e1."T1_G_RED_6ANS"')}-${si('e1."T1_F_RED_6ANS"')} ELSE 0 END), 0) AS nouveaux_cp1_6ans,
        NULLIF(SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')}+${si('e1."T1_F"')}-${si('e1."T1_G_REDOUBLANT"')}-${si('e1."T1_F_REDOUBLANT"')} ELSE 0 END), 0) AS entrants_t1_tous_secteurs,
        NULLIF(SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_G"')}+${si('e1."T5_F"')} ELSE 0 END), 0) AS eff_t5_tous_secteurs,
        NULLIF(SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_G_REDOUBLANT"')}+${si('e1."T5_F_REDOUBLANT"')} ELSE 0 END), 0) AS red_t5_tous_secteurs
        FROM fpe_a1 a1 JOIN fpe_e1 e1 ON e1."CODE_ETAB"=a1."CODE_ETAB" AND e1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND e1."SECTEUR"=a1."SECTEUR" WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND e1."EXISTE_PRIMAIRE"=1 ${where}`)).rows[0] || {};
    } catch (e) { console.error('DREN all-sector enrolment unavailable', e); return {}; }
  }
  const [popDren, popMada, nextDren, nextMada, nextDrenPriv, previousDren, previousDrenPriv, previousMada, allDren, allMada, agesDren, agesMada, fokDren, fokMada] = await Promise.all([
    getPopulation(codeDren), getPopulation(), getNextYear(whereDren, 0), getNextYear(whereMada, 0),
    getNextYear(whereDren, 1), getPreviousYear(whereDren, 0), getPreviousYear(whereDren, 1), getPreviousYear(whereMada, 0),
    getAllSectorPupils(whereDren), getAllSectorPupils(whereMada),
    getAges(whereDren), getAges(whereMada),
    getFokontany(whereDren, codeDren), getFokontany(whereMada),
  ]);

  // ---- Indicateurs DREN primaire (fiche de commentaires TDB_DREN) ----
  // Calculés en sous-requêtes par établissement pour éviter les produits
  // cartésiens ; les R² utilisent regr_r2(Y, X) = COEFFICIENT.DETERMINATION.
  async function getPrimaireExtra(where: string, secteur: 0 | null, includeObservations = false) {
    const sect = secteur === null ? '1=1' : `a1."SECTEUR"=${secteur}`;
    const rawManual = (col: string) => `NULLIF(l1."${col}"::text, '')`;
    // Une quantité n'est calculée que si au moins une cellule source est renseignée.
    // Les NULL ne deviennent donc jamais, à eux seuls, un stock réel de zéro manuel.
    const T = (cols: string[]) => `CASE WHEN ${cols.map((c) => `${rawManual(c)} IS NOT NULL`).join(' OR ')} THEN ${cols.map((c) => `COALESCE(${rawManual(c)}::integer, 0)`).join('+')} END`;
    const eff = (grades: number[]) => grades.flatMap((k) => [si(`e1."T${k}_G"`), si(`e1."T${k}_F"`)]).join('+');
    const MAN: Record<string, string> = {
      mlg_12: T(['SERIES_VOLA_T1', 'MALAGASY_T1', 'SERIES_VOLA_T2', 'MALAGASY_T2']),
      mlg_3: T(['SERIES_VOLA_T3', 'MALAGASY_T3']),
      mlg_45: T(['SERIES_VOLA_T4', 'MALAGASY_T4', 'SERIES_VOLA_T5', 'MALAGASY_T5']),
      cal_12: T(['MATHS_T1', 'MATHS_T2']),
      cal_3: T(['MATHS_T3']),
      cal_45: T(['MATHS_T4', 'MATHS_T5']),
      fr_12: T(['FRANCAIS_T1', 'FRANCAIS_T2']),
      fr_3: T(['FRANCAIS_T3']),
      fr_45: T(['FRANCAIS_T4', 'FRANCAIS_T5']),
      autres_12: T(['RAKIBOLANA_T1', 'HISTOIRE_T1', 'GEOGRAPHIE_T1', 'SVT_T1', 'RAKIBOLANA_T2', 'HISTOIRE_T2', 'GEOGRAPHIE_T2', 'SVT_T2']),
      autres_3: T(['RAKIBOLANA_T3', 'HISTOIRE_T3', 'GEOGRAPHIE_T3', 'SVT_T3']),
      autres_45: T(['RAKIBOLANA_T4', 'HISTOIRE_T4', 'GEOGRAPHIE_T4', 'SVT_T4', 'RAKIBOLANA_T5', 'HISTOIRE_T5', 'GEOGRAPHIE_T5', 'SVT_T5']),
      autres: T([1, 2, 3, 4, 5].flatMap((k) => ['RAKIBOLANA', 'HISTOIRE', 'GEOGRAPHIE', 'SVT'].map((subject) => `${subject}_T${k}`))),
    };
    const EFF: Record<string, string> = { '12': eff([1, 2]), '3': eff([3]), '45': eff([4, 5]), tot: eff([1, 2, 3, 4, 5]) };
    const effKey = (k: string) => (k === 'autres' ? 'tot' : k.split('_')[1]);
    const normalizeDiploma = (col: string) => `regexp_replace(translate(upper(btrim(COALESCE(${col},''))), 'ÉÈÊËÀÂÄÎÏÔÖÙÛÜÇ', 'EEEEAAAIIOOUUUC'), '[^A-Z0-9]+', '', 'g')`;
    const dipA = normalizeDiploma('p1."DIPLOME_ACADEMIQUE"');
    const dipP = normalizeDiploma('p1."DIPLOME_PEDAGOGIQUE"');
    const personId = `COALESCE(
      NULLIF('M:' || btrim(p1."AGENT_ETAT_MATRICULE"::text), 'M:'),
      NULLIF('C:' || btrim(p1."CIN"::text), 'C:'),
      NULLIF('P:' || btrim(p1."PASSEPORT"::text), 'P:'),
      CASE WHEN NULLIF(btrim(p1."NOM_PRENOMS"::text), '') IS NULL THEN p1.ctid::text
        ELSE md5(concat_ws('|', p1."CODE_ETAB", upper(btrim(p1."NOM_PRENOMS"::text)), COALESCE(p1."DATE_NAISS"::text, ''))) END
    )`;
    const teacherPopulation = `p1."NIVEAU_TENU_PRIMAIRE"='1' AND p1."CODE_STATUT" IN ('1','2','3','4')`;
    const qualif = `${si('p1."EN_SALLE"')}=1 AND (${dipA} LIKE 'BEPC%' OR ${dipA} LIKE 'BACC%' OR ${dipA} ~ '^(LICENCE|MAITRISE|MASTER|DOCTORAT|DEA|DESS|INGENIEUR)')
      AND ${dipP}<>'' AND ${dipP} NOT IN ('AUTRES','AUTRE','MAITREEPSENS','MONITEUREPSANS')
      AND ${dipP} NOT LIKE '%EDUCATIONPRESCOLAIRE%'`;
    const safe = async (q: string) => { try { return (await client.queryObject(q)).rows[0] || {}; } catch (e) { console.error('DREN primaire extra', (e as Error).message); return {}; } };
    const qPers = `SELECT
        COUNT(DISTINCT CASE WHEN ${teacherPopulation} AND ${si('p1."EN_SALLE"')}=1 THEN ${personId} END) AS ens_classe,
        COUNT(DISTINCT CASE WHEN ${teacherPopulation} AND ${si('p1."EN_SALLE"')}=0 THEN ${personId} END) AS ens_non_classe,
        COUNT(DISTINCT CASE WHEN ${teacherPopulation} AND ${qualif} THEN ${personId} END) AS ens_qualifies,
        COUNT(DISTINCT CASE WHEN ${si('p1."EN_SALLE"')}=0 THEN ${personId} END) AS pers_admin
      FROM fpe_p1 p1 JOIN fpe_a1 a1 ON a1."CODE_ETAB"=p1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=p1."ANNEE_SCOLAIRE" AND a1."SECTEUR"=p1."SECTEUR"
      WHERE p1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND ${sect} ${where}`;
    const currentScope = `${secteur === null ? '1=1' : `c."SECTEUR"=${secteur}`} ${where.replace(/a1\./g, 'c.')}`;
    const qFerme = `SELECT COUNT(DISTINCT a1."CODE_ETAB") AS etab_ferme FROM fpe_a1 a1
      WHERE a1."ANNEE_SCOLAIRE"=${annee - 1} AND a1."EXISTE_PRIMAIRE"=1 AND ${sect} ${where}
      AND NOT EXISTS (SELECT 1 FROM fpe_a1 b WHERE b."CODE_ETAB"=a1."CODE_ETAB" AND b."ANNEE_SCOLAIRE"=${annee} AND b."EXISTE_PRIMAIRE"=1)
      AND EXISTS (SELECT 1 FROM fpe_a1 c WHERE c."ANNEE_SCOLAIRE"=${annee} AND ${currentScope})`;
    const observations = includeObservations ? `,
      COALESCE(jsonb_agg(jsonb_build_object(
        'code_etab', el.etab, 'nom_etab', el.nom_etab, 'eleves', el.e_tot, 'enseignants', ens.n,
        ${Object.keys(EFF).filter((k) => k !== 'tot').map((k) => `'eleves_${k}', el.e_${k}`).join(', ')},
        ${Object.keys(MAN).map((k) => `'manuel_${k}', man.m_${k}`).join(', ')}
      ) ORDER BY el.nom_etab, el.etab) FILTER (WHERE ens.etab IS NOT NULL OR man.etab IS NOT NULL), '[]'::jsonb) AS repartition` : '';
    const qEtab = `WITH el AS (
        SELECT a1."CODE_ETAB" AS etab, MAX(a1."NOM_ETAB") AS nom_etab, ${Object.entries(EFF).map(([k, v]) => `SUM(${v}) AS e_${k}`).join(', ')}
        FROM fpe_a1 a1 JOIN fpe_e1 e1 ON e1."CODE_ETAB"=a1."CODE_ETAB" AND e1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND e1."SECTEUR"=a1."SECTEUR"
        WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND ${sect} ${where} GROUP BY a1."CODE_ETAB"),
      ens AS (
        SELECT p1."CODE_ETAB" AS etab, COUNT(DISTINCT ${personId}) AS n FROM fpe_p1 p1 JOIN fpe_a1 a1 ON a1."CODE_ETAB"=p1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=p1."ANNEE_SCOLAIRE" AND a1."SECTEUR"=p1."SECTEUR"
        WHERE p1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND ${sect} ${where}
          AND ${teacherPopulation} AND ${si('p1."EN_SALLE"')}=1 GROUP BY p1."CODE_ETAB"),
      man AS (
        SELECT l1."CODE_ETAB" AS etab, ${Object.entries(MAN).map(([k, v]) => `SUM(${v}) AS m_${k}`).join(', ')}
        FROM fpe_l1 l1 JOIN fpe_a1 a1 ON a1."CODE_ETAB"=l1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=l1."ANNEE_SCOLAIRE" AND a1."SECTEUR"=l1."SECTEUR"
        WHERE l1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND ${sect} ${where} GROUP BY l1."CODE_ETAB")
      SELECT SUM(el.e_tot) AS eleves, ${Object.keys(EFF).filter((k) => k !== 'tot').map((k) => `SUM(el.e_${k}) AS eleves_${k}`).join(', ')},
        regr_r2(ens.n::float8, el.e_tot::float8) AS r2_enseignants,
        ${Object.keys(MAN).map((k) => `SUM(man.m_${k}) AS manuel_${k}, regr_r2(man.m_${k}::float8, el.e_${effKey(k)}::float8) AS r2_manuel_${k}`).join(',\n        ')}${observations}
      FROM el LEFT JOIN ens ON ens.etab=el.etab LEFT JOIN man ON man.etab=el.etab`;
    const [pers, ferme, etab] = await Promise.all([safe(qPers), safe(qFerme), safe(qEtab)]);
    return { ...pers, ...ferme, ...etab };
  }
  const [extraDrenPub, extraDrenEns, extraMadaPub, extraMadaEns] = await Promise.all([
    getPrimaireExtra(whereDren, 0, true), getPrimaireExtra(whereDren, null),
    getPrimaireExtra(whereMada, 0), getPrimaireExtra(whereMada, null),
  ]);

  const [namesResult, adminCountsResult] = await Promise.all([
    client.queryObject(`SELECT "DREN" FROM v_dren WHERE "CODE_DREN"=${codeDren}`),
    client.queryObject(`SELECT
      COUNT(DISTINCT "CODE_CISCO") AS nbr_cisco,
      COUNT(DISTINCT "CODE_ZAP") AS nbr_zap
      FROM fpe_a1
      WHERE "ANNEE_SCOLAIRE"=${annee} AND "CODE_DREN"=${codeDren} AND "SECTEUR"=0 AND "EXISTE_PRIMAIRE"=1`),
  ]);
  const names = namesResult.rows[0] || { DREN: '' };
  const adminCounts = adminCountsResult.rows[0] || {};

  const spread = (s: any) => ({ ressources: s.ressources, personnel: s.personnel, sections: s.sections, places: s.places, cepe: s.cepe, caisse: s.caisse, manuels: s.manuels });
  return {
    version: VERSION, names, annee,
    dren: { population: popDren, annee_suivante: nextDren, annee_precedente: previousDren, ...allDren, ...agesDren, ...spread(drenPub), ressources: { ...drenPub.ressources, ...adminCounts, ...fokDren } },
    dren_prive: { annee_suivante: nextDrenPriv, annee_precedente: previousDrenPriv, ...spread(drenPriv) },
    mada: { population: popMada, annee_suivante: nextMada, annee_precedente: previousMada, ...allMada, ...agesMada, ...spread(madaPub), ressources: { ...madaPub.ressources, ...fokMada } },
    efficience,
    efficienceDrens,
    primaire_extra: { dren: { public: extraDrenPub, ensemble: extraDrenEns }, mada: { public: extraMadaPub, ensemble: extraMadaEns } },
  };
}

// ============ TDB CISCO ============

async function executeTdbCiscoData(client: Client, codeCisco: number, codeDren: number, annee: number) {
  const whereCisco = `AND a1."CODE_CISCO" = ${codeCisco}`;
  const whereDren = `AND a1."CODE_DREN" = ${codeDren}`;
  const whereMada = '';

  async function getRessources(where: string) {
    // fpe_e1: SECTEUR=integer, EXISTE_PRIMAIRE=integer, T*_F/T*_G=varchar
    const q = `
      SELECT 
        COUNT(DISTINCT CASE WHEN a1."EXISTE_PRIMAIRE"=1 THEN a1."CODE_ETAB" END) AS nbr_etab,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN 
          ${si('e1."T1_G"')}+${si('e1."T1_F"')}+${si('e1."T2_G"')}+${si('e1."T2_F"')}+
          ${si('e1."T3_G"')}+${si('e1."T3_F"')}+${si('e1."T4_G"')}+${si('e1."T4_F"')}+
          ${si('e1."T5_G"')}+${si('e1."T5_F"')} ELSE 0 END) AS nbr_eleve,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN 
          ${si('e1."T1_G"')}+${si('e1."T2_G"')}+${si('e1."T3_G"')}+${si('e1."T4_G"')}+${si('e1."T5_G"')} ELSE 0 END) AS nbr_eleve_g,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN 
          ${si('e1."T1_F"')}+${si('e1."T2_F"')}+${si('e1."T3_F"')}+${si('e1."T4_F"')}+${si('e1."T5_F"')} ELSE 0 END) AS nbr_eleve_f,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G_REDOUBLANT"')}+${si('e1."T1_F_REDOUBLANT"')} ELSE 0 END) AS red_t1,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T2_G_REDOUBLANT"')}+${si('e1."T2_F_REDOUBLANT"')} ELSE 0 END) AS red_t2,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T3_G_REDOUBLANT"')}+${si('e1."T3_F_REDOUBLANT"')} ELSE 0 END) AS red_t3,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T4_G_REDOUBLANT"')}+${si('e1."T4_F_REDOUBLANT"')} ELSE 0 END) AS red_t4,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_G_REDOUBLANT"')}+${si('e1."T5_F_REDOUBLANT"')} ELSE 0 END) AS red_t5,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN 
          ${si('e1."T1_G_REDOUBLANT"')}+${si('e1."T2_G_REDOUBLANT"')}+${si('e1."T3_G_REDOUBLANT"')}+
          ${si('e1."T4_G_REDOUBLANT"')}+${si('e1."T5_G_REDOUBLANT"')} ELSE 0 END) AS red_g,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN 
          ${si('e1."T1_F_REDOUBLANT"')}+${si('e1."T2_F_REDOUBLANT"')}+${si('e1."T3_F_REDOUBLANT"')}+
          ${si('e1."T4_F_REDOUBLANT"')}+${si('e1."T5_F_REDOUBLANT"')} ELSE 0 END) AS red_f,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')}+${si('e1."T1_F"')} ELSE 0 END) AS eff_t1,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T2_G"')}+${si('e1."T2_F"')} ELSE 0 END) AS eff_t2,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T3_G"')}+${si('e1."T3_F"')} ELSE 0 END) AS eff_t3,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T4_G"')}+${si('e1."T4_F"')} ELSE 0 END) AS eff_t4,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_G"')}+${si('e1."T5_F"')} ELSE 0 END) AS eff_t5,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')} ELSE 0 END) AS eff_t1_g,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_F"')} ELSE 0 END) AS eff_t1_f,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_G"')} ELSE 0 END) AS eff_t5_g,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_F"')} ELSE 0 END) AS eff_t5_f,
        COUNT(DISTINCT CASE WHEN a1."EXISTE_PRIMAIRE"=1 AND a1."EST_ALIMENTE_EAU"='1' THEN a1."CODE_ETAB" END) AS etab_eau,
        COUNT(DISTINCT CASE WHEN a1."EXISTE_PRIMAIRE"=1 AND a1."EST_ELECTRIFIE"='1' THEN a1."CODE_ETAB" END) AS etab_elec,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN 
          ${si('e1."T1_G_2KM"')}+${si('e1."T1_F_2KM"')}+${si('e1."T2_G_2KM"')}+${si('e1."T2_F_2KM"')}+
          ${si('e1."T3_G_2KM"')}+${si('e1."T3_F_2KM"')}+${si('e1."T4_G_2KM"')}+${si('e1."T4_F_2KM"')}+
          ${si('e1."T5_G_2KM"')}+${si('e1."T5_F_2KM"')} ELSE 0 END) AS eleve_2km,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 AND (${si('e1."T5_G"')}+${si('e1."T5_F"')}) > 0 THEN 1 ELSE 0 END) AS ecole_continue
      FROM fpe_a1 a1
      LEFT JOIN fpe_e1 e1 ON e1."CODE_ETAB" = a1."CODE_ETAB" AND e1."ANNEE_SCOLAIRE" = a1."ANNEE_SCOLAIRE" AND e1."SECTEUR" = a1."SECTEUR"
      WHERE a1."ANNEE_SCOLAIRE" = ${annee} AND a1."SECTEUR" = 0 AND a1."EXISTE_PRIMAIRE" = 1 ${where}
    `;
    return (await client.queryObject(q)).rows[0] || {};
  }

  async function getPersonnel(where: string) {
    const q = `
      SELECT 
        SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2','3','4') THEN 1 ELSE 0 END) AS nbr_pers,
        SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2','3','4') AND ${si('p1."EN_SALLE"')} = 1 THEN 1 ELSE 0 END) AS pers_en_classe,
        SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2') THEN 1 ELSE 0 END) AS fonctionnaire,
        SUM(CASE WHEN p1."CODE_STATUT" = '3' THEN 1 ELSE 0 END) AS sub,
        SUM(CASE WHEN p1."CODE_STATUT" = '4' THEN 1 ELSE 0 END) AS non_sub,
        SUM(CASE WHEN COALESCE(p1."DIPLOME_PEDAGOGIQUE",'') = '' THEN 1 ELSE 0 END) AS sans_diplome_ped
      FROM fpe_p1 p1
      INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB" = p1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE" = p1."ANNEE_SCOLAIRE"
      WHERE p1."ANNEE_SCOLAIRE" = ${annee} AND a1."EXISTE_PRIMAIRE" = 1 AND a1."SECTEUR" = 0 
        AND p1."NIVEAU_TENU_PRIMAIRE" = '1' ${where}
    `;
    return (await client.queryObject(q)).rows[0] || {};
  }

  async function getSections(where: string) {
    try {
      const q = `
        SELECT 
          SUM(${si('g1."T1_SECTION"')}+${si('g1."T2_SECTION"')}+${si('g1."T3_SECTION"')}+${si('g1."T4_SECTION"')}+${si('g1."T5_SECTION"')}) AS nbr_section,
          SUM(${si('j1."SDC_PRIMAIRE_BON_ETAT"')}+${si('j1."SDC_PRIMAIRE_MAUVAIS_ETAT"')}) AS nbr_sdc
        FROM fpe_a1 a1
        LEFT JOIN fpe_g1 g1 ON g1."CODE_ETAB"=a1."CODE_ETAB" AND g1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND g1."SECTEUR"=a1."SECTEUR"
        LEFT JOIN fpe_j1 j1 ON j1."CODE_ETAB"=a1."CODE_ETAB" AND j1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND j1."SECTEUR"=a1."SECTEUR"
        WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND a1."SECTEUR"=0 ${where}
      `;
      return (await client.queryObject(q)).rows[0] || {};
    } catch(e) { console.error('getSections error:', e); return { nbr_section: 0, nbr_sdc: 0 }; }
  }

  async function getPlaces(where: string) {
    try {
      const q = `
        SELECT 
          SUM(
            (${si('k1."PRIMAIRE_TABLES_BANCS_1PL_BON_ETAT"')} + ${si('k1."PRIMAIRE_TABLES_BANCS_1PL_MAUVAIS_ETAT"')}) +
            (${si('k1."PRIMAIRE_TABLES_BANCS_2PL_BON_ETAT"')} + ${si('k1."PRIMAIRE_TABLES_BANCS_2PL_MAUVAIS_ETAT"')})*2 +
            (${si('k1."PRIMAIRE_TABLES_BANCS_3PL_BON_ETAT"')} + ${si('k1."PRIMAIRE_TABLES_BANCS_3PL_MAUVAIS_ETAT"')})*3 +
            (${si('k1."PRIMAIRE_TABLES_BANCS_4PL_BON_ETAT"')} + ${si('k1."PRIMAIRE_TABLES_BANCS_4PL_MAUVAIS_ETAT"')})*4 +
            (${si('k1."PRIMAIRE_TABLES_BANCS_5PL_PLUS_BON_ETAT"')} + ${si('k1."PRIMAIRE_TABLES_BANCS_5PL_PLUS_MAUVAIS_ETAT"')})*5
          ) AS places_assises,
          SUM(${si('j2."WC_LATRINES_COMMUNES_BON_ETAT"')}+${si('j2."WC_LATRINES_COMMUNES_MAUVAIS_ETAT"')}+
              ${si('j2."WC_LATRINES_FILLES_BON_ETAT"')}+${si('j2."WC_LATRINES_FILLES_MAUVAIS_ETAT"')}+
              ${si('j2."WC_LATRINES_GARCONS_BON_ETAT"')}+${si('j2."WC_LATRINES_GARCONS_MAUVAIS_ETAT"')}) AS latrines,
          SUM(${si('j2."WC_LATRINES_FILLES_BON_ETAT"')}+${si('j2."WC_LATRINES_FILLES_MAUVAIS_ETAT"')}) AS latrines_fille
        FROM fpe_a1 a1
        LEFT JOIN fpe_k1 k1 ON k1."CODE_ETAB"=a1."CODE_ETAB" AND k1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND k1."SECTEUR"=a1."SECTEUR"
        LEFT JOIN fpe_j2 j2 ON j2."CODE_ETAB"=a1."CODE_ETAB" AND j2."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND j2."SECTEUR"=a1."SECTEUR"
        WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND a1."SECTEUR"=0 ${where}
      `;
      return (await client.queryObject(q)).rows[0] || {};
    } catch(e) { console.error('getPlaces error:', e); return { places_assises: 0, latrines: 0, latrines_fille: 0 }; }
  }

  async function getCepe(where: string, secteur: 0 | 1 | null = 0) {
    try {
      // Use examen_cepe table exclusively - it has per-school aggregated data
      // Weighted averages: SUM(score * Nbre) / SUM(Nbre)
      // Note >= 10: SUM(xxx_sup_10) / SUM(Nbre) * 100
      const q = `
        SELECT 
          SUM(COALESCE(c."Nbre",0)) AS total_candidats,
          SUM(COALESCE(c."nbrG",0)) AS nbr_g,
          SUM(COALESCE(c."nbrF",0)) AS nbr_f,
          SUM(COALESCE(c."admisG",0)) AS admis_g,
          SUM(COALESCE(c."admisF",0)) AS admis_f,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."mlg" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_mlg,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."ml_fahazoana_lahatsoratra" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_mlg_fahazoana,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."ml_fitsipika" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_mlg_fitsipika,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."ml_fanazarana_hanoratra" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_mlg_fanazarana,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."frs" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_frs,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."fr_comprehension" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_frs_comprehension,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."fr_grammaire" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_frs_grammaire,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."fr_expression_ecrite" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_frs_expression,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."operation" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_mths_operation,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."probleme" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_mths_probleme,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM((COALESCE(c."operation",0)+COALESCE(c."probleme",0))/2.0 * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_mths,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."moyenne" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_total,
          SUM(COALESCE(c."malagasy_sup_10",0)) AS mlg_sup10,
          SUM(COALESCE(c."malagasy_compo_sup_10",0)) AS mlg_compo_sup10,
          SUM(COALESCE(c."malagasy_gram_sup_10",0)) AS mlg_gram_sup10,
          SUM(COALESCE(c."malagasy_exp_10",0)) AS mlg_exp_sup10,
          SUM(COALESCE(c."francais_sup_10",0)) AS frs_sup10,
          SUM(COALESCE(c."francais_compo_sup_10",0)) AS frs_compo_sup10,
          SUM(COALESCE(c."francais_gram_sup_10",0)) AS frs_gram_sup10,
          SUM(COALESCE(c."francais_exp_10",0)) AS frs_exp_sup10,
          SUM(COALESCE(c."math_sup_10",0)) AS mths_sup10,
          SUM(COALESCE(c."op_sup_10",0)) AS op_sup10,
          SUM(COALESCE(c."probleme_sup_10",0)) AS prob_sup10,
          SUM(COALESCE(c."autres_sup_10",0)) AS autres_sup10
        FROM examen_cepe c
        INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB" = c."code_etab" AND a1."ANNEE_SCOLAIRE" = c."id_annee_scolaire"
        WHERE c."id_annee_scolaire" = ${annee} AND a1."SECTEUR" = 0 ${where}
      `;
      return (await client.queryObject(q)).rows[0] || {};
    } catch(e) { console.error('getCepe error:', e); return {}; }
  }

  async function getCaisseEcole(where: string) {
    try {
      const q = `
        SELECT 
          SUM(COALESCE(ce."FCE",0)) AS total_fce,
          SUM(COALESCE(ce."TOTAL_A_DOTER",0)) AS total_a_doter
        FROM ${CE_SRC} ce
        INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB" = ce."CODE_ETAB" AND a1."ANNEE_SCOLAIRE" = ${annee}
        WHERE ce."ANNEE_SCOLAIRE" = (SELECT MAX("ANNEE_SCOLAIRE") FROM ${CE_SRC} cx WHERE "ANNEE_SCOLAIRE"<=${annee}) AND a1."EXISTE_PRIMAIRE" = 1 ${where}
      `;
      return (await client.queryObject(q)).rows[0] || {};
    } catch(e) { console.error('getCaisseEcole error:', e); return {}; }
  }

  async function getManuels(where: string) {
    try {
      const q = `
        SELECT 
          SUM(${si('l1."MALAGASY_T1"')}+${si('l1."MALAGASY_T2"')}+${si('l1."MALAGASY_T3"')}+${si('l1."MALAGASY_T4"')}+${si('l1."MALAGASY_T5"')}) AS malagasy,
          SUM(${si('l1."MATHS_T1"')}+${si('l1."MATHS_T2"')}+${si('l1."MATHS_T3"')}+${si('l1."MATHS_T4"')}+${si('l1."MATHS_T5"')}) AS maths,
          SUM(${si('l1."FRANCAIS_T1"')}+${si('l1."FRANCAIS_T2"')}+${si('l1."FRANCAIS_T3"')}+${si('l1."FRANCAIS_T4"')}+${si('l1."FRANCAIS_T5"')}) AS francais
        FROM fpe_l1 l1
        INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB"=l1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=l1."ANNEE_SCOLAIRE" AND l1."SECTEUR"=a1."SECTEUR"
        WHERE l1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND a1."SECTEUR"=0 ${where}
      `;
      return (await client.queryObject(q)).rows[0] || {};
    } catch(e) { console.error('getManuels error:', e); return {}; }
  }

  async function getRessourcesFin(where: string) {
    try {
      const q = `
        SELECT 
          0 AS fram,
          SUM(COALESCE(ce."FCE",0)) AS subvention,
          0 AS autres,
          SUM(COALESCE(ce."FCE",0)) AS total,
          SUM(COALESCE(ce."TOTAL_A_DOTER",0)) AS total_a_doter
        FROM ${CE_SRC} ce
        INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB"=ce."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=${annee}
        WHERE ce."ANNEE_SCOLAIRE"=(SELECT MAX("ANNEE_SCOLAIRE") FROM ${CE_SRC} cx WHERE "ANNEE_SCOLAIRE"<=${annee}) AND a1."EXISTE_PRIMAIRE"=1 AND a1."SECTEUR"=0 ${where}
      `;

      return (await client.queryObject(q)).rows[0] || {};
    } catch(e) { console.error('getRessourcesFin error:', e); return {}; }
  }

  // Population du nuage d'efficience : les CISCO de la DREN.
  async function getEfficience() {
    try {
      const eleves = ['T1', 'T2', 'T3', 'T4', 'T5']
        .flatMap((t) => ['G', 'F'].map((g) => si(`e1."${t}_${g}"`)))
        .join('+');
      const redG = ['T1', 'T2', 'T3', 'T4', 'T5'].map((t) => si(`e1."${t}_G_REDOUBLANT"`)).join('+');
      const redF = ['T1', 'T2', 'T3', 'T4', 'T5'].map((t) => si(`e1."${t}_F_REDOUBLANT"`)).join('+');
      const schoolWhere = `a1."CODE_CISCO"=z."CODE_CISCO" AND a1."ANNEE_SCOLAIRE"=${annee} AND a1."SECTEUR"=0 AND a1."EXISTE_PRIMAIRE"=1`;
      const q = `
        SELECT z."CISCO", z."CODE_CISCO",
          (SELECT COUNT(DISTINCT a1."CODE_ETAB") FROM fpe_a1 a1 WHERE ${schoolWhere}) AS nbr_etab,
          (SELECT SUM(${eleves}) FROM fpe_e1 e1 JOIN fpe_a1 a1 ON a1."CODE_ETAB"=e1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=e1."ANNEE_SCOLAIRE" AND a1."SECTEUR"=e1."SECTEUR"
            WHERE ${schoolWhere}) AS nbr_eleve,
          (SELECT SUM(${redG}) FROM fpe_e1 e1 JOIN fpe_a1 a1 ON a1."CODE_ETAB"=e1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=e1."ANNEE_SCOLAIRE" AND a1."SECTEUR"=e1."SECTEUR"
            WHERE ${schoolWhere}) AS red_g,
          (SELECT SUM(${redF}) FROM fpe_e1 e1 JOIN fpe_a1 a1 ON a1."CODE_ETAB"=e1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=e1."ANNEE_SCOLAIRE" AND a1."SECTEUR"=e1."SECTEUR"
            WHERE ${schoolWhere}) AS red_f,
          (SELECT SUM(${si('e1."T1_G"')}+${si('e1."T1_F"')}) FROM fpe_e1 e1 JOIN fpe_a1 a1 ON a1."CODE_ETAB"=e1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=e1."ANNEE_SCOLAIRE" AND a1."SECTEUR"=e1."SECTEUR"
            WHERE ${schoolWhere}) AS eff_t1,
          (SELECT SUM(${si('e1."T5_G"')}+${si('e1."T5_F"')}) FROM fpe_e1 e1 JOIN fpe_a1 a1 ON a1."CODE_ETAB"=e1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=e1."ANNEE_SCOLAIRE" AND a1."SECTEUR"=e1."SECTEUR"
            WHERE ${schoolWhere}) AS eff_t5,
          (SELECT COUNT(*) FROM fpe_p1 p1 JOIN fpe_a1 a1 ON a1."CODE_ETAB"=p1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=p1."ANNEE_SCOLAIRE"
            WHERE ${schoolWhere} AND p1."NIVEAU_TENU_PRIMAIRE"='1' AND p1."CODE_STATUT" IN ('1','2','3','4') AND ${si('p1."EN_SALLE"')}=1) AS pers_en_classe,
          (SELECT COUNT(DISTINCT a1."CODE_ETAB") FROM fpe_a1 a1 WHERE ${schoolWhere} AND a1."EST_ALIMENTE_EAU"='1') AS etab_eau,
          (SELECT COUNT(DISTINCT a1."CODE_ETAB") FROM fpe_a1 a1 WHERE ${schoolWhere} AND a1."EST_ELECTRIFIE"='1') AS etab_elec,
          (SELECT SUM(COALESCE(c."admisG",0)+COALESCE(c."admisF",0)) FROM examen_cepe c JOIN fpe_a1 a1 ON a1."CODE_ETAB"=c."code_etab" AND a1."ANNEE_SCOLAIRE"=c."id_annee_scolaire"
            WHERE ${schoolWhere}) AS admis,
          (SELECT SUM(COALESCE(c."Nbre",0)) FROM examen_cepe c JOIN fpe_a1 a1 ON a1."CODE_ETAB"=c."code_etab" AND a1."ANNEE_SCOLAIRE"=c."id_annee_scolaire"
            WHERE ${schoolWhere}) AS inscrits_cepe
        FROM v_cisco z
        WHERE z."CODE_DREN" = ${codeDren}
        ORDER BY z."CISCO"
      `;
      return (await client.queryObject(q)).rows || [];
    } catch(e) { console.error('cisco getEfficience error:', e); return []; }
  }

  const [
    resCisco, resDren, resMada,
    persCisco, persDren, persMada,
    secCisco, secDren, secMada,
    plCisco, plDren, plMada,
    cepeCisco, cepeDren, cepeMada,
    ceCisco, ceDren, ceMada,
    manCisco, manDren, manMada,
    rfCisco, rfDren, rfMada, efficience
  ] = await Promise.all([
    getRessources(whereCisco), getRessources(whereDren), getRessources(whereMada),
    getPersonnel(whereCisco), getPersonnel(whereDren), getPersonnel(whereMada),
    getSections(whereCisco), getSections(whereDren), getSections(whereMada),
    getPlaces(whereCisco), getPlaces(whereDren), getPlaces(whereMada),
    getCepe(whereCisco), getCepe(whereDren), getCepe(whereMada),
    getCaisseEcole(whereCisco), getCaisseEcole(whereDren), getCaisseEcole(whereMada),
    getManuels(whereCisco), getManuels(whereDren), getManuels(whereMada),
    getRessourcesFin(whereCisco), getRessourcesFin(whereDren), getRessourcesFin(whereMada),
    getEfficience(),
  ]);

  const namesResult = await client.queryObject(`
    SELECT c."CISCO", d."DREN" 
    FROM v_cisco c 
    INNER JOIN v_dren d ON d."CODE_DREN" = c."CODE_DREN" 
    WHERE c."CODE_CISCO" = ${codeCisco}
  `);
  const names = namesResult.rows[0] || { CISCO: '', DREN: '' };

  return {
    version: VERSION,
    names,
    annee,
    cisco: { ressources: resCisco, personnel: persCisco, sections: secCisco, places: plCisco, cepe: cepeCisco, caisse: ceCisco, manuels: manCisco, finances: rfCisco },
    dren: { ressources: resDren, personnel: persDren, sections: secDren, places: plDren, cepe: cepeDren, caisse: ceDren, manuels: manDren, finances: rfDren },
    mada: { ressources: resMada, personnel: persMada, sections: secMada, places: plMada, cepe: cepeMada, caisse: ceMada, manuels: manMada, finances: rfMada },
    efficience,
  };
}

// ============ TDB ZAP ============
async function executeTdbZapData(client: Client, codeZap: number, codeCisco: number, codeDren: number, annee: number) {
  // ZAP level: filter by CODE_ZAP; compare with CISCO and DREN
  const whereZap = `AND a1."CODE_ZAP" = ${codeZap}`;
  const whereCisco = `AND a1."CODE_CISCO" = ${codeCisco}`;
  const whereDren = `AND a1."CODE_DREN" = ${codeDren}`;

  // Reuse the same query functions from executeTdbCiscoData
  async function getRessources(where: string) {
    const q = `
      SELECT 
        COUNT(DISTINCT CASE WHEN a1."EXISTE_PRIMAIRE"=1 THEN a1."CODE_ETAB" END) AS nbr_etab,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN 
          ${si('e1."T1_G"')}+${si('e1."T1_F"')}+${si('e1."T2_G"')}+${si('e1."T2_F"')}+
          ${si('e1."T3_G"')}+${si('e1."T3_F"')}+${si('e1."T4_G"')}+${si('e1."T4_F"')}+
          ${si('e1."T5_G"')}+${si('e1."T5_F"')} ELSE 0 END) AS nbr_eleve,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN 
          ${si('e1."T1_G"')}+${si('e1."T2_G"')}+${si('e1."T3_G"')}+${si('e1."T4_G"')}+${si('e1."T5_G"')} ELSE 0 END) AS nbr_eleve_g,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN 
          ${si('e1."T1_F"')}+${si('e1."T2_F"')}+${si('e1."T3_F"')}+${si('e1."T4_F"')}+${si('e1."T5_F"')} ELSE 0 END) AS nbr_eleve_f,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G_REDOUBLANT"')}+${si('e1."T1_F_REDOUBLANT"')} ELSE 0 END) AS red_t1,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T2_G_REDOUBLANT"')}+${si('e1."T2_F_REDOUBLANT"')} ELSE 0 END) AS red_t2,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T3_G_REDOUBLANT"')}+${si('e1."T3_F_REDOUBLANT"')} ELSE 0 END) AS red_t3,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T4_G_REDOUBLANT"')}+${si('e1."T4_F_REDOUBLANT"')} ELSE 0 END) AS red_t4,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_G_REDOUBLANT"')}+${si('e1."T5_F_REDOUBLANT"')} ELSE 0 END) AS red_t5,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN 
          ${si('e1."T1_G_REDOUBLANT"')}+${si('e1."T2_G_REDOUBLANT"')}+${si('e1."T3_G_REDOUBLANT"')}+
          ${si('e1."T4_G_REDOUBLANT"')}+${si('e1."T5_G_REDOUBLANT"')} ELSE 0 END) AS red_g,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN 
          ${si('e1."T1_F_REDOUBLANT"')}+${si('e1."T2_F_REDOUBLANT"')}+${si('e1."T3_F_REDOUBLANT"')}+
          ${si('e1."T4_F_REDOUBLANT"')}+${si('e1."T5_F_REDOUBLANT"')} ELSE 0 END) AS red_f,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')}+${si('e1."T1_F"')} ELSE 0 END) AS eff_t1,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T2_G"')}+${si('e1."T2_F"')} ELSE 0 END) AS eff_t2,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T3_G"')}+${si('e1."T3_F"')} ELSE 0 END) AS eff_t3,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T4_G"')}+${si('e1."T4_F"')} ELSE 0 END) AS eff_t4,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_G"')}+${si('e1."T5_F"')} ELSE 0 END) AS eff_t5,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')} ELSE 0 END) AS eff_t1_g,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_F"')} ELSE 0 END) AS eff_t1_f,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_G"')} ELSE 0 END) AS eff_t5_g,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_F"')} ELSE 0 END) AS eff_t5_f,
        COUNT(DISTINCT CASE WHEN a1."EXISTE_PRIMAIRE"=1 AND a1."EST_ALIMENTE_EAU"='1' THEN a1."CODE_ETAB" END) AS etab_eau,
        COUNT(DISTINCT CASE WHEN a1."EXISTE_PRIMAIRE"=1 AND a1."EST_ELECTRIFIE"='1' THEN a1."CODE_ETAB" END) AS etab_elec,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN 
          ${si('e1."T1_G_2KM"')}+${si('e1."T1_F_2KM"')}+${si('e1."T2_G_2KM"')}+${si('e1."T2_F_2KM"')}+
          ${si('e1."T3_G_2KM"')}+${si('e1."T3_F_2KM"')}+${si('e1."T4_G_2KM"')}+${si('e1."T4_F_2KM"')}+
          ${si('e1."T5_G_2KM"')}+${si('e1."T5_F_2KM"')} ELSE 0 END) AS eleve_2km,
        SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 AND (${si('e1."T5_G"')}+${si('e1."T5_F"')}) > 0 THEN 1 ELSE 0 END) AS ecole_continue
      FROM fpe_a1 a1
      LEFT JOIN fpe_e1 e1 ON e1."CODE_ETAB" = a1."CODE_ETAB" AND e1."ANNEE_SCOLAIRE" = a1."ANNEE_SCOLAIRE" AND e1."SECTEUR" = a1."SECTEUR"
      WHERE a1."ANNEE_SCOLAIRE" = ${annee} AND a1."SECTEUR" = 0 AND a1."EXISTE_PRIMAIRE" = 1 ${where}
    `;
    return (await client.queryObject(q)).rows[0] || {};
  }

  async function getPersonnel(where: string) {
    const q = `
      SELECT 
        SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2','3','4') THEN 1 ELSE 0 END) AS nbr_pers,
        SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2','3','4') AND ${si('p1."EN_SALLE"')} = 1 THEN 1 ELSE 0 END) AS pers_en_classe,
        SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2') THEN 1 ELSE 0 END) AS fonctionnaire,
        SUM(CASE WHEN p1."CODE_STATUT" = '3' THEN 1 ELSE 0 END) AS sub,
        SUM(CASE WHEN p1."CODE_STATUT" = '4' THEN 1 ELSE 0 END) AS non_sub,
        SUM(CASE WHEN COALESCE(p1."DIPLOME_PEDAGOGIQUE",'') = '' THEN 1 ELSE 0 END) AS sans_diplome_ped
      FROM fpe_p1 p1
      INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB" = p1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE" = p1."ANNEE_SCOLAIRE"
      WHERE p1."ANNEE_SCOLAIRE" = ${annee} AND a1."EXISTE_PRIMAIRE" = 1 AND a1."SECTEUR" = 0 
        AND p1."NIVEAU_TENU_PRIMAIRE" = '1' ${where}
    `;
    return (await client.queryObject(q)).rows[0] || {};
  }

  async function getSections(where: string) {
    try {
      const q = `
        SELECT 
          SUM(${si('g1."T1_SECTION"')}+${si('g1."T2_SECTION"')}+${si('g1."T3_SECTION"')}+${si('g1."T4_SECTION"')}+${si('g1."T5_SECTION"')}) AS nbr_section,
          SUM(${si('j1."SDC_PRIMAIRE_BON_ETAT"')}+${si('j1."SDC_PRIMAIRE_MAUVAIS_ETAT"')}) AS nbr_sdc
        FROM fpe_a1 a1
        LEFT JOIN fpe_g1 g1 ON g1."CODE_ETAB"=a1."CODE_ETAB" AND g1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND g1."SECTEUR"=a1."SECTEUR"
        LEFT JOIN fpe_j1 j1 ON j1."CODE_ETAB"=a1."CODE_ETAB" AND j1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND j1."SECTEUR"=a1."SECTEUR"
        WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND a1."SECTEUR"=0 ${where}
      `;
      return (await client.queryObject(q)).rows[0] || {};
    } catch(e) { console.error('getSections error:', e); return { nbr_section: 0, nbr_sdc: 0 }; }
  }

  async function getPlaces(where: string) {
    try {
      const q = `
        SELECT 
          SUM(
            (${si('k1."PRIMAIRE_TABLES_BANCS_1PL_BON_ETAT"')} + ${si('k1."PRIMAIRE_TABLES_BANCS_1PL_MAUVAIS_ETAT"')}) +
            (${si('k1."PRIMAIRE_TABLES_BANCS_2PL_BON_ETAT"')} + ${si('k1."PRIMAIRE_TABLES_BANCS_2PL_MAUVAIS_ETAT"')})*2 +
            (${si('k1."PRIMAIRE_TABLES_BANCS_3PL_BON_ETAT"')} + ${si('k1."PRIMAIRE_TABLES_BANCS_3PL_MAUVAIS_ETAT"')})*3 +
            (${si('k1."PRIMAIRE_TABLES_BANCS_4PL_BON_ETAT"')} + ${si('k1."PRIMAIRE_TABLES_BANCS_4PL_MAUVAIS_ETAT"')})*4 +
            (${si('k1."PRIMAIRE_TABLES_BANCS_5PL_PLUS_BON_ETAT"')} + ${si('k1."PRIMAIRE_TABLES_BANCS_5PL_PLUS_MAUVAIS_ETAT"')})*5
          ) AS places_assises,
          SUM(${si('j2."WC_LATRINES_COMMUNES_BON_ETAT"')}+${si('j2."WC_LATRINES_COMMUNES_MAUVAIS_ETAT"')}+
              ${si('j2."WC_LATRINES_FILLES_BON_ETAT"')}+${si('j2."WC_LATRINES_FILLES_MAUVAIS_ETAT"')}+
              ${si('j2."WC_LATRINES_GARCONS_BON_ETAT"')}+${si('j2."WC_LATRINES_GARCONS_MAUVAIS_ETAT"')}) AS latrines,
          SUM(${si('j2."WC_LATRINES_FILLES_BON_ETAT"')}+${si('j2."WC_LATRINES_FILLES_MAUVAIS_ETAT"')}) AS latrines_fille
        FROM fpe_a1 a1
        LEFT JOIN fpe_k1 k1 ON k1."CODE_ETAB"=a1."CODE_ETAB" AND k1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND k1."SECTEUR"=a1."SECTEUR"
        LEFT JOIN fpe_j2 j2 ON j2."CODE_ETAB"=a1."CODE_ETAB" AND j2."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND j2."SECTEUR"=a1."SECTEUR"
        WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND a1."SECTEUR"=0 ${where}
      `;
      return (await client.queryObject(q)).rows[0] || {};
    } catch(e) { console.error('getPlaces error:', e); return { places_assises: 0, latrines: 0, latrines_fille: 0 }; }
  }

  async function getCepe(where: string, secteur: 0 | 1 | null = 0) {
    try {
      const q = `
        SELECT 
          SUM(COALESCE(c."Nbre",0)) AS total_candidats,
          SUM(COALESCE(c."nbrG",0)) AS nbr_g,
          SUM(COALESCE(c."nbrF",0)) AS nbr_f,
          SUM(COALESCE(c."admisG",0)) AS admis_g,
          SUM(COALESCE(c."admisF",0)) AS admis_f,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."mlg" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_mlg,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."ml_fahazoana_lahatsoratra" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_mlg_fahazoana,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."ml_fitsipika" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_mlg_fitsipika,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."ml_fanazarana_hanoratra" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_mlg_fanazarana,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."frs" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_frs,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."fr_comprehension" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_frs_comprehension,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."fr_grammaire" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_frs_grammaire,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."fr_expression_ecrite" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_frs_expression,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."operation" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_mths_operation,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."probleme" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_mths_probleme,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM((COALESCE(c."operation",0)+COALESCE(c."probleme",0))/2.0 * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_mths,
          CASE WHEN SUM(COALESCE(c."Nbre",0)) > 0 THEN ROUND((SUM(c."moyenne" * c."Nbre") / SUM(c."Nbre"))::numeric, 1) END AS sm_total,
          SUM(COALESCE(c."malagasy_sup_10",0)) AS mlg_sup10,
          SUM(COALESCE(c."malagasy_compo_sup_10",0)) AS mlg_compo_sup10,
          SUM(COALESCE(c."malagasy_gram_sup_10",0)) AS mlg_gram_sup10,
          SUM(COALESCE(c."malagasy_exp_10",0)) AS mlg_exp_sup10,
          SUM(COALESCE(c."francais_sup_10",0)) AS frs_sup10,
          SUM(COALESCE(c."francais_compo_sup_10",0)) AS frs_compo_sup10,
          SUM(COALESCE(c."francais_gram_sup_10",0)) AS frs_gram_sup10,
          SUM(COALESCE(c."francais_exp_10",0)) AS frs_exp_sup10,
          SUM(COALESCE(c."math_sup_10",0)) AS mths_sup10,
          SUM(COALESCE(c."op_sup_10",0)) AS op_sup10,
          SUM(COALESCE(c."probleme_sup_10",0)) AS prob_sup10,
          SUM(COALESCE(c."autres_sup_10",0)) AS autres_sup10
        FROM examen_cepe c
        INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB" = c."code_etab" AND a1."ANNEE_SCOLAIRE" = c."id_annee_scolaire"
        WHERE c."id_annee_scolaire" = ${annee} AND a1."SECTEUR" = 0 ${where}
      `;
      return (await client.queryObject(q)).rows[0] || {};
    } catch(e) { console.error('getCepe error:', e); return {}; }
  }

  async function getCaisseEcole(where: string) {
    try {
      const q = `
        SELECT 
          SUM(COALESCE(ce."FCE",0)) AS total_fce,
          SUM(COALESCE(ce."TOTAL_A_DOTER",0)) AS total_a_doter
        FROM ${CE_SRC} ce
        INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB" = ce."CODE_ETAB" AND a1."ANNEE_SCOLAIRE" = ${annee}
        WHERE ce."ANNEE_SCOLAIRE" = (SELECT MAX("ANNEE_SCOLAIRE") FROM ${CE_SRC} cx WHERE "ANNEE_SCOLAIRE"<=${annee}) AND a1."EXISTE_PRIMAIRE" = 1 ${where}
      `;
      return (await client.queryObject(q)).rows[0] || {};
    } catch(e) { console.error('getCaisseEcole error:', e); return {}; }
  }

  async function getManuels(where: string) {
    try {
      const q = `
        SELECT 
          SUM(${si('l1."MALAGASY_T1"')}+${si('l1."MALAGASY_T2"')}+${si('l1."MALAGASY_T3"')}+${si('l1."MALAGASY_T4"')}+${si('l1."MALAGASY_T5"')}) AS malagasy,
          SUM(${si('l1."MATHS_T1"')}+${si('l1."MATHS_T2"')}+${si('l1."MATHS_T3"')}+${si('l1."MATHS_T4"')}+${si('l1."MATHS_T5"')}) AS maths,
          SUM(${si('l1."FRANCAIS_T1"')}+${si('l1."FRANCAIS_T2"')}+${si('l1."FRANCAIS_T3"')}+${si('l1."FRANCAIS_T4"')}+${si('l1."FRANCAIS_T5"')}) AS francais
        FROM fpe_l1 l1
        INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB"=l1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=l1."ANNEE_SCOLAIRE" AND l1."SECTEUR"=a1."SECTEUR"
        WHERE l1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND a1."SECTEUR"=0 ${where}
      `;
      return (await client.queryObject(q)).rows[0] || {};
    } catch(e) { console.error('getManuels error:', e); return {}; }
  }

  async function getRessourcesFin(where: string) {
    try {
      const q = `
        SELECT 
          0 AS fram,
          SUM(COALESCE(ce."FCE",0)) AS subvention,
          0 AS autres,
          SUM(COALESCE(ce."FCE",0)) AS total,
          SUM(COALESCE(ce."TOTAL_A_DOTER",0)) AS total_a_doter
        FROM ${CE_SRC} ce
        INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB"=ce."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=${annee}
        WHERE ce."ANNEE_SCOLAIRE"=(SELECT MAX("ANNEE_SCOLAIRE") FROM ${CE_SRC} cx WHERE "ANNEE_SCOLAIRE"<=${annee}) AND a1."EXISTE_PRIMAIRE"=1 AND a1."SECTEUR"=0 ${where}
      `;

      return (await client.queryObject(q)).rows[0] || {};
    } catch(e) { console.error('getRessourcesFin error:', e); return {}; }
  }

  // Efficience: get all ZAPs in the same CISCO for scatter plot.
  // Chaque agrégat passe par une sous-requête : les jointures directes
  // multiplieraient les effectifs par le nombre d'enseignants / candidats.
  async function getEfficience() {
    try {
      const eleves = ['T1', 'T2', 'T3', 'T4', 'T5']
        .flatMap((t) => ['G', 'F'].map((g) => si(`e1."${t}_${g}"`)))
        .join('+');
      const redG = ['T1', 'T2', 'T3', 'T4', 'T5'].map((t) => si(`e1."${t}_G_REDOUBLANT"`)).join('+');
      const redF = ['T1', 'T2', 'T3', 'T4', 'T5'].map((t) => si(`e1."${t}_F_REDOUBLANT"`)).join('+');
      const schoolWhere = `a1."CODE_ZAP"=z."CODE_ZAP" AND a1."ANNEE_SCOLAIRE"=${annee} AND a1."SECTEUR"=0 AND a1."EXISTE_PRIMAIRE"=1`;
      const q = `
        SELECT z."ZAP", z."CODE_ZAP",
          (SELECT COUNT(DISTINCT a1."CODE_ETAB") FROM fpe_a1 a1 WHERE ${schoolWhere}) AS nbr_etab,
          (SELECT SUM(${eleves}) FROM fpe_e1 e1 JOIN fpe_a1 a1 ON a1."CODE_ETAB"=e1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=e1."ANNEE_SCOLAIRE" AND a1."SECTEUR"=e1."SECTEUR"
            WHERE ${schoolWhere}) AS nbr_eleve,
          (SELECT SUM(${redG}) FROM fpe_e1 e1 JOIN fpe_a1 a1 ON a1."CODE_ETAB"=e1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=e1."ANNEE_SCOLAIRE" AND a1."SECTEUR"=e1."SECTEUR"
            WHERE ${schoolWhere}) AS red_g,
          (SELECT SUM(${redF}) FROM fpe_e1 e1 JOIN fpe_a1 a1 ON a1."CODE_ETAB"=e1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=e1."ANNEE_SCOLAIRE" AND a1."SECTEUR"=e1."SECTEUR"
            WHERE ${schoolWhere}) AS red_f,
          (SELECT SUM(${si('e1."T1_G"')}+${si('e1."T1_F"')}) FROM fpe_e1 e1 JOIN fpe_a1 a1 ON a1."CODE_ETAB"=e1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=e1."ANNEE_SCOLAIRE" AND a1."SECTEUR"=e1."SECTEUR"
            WHERE ${schoolWhere}) AS eff_t1,
          (SELECT SUM(${si('e1."T5_G"')}+${si('e1."T5_F"')}) FROM fpe_e1 e1 JOIN fpe_a1 a1 ON a1."CODE_ETAB"=e1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=e1."ANNEE_SCOLAIRE" AND a1."SECTEUR"=e1."SECTEUR"
            WHERE ${schoolWhere}) AS eff_t5,
          (SELECT COUNT(*) FROM fpe_p1 p1 JOIN fpe_a1 a1 ON a1."CODE_ETAB"=p1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=p1."ANNEE_SCOLAIRE"
            WHERE ${schoolWhere} AND p1."NIVEAU_TENU_PRIMAIRE"='1' AND p1."CODE_STATUT" IN ('1','2','3','4') AND ${si('p1."EN_SALLE"')}=1) AS pers_en_classe,
          (SELECT COUNT(DISTINCT a1."CODE_ETAB") FROM fpe_a1 a1 WHERE ${schoolWhere} AND a1."EST_ALIMENTE_EAU"='1') AS etab_eau,
          (SELECT COUNT(DISTINCT a1."CODE_ETAB") FROM fpe_a1 a1 WHERE ${schoolWhere} AND a1."EST_ELECTRIFIE"='1') AS etab_elec,
          (SELECT SUM(COALESCE(c."admisG",0)+COALESCE(c."admisF",0)) FROM examen_cepe c JOIN fpe_a1 a1 ON a1."CODE_ETAB"=c."code_etab" AND a1."ANNEE_SCOLAIRE"=c."id_annee_scolaire"
            WHERE ${schoolWhere}) AS admis,
          (SELECT SUM(COALESCE(c."Nbre",0)) FROM examen_cepe c JOIN fpe_a1 a1 ON a1."CODE_ETAB"=c."code_etab" AND a1."ANNEE_SCOLAIRE"=c."id_annee_scolaire"
            WHERE ${schoolWhere}) AS inscrits_cepe
        FROM v_zap z
        WHERE z."CODE_CISCO" = ${codeCisco}
        ORDER BY z."ZAP"
      `;
      return (await client.queryObject(q)).rows || [];
    } catch(e) { console.error('getEfficience error:', e); return []; }
  }

  // Suivi longitudinal: CP1 enrollments across 4 years for the current ZAP
  async function getSuiviLongitudinal() {
    try {
      const years = [annee - 3, annee - 2, annee - 1, annee];
      const results = [];
      for (const yr of years) {
        const q = `
          SELECT 
            SUM(${si('e1."T1_G"')}+${si('e1."T1_F"')}) AS t1_ensemble,
            SUM(${si('e1."T1_G"')}) AS t1_g,
            SUM(${si('e1."T1_F"')}) AS t1_f
          FROM fpe_a1 a1
          LEFT JOIN fpe_e1 e1 ON e1."CODE_ETAB" = a1."CODE_ETAB" AND e1."ANNEE_SCOLAIRE" = a1."ANNEE_SCOLAIRE" AND e1."SECTEUR" = a1."SECTEUR"
          WHERE a1."ANNEE_SCOLAIRE" = ${yr} AND a1."SECTEUR" = 0 AND a1."EXISTE_PRIMAIRE" = 1 ${whereZap}
        `;
        const row = (await client.queryObject(q)).rows[0] || {};
        results.push({ annee: yr, label: `T1-${yr}`, ...row });
      }
      return results;
    } catch(e) { console.error('getSuiviLongitudinal error:', e); return []; }
  }

  const [
    resZap, resCisco, resDren,
    persZap, persCisco, persDren,
    secZap, secCisco, secDren,
    plZap, plCisco, plDren,
    cepeZap, cepeCisco, cepeDren,
    ceZap, ceCisco, ceDren,
    manZap, manCisco, manDren,
    rfZap, rfCisco, rfDren,
    efficience
  ] = await Promise.all([
    getRessources(whereZap), getRessources(whereCisco), getRessources(whereDren),
    getPersonnel(whereZap), getPersonnel(whereCisco), getPersonnel(whereDren),
    getSections(whereZap), getSections(whereCisco), getSections(whereDren),
    getPlaces(whereZap), getPlaces(whereCisco), getPlaces(whereDren),
    getCepe(whereZap), getCepe(whereCisco), getCepe(whereDren),
    getCaisseEcole(whereZap), getCaisseEcole(whereCisco), getCaisseEcole(whereDren),
    getManuels(whereZap), getManuels(whereCisco), getManuels(whereDren),
    getRessourcesFin(whereZap), getRessourcesFin(whereCisco), getRessourcesFin(whereDren),
    getEfficience(),
  ]);

  const namesResult = await client.queryObject(`
    SELECT z."ZAP", z."CODE_ZAP", c."CISCO", d."DREN"
    FROM v_zap z 
    INNER JOIN v_cisco c ON c."CODE_CISCO" = z."CODE_CISCO"
    INNER JOIN v_dren d ON d."CODE_DREN" = c."CODE_DREN"
    WHERE z."CODE_ZAP" = ${codeZap}
  `);
  const names = namesResult.rows[0] || { ZAP: '', CISCO: '', DREN: '' };

  return {
    version: VERSION,
    names,
    annee,
    zap: { ressources: resZap, personnel: persZap, sections: secZap, places: plZap, cepe: cepeZap, caisse: ceZap, manuels: manZap, finances: rfZap },
    cisco: { ressources: resCisco, personnel: persCisco, sections: secCisco, places: plCisco, cepe: cepeCisco, caisse: ceCisco, manuels: manCisco, finances: rfCisco },
    dren: { ressources: resDren, personnel: persDren, sections: secDren, places: plDren, cepe: cepeDren, caisse: ceDren, manuels: manDren, finances: rfDren },
    efficience
  };
}

// ============ TDB ECOLE ============

async function executeTdbEcoleCollegeData(client: Client, codeEtab: number, codeZap: number, codeCisco: number, annee: number) {
  const whereEcole = `AND a1."CODE_ETAB" = ${codeEtab}`;
  const whereZap = `AND a1."CODE_ZAP" = ${codeZap}`;
  const whereCisco = `AND a1."CODE_CISCO" = ${codeCisco}`;

  async function getRessources(where: string) {
    try {
      const q = `SELECT
        COUNT(DISTINCT a1."CODE_ETAB") AS nbr_etab,
        SUM(${si('e4."T6_G"')}+${si('e4."T6_F"')}+${si('e4."T7_G"')}+${si('e4."T7_F"')}+${si('e4."T8_G"')}+${si('e4."T8_F"')}+${si('e4."T9_G"')}+${si('e4."T9_F"')}) AS nbr_eleve,
        SUM(${si('e4."T6_G"')}+${si('e4."T7_G"')}+${si('e4."T8_G"')}+${si('e4."T9_G"')}) AS nbr_eleve_g,
        SUM(${si('e4."T6_F"')}+${si('e4."T7_F"')}+${si('e4."T8_F"')}+${si('e4."T9_F"')}) AS nbr_eleve_f,
        SUM(${si('e4."T6_G_REDOUBLANT"')}+${si('e4."T6_F_REDOUBLANT"')}) AS red_t1,
        SUM(${si('e4."T7_G_REDOUBLANT"')}+${si('e4."T7_F_REDOUBLANT"')}) AS red_t2,
        SUM(${si('e4."T8_G_REDOUBLANT"')}+${si('e4."T8_F_REDOUBLANT"')}) AS red_t3,
        SUM(${si('e4."T9_G_REDOUBLANT"')}+${si('e4."T9_F_REDOUBLANT"')}) AS red_t4,
        SUM(${si('e4."T6_G_REDOUBLANT"')}+${si('e4."T7_G_REDOUBLANT"')}+${si('e4."T8_G_REDOUBLANT"')}+${si('e4."T9_G_REDOUBLANT"')}) AS red_g,
        SUM(${si('e4."T6_F_REDOUBLANT"')}+${si('e4."T7_F_REDOUBLANT"')}+${si('e4."T8_F_REDOUBLANT"')}+${si('e4."T9_F_REDOUBLANT"')}) AS red_f,
        SUM(${si('e4."T6_G"')}+${si('e4."T6_F"')}) AS eff_t1,
        SUM(${si('e4."T7_G"')}+${si('e4."T7_F"')}) AS eff_t2,
        SUM(${si('e4."T8_G"')}+${si('e4."T8_F"')}) AS eff_t3,
        SUM(${si('e4."T9_G"')}+${si('e4."T9_F"')}) AS eff_t4,
        SUM(${si('e4."T6_G"')}) AS eff_t1_g, SUM(${si('e4."T6_F"')}) AS eff_t1_f,
        SUM(${si('e4."T9_G"')}) AS eff_t4_g, SUM(${si('e4."T9_F"')}) AS eff_t4_f,
        COUNT(DISTINCT CASE WHEN a1."EST_ALIMENTE_EAU"='1' THEN a1."CODE_ETAB" END) AS etab_eau,
        COUNT(DISTINCT CASE WHEN a1."EST_ELECTRIFIE"='1' THEN a1."CODE_ETAB" END) AS etab_elec,
        0 AS etab_tice, 0 AS etab_biblio,
        SUM(${si('e4."T6_G_5KM"')}+${si('e4."T6_F_5KM"')}+${si('e4."T7_G_5KM"')}+${si('e4."T7_F_5KM"')}+${si('e4."T8_G_5KM"')}+${si('e4."T8_F_5KM"')}+${si('e4."T9_G_5KM"')}+${si('e4."T9_F_5KM"')}) AS eleve_5km
      FROM fpe_a1 a1
      LEFT JOIN fpe_e4 e4 ON e4."CODE_ETAB"=a1."CODE_ETAB" AND e4."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND e4."SECTEUR"=a1."SECTEUR"
      WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."SECTEUR"=0 AND a1."EXISTE_COLLEGE"=1 ${where}`;
      return (await client.queryObject(q)).rows[0] || {};
    } catch (e) { console.error('college getRessources error', e); return {}; }
  }
  async function getPersonnel(where: string) {
    try { const q = `SELECT SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2','3','4') THEN 1 ELSE 0 END) AS nbr_pers,
      SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2','3','4') AND ${si('p1."EN_SALLE"')}=1 THEN 1 ELSE 0 END) AS pers_en_classe,
      SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2') THEN 1 ELSE 0 END) AS fonctionnaire,
      SUM(CASE WHEN p1."CODE_STATUT"='3' THEN 1 ELSE 0 END) AS sub,
      SUM(CASE WHEN p1."CODE_STATUT"='4' THEN 1 ELSE 0 END) AS non_sub,
      SUM(CASE WHEN COALESCE(p1."DIPLOME_PEDAGOGIQUE",'')='' THEN 1 ELSE 0 END) AS sans_diplome_ped
      FROM fpe_p1 p1 INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB"=p1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=p1."ANNEE_SCOLAIRE" AND p1."SECTEUR"=a1."SECTEUR"
      WHERE p1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_COLLEGE"=1 AND a1."SECTEUR"=0 AND p1."NIVEAU_TENU_COLLEGE"='1' ${where}`; return (await client.queryObject(q)).rows[0] || {}; } catch(e) { return {}; }
  }
  async function getSections(where: string) {
    try { const q = `SELECT SUM(${si('g1."T6_SECTION"')}+${si('g1."T7_SECTION"')}+${si('g1."T8_SECTION"')}+${si('g1."T9_SECTION"')}) AS nbr_section, SUM(${si('j1."SDC_COLLEGE_BON_ETAT"')}+${si('j1."SDC_COLLEGE_MAUVAIS_ETAT"')}) AS nbr_sdc FROM fpe_a1 a1 LEFT JOIN fpe_g1 g1 ON g1."CODE_ETAB"=a1."CODE_ETAB" AND g1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND g1."SECTEUR"=a1."SECTEUR" LEFT JOIN fpe_j1 j1 ON j1."CODE_ETAB"=a1."CODE_ETAB" AND j1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND j1."SECTEUR"=a1."SECTEUR" WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_COLLEGE"=1 AND a1."SECTEUR"=0 ${where}`; return (await client.queryObject(q)).rows[0] || {}; } catch(e) { return { nbr_section: 0, nbr_sdc: 0 }; }
  }
  async function getPlaces(where: string) {
    try { const q = `SELECT SUM((${si('k1."COLLEGE_TABLES_BANCS_1PL_BON_ETAT"')}+${si('k1."COLLEGE_TABLES_BANCS_1PL_MAUVAIS_ETAT"')})+(${si('k1."COLLEGE_TABLES_BANCS_2PL_BON_ETAT"')}+${si('k1."COLLEGE_TABLES_BANCS_2PL_MAUVAIS_ETAT"')})*2+(${si('k1."COLLEGE_TABLES_BANCS_3PL_BON_ETAT"')}+${si('k1."COLLEGE_TABLES_BANCS_3PL_MAUVAIS_ETAT"')})*3+(${si('k1."COLLEGE_TABLES_BANCS_4PL_BON_ETAT"')}+${si('k1."COLLEGE_TABLES_BANCS_4PL_MAUVAIS_ETAT"')})*4+(${si('k1."COLLEGE_TABLES_BANCS_5PL_PLUS_BON_ETAT"')}+${si('k1."COLLEGE_TABLES_BANCS_5PL_PLUS_MAUVAIS_ETAT"')})*5) AS places_assises, SUM(${si('j2."WC_LATRINES_COMMUNES_BON_ETAT"')}+${si('j2."WC_LATRINES_COMMUNES_MAUVAIS_ETAT"')}+${si('j2."WC_LATRINES_FILLES_BON_ETAT"')}+${si('j2."WC_LATRINES_FILLES_MAUVAIS_ETAT"')}+${si('j2."WC_LATRINES_GARCONS_BON_ETAT"')}+${si('j2."WC_LATRINES_GARCONS_MAUVAIS_ETAT"')}) AS latrines, SUM(${si('j2."WC_LATRINES_FILLES_BON_ETAT"')}+${si('j2."WC_LATRINES_FILLES_MAUVAIS_ETAT"')}) AS latrines_fille FROM fpe_a1 a1 LEFT JOIN fpe_k1 k1 ON k1."CODE_ETAB"=a1."CODE_ETAB" AND k1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND k1."SECTEUR"=a1."SECTEUR" LEFT JOIN fpe_j2 j2 ON j2."CODE_ETAB"=a1."CODE_ETAB" AND j2."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND j2."SECTEUR"=a1."SECTEUR" WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_COLLEGE"=1 AND a1."SECTEUR"=0 ${where}`; return (await client.queryObject(q)).rows[0] || {}; } catch(e) { return {}; }
  }
  async function getCaisse(where: string) {
    try { const q = `SELECT SUM(COALESCE(ce."FCE",0)) AS total_fce, SUM(COALESCE(ce."TOTAL_A_DOTER",0)) AS total_a_doter, 0 AS autres FROM ${CE_SRC} ce INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB"=ce."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=${annee} WHERE ce."ANNEE_SCOLAIRE"=(SELECT MAX("ANNEE_SCOLAIRE") FROM ${CE_SRC} cx WHERE "ANNEE_SCOLAIRE"<=${annee}) AND a1."EXISTE_COLLEGE"=1 AND a1."SECTEUR"=0 ${where}`; return (await client.queryObject(q)).rows[0] || {}; } catch(e) { console.error('college getCaisse error', e); return {}; }
  }


  const [resEcole,resZap,resCisco,persEcole,persZap,persCisco,secEcole,secZap,secCisco,plEcole,plZap,plCisco,ceEcole,ceZap,ceCisco] = await Promise.all([
    getRessources(whereEcole), getRessources(whereZap), getRessources(whereCisco), getPersonnel(whereEcole), getPersonnel(whereZap), getPersonnel(whereCisco), getSections(whereEcole), getSections(whereZap), getSections(whereCisco), getPlaces(whereEcole), getPlaces(whereZap), getPlaces(whereCisco), getCaisse(whereEcole), getCaisse(whereZap), getCaisse(whereCisco)
  ]);
  const namesResult = await client.queryObject(`SELECT a1."NOM_ETAB", a1."CODE_ETAB", a1."SECTEUR", z."ZAP", z."CODE_ZAP", c."CISCO", d."DREN" FROM fpe_a1 a1 INNER JOIN v_zap z ON z."CODE_ZAP"=a1."CODE_ZAP" INNER JOIN v_cisco c ON c."CODE_CISCO"=z."CODE_CISCO" INNER JOIN v_dren d ON d."CODE_DREN"=c."CODE_DREN" WHERE a1."CODE_ETAB"=${codeEtab} AND a1."ANNEE_SCOLAIRE"=${annee} LIMIT 1`);
  const names = namesResult.rows[0] || { NOM_ETAB: '', CODE_ETAB: codeEtab, ZAP: '', CISCO: '', DREN: '', SECTEUR: 0 };
  const empty = {};
  return { version: VERSION, names, annee,
    ecole: { ressources: resEcole, personnel: persEcole, sections: secEcole, places: plEcole, cepe: empty, caisse: ceEcole, manuels: empty, finances: ceEcole },
    zap: { ressources: resZap, personnel: persZap, sections: secZap, places: plZap, cepe: empty, caisse: ceZap, manuels: empty, finances: ceZap },
    cisco: { ressources: resCisco, personnel: persCisco, sections: secCisco, places: plCisco, cepe: empty, caisse: ceCisco, manuels: empty, finances: ceCisco },
  };
}

async function executeTdbEcoleData(client: Client, codeEtab: number, codeZap: number, codeCisco: number, codeDren: number, annee: number, niveau: string = 'primaire') {
  const whereEcole = `AND a1."CODE_ETAB" = ${codeEtab}`;
  const whereZap = `AND a1."CODE_ZAP" = ${codeZap}`;
  const whereCisco = `AND a1."CODE_CISCO" = ${codeCisco}`;
  if (niveau === 'college') return executeTdbEcoleCollegeData(client, codeEtab, codeZap, codeCisco, annee);

  async function getRessources(where: string) {
    const q = `SELECT 
      COUNT(DISTINCT CASE WHEN a1."EXISTE_PRIMAIRE"=1 THEN a1."CODE_ETAB" END) AS nbr_etab,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')}+${si('e1."T1_F"')}+${si('e1."T2_G"')}+${si('e1."T2_F"')}+${si('e1."T3_G"')}+${si('e1."T3_F"')}+${si('e1."T4_G"')}+${si('e1."T4_F"')}+${si('e1."T5_G"')}+${si('e1."T5_F"')} ELSE 0 END) AS nbr_eleve,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')}+${si('e1."T2_G"')}+${si('e1."T3_G"')}+${si('e1."T4_G"')}+${si('e1."T5_G"')} ELSE 0 END) AS nbr_eleve_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_F"')}+${si('e1."T2_F"')}+${si('e1."T3_F"')}+${si('e1."T4_F"')}+${si('e1."T5_F"')} ELSE 0 END) AS nbr_eleve_f,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G_REDOUBLANT"')}+${si('e1."T1_F_REDOUBLANT"')} ELSE 0 END) AS red_t1,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T2_G_REDOUBLANT"')}+${si('e1."T2_F_REDOUBLANT"')} ELSE 0 END) AS red_t2,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T3_G_REDOUBLANT"')}+${si('e1."T3_F_REDOUBLANT"')} ELSE 0 END) AS red_t3,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T4_G_REDOUBLANT"')}+${si('e1."T4_F_REDOUBLANT"')} ELSE 0 END) AS red_t4,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_G_REDOUBLANT"')}+${si('e1."T5_F_REDOUBLANT"')} ELSE 0 END) AS red_t5,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G_REDOUBLANT"')}+${si('e1."T2_G_REDOUBLANT"')}+${si('e1."T3_G_REDOUBLANT"')}+${si('e1."T4_G_REDOUBLANT"')}+${si('e1."T5_G_REDOUBLANT"')} ELSE 0 END) AS red_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_F_REDOUBLANT"')}+${si('e1."T2_F_REDOUBLANT"')}+${si('e1."T3_F_REDOUBLANT"')}+${si('e1."T4_F_REDOUBLANT"')}+${si('e1."T5_F_REDOUBLANT"')} ELSE 0 END) AS red_f,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')}+${si('e1."T1_F"')} ELSE 0 END) AS eff_t1,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T2_G"')}+${si('e1."T2_F"')} ELSE 0 END) AS eff_t2,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T3_G"')}+${si('e1."T3_F"')} ELSE 0 END) AS eff_t3,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T4_G"')}+${si('e1."T4_F"')} ELSE 0 END) AS eff_t4,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_G"')}+${si('e1."T5_F"')} ELSE 0 END) AS eff_t5,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G"')} ELSE 0 END) AS eff_t1_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_F"')} ELSE 0 END) AS eff_t1_f,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_G"')} ELSE 0 END) AS eff_t5_g,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T5_F"')} ELSE 0 END) AS eff_t5_f,
      COUNT(DISTINCT CASE WHEN a1."EXISTE_PRIMAIRE"=1 AND a1."EST_ALIMENTE_EAU"='1' THEN a1."CODE_ETAB" END) AS etab_eau,
      COUNT(DISTINCT CASE WHEN a1."EXISTE_PRIMAIRE"=1 AND a1."EST_ELECTRIFIE"='1' THEN a1."CODE_ETAB" END) AS etab_elec,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 THEN ${si('e1."T1_G_2KM"')}+${si('e1."T1_F_2KM"')}+${si('e1."T2_G_2KM"')}+${si('e1."T2_F_2KM"')}+${si('e1."T3_G_2KM"')}+${si('e1."T3_F_2KM"')}+${si('e1."T4_G_2KM"')}+${si('e1."T4_F_2KM"')}+${si('e1."T5_G_2KM"')}+${si('e1."T5_F_2KM"')} ELSE 0 END) AS eleve_2km,
      SUM(CASE WHEN e1."EXISTE_PRIMAIRE"=1 AND (${si('e1."T5_G"')}+${si('e1."T5_F"')}) > 0 THEN 1 ELSE 0 END) AS ecole_continue
    FROM fpe_a1 a1 LEFT JOIN fpe_e1 e1 ON e1."CODE_ETAB"=a1."CODE_ETAB" AND e1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND e1."SECTEUR"=a1."SECTEUR"
    WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."SECTEUR"=0 AND a1."EXISTE_PRIMAIRE"=1 ${where}`;
    return (await client.queryObject(q)).rows[0] || {};
  }
  async function getPersonnel(where: string, secteur: 0 | 1 | null = 0) {
    const q = `SELECT SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2','3','4') THEN 1 ELSE 0 END) AS nbr_pers,
      SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2','3','4') AND ${si('p1."EN_SALLE"')}=1 THEN 1 ELSE 0 END) AS pers_en_classe,
      SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2') THEN 1 ELSE 0 END) AS fonctionnaire,
      SUM(CASE WHEN p1."CODE_STATUT"='3' THEN 1 ELSE 0 END) AS sub,
      SUM(CASE WHEN p1."CODE_STATUT"='4' THEN 1 ELSE 0 END) AS non_sub,
      SUM(CASE WHEN p1."CODE_STATUT" IN ('1','2','3','4') AND ${si('p1."EN_SALLE"')}=1 AND COALESCE(p1."DIPLOME_PEDAGOGIQUE",'')<>'' AND upper(p1."DIPLOME_PEDAGOGIQUE")<>'AUTRES' THEN 1 ELSE 0 END) AS qualifies_classe,
      SUM(CASE WHEN COALESCE(p1."DIPLOME_PEDAGOGIQUE",'')='' THEN 1 ELSE 0 END) AS sans_diplome_ped
    FROM fpe_p1 p1 INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB"=p1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=p1."ANNEE_SCOLAIRE" AND p1."SECTEUR"=a1."SECTEUR"
    WHERE p1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND ${secteur === null ? '1=1' : `a1."SECTEUR"=${secteur}`} AND p1."NIVEAU_TENU_PRIMAIRE"='1' ${where}`;
    try { return (await client.queryObject(q)).rows[0] || {}; }
    catch (e) { console.error('DREN personnel unavailable', e); return {}; }
  }
  async function getSections(where: string, secteur: 0 | 1 | null = 0) {
    try { const q = `SELECT SUM(${si('g1."T1_SECTION"')}+${si('g1."T2_SECTION"')}+${si('g1."T3_SECTION"')}+${si('g1."T4_SECTION"')}+${si('g1."T5_SECTION"')}) AS nbr_section, SUM(${si('j1."SDC_PRIMAIRE_BON_ETAT"')}+${si('j1."SDC_PRIMAIRE_MAUVAIS_ETAT"')}) AS nbr_sdc FROM fpe_a1 a1 LEFT JOIN fpe_g1 g1 ON g1."CODE_ETAB"=a1."CODE_ETAB" AND g1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND g1."SECTEUR"=a1."SECTEUR" LEFT JOIN fpe_j1 j1 ON j1."CODE_ETAB"=a1."CODE_ETAB" AND j1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND j1."SECTEUR"=a1."SECTEUR" WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND ${secteur === null ? '1=1' : `a1."SECTEUR"=${secteur}`} ${where}`; return (await client.queryObject(q)).rows[0] || {}; } catch(e) { return { nbr_section: 0, nbr_sdc: 0 }; }
  }
  async function getPlaces(where: string, secteur: 0 | 1 | null = 0) {
    try { const q = `SELECT SUM((${si('k1."PRIMAIRE_TABLES_BANCS_1PL_BON_ETAT"')}+${si('k1."PRIMAIRE_TABLES_BANCS_1PL_MAUVAIS_ETAT"')})+(${si('k1."PRIMAIRE_TABLES_BANCS_2PL_BON_ETAT"')}+${si('k1."PRIMAIRE_TABLES_BANCS_2PL_MAUVAIS_ETAT"')})*2+(${si('k1."PRIMAIRE_TABLES_BANCS_3PL_BON_ETAT"')}+${si('k1."PRIMAIRE_TABLES_BANCS_3PL_MAUVAIS_ETAT"')})*3+(${si('k1."PRIMAIRE_TABLES_BANCS_4PL_BON_ETAT"')}+${si('k1."PRIMAIRE_TABLES_BANCS_4PL_MAUVAIS_ETAT"')})*4+(${si('k1."PRIMAIRE_TABLES_BANCS_5PL_PLUS_BON_ETAT"')}+${si('k1."PRIMAIRE_TABLES_BANCS_5PL_PLUS_MAUVAIS_ETAT"')})*5) AS places_assises, SUM(${si('j2."WC_LATRINES_COMMUNES_BON_ETAT"')}+${si('j2."WC_LATRINES_COMMUNES_MAUVAIS_ETAT"')}+${si('j2."WC_LATRINES_FILLES_BON_ETAT"')}+${si('j2."WC_LATRINES_FILLES_MAUVAIS_ETAT"')}+${si('j2."WC_LATRINES_GARCONS_BON_ETAT"')}+${si('j2."WC_LATRINES_GARCONS_MAUVAIS_ETAT"')}) AS latrines, SUM(${si('j2."WC_LATRINES_FILLES_BON_ETAT"')}+${si('j2."WC_LATRINES_FILLES_MAUVAIS_ETAT"')}) AS latrines_fille, COUNT(DISTINCT CASE WHEN ${si('j2."WC_LATRINES_FILLES_BON_ETAT"')}+${si('j2."WC_LATRINES_FILLES_MAUVAIS_ETAT"')} > 0 THEN a1."CODE_ETAB" END) AS etab_latrine_f, COUNT(DISTINCT CASE WHEN ${ACCES_ESH_COLS.map((col) => si(`j2."${col}"`)).join('+')} > 0 THEN a1."CODE_ETAB" END) AS etab_handicap FROM fpe_a1 a1 LEFT JOIN fpe_k1 k1 ON k1."CODE_ETAB"=a1."CODE_ETAB" AND k1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND k1."SECTEUR"=a1."SECTEUR" LEFT JOIN fpe_j2 j2 ON j2."CODE_ETAB"=a1."CODE_ETAB" AND j2."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND j2."SECTEUR"=a1."SECTEUR" WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND ${secteur === null ? '1=1' : `a1."SECTEUR"=${secteur}`} ${where}`; return (await client.queryObject(q)).rows[0] || {}; } catch(e) { return { places_assises: 0, latrines: 0, latrines_fille: 0 }; }
  }
  async function getCepe(where: string, secteur: 0 | 1 | null = 0) {
    try { const q = `SELECT SUM(COALESCE(c."Nbre",0)) AS total_candidats, SUM(COALESCE(c."nbrG",0)) AS nbr_g, SUM(COALESCE(c."nbrF",0)) AS nbr_f, SUM(COALESCE(c."admisG",0)) AS admis_g, SUM(COALESCE(c."admisF",0)) AS admis_f, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."mlg"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_mlg, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."ml_fahazoana_lahatsoratra"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_mlg_fahazoana, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."ml_fitsipika"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_mlg_fitsipika, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."ml_fanazarana_hanoratra"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_mlg_fanazarana, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."frs"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_frs, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."fr_comprehension"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_frs_comprehension, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."fr_grammaire"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_frs_grammaire, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."fr_expression_ecrite"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_frs_expression, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."operation"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_mths_operation, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."probleme"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_mths_probleme, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM((COALESCE(c."operation",0)+COALESCE(c."probleme",0))/2.0*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_mths, CASE WHEN SUM(COALESCE(c."Nbre",0))>0 THEN ROUND((SUM(c."moyenne"*c."Nbre")/SUM(c."Nbre"))::numeric,1) END AS sm_total, SUM(COALESCE(c."malagasy_sup_10",0)) AS mlg_sup10, SUM(COALESCE(c."malagasy_compo_sup_10",0)) AS mlg_compo_sup10, SUM(COALESCE(c."malagasy_gram_sup_10",0)) AS mlg_gram_sup10, SUM(COALESCE(c."malagasy_exp_10",0)) AS mlg_exp_sup10, SUM(COALESCE(c."francais_sup_10",0)) AS frs_sup10, SUM(COALESCE(c."francais_compo_sup_10",0)) AS frs_compo_sup10, SUM(COALESCE(c."francais_gram_sup_10",0)) AS frs_gram_sup10, SUM(COALESCE(c."francais_exp_10",0)) AS frs_exp_sup10, SUM(COALESCE(c."math_sup_10",0)) AS mths_sup10, SUM(COALESCE(c."op_sup_10",0)) AS op_sup10, SUM(COALESCE(c."probleme_sup_10",0)) AS prob_sup10, SUM(COALESCE(c."autres_sup_10",0)) AS autres_sup10 FROM examen_cepe c INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB"=c."code_etab" AND a1."ANNEE_SCOLAIRE"=c."id_annee_scolaire" WHERE c."id_annee_scolaire"=${annee} AND ${secteur === null ? '1=1' : `a1."SECTEUR"=${secteur}`} ${where}`; return (await client.queryObject(q)).rows[0] || {}; } catch(e) { return {}; }
  }
  async function getCaisseEcole(where: string) {
    try { const q = `SELECT SUM(COALESCE(ce."FCE",0)) AS total_fce, SUM(COALESCE(ce."TOTAL_A_DOTER",0)) AS total_a_doter FROM ${CE_SRC} ce INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB"=ce."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=${annee} WHERE ce."ANNEE_SCOLAIRE"=(SELECT MAX("ANNEE_SCOLAIRE") FROM ${CE_SRC} cx WHERE "ANNEE_SCOLAIRE"<=${annee}) AND a1."EXISTE_PRIMAIRE"=1 ${where}`; return (await client.queryObject(q)).rows[0] || {}; } catch(e) { return {}; }
  }
  async function getManuels(where: string, secteur: 0 | 1 | null = 0) {
    try { const q = `SELECT SUM(${si('l1."MALAGASY_T1"')}+${si('l1."MALAGASY_T2"')}+${si('l1."MALAGASY_T3"')}+${si('l1."MALAGASY_T4"')}+${si('l1."MALAGASY_T5"')}) AS malagasy, SUM(${si('l1."MATHS_T1"')}+${si('l1."MATHS_T2"')}+${si('l1."MATHS_T3"')}+${si('l1."MATHS_T4"')}+${si('l1."MATHS_T5"')}) AS maths, SUM(${si('l1."FRANCAIS_T1"')}+${si('l1."FRANCAIS_T2"')}+${si('l1."FRANCAIS_T3"')}+${si('l1."FRANCAIS_T4"')}+${si('l1."FRANCAIS_T5"')}) AS francais, SUM(${si('l1."MALAGASY_T1"')}+${si('l1."MATHS_T1"')}+${si('l1."FRANCAIS_T1"')}+${si('l1."MALAGASY_T2"')}+${si('l1."MATHS_T2"')}+${si('l1."FRANCAIS_T2"')}) AS manuel_t1_t2, SUM(${si('l1."MALAGASY_T3"')}+${si('l1."MATHS_T3"')}+${si('l1."FRANCAIS_T3"')}) AS manuel_t3, SUM(${si('l1."MALAGASY_T4"')}+${si('l1."MATHS_T4"')}+${si('l1."FRANCAIS_T4"')}+${si('l1."MALAGASY_T5"')}+${si('l1."MATHS_T5"')}+${si('l1."FRANCAIS_T5"')}) AS manuel_t4_t5 FROM fpe_l1 l1 INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB"=l1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=l1."ANNEE_SCOLAIRE" AND l1."SECTEUR"=a1."SECTEUR" WHERE l1."ANNEE_SCOLAIRE"=${annee} AND a1."EXISTE_PRIMAIRE"=1 AND ${secteur === null ? '1=1' : `a1."SECTEUR"=${secteur}`} ${where}`; return (await client.queryObject(q)).rows[0] || {}; } catch(e) { return {}; }
  }
  async function getRessourcesFin(where: string) {
    try { const q = `SELECT 0 AS fram, SUM(COALESCE(ce."FCE",0)) AS subvention, 0 AS autres, SUM(COALESCE(ce."FCE",0)) AS total, SUM(COALESCE(ce."FCE",0)) AS total_fce, SUM(COALESCE(ce."TOTAL_A_DOTER",0)) AS total_a_doter FROM ${CE_SRC} ce INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB"=ce."CODE_ETAB" AND a1."ANNEE_SCOLAIRE"=${annee} WHERE ce."ANNEE_SCOLAIRE"=(SELECT MAX("ANNEE_SCOLAIRE") FROM ${CE_SRC} cx WHERE "ANNEE_SCOLAIRE"<=${annee}) AND a1."EXISTE_PRIMAIRE"=1 AND a1."SECTEUR"=0 ${where}`; return (await client.queryObject(q)).rows[0] || {}; } catch(e) { console.error('ecole getCaisseEcole error', e); return {}; }
  }

  // Population du nuage d'efficience : toutes les écoles de la ZAP, une ligne
  // par établissement. Les sous-requêtes évitent la multiplication des effectifs
  // par le nombre d'enseignants ou de candidats.
  async function getEfficience() {
    try {
      const eleves = ['T1', 'T2', 'T3', 'T4', 'T5']
        .flatMap((t) => ['G', 'F'].map((g) => si(`e1."${t}_${g}"`)))
        .join('+');
      const redG = ['T1', 'T2', 'T3', 'T4', 'T5'].map((t) => si(`e1."${t}_G_REDOUBLANT"`)).join('+');
      const redF = ['T1', 'T2', 'T3', 'T4', 'T5'].map((t) => si(`e1."${t}_F_REDOUBLANT"`)).join('+');
      const q = `SELECT a1."CODE_ETAB", MIN(a1."NOM_ETAB") AS "NOM_ETAB",
         1 AS nbr_etab,
         (SELECT SUM(${eleves}) FROM fpe_e1 e1
           WHERE e1."CODE_ETAB"=a1."CODE_ETAB" AND e1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND e1."SECTEUR"=a1."SECTEUR") AS nbr_eleve,
         (SELECT COUNT(*) FROM fpe_p1 p1
           WHERE p1."CODE_ETAB"=a1."CODE_ETAB" AND p1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE"
             AND p1."NIVEAU_TENU_PRIMAIRE"='1' AND p1."CODE_STATUT" IN ('1','2','3','4') AND ${si('p1."EN_SALLE"')}=1) AS pers_en_classe,
         (SELECT SUM(COALESCE(c."admisG",0)+COALESCE(c."admisF",0)) FROM examen_cepe c
           WHERE c."code_etab"=a1."CODE_ETAB" AND c."id_annee_scolaire"=a1."ANNEE_SCOLAIRE") AS admis,
         (SELECT SUM(COALESCE(c."Nbre",0)) FROM examen_cepe c
           WHERE c."code_etab"=a1."CODE_ETAB" AND c."id_annee_scolaire"=a1."ANNEE_SCOLAIRE") AS inscrits_cepe,
         CASE WHEN a1."EST_ALIMENTE_EAU"='1' THEN 1 ELSE 0 END AS etab_eau,
         CASE WHEN a1."EST_ELECTRIFIE"='1' THEN 1 ELSE 0 END AS etab_elec,
         (SELECT SUM(${redG}) FROM fpe_e1 e1
           WHERE e1."CODE_ETAB"=a1."CODE_ETAB" AND e1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND e1."SECTEUR"=a1."SECTEUR") AS red_g,
         (SELECT SUM(${redF}) FROM fpe_e1 e1
           WHERE e1."CODE_ETAB"=a1."CODE_ETAB" AND e1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND e1."SECTEUR"=a1."SECTEUR") AS red_f,
         (SELECT SUM(${si('e1."T1_G"')}+${si('e1."T1_F"')}) FROM fpe_e1 e1
           WHERE e1."CODE_ETAB"=a1."CODE_ETAB" AND e1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND e1."SECTEUR"=a1."SECTEUR") AS eff_t1,
         (SELECT SUM(${si('e1."T5_G"')}+${si('e1."T5_F"')}) FROM fpe_e1 e1
           WHERE e1."CODE_ETAB"=a1."CODE_ETAB" AND e1."ANNEE_SCOLAIRE"=a1."ANNEE_SCOLAIRE" AND e1."SECTEUR"=a1."SECTEUR") AS eff_t5
         FROM fpe_a1 a1
         WHERE a1."ANNEE_SCOLAIRE"=${annee} AND a1."SECTEUR"=0 AND a1."EXISTE_PRIMAIRE"=1 ${whereZap}
         GROUP BY a1."CODE_ETAB", a1."EST_ALIMENTE_EAU", a1."EST_ELECTRIFIE", a1."ANNEE_SCOLAIRE", a1."SECTEUR"
         ORDER BY MIN(a1."NOM_ETAB")`;
      return (await client.queryObject(q)).rows || [];
    } catch(e) { console.error('ecole getEfficience error:', e); return []; }
  }

  const [
    resEcole, resZap, resCisco,
    persEcole, persZap, persCisco,
    secEcole, secZap, secCisco,
    plEcole, plZap, plCisco,
    cepeEcole, cepeZap, cepeCisco,
    ceEcole, ceZap, ceCisco,
    manEcole, manZap, manCisco,
    rfEcole, rfZap, rfCisco, efficience
  ] = await Promise.all([
    getRessources(whereEcole), getRessources(whereZap), getRessources(whereCisco),
    getPersonnel(whereEcole), getPersonnel(whereZap), getPersonnel(whereCisco),
    getSections(whereEcole), getSections(whereZap), getSections(whereCisco),
    getPlaces(whereEcole), getPlaces(whereZap), getPlaces(whereCisco),
    getCepe(whereEcole), getCepe(whereZap), getCepe(whereCisco),
    getCaisseEcole(whereEcole), getCaisseEcole(whereZap), getCaisseEcole(whereCisco),
    getManuels(whereEcole), getManuels(whereZap), getManuels(whereCisco),
    getRessourcesFin(whereEcole), getRessourcesFin(whereZap), getRessourcesFin(whereCisco),
    getEfficience(),
  ]);

  const namesResult = await client.queryObject(`
    SELECT a1."NOM_ETAB", a1."CODE_ETAB", a1."SECTEUR", z."ZAP", z."CODE_ZAP", c."CISCO", d."DREN"
    FROM fpe_a1 a1
    INNER JOIN v_zap z ON z."CODE_ZAP" = a1."CODE_ZAP"
    INNER JOIN v_cisco c ON c."CODE_CISCO" = z."CODE_CISCO"
    INNER JOIN v_dren d ON d."CODE_DREN" = c."CODE_DREN"
    WHERE a1."CODE_ETAB" = ${codeEtab} AND a1."ANNEE_SCOLAIRE" = ${annee}
    LIMIT 1
  `);
  const names = namesResult.rows[0] || { NOM_ETAB: '', CODE_ETAB: codeEtab, ZAP: '', CISCO: '', DREN: '' };

  return {
    version: VERSION,
    names,
    annee,
    ecole: { ressources: resEcole, personnel: persEcole, sections: secEcole, places: plEcole, cepe: cepeEcole, caisse: ceEcole, manuels: manEcole, finances: rfEcole },
    zap: { ressources: resZap, personnel: persZap, sections: secZap, places: plZap, cepe: cepeZap, caisse: ceZap, manuels: manZap, finances: rfZap },
    cisco: { ressources: resCisco, personnel: persCisco, sections: secCisco, places: plCisco, cepe: cepeCisco, caisse: ceCisco, manuels: manCisco, finances: rfCisco },
    // Population du nuage : les écoles primaires de la ZAP (niveau primaire seulement).
    efficience: niveau === 'primaire' ? efficience : [],
  };
}

// ============ Diploma distribution ============
async function executeStatsDiplomes(client: Client, codeDren: number, codeCisco: number, secteur: number) {
  const sect = secteur > 1 ? ">= 0" : `= ${secteur}`;
  let whereClause = "";
  if (codeDren > 0 && codeCisco === 0) { whereClause = `AND p1."CODE_DREN" = ${codeDren}`; }
  else if (codeCisco > 0) { whereClause = `AND p1."CODE_CISCO" = ${codeCisco}`; }

  // Primaire diplomas
  const qPrimaire = `
    SELECT 
      COALESCE(p1."DIPLOME_ACADEMIQUE", 'NON RENSEIGNE') AS diplome,
      COUNT(*) AS total
    FROM fpe_p1 p1
    INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB" = p1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE" = p1."ANNEE_SCOLAIRE"
    WHERE p1."ANNEE_SCOLAIRE" = 2025 AND a1."EXISTE_PRIMAIRE" = 1 AND a1."SECTEUR" ${sect}
      AND p1."NIVEAU_TENU_PRIMAIRE" = '1' ${whereClause}
    GROUP BY p1."DIPLOME_ACADEMIQUE"
    ORDER BY total DESC
  `;

  // College diplomas
  const qCollege = `
    SELECT 
      COALESCE(p1."DIPLOME_ACADEMIQUE", 'NON RENSEIGNE') AS diplome,
      COUNT(*) AS total
    FROM fpe_p1 p1
    INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB" = p1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE" = p1."ANNEE_SCOLAIRE"
    WHERE p1."ANNEE_SCOLAIRE" = 2025 AND a1."EXISTE_COLLEGE" = 1 AND a1."SECTEUR" ${sect}
      AND p1."NIVEAU_TENU_COLLEGE" = '1' ${whereClause}
    GROUP BY p1."DIPLOME_ACADEMIQUE"
    ORDER BY total DESC
  `;

  // Lycee diplomas
  const qLycee = `
    SELECT 
      COALESCE(p1."DIPLOME_ACADEMIQUE", 'NON RENSEIGNE') AS diplome,
      COUNT(*) AS total
    FROM fpe_p1 p1
    INNER JOIN fpe_a1 a1 ON a1."CODE_ETAB" = p1."CODE_ETAB" AND a1."ANNEE_SCOLAIRE" = p1."ANNEE_SCOLAIRE"
    WHERE p1."ANNEE_SCOLAIRE" = 2025 AND a1."EXISTE_LYCEE" = 1 AND a1."SECTEUR" ${sect}
      AND p1."NIVEAU_TENU_LYCEE" = '1' ${whereClause}
    GROUP BY p1."DIPLOME_ACADEMIQUE"
    ORDER BY total DESC
  `;

  const [primaire, college, lycee] = await Promise.all([
    client.queryObject(qPrimaire),
    client.queryObject(qCollege),
    client.queryObject(qLycee),
  ]);

  return { rows: [{ primaire: primaire.rows, college: college.rows, lycee: lycee.rows }] };
}
