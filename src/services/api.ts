import { supabase } from "@/integrations/supabase/client";
import { DEFAULT_SCHOOL_YEAR, FIRST_SCHOOL_YEAR } from "@/utils/anneeScolaire";

const DEFAULT_DJANGO_BACKEND_URL = "https://dpe-men.mg";

function normalizeDjangoBackendUrl(url: string) {
  const cleaned = url.trim().replace(/\/$/, "");
  return cleaned.replace(/^https?:\/\/102\.16\.234\.114$/, DEFAULT_DJANGO_BACKEND_URL);
}

const DJANGO_BACKEND_URL = normalizeDjangoBackendUrl(
  import.meta.env.VITE_API_URL || DEFAULT_DJANGO_BACKEND_URL,
);

// L'URL utilisée par l'authentification est la référence : si elle est
// présente, on l'utilise aussi pour les appels `db-query`, afin d'éviter
// qu'un `VITE_SUPABASE_PROJECT_ID` obsolète (ou absent) ne pointe vers un
// autre projet en production. Le project ID ne sert que de repli.
const getSupabaseUrl = () => {
  const configuredUrl = import.meta.env.VITE_SUPABASE_URL;
  if (configuredUrl) return configuredUrl.replace(/\/$/, "");
  const projectId = import.meta.env.VITE_SUPABASE_PROJECT_ID;
  if (projectId) return `https://${projectId}.supabase.co`;
  return undefined;
};

// Helper function for direct database API calls via edge function
async function fetchDB<T>(action: string, params: Record<string, string | number> = {}): Promise<T> {
  const supabaseUrl = getSupabaseUrl();
  if (!supabaseUrl) {
    throw new Error(
      "Configuration Supabase manquante : VITE_SUPABASE_URL (ou VITE_SUPABASE_PROJECT_ID) n'est pas défini.",
    );
  }

  // Build query string with action and params
  const queryParams = new URLSearchParams({ action });
  Object.entries(params).forEach(([key, value]) => {
    queryParams.append(key, String(value));
  });

  const dbQueryUrl = `${supabaseUrl}/functions/v1/db-query?${queryParams.toString()}`;

  try {
    const response = await fetch(dbQueryUrl, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY}`,
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`DB API Error ${response.status}:`, errorText);
      throw new Error(`API Error: ${response.status} - ${response.statusText}`);
    }

    const contentType = response.headers.get('content-type');
    if (contentType && contentType.includes('application/json')) {
      return response.json();
    }

    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`Invalid JSON response`);
    }
  } catch (error) {
    console.error(`Error fetching ${action}:`, error);
    throw error;
  }
}

// Batch fetch - multiple queries in one DB connection (massive perf improvement)
export async function fetchDBBatch<T = Record<string, any[]>>(
  actions: Array<{ key: string; action: string; params?: Record<string, any> }>,
  timeoutMs = 60000
): Promise<T> {
  const supabaseUrl = getSupabaseUrl();
  const dbQueryUrl = `${supabaseUrl}/functions/v1/db-query?action=batch`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(dbQueryUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY}`,
      },
      body: JSON.stringify({ actions }),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`Batch API Error ${response.status}:`, errorText);
      throw new Error(`API Error: ${response.status}`);
    }
    return response.json();
  } finally {
    clearTimeout(timeoutId);
  }
}

// TDB DREN : lecture directe de la base du ministère via `/api/tdb`, sans
// passer par la fonction Supabase `db-query` (voir `api/tdb.ts`).
async function fetchTdbEndpoint<T>(
  action: string,
  params: Record<string, string | number | undefined> = {},
): Promise<T> {
  const query = new URLSearchParams({ action });
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined) query.append(key, String(value));
  });

  const response = await fetch(`/api/tdb?${query.toString()}`);
  if (!response.ok) {
    const errorText = await response.text();
    console.error(`TDB API Error ${response.status}:`, errorText);
    throw new Error(`API Error: ${response.status} - ${response.statusText}`);
  }
  return response.json();
}

// Helper for POST requests to edge function
async function fetchDBPost<T>(action: string, body: Record<string, any>): Promise<T> {
  const supabaseUrl = getSupabaseUrl();
  const dbQueryUrl = `${supabaseUrl}/functions/v1/db-query?action=${action}`;

  const response = await fetch(dbQueryUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`API Error: ${response.status} - ${errorText}`);
  }
  return response.json();
}

// Legacy proxy function for other endpoints (fallback)
async function fetchAPI<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const proxyUrl = `${DJANGO_BACKEND_URL}${endpoint}`;

  try {
    const response = await fetch(proxyUrl, {
      method: options?.method || 'GET',
      // Fix (audit 02/09/2026) : cette fonction est utilisée par authApi.login
      // (entre autres) pour appeler le backend Django, qui est sur un domaine
      // différent du frontend. Sans `credentials: 'include'`, le navigateur
      // n'attache aucun cookie à la requête ET refuse de stocker le
      // `Set-Cookie` de session renvoyé par Django au login (cross-origin) —
      // l'utilisateur restait donc anonyme pour Django malgré une réponse de
      // login réussie, ce qui ne se voyait que sur les endpoints protégés
      // (401 même en étant superuser côté React). Les helpers `djangoGet`/
      // `djangoPost` locaux de SIG.tsx et Admin.tsx avaient déjà ce
      // `credentials: 'include'` ; il manquait ici, sur le chemin partagé par
      // authApi/sigApi/usersApi/besoinsApi/eagerApi.
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...options?.headers,
      },
      body: options?.body,
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`API Error ${response.status}:`, errorText);
      throw new Error(`API Error: ${response.status} - ${response.statusText}`);
    }

    const contentType = response.headers.get('content-type');
    if (contentType && contentType.includes('application/json')) {
      return response.json();
    }

    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`Invalid JSON response`);
    }
  } catch (error) {
    console.error(`Error fetching ${endpoint}:`, error);
    throw error;
  }
}

export async function fetchDjangoOrFallback<T>(
  endpoint: string,
  action: string,
  params: Record<string, string | number> = {},
  accepts?: (data: T) => boolean
): Promise<T> {
  try {
    const data = await fetchAPI<T>(endpoint);
    if (!accepts || accepts(data)) return data;
    console.warn(
      `Django endpoint ${endpoint} returned data for another school year; falling back to Supabase action ${action}.`
    );
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    // Les erreurs de droits sont définitives : ne jamais les contourner via
    // une autre source. Les erreurs réseau/5xx du Django local ou distant,
    // elles, peuvent utiliser la source Supabase de secours.
    const isClientError = /API Error: (400|401|403)/i.test(errorMessage);

    if (isClientError) {
      throw error;
    }

    console.warn(`Django endpoint ${endpoint} is unavailable; falling back to Supabase action ${action}.`);
  }
  const fallback = await fetchDB<T>(action, params);
  if (accepts && !accepts(fallback)) {
    // Ne jamais présenter une autre année sous l'étiquette demandée, même si
    // la fonction Supabase déployée n'a pas encore été mise à jour.
    console.warn(
      `Supabase action ${action} also returned data for another school year; returning no rows.`
    );
    return [] as unknown as T;
  }
  return fallback;
}

// Certains déploiements Django ignorent le paramètre `annee` et renvoient
// toujours l'année courante : on refuse ces lignes pour ne pas afficher des
// données 2025 sous l'étiquette 2025-2026.
function isRequestedSchoolYear(rows: unknown, annee: number | string): boolean {
  if (!Array.isArray(rows)) return true;
  const expected = String(annee);
  const withYear = rows.filter(
    (row): row is { ANNEE_SCOLAIRE?: unknown } =>
      !!row && typeof row === "object" && "ANNEE_SCOLAIRE" in row &&
      (row as { ANNEE_SCOLAIRE?: unknown }).ANNEE_SCOLAIRE != null
  );
  if (withYear.length === 0) return true;
  return withYear.every((row) => String(row.ANNEE_SCOLAIRE) === expected);
}

// Les vues Supabase `v_*_n*` restent figées sur 2025 (colonnes annexes de
// l'année 2024-2025) : pour tous les millésimes servis par l'application on
// interroge d'abord l'endpoint serveur `/api/donnees`, qui lit les tables de
// collecte de l'année demandée avec le même SQL que `db-query`.
const RECENT_ENDPOINT_MIN_YEAR = FIRST_SCHOOL_YEAR;
const RECENT_ACTIONS = new Set([
  'getDataPrescolaire',
  'getDataPrimaire',
  'getDataCollege',
  'getDataLycee',
]);

const DONNEES_DJANGO_TIMEOUT_MS = 8_000;

// Cache mémoire du module Données : TTL de 10 minutes et déduplication.
const DONNEES_CACHE_TTL_MS = 10 * 60 * 1000;
const DONNEES_CACHE_MAX_ENTRIES = 100;

const donneesCache = new Map<string, { expiresAt: number; data: unknown }>();
const donneesInFlight = new Map<string, Promise<unknown>>();

let donneesCacheGeneration = 0;
let donneesCacheUser = "anonymous";

function fetchDonneesCached<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const cached = donneesCache.get(key);

  if (cached && cached.expiresAt > Date.now()) {
    return Promise.resolve(cached.data as T);
  }

  if (cached) donneesCache.delete(key);

  const pending = donneesInFlight.get(key);
  if (pending) return pending as Promise<T>;

  const generation = donneesCacheGeneration;

  const request = loader()
    .then((data) => {
      if (generation !== donneesCacheGeneration) return data;

      if (donneesCache.size >= DONNEES_CACHE_MAX_ENTRIES) {
        const oldestKey = donneesCache.keys().next().value;
        if (oldestKey !== undefined) donneesCache.delete(oldestKey);
      }

      donneesCache.set(key, {
        data,
        expiresAt: Date.now() + DONNEES_CACHE_TTL_MS,
      });

      return data;
    })
    .finally(() => {
      if (donneesInFlight.get(key) === request) {
        donneesInFlight.delete(key);
      }
    });

  donneesInFlight.set(key, request);
  return request;
}

/** Invalide le cache et les requêtes en cours du module Données. */
export function clearDonneesCache(): void {
  donneesCacheGeneration += 1;
  donneesCache.clear();
  donneesInFlight.clear();
}

/** Change l'identité propriétaire du cache Données. */
export function setDonneesCacheUser(username: string | null): void {
  const nextUser = username?.trim().toLowerCase() || "anonymous";

  if (nextUser === donneesCacheUser) return;

  donneesCacheUser = nextUser;
  clearDonneesCache();
}

function donneesCacheKey(
  action: string,
  params: Record<string, string | number> = {},
): string {
  return `donnees:${donneesCacheUser}:${action}:${JSON.stringify(params)}`;
}

async function fetchRecentEndpoint<T>(
  action: string,
  params: Record<string, string | number>,
): Promise<T | null> {
  if (!RECENT_ACTIONS.has(action)) return null;

  const query = new URLSearchParams({ action });
  Object.entries(params).forEach(([key, value]) => query.append(key, String(value)));

  const controller = new AbortController();
  const timeoutId = window.setTimeout(
    () => controller.abort(),
    DONNEES_DJANGO_TIMEOUT_MS,
  );

  try {
    const response = await fetch(`/api/donnees?${query.toString()}`, {
      signal: controller.signal,
    });
    if (!response.ok) {
      console.warn(`/api/donnees a répondu ${response.status} pour ${action}; repli sur Supabase.`);
      return null;
    }
    return (await response.json()) as T;
  } catch (error) {
    console.warn(
      `/api/donnees est indisponible ou trop lent pour ${action}; repli sur Supabase.`,
      error,
    );
    return null;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

/**
 * Fiches établissements : Django ne connaît pas les années > 2025 et renvoie
 * toujours 2025. Pour ces millésimes on saute Django et on passe par
 * `/api/donnees`, puis par la fonction Supabase en secours. Aucune autre
 * année n'est jamais présentée sous le libellé demandé.
 */
async function fetchDonneesEtab<T>(
  endpoint: string,
  action: string,
  params: Record<string, string | number>,
): Promise<T> {
  const accepts = (data: unknown) => isRequestedSchoolYear(data, params.annee);
  const annee = Number(params.annee);

  // Une année non entière (événement d'interface, valeur vide) ne doit pas
  // partir vers Django : celui-ci ignore le paramètre et renverrait une autre
  // année sous l'étiquette demandée.
  if (!Number.isInteger(annee)) {
    throw new Error(`Année scolaire invalide: ${String(params.annee)}`);
  }

  if (annee >= RECENT_ENDPOINT_MIN_YEAR) {
    const recent = await fetchRecentEndpoint<T>(action, params);
    if (recent != null && accepts(recent)) return recent;

    const fallback = await fetchDB<T>(action, params);
    if (!accepts(fallback)) {
      console.warn(
        `Aucune source ne fournit l'année ${annee} pour ${action}; aucune ligne renvoyée.`,
      );
      return [] as unknown as T;
    }
    return fallback;
  }

  return fetchDjangoOrFallback<T>(endpoint, action, params, accepts);
}

// Direct fetch for downloads (bypass proxy for file downloads)
function getDirectUrl(endpoint: string): string {
  return `${DJANGO_BACKEND_URL}${endpoint}`;
}

// Types based on Django models and views
export interface Dren {
  CODE_DREN: number;
  DREN: string;
}

export interface Cisco {
  CODE_CISCO: number;
  CODE_DREN?: number;
  CISCO: string;
}

export interface Zap {
  CODE_ZAP: number;
  CODE_CISCO?: number;
  CODE_DREN?: number;
  ZAP: string;
  CISCO?: string;
}

export interface COMMUNE {
  CODE_COMMUNE: number;
  CODE_CISCO?: number;
  CODE_DREN?: number;
  COMMUNE: string;
}

export interface Etablissement {
  CODE_ETAB: number | string;
  NOM_ETAB: string;
  SECTEUR?: number;
  CODE_DREN: number;
  CODE_CISCO: number;
  ZAP?: string;
  COMMUNE?: string;
  FOKONTANY?: string;
  latitude: number;
  longitude: number;
  effectifs?: number;
  sdc_be?: number;
  sdc_me?: number;
  sdc_requis?: number;
  places?: number;
  eligible_reconstruction?: boolean | number | null;
  eligible_rehabilitation?: boolean | number | null;
  eligible_extension?: boolean | number | null;
  gp_sections?: number;
  eff_t5?: number;
  eff_2024?: number;
  ANNEE_SCOLAIRE?: number;
  CATEGORIE_COMMUNE?: string;
  [key: string]: unknown;
}

/** Ligne complète renvoyée par l'une des trois vues d'éligibilité ORS N1. */
export interface EligibiliteN1Row {
  code_etab: number | string;
  nom_etab?: string | null;
  annee_scolaire?: number | string | null;
  code_dren?: number | string | null;
  dren?: string | null;
  code_cisco?: number | string | null;
  cisco?: string | null;
  zap?: string | null;
  commune?: string | null;
  categorie_commune?: string | null;
  salles_total?: number | null;
  salles_dur?: number | null;
  salles_dur_mauvais?: number | null;
  salles_locaux?: number | null;
  lignes_salles_inconnues?: number | null;
  lignes_type_inconnu?: number | null;
  eligible_rehabilitation?: boolean | number | null;
  eligible_reconstruction?: boolean | number | null;
  eligible_extension?: boolean | number | null;
  longitude?: number | null;
  latitude?: number | null;
  tama?: number | null;
  effectif_2026?: number | null;
  effectif_corrige?: number | null;
  nouvelle_cisco?: string | number | boolean | null;
  tama_calculable?: boolean | null;
  tama_applique?: boolean | null;
  [key: string]: unknown;
}

export interface GeoJSONFeatureCollection {
  type: string;
  features: Array<{
    type: string;
    properties: {
      name: string;
      code?: number | string;
      code_dren?: number;
      code_cisco?: number;
      population?: number;
      latitude?: number;
      longitude?: number;
    };
    geometry: any;
  }>;
}

export interface VillageEligibleNouvelleCreationFeatureCollection {
  type: "FeatureCollection";
  features: Array<{
    type: "Feature";
    id: number;
    properties: {
      id: number;
      run_id: number;
      code_dren: number;
      code_cisco: number;
      worldpop_id: number;
      village_id: number | null;
      village_nom: string | null;
      score: number;
      rang_selection: number;
      distance_village_m: number | null;
      correspondance_village: boolean;
      calcule_le: string;
    };
    geometry: any;
  }>;
}

export interface StatsData {
  [key: string]: number | undefined;
}

// Referentiel API - Based on src/referentiel/urls.py
export const referentielApi = {
  getDrens: () => fetchDB<Dren[]>('getDrens'),
  getCiscos: (codeDren: number) => fetchDB<Cisco[]>('getCiscos', { code_dren: codeDren }),
  getZapsByDren: (codeDren: number) => fetchAPI<Zap[]>(`/referentiel/zap/${codeDren}/`),
  getZapsByCisco: (codeCisco: number) => fetchAPI<Zap[]>(`/referentiel/zap/cisco/${codeCisco}/`),
};

// ORS Primaire API - Uses direct database connection
export const orsPrimaireApi = {
  getDrens: () => fetchDB<Dren[]>('getDrens'),
  getCiscos: (codeDren: number) => fetchDB<Cisco[]>('getCiscos', { code_dren: codeDren }),
  getLayerEtabN0: (codeDren: number, codeCisco: number) =>
    fetchDB<Etablissement[]>('getLayerEtabN0', { code_dren: codeDren, code_cisco: codeCisco }),
  getLayerEtabN1: (codeDren: number, codeCisco: number) =>
    fetchDB<Etablissement[]>('getLayerEtabN1', { code_dren: codeDren, code_cisco: codeCisco }),
  getLayerEtabN2: (codeDren: number, codeCisco: number) =>
    fetchDB<Etablissement[]>('getLayerEtabN2', { code_dren: codeDren, code_cisco: codeCisco }),
  getLayerEtabN3: (codeDren: number, codeCisco: number) =>
    fetchDB<Etablissement[]>('getLayerEtabN3', { code_dren: codeDren, code_cisco: codeCisco }),
  getLayerBesoinsN1: (codeDren: number, codeCisco: number) =>
    fetchDB<Etablissement[]>('getLayerBesoinsN1', { code_dren: codeDren, code_cisco: codeCisco }),
  getLayerEligibleRehabilitationN1: (codeDren: number, codeCisco: number) =>
    fetchAPI<EligibiliteN1Row[]>(`/orsprimaire/layerEligibleRehabilitationN1/${codeDren}/${codeCisco}`),
  getLayerEligibleReconstructionN1: (codeDren: number, codeCisco: number) =>
    fetchAPI<EligibiliteN1Row[]>(`/orsprimaire/layerEligibleReconstructionN1/${codeDren}/${codeCisco}`),
  getLayerEligibleExtensionN1: (codeDren: number, codeCisco: number) =>
    fetchAPI<EligibiliteN1Row[]>(`/orsprimaire/layerEligibleExtensionN1/${codeDren}/${codeCisco}`),
  getVillages: (codeDren: number, codeCisco: number) =>
    fetchDB<any[]>('getVillages', { code_dren: codeDren, code_cisco: codeCisco }),
  getVillagesEligiblesNouvelleCreation: (
    codeDren: number,
    codeCisco: number = 0
  ) =>
    fetchAPI<VillageEligibleNouvelleCreationFeatureCollection>(
      `/orsprimaire/layerVillagesEligiblesNouvelleCreation/${codeDren}/${codeCisco}`
    ),
  getLayerDren: (codeDren: number) =>
    fetchDB<Array<{ shape: GeoJSONFeatureCollection }>>('getLayerDren', { code_dren: codeDren }),
  getLayerCisco: (codeDren: number, codeCisco: number) =>
    fetchDB<Array<{ shape: GeoJSONFeatureCollection }>>('getLayerCisco', { code_dren: codeDren, code_cisco: codeCisco }),
  getLayerCommune: (codeDren: number, codeCisco: number) =>
    fetchDB<Array<{ shape: GeoJSONFeatureCollection }>>('getLayerCommune', { code_dren: codeDren, code_cisco: codeCisco }),
  getLayerFokontany: (codeDren: number, codeCisco: number) =>
    fetchDB<Array<{ shape: GeoJSONFeatureCollection }>>('getLayerFokontany', { code_dren: codeDren, code_cisco: codeCisco }),
  downloadCsv: (codeDren: number, codeCisco: number) =>
    `${getSupabaseUrl()}/functions/v1/db-query?action=downloadCsv&code_dren=${codeDren}&code_cisco=${codeCisco}&type=primaire`,
  downloadNationalCsv: () => `${getSupabaseUrl()}/functions/v1/db-query?action=downloadNationalCsv&type=primaire`,
  getNouvelleCreation: () => fetchDB<any[]>('getNouvelleCreation'),
  getVillagesExclus: (codeDren: number, codeCisco: number) =>
    fetchDB<Array<{ shape: GeoJSONFeatureCollection }>>('getVillagesExclus', { code_dren: codeDren, code_cisco: codeCisco }),
};

// ORS College API - Uses direct database connection
export const orsCollegeApi = {
  getDrens: () => fetchDB<Dren[]>('getDrens'),
  getCiscos: (codeDren: number) => fetchDB<Cisco[]>('getCiscos', { code_dren: codeDren }),
  getLayerEtabN1: (codeDren: number, codeCisco: number) =>
    fetchDB<Etablissement[]>('getLayerEtabN1', { code_dren: codeDren, code_cisco: codeCisco }),
  getLayerEtabN2: (codeDren: number, codeCisco: number) =>
    fetchDB<Etablissement[]>('getLayerEtabN2', { code_dren: codeDren, code_cisco: codeCisco }),
  getLayerBesoinsN2: (codeDren: number, codeCisco: number) =>
    fetchDB<Etablissement[]>('getLayerBesoinsN2', { code_dren: codeDren, code_cisco: codeCisco }),
  getVillages: (codeDren: number, codeCisco: number) =>
    fetchDB<any[]>('getVillages', { code_dren: codeDren, code_cisco: codeCisco }),
  getLayerDren: (codeDren: number) =>
    fetchDB<Array<{ shape: GeoJSONFeatureCollection }>>('getLayerDren', { code_dren: codeDren }),
  getLayerCisco: (codeDren: number, codeCisco: number) =>
    fetchDB<Array<{ shape: GeoJSONFeatureCollection }>>('getLayerCisco', { code_dren: codeDren, code_cisco: codeCisco }),
  getLayerCommune: (codeDren: number, codeCisco: number) =>
    fetchDB<Array<{ shape: GeoJSONFeatureCollection }>>('getLayerCommune', { code_dren: codeDren, code_cisco: codeCisco }),
  downloadCsv: (codeDren: number, codeCisco: number) =>
    `${getSupabaseUrl()}/functions/v1/db-query?action=downloadCsv&code_dren=${codeDren}&code_cisco=${codeCisco}&type=college`,
};

// ORS Lycee API - Uses direct database connection
export const orsLyceeApi = {
  getDrens: () => fetchDB<Dren[]>('getDrens'),
  getCiscos: (codeDren: number) => fetchDB<Cisco[]>('getCiscos', { code_dren: codeDren }),
  getLayerEtabN2: (codeDren: number, codeCisco: number) =>
    fetchDB<Etablissement[]>('getLayerN2', { code_dren: codeDren, code_cisco: codeCisco }),
  getLayerEtabN3: (codeDren: number, codeCisco: number) =>
    fetchDB<Etablissement[]>('getLayerN3', { code_dren: codeDren, code_cisco: codeCisco }),
  getLayerBesoinsN3: (codeDren: number, codeCisco: number) =>
    fetchDB<Etablissement[]>('getLayerBesoinsN3', { code_dren: codeDren, code_cisco: codeCisco }),
  getVillages: (codeDren: number, codeCisco: number) =>
    fetchDB<any[]>('getVillages', { code_dren: codeDren, code_cisco: codeCisco }),
  getLayerDren: (codeDren: number) =>
    fetchDB<Array<{ shape: GeoJSONFeatureCollection }>>('getLayerDren', { code_dren: codeDren }),
  getLayerCisco: (codeDren: number, codeCisco: number) =>
    fetchDB<Array<{ shape: GeoJSONFeatureCollection }>>('getLayerCisco', { code_dren: codeDren, code_cisco: codeCisco }),
  getLayerCommune: (codeDren: number, codeCisco: number) =>
    fetchDB<Array<{ shape: GeoJSONFeatureCollection }>>('getLayerCommune', { code_dren: codeDren, code_cisco: codeCisco }),
  getNouvelleCreation: () => fetchDB<any[]>('getNouvelleCreationN3'),
  getVillagesExclus: (codeDren: number, codeCisco: number) =>
    fetchDB<Array<{ shape: GeoJSONFeatureCollection }>>('getVillagesExclusN3', { code_dren: codeDren, code_cisco: codeCisco }),
  downloadCsv: (codeDren: number, codeCisco: number) =>
    `${getSupabaseUrl()}/functions/v1/db-query?action=downloadCsv&code_dren=${codeDren}&code_cisco=${codeCisco}&type=lycee`,
};

// ===== Diagnostic API (dataset officiel MEN, base de données DPE) =====
export interface DiagnosticDataset {
  warnings?: string[];
  scope: { codeDren: number; codeCisco: number };
  years: number[];
  population: Record<string, any>;
  annees: Record<string, any>;
  indicateurs: Record<string, any>;
  retention: Record<string, any>;
}

// Dashboard API - Uses direct database connection
export const dashboardApi = {
  saveYears: (years: number[] | null, sessionToken: string) =>
    fetchDBPost<{ saved: boolean }>('saveDashboardYears', { years, sessionToken }),
  getDrens: () => fetchDB<Dren[]>('getDrens'),
  getCiscos: (codeDren: number) => fetchDB<Cisco[]>('getCiscos', { code_dren: codeDren }),
  getStatsEtablissements: (codeDren: number, codeCisco: number, secteur: number) =>
    fetchDB<StatsData[]>('getStatsEtablissements', { code_dren: codeDren, code_cisco: codeCisco, secteur }),
  getStatsElevesN0N1: (codeDren: number, codeCisco: number, secteur: number) =>
    fetchDB<StatsData[]>('getStatsElevesN0N1', { code_dren: codeDren, code_cisco: codeCisco, secteur }),
  getStatsElevesN2N3: (codeDren: number, codeCisco: number, secteur: number) =>
    fetchDB<StatsData[]>('getStatsElevesN2N3', { code_dren: codeDren, code_cisco: codeCisco, secteur }),
  getStatsEnseignants: (codeDren: number, codeCisco: number, secteur: number) =>
    fetchDB<StatsData[]>('getStatsEnseignants', { code_dren: codeDren, code_cisco: codeCisco, secteur }),
  getStatsPlacesAssises: (codeDren: number, codeCisco: number, secteur: number) =>
    fetchDB<StatsData[]>('getStatsPlacesAssises', { code_dren: codeDren, code_cisco: codeCisco, secteur }),
  getStatsDiplomes: (codeDren: number, codeCisco: number, secteur: number) =>
    fetchDB<any[]>('getStatsDiplomes', { code_dren: codeDren, code_cisco: codeCisco, secteur }),
  getZapCount: () => fetchDB<any[]>('getZapCount'),
  getAvailableYears: (filters: { code_dren?: number; code_cisco?: number; code_zap?: number; code_etab?: number; niveau?: 'primaire' | 'college' | 'lycee' } = {}) =>
    fetchDB<Array<{ annee: number }>>('getAvailableYears', filters),
};

// TDB API - Uses direct database connection to avoid SSL issues
export const tdbApi = {
  getEfficiencePopulation: async (scope: 'ecole' | 'zap' | 'cisco' | 'dren', filters: { code_dren?: number; code_cisco?: number; code_zap?: number }, annee: number) => {
    const action = { ecole: 'getTdbEcole', zap: 'getTdbZap', cisco: 'getTdbCisco', dren: 'getTdbDren' }[scope];
    const response = scope === 'dren'
      ? await fetchTdbEndpoint<{ data?: any[] }>('getTdbDren', { code_dren: filters.code_dren ?? 0 })
      : await fetchDB<{ data?: any[] }>(action, filters);
    const codeKey = { ecole: 'CODE_ETAB', zap: 'CODE_ZAP', cisco: 'CODE_CISCO', dren: 'CODE_DREN' }[scope];
    const rows = (Array.isArray(response.data) ? response.data : []).map(row => ({ ...row, ...(row.data || {}) }))
      .filter(row => {
        const year = row.ANNEE_SCOLAIRE ?? row.annee_scolaire ?? row.ANNEE ?? row.annee;
        return year === undefined || Number(year) === annee;
      }).sort((a, b) => String(b.imported_at || '').localeCompare(String(a.imported_at || '')));
    const seen = new Set<string>();
    return rows.filter(row => {
      const code = String(row[codeKey] ?? row[codeKey.toLowerCase()] ?? '');
      if (!code || seen.has(code)) return false;
      seen.add(code); return true;
    });
  },
  getNbrStdDren: async (codeDren: number) => {
    const data = await fetchDB<Array<{ cisco: any[]; zap: any[] }>>('getTdbNbrStdDren', { code_dren: codeDren });
    return data[0] || { cisco: [], zap: [] };
  },
  getTdb111: (codeDren: number) => fetchDB<any[]>('getTdb111', { code_dren: codeDren }),
  getCiscos: (codeDren: number) =>
    fetchDB<Cisco[]>('getCiscos', { code_dren: codeDren }),
  getZaps: (codeCisco: number) =>
    fetchDB<Zap[]>('getTdbZapsByCisco', { code_cisco: codeCisco }),
  getTdbZapData: (codeZap: number, codeCisco: number, codeDren: number, annee: number = DEFAULT_SCHOOL_YEAR) =>
    fetchDB<any>('getTdbZapData', { code_zap: codeZap, code_cisco: codeCisco, code_dren: codeDren, annee }),
  getTdbCiscoData: (codeCisco: number, codeDren: number, annee: number = DEFAULT_SCHOOL_YEAR) =>
    fetchDB<any>('getTdbCiscoData', { code_cisco: codeCisco, code_dren: codeDren, annee }),
  getTdbDrenData: (codeDren: number, annee: number = DEFAULT_SCHOOL_YEAR) =>
    fetchTdbEndpoint<any>('getTdbDrenData', { code_dren: codeDren, annee }),
  getTdbDrenNiveau: (codeDren: number, annee: number, niveau: 'presco' | 'college' | 'lycee') =>
    fetchTdbEndpoint<any>('getTdbDrenNiveau', { code_dren: codeDren, annee, niveau }),
  getDrens: () => fetchTdbEndpoint<Dren[]>('getDrens'),
  getAvailableYears: (filters: { code_dren?: number; niveau?: 'primaire' | 'college' | 'lycee' } = {}) =>
    fetchTdbEndpoint<Array<{ annee: number }>>('getAvailableYears', filters),
 getEcolesByZap: (codeZap: number, annee: number = DEFAULT_SCHOOL_YEAR, niveau: 'primaire' | 'college' | 'lycee' = 'primaire') =>
   fetchDB<Array<{ CODE_ETAB: number; NOM_ETAB: string; SECTEUR: number }>>('getEcolesByZap', { code_zap: codeZap, annee, niveau }),
  getTdbEcoleData: (codeEtab: number, codeZap: number, codeCisco: number, codeDren: number, annee: number = DEFAULT_SCHOOL_YEAR, niveau: 'primaire' | 'college' | 'lycee' = 'primaire') =>
    fetchDB<any>('getTdbEcoleData', { code_etab: codeEtab, code_zap: codeZap, code_cisco: codeCisco, code_dren: codeDren, annee, niveau }),
  getTdbMadaSnapshot: () =>
    fetchDB<any>('getTdbMadaSnapshot', {}),
  getTdbDrenSnapshot: (codeDren: number) =>
    fetchDB<any>('getTdbDrenSnapshot', { code_dren: codeDren }),
  getTdbCiscoSnapshot: (codeCisco: number, codeDren: number) =>
    fetchDB<any>('getTdbCiscoSnapshot', { code_cisco: codeCisco, code_dren: codeDren }),
  getTdbZapSnapshot: (codeZap: number, codeCisco: number, codeDren: number) =>
    fetchDB<any>('getTdbZapSnapshot', { code_zap: codeZap, code_cisco: codeCisco, code_dren: codeDren }),
  getTdbEcoleSnapshot: (codeEtab: number, codeZap: number, codeCisco: number, codeDren: number) =>
    fetchDB<any>('getTdbEcoleSnapshot', { code_etab: codeEtab, code_zap: codeZap, code_cisco: codeCisco, code_dren: codeDren }),
  getListePdfs: async (dren: string, cisco: string, zap: string) => {
    try {
      return await fetchAPI<{ pdfs: Array<{ name: string; url: string }> }>(
        `/tdb/liste_pdfs/?dren=${encodeURIComponent(dren)}&cisco=${encodeURIComponent(cisco)}&zap=${encodeURIComponent(zap)}`
      );
    } catch (error) {
      console.error('Error fetching PDFs:', error);
      return { pdfs: [] };
    }
  },
};

// ====================== SIG API - Django Direct ======================
export const sigApi = {
  getDrens: () =>
    fetchAPI<Dren[]>('/sig/dren/'),

  getCiscos: (codeDren: number) =>
    fetchAPI<Cisco[]>(`/sig/cisco/${codeDren}/`),

  getLayerEtabN0: (codeDren: number, codeCisco: number) =>
    fetchAPI<Etablissement[]>(`/sig/etab/n0/${codeDren}/${codeCisco}/`),

  getLayerEtabN1: (codeDren: number, codeCisco: number) =>
    fetchAPI<Etablissement[]>(`/sig/etab/n1/${codeDren}/${codeCisco}/`),

  getLayerEtabN2: (codeDren: number, codeCisco: number) =>
    fetchAPI<Etablissement[]>(`/sig/etab/n2/${codeDren}/${codeCisco}/`),

  getLayerEtabN3: (codeDren: number, codeCisco: number) =>
    fetchAPI<Etablissement[]>(`/sig/etab/n3/${codeDren}/${codeCisco}/`),

  getVillages: (codeDren: number, codeCisco: number) =>
    fetchAPI<any[]>(`/sig/village/${codeDren}/${codeCisco}/`),

  getEtabNonGeolocalise: (codeDren: number, codeCisco: number) =>
    fetchAPI<any[]>(`/sig/etab/non-geolocalise/${codeDren}/${codeCisco}/`),

  getLayerDren: (codeDren: number) =>
    fetchAPI<Array<{ shape: GeoJSONFeatureCollection }>>(`/sig/shape/dren/${codeDren}/`),

  getLayerCisco: (codeDren: number, codeCisco: number) =>
    fetchAPI<Array<{ shape: GeoJSONFeatureCollection }>>(`/sig/shape/cisco/${codeDren}/${codeCisco}/`),

  getLayerCommune: (codeDren: number, codeCisco: number) =>
    fetchAPI<Array<{ shape: GeoJSONFeatureCollection }>>(`/sig/shape/commune/${codeDren}/${codeCisco}/`),

  getLayerFokontany: (codeDren: number, codeCisco: number) =>
    fetchAPI<Array<{ shape: GeoJSONFeatureCollection }>>(`/sig/shape/fokontany/${codeDren}/${codeCisco}/`),

  geolocaliserEtab: (codeEtab: number, longitude: number, latitude: number) =>
    fetchAPI<any>('/sig/geolocaliser/etablissement/', {
      method: 'POST',
      body: JSON.stringify({ code_etab: codeEtab, longitude, latitude }),
    }),

  updatePositionEtab: (codeEtab: number, longitude: number, latitude: number) =>
  fetchAPI<any>('/sig/deplacements/update-position-etablissement/', {
    method: 'POST',
    body: JSON.stringify({
      code_etab: codeEtab,
      nouveau_lat: latitude,
      nouveau_lng: longitude,
    }),
  }),
  geolocaliserVillage: (data: {
    name: string;
    dren: number;
    cisco: number;
    population: number;
    airtel: boolean;
    orange: boolean;
    telma: boolean;
    elec: boolean;
    eau: boolean;
    latitude: number;
    longitude: number;
  }) =>
    fetchAPI<any>('/sig/geolocaliser/village/', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updatePositionVillage: (id: number, longitude: number, latitude: number) =>
    fetchAPI<any>('/sig/update/village/', {
      method: 'POST',
      body: JSON.stringify({ id, longitude, latitude }),
    }),

  getConfig: (key: string) =>
    fetchAPI<any>(`/api/config/${key}/`),

  setConfig: (key: string, value: any) =>
    fetchAPI<any>('/api/config/', {
      method: 'POST',
      body: JSON.stringify({ key, value }),
    }),
};

// Auth API - Based on src/login/urls.py
export const authApi = {
  login: async (username: string, password: string) => {
    return fetchAPI<any>('/login/', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
  },
  logout: () => fetchAPI<any>('/login/logout/', { method: 'POST' }),
};

// Cache mémoire DataViz : évite les rechargements identiques et fusionne
// les requêtes simultanées. Les erreurs ne sont jamais mises en cache.
const DATAVIZ_CACHE_TTL_MS = 5 * 60 * 1000;
const datavizCache = new Map<string, { expiresAt: number; data: unknown }>();
const datavizInFlight = new Map<string, Promise<unknown>>();

function fetchDataVizCached<T>(endpoint: string): Promise<T> {
  const now = Date.now();
  const cached = datavizCache.get(endpoint);

  if (cached && cached.expiresAt > now) {
    return Promise.resolve(cached.data as T);
  }
  if (cached) datavizCache.delete(endpoint);

  const pending = datavizInFlight.get(endpoint);
  if (pending) return pending as Promise<T>;

  const request = fetchAPI<T>(endpoint)
    .then((data) => {
      datavizCache.set(endpoint, {
        data,
        expiresAt: Date.now() + DATAVIZ_CACHE_TTL_MS,
      });
      return data;
    })
    .finally(() => {
      datavizInFlight.delete(endpoint);
    });

  datavizInFlight.set(endpoint, request);
  return request;
}

export function clearDataVizCache(): void {
  datavizCache.clear();
}

// DataViz API - Django uniquement, sans fallback Supabase
export const datavizApi = {
  getHeatmapN0: () => fetchDataVizCached<any[]>('/dataviz/layerHeatmapEtabN0/'),
  getHeatmapN1: () => fetchDataVizCached<any[]>('/dataviz/layerHeatmapEtabN1/'),
  getHeatmapN2: () => fetchDataVizCached<any[]>('/dataviz/layerHeatmapEtabN2/'),
  getHeatmapN3: () => fetchDataVizCached<any[]>('/dataviz/layerHeatmapEtabN3/'),
  getLayerDren: () => fetchDataVizCached<any[]>('/dataviz/layerDren/'),
  getLayerCisco: () => fetchDataVizCached<any[]>('/dataviz/layerCisco/'),
  getLayerCommune: (code: number) =>
    fetchDataVizCached<any[]>(`/dataviz/layerCommune/${code}`),
  getDataDren: (niveau: number) =>
    fetchDataVizCached<any[]>(`/dataviz/getDataDren/?niveau=${niveau}`),
  getDataCisco: (niveau: number) =>
    fetchDataVizCached<any[]>(`/dataviz/getDataCisco/?niveau=${niveau}`),
  getDataCommune: (code: number, niveau: number) =>
    fetchDataVizCached<any[]>(`/dataviz/getDataCommune/${code}?niveau=${niveau}`),
  getDataEtab: (code: number, niveau: number) =>
    fetchDataVizCached<any[]>(`/dataviz/getDataEtab/${code}/?niveau=${niveau}`),
};
// ==================== DONNEES API - DJANGO DIRECT ====================
export const donneesApi = {
  getDrens: () =>
    fetchDonneesCached(donneesCacheKey('getDrens'), () => fetchDB<Dren[]>('getDrens')),

  getCiscos: (codeDren: number) => {
    const params = { code_dren: codeDren };
    return fetchDonneesCached(donneesCacheKey('getCiscos', params), () =>
      fetchDB<Cisco[]>('getCiscos', params),
    );
  },

  getZaps: (
    codeDren: number,
    codeCisco: number,
    codeCommune: number = 0
  ) => {
    const params = { code_dren: codeDren, code_cisco: codeCisco, code_commune: codeCommune };
    return fetchDonneesCached(donneesCacheKey('getZaps', params), () =>
      fetchDB<Zap[]>('getZaps', params),
    );
  },

  getCommunes: (
    codeDren: number,
    codeCisco: number,
    codeZap: number = 0
  ) => {
    const params = { code_dren: codeDren, code_cisco: codeCisco, code_zap: codeZap };
    return fetchDonneesCached(donneesCacheKey('getCommunes', params), () =>
      fetchDB<COMMUNE[]>('getCommunes', params),
    );
  },

  getEtabN0: (
    codeDren: number,
    codeCisco: number,
    codeCommune: number = 0,
    codeZap: number = 0,
    secteur: number = 2,
    annee: number | string = DEFAULT_SCHOOL_YEAR
  ) =>
    fetchDonneesCached(
      donneesCacheKey('getDataPrescolaire', {
        endpoint: `/donnees/dataPrescolaire/${codeDren}/${codeCisco}/${codeCommune}/${codeZap}/${secteur}?annee=${annee}`,
      }),
      () =>
        fetchDonneesEtab<any[]>(
      `/donnees/dataPrescolaire/${codeDren}/${codeCisco}/${codeCommune}/${codeZap}/${secteur}?annee=${annee}`,
      'getDataPrescolaire',
      {
        code_dren: codeDren,
        code_cisco: codeCisco,
        code_commune: codeCommune,
        code_zap: codeZap,
        secteur,
        annee,
      },
    ),
    ),

  getEtabN1: (
    codeDren: number,
    codeCisco: number,
    codeCommune: number = 0,
    codeZap: number = 0,
    secteur: number = 2,
    annee: number | string = DEFAULT_SCHOOL_YEAR
  ) =>
    fetchDonneesCached(
      donneesCacheKey('getDataPrimaire', {
        endpoint: `/donnees/dataPrimaire/${codeDren}/${codeCisco}/${codeCommune}/${codeZap}/${secteur}?annee=${annee}`,
      }),
      () =>
        fetchDonneesEtab<any[]>(
      `/donnees/dataPrimaire/${codeDren}/${codeCisco}/${codeCommune}/${codeZap}/${secteur}?annee=${annee}`,
      'getDataPrimaire',
      {
        code_dren: codeDren,
        code_cisco: codeCisco,
        code_commune: codeCommune,
        code_zap: codeZap,
        secteur,
        annee,
      },
    ),
    ),

  getEtabN2: (
    codeDren: number,
    codeCisco: number,
    codeCommune: number = 0,
    codeZap: number = 0,
    secteur: number = 2,
    annee: number | string = DEFAULT_SCHOOL_YEAR
  ) =>
    fetchDonneesCached(
      donneesCacheKey('getDataCollege', {
        endpoint: `/donnees/dataCollege/${codeDren}/${codeCisco}/${codeCommune}/${codeZap}/${secteur}?annee=${annee}`,
      }),
      () =>
        fetchDonneesEtab<any[]>(
      `/donnees/dataCollege/${codeDren}/${codeCisco}/${codeCommune}/${codeZap}/${secteur}?annee=${annee}`,
      'getDataCollege',
      {
        code_dren: codeDren,
        code_cisco: codeCisco,
        code_commune: codeCommune,
        code_zap: codeZap,
        secteur,
        annee,
      },
    ),
    ),

  getEtabN3: (
    codeDren: number,
    codeCisco: number,
    codeCommune: number = 0,
    codeZap: number = 0,
    secteur: number = 2,
    annee: number | string = DEFAULT_SCHOOL_YEAR
  ) =>
    fetchDonneesCached(
      donneesCacheKey('getDataLycee', {
        endpoint: `/donnees/dataLycee/${codeDren}/${codeCisco}/${codeCommune}/${codeZap}/${secteur}?annee=${annee}`,
      }),
      () =>
        fetchDonneesEtab<any[]>(
      `/donnees/dataLycee/${codeDren}/${codeCisco}/${codeCommune}/${codeZap}/${secteur}?annee=${annee}`,
      'getDataLycee',
      {
        code_dren: codeDren,
        code_cisco: codeCisco,
        code_commune: codeCommune,
        code_zap: codeZap,
        secteur,
        annee,
      },
    ),
    ),

  getListeEtablissements: (
    codeDren: number,
    codeCisco: number,
    codeCommune: number,
    codeZap: number,
    niveau: number,
    secteur: number,
    annee: number = DEFAULT_SCHOOL_YEAR
  ) =>
    fetchDonneesCached(
      donneesCacheKey('getListeEtablissements', {
        endpoint: `/donnees/listeEtablissements/${codeDren}/${codeCisco}/${codeCommune}/${codeZap}/${niveau}/${secteur}?annee=${annee}`,
      }),
      () =>
        fetchDonneesEtab<any[]>(
      `/donnees/listeEtablissements/${codeDren}/${codeCisco}/${codeCommune}/${codeZap}/${niveau}/${secteur}?annee=${annee}`,
      'getListeEtablissements',
      {
        code_dren: codeDren,
        code_cisco: codeCisco,
        code_commune: codeCommune,
        code_zap: codeZap,
        niveau,
        secteur,
        annee,
      }
    ),
    ),
};

export const besoinsApi = {
  getDrens: () => fetchDjangoOrFallback<Dren[]>('/besoins/dren/', 'getDrens'),
  getCiscos: (codeDren: number) =>
    fetchDjangoOrFallback<Cisco[]>(`/besoins/cisco/${codeDren}/`, 'getCiscos', {
      code_dren: codeDren,
    }),
  getZaps: (codeDren: number, codeCisco: number) =>
    fetchDjangoOrFallback<Zap[]>(`/besoins/zap/${codeDren}/${codeCisco}/`, 'getZaps', {
      code_dren: codeDren,
      code_cisco: codeCisco,
      code_commune: 0,
    }),

  getBesoinsN1: (codeDren = 0, codeCisco = 0, codeZap = 0, annee = DEFAULT_SCHOOL_YEAR) =>
    fetchDjangoOrFallback<any[]>(`/besoins/n1/${codeDren}/${codeCisco}/${codeZap}/${annee}/`, 'getBesoinsPrimaire', {
      code_dren: codeDren, code_cisco: codeCisco, code_zap: codeZap, annee,
    }),

  getBesoinsN2: (codeDren = 0, codeCisco = 0, codeZap = 0, annee = DEFAULT_SCHOOL_YEAR) =>
    fetchDjangoOrFallback<any[]>(`/besoins/n2/${codeDren}/${codeCisco}/${codeZap}/${annee}/`, 'getBesoinsCollege', {
      code_dren: codeDren, code_cisco: codeCisco, code_zap: codeZap, annee,
    }),

  getBesoinsN3: (codeDren = 0, codeCisco = 0, codeZap = 0, annee = DEFAULT_SCHOOL_YEAR) =>
    fetchDjangoOrFallback<any[]>(`/besoins/n3/${codeDren}/${codeCisco}/${codeZap}/${annee}/`, 'getBesoinsLycee', {
      code_dren: codeDren, code_cisco: codeCisco, code_zap: codeZap, annee,
    }),
};

// Diagnostic API - Based on src/diagnostic/urls.py
export const diagnosticApi = {
  getDataset: (codeDren: number, codeCisco: number, sessionToken: string) =>
    fetchDBPost<DiagnosticDataset>('getDiagnosticDataset', { codeDren, codeCisco, sessionToken }),
  getDrens: () => fetchDB<Dren[]>('getDrens'),
  getCiscos: (codeDren: number) => fetchDB<Cisco[]>('getCiscos', { code_dren: codeDren }),
  getDiagnostic: (codeDren: number, codeCisco: number) =>
    fetchAPI<any[]>(`/diagnostic/data/${codeDren}/${codeCisco}`),
};

// EAGER API - Based on src/eager/urls.py
export const eagerApi = {
  getDashboard: () => fetchAPI<any>('/eager/dashboard/'),
  getData: () => fetchAPI<any[]>('/eager/data/'),
  checkData: (params: any) => fetchAPI<any>('/eager/datachecking/', {
    method: 'POST',
    body: JSON.stringify(params),
  }),
  generateUniqueId: (params: any) => fetchAPI<any>('/eager/generate_unique_id/', {
    method: 'POST',
    body: JSON.stringify(params),
  }),
};

// Users API - Based on src/utilisateurs/urls.py
export const usersApi = {
  getUsers: () => fetchAPI<any[]>('/utilisateurs/'),
  createUser: async (data: {
    username: string;
    password: string;
    first_name: string;
    last_name: string;
  }) => fetchAPI<any>('/utilisateurs/', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
  updateProfile: async (data: {
    username?: string;
    password: string;
    first_name?: string;
    last_name?: string;
    new_password?: string;
    confirm_password?: string;
  }) => fetchAPI<any>('/utilisateurs/profil/', {
    method: 'POST',
    body: JSON.stringify(data),
  }),
};

// Export all APIs
export default {
  referentiel: referentielApi,
  orsPrimaire: orsPrimaireApi,
  orsCollege: orsCollegeApi,
  orsLycee: orsLyceeApi,
  dashboard: dashboardApi,
  tdb: tdbApi,
  sig: sigApi,
  dataviz: datavizApi,
  donnees: donneesApi,
  diagnostic: diagnosticApi,
  eager: eagerApi,
  auth: authApi,
  users: usersApi,
};