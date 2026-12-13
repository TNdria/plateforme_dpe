/**
 * TDB DREN — requêtes et assemblage des données du rapport, partagés entre la
 * fonction Supabase `db-query` (Deno) et l'endpoint Vercel `/api/tdb` (Node).
 *
 * Ces requêtes lisent la base de collecte du ministère (celle de
 * `src/dpeapp/settings.py`) : aucun agrégat n'est stocké sur Supabase.
 * Le module ne dépend d'aucun runtime (le client Postgres est injecté), ce qui
 * permet de l'exécuter avec le client Deno comme avec `pg` côté Vercel.
 */

import { ensureTdbTables, type TdbTable } from './tdbStore.ts';
import { CE_SRC, popSource } from './refImport.ts';
import { executeTdbDrenNiveau, type NiveauDren } from './tdbDrenNiveau.ts';

/** Version exposée par les réponses TDB DREN (alignée sur `db-query`). */
export const TDB_VERSION = "v70-20261209-scoped-data-exports";

/** Client Postgres minimal, compatible Deno `Client` et `pg.Pool`. */
export interface TdbClient {
  queryObject(sql: string, params?: any[]): Promise<{ rows: any[] }>;
}

/** Lit le dernier import TDB local pour une table et un périmètre. */
export type ImportedTdbRowGetter = (
  table: TdbTable,
  filters: Record<string, number>,
) => Promise<any | null>;

// Aménagements accessibles aux élèves en situation de handicap (fiche j2).
export const ACCES_ESH_COLS = [
  'BUREAU_PROV_DIR_ACCES_ESH', 'BUREAU_PROV_DIR_ADJOINT_ACCES_ESH', 'BUREAU_SURVEILLANT_GENERAL_ACCES_ESH',
  'BUREAU_SURVEILLANT_ACCES_ESH', 'SALLES_PROFESSEURS_ACCES_ESH', 'BIBLIOTHEQUE_ACCES_ESH', 'INFIRMERIE_ACCES_ESH',
  'CANTINE_REFECTOIRE_ACCES_ESH', 'MAGASIN_STOCKAGE_ACCES_ESH', 'CUISINE_ACCES_ESH', 'LOGEMENT_ACCES_ESH',
  'SALLES_INFORMATIQUES_ACCES_ESH', 'LABORATOIRE_ACCES_ESH', 'TERRAIN_SPORT_ACCES_ESH', 'ESPACE_COIN_COUR_JEUX_ACCES_ESH',
  'WC_LATRINES_FILLES_ACCES_ESH', 'WC_LATRINES_GARCONS_ACCES_ESH', 'WC_LATRINES_COMMUNES_ACCES_ESH',
  'WC_LATRINES_PERSONNEL_ACCES_ESH', 'POINT_EAU_ACCES_ESH',
];

// Safe integer cast helper - handles varchar, integer, or null columns
export function si(col: string): string {
  return `COALESCE(NULLIF(${col}::text, '')::integer, 0)`;
}

// Resolve the year used for examen_cepe queries. If the requested year has no
// examen_cepe rows (e.g. 2025 not yet imported in Django), fall back to the
// most recent year with data so the TDB exam tables aren't empty.
export async function resolveExamenYear(client: any, requested: number): Promise<number> {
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

export function normalizeImportedCepe(row: any): any | null {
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

export function completeCepe(row: any): any {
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
export function mergeImportedTdbSnapshot(level: any, imported: any): any {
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
export function preferCandidateCepe(candidate: any, fallback: any): any | null {
  if (!candidate) return fallback || null;
  if (!fallback) return candidate;
  const out = { ...candidate };
  for (const [key, value] of Object.entries(fallback)) {
    if (out[key] === null || out[key] === undefined) out[key] = value;
  }
  return out;
}

export function mergeCepeWithCounts(csvCepe: any, candCepe: any): any | null {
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

// Résultats de l'évaluation nationale des acquis scolaires (UEAS) déjà importés
// pour une DREN, plus la ligne nationale (CODE_DREN = 0). Ces scores ne se
// déduisent pas des effectifs : sans import, le tableau reste vide côté rapport.
export async function loadUeasRows(client: any, codeDren: number): Promise<any[]> {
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
export const labelKey = (expr: string) =>
  `regexp_replace(translate(upper(COALESCE(${expr}::text,'')), 'ÀÂÄÉÈÊËÎÏÔÖÙÛÜÇ-''.', 'AAAAEEEEIIOOUUUC'), '[^A-Z0-9]', '', 'g')`;

// Aggregate per-candidate CEPE results (stored in Supabase examen_cepe_candidates)
// into the same shape as normalizeImportedCepe — used as a fallback when the
// official Django examen_cepe table is empty for the requested year (e.g. 2025).
export async function aggregateCandidatesCepe(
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
            -- Mathématiques = moyenne des deux épreuves (Opération, Problème).
            -- Compter « op_sup10 + prob_sup10 » double le candidat et dépasse
            -- le total des candidats (taux > 100 %, cellule masquée).
            COUNT(*) FILTER (WHERE (("OP" / s.d_op) + ("PROBLEME" / s.d_prob)) / 2.0 >= 10) AS mths_sup10,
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
          SUM(op_sup10) AS op_sup10, SUM(prob_sup10) AS prob_sup10, SUM(mths_sup10) AS mths_sup10,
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

export async function aggregateCandidatesBepc(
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

export async function executeTdbDrenData(client: TdbClient, codeDren: number, annee: number) {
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
    version: TDB_VERSION, names, annee,
    dren: { population: popDren, annee_suivante: nextDren, annee_precedente: previousDren, ...allDren, ...agesDren, ...spread(drenPub), ressources: { ...drenPub.ressources, ...adminCounts, ...fokDren } },
    dren_prive: { annee_suivante: nextDrenPriv, annee_precedente: previousDrenPriv, ...spread(drenPriv) },
    mada: { population: popMada, annee_suivante: nextMada, annee_precedente: previousMada, ...allMada, ...agesMada, ...spread(madaPub), ressources: { ...madaPub.ressources, ...fokMada } },
    efficience,
    efficienceDrens,
    primaire_extra: { dren: { public: extraDrenPub, ensemble: extraDrenEns }, mada: { public: extraMadaPub, ensemble: extraMadaEns } },
  };
}

/**
 * Construit la réponse de l'action `getTdbDrenData` : rapport primaire DREN
 * (public, privé, ensemble, MADA) et bloc CEPE recalculé depuis les candidats.
 */
export async function loadTdbDrenData(
  client: TdbClient,
  codeDren: number,
  annee: number,
  getImportedRow: ImportedTdbRowGetter,
): Promise<any> {
  const examYear = await resolveExamenYear(client, annee);
  const rawData: any = await executeTdbDrenData(client, codeDren, annee);
  rawData.dren_prive = rawData.dren_prive || {};
  const [csvDren, csvMada, candDren, candMada, candDrenPriv, candDrenEns] = await Promise.all([
    getImportedRow('tdb_dren', { CODE_DREN: codeDren }),
    getImportedRow('tdb_mada', {}),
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
  return { ...rawData, examen_annee: examYear };
}

/**
 * Construit la réponse de l'action `getTdbDrenNiveau` (préscolaire, collège,
 * lycée) : sommes brutes par secteur, plus BEPC/UEAS pour le collège.
 */
export async function loadTdbDrenNiveau(
  client: TdbClient,
  codeDren: number,
  annee: number,
  niveau: NiveauDren,
): Promise<any> {
  const data: any = await executeTdbDrenNiveau(client, codeDren, annee, niveau);
  if (niveau === 'college') {
    const [bd, bm] = await Promise.all([
      aggregateCandidatesBepc(client, annee, { type: 'dren', codeDren }),
      aggregateCandidatesBepc(client, annee, { type: 'mada' }),
    ]);
    data.bepc_dren = bd || {};
    data.bepc_mada = bm || {};
    data.ueas = await loadUeasRows(client, codeDren);
  }
  return data;
}
