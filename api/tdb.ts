/**
 * Endpoint serveur du TDB DREN (et du référentiel DREN/années).
 *
 * Remplace l'appel à l'edge function Supabase `db-query` pour le tableau de
 * bord DREN : la connexion se fait directement sur le serveur PostgreSQL du
 * ministère, avec la configuration déjà présente dans le projet Django
 * (`src/dpeapp/settings.py` : 102.16.234.114:5453, base `dpeapp`).
 *
 * Les requêtes et l'agrégation CEPE (moyenne Maths (Opération + Problème) / 2
 * pour « % ≥ 10 ») sont partagées avec la fonction Supabase via
 * `supabase/functions/db-query/tdbDrenData.ts`, afin qu'un seul calcul serve
 * les deux sources.
 *
 * GET /api/tdb?action=getTdbDrenData&code_dren=51&annee=2026
 * GET /api/tdb?action=getTdbDrenNiveau&code_dren=51&annee=2026&niveau=college
 * GET /api/tdb?action=getTdbDren&code_dren=51
 * GET /api/tdb?action=getDrens
 * GET /api/tdb?action=getAvailableYears&code_dren=51&niveau=primaire
 *
 * Variables d'environnement (serveur uniquement, jamais exposées au bundle) :
 *   DATABASE_URL (prioritaire) ou DB_HOST / DB_PORT / DB_NAME / DB_USER / DB_PASSWORD.
 *   À défaut, les identifiants de `src/dpeapp/settings.py` sont utilisés.
 */

import pg from "pg";
import { ensureTdbTables, latestTdbRow, type TdbTable } from "../supabase/functions/db-query/tdbStore.js";
import {
  loadTdbDrenData,
  loadTdbDrenNiveau,
  type TdbClient,
} from "../supabase/functions/db-query/tdbDrenData.js";
import type { NiveauDren } from "../supabase/functions/db-query/tdbDrenNiveau.js";

// Les rapports DREN agrègent plusieurs tables fpe_* : une requête peut
// dépasser la minute. Sans cette limite explicite, Vercel coupe l'appel à la
// durée par défaut (10 s) et renvoie une erreur 500 sans corps JSON.
export const maxDuration = 300;

const { Pool, types } = pg;

// int8/bigint et numeric : mêmes types côté client que la fonction Supabase.
types.setTypeParser(20, (value: string) => Number(value));
types.setTypeParser(1700, (value: string) => Number(value));

// Configuration de repli : celle du backend Django du ministère.
const DJANGO_DB = {
  host: "102.16.234.114",
  port: 5453,
  database: "dpeapp",
  user: "dpeapp",
  password: "s3cret!",
};

let pool: pg.Pool | null = null;

function getConnectionConfig(): pg.PoolConfig {
  const connectionString =
    process.env.DATABASE_URL ??
    process.env.POSTGRES_URL ??
    process.env.POSTGRES_URL_NON_POOLING ??
    process.env.SUPABASE_DB_URL ??
    process.env.PGURL;
  if (connectionString) {
    return {
      connectionString,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 60_000,
      ssl:
        process.env.DB_SSL === "true" ||
        /sslmode=(require|verify)/.test(connectionString) ||
        /supabase\.(co|com)/.test(connectionString)
          ? { rejectUnauthorized: false }
          : undefined,
    };
  }

  const host = process.env.DB_HOST ?? process.env.PGHOST ?? DJANGO_DB.host;
  const port = Number(process.env.DB_PORT ?? process.env.PGPORT ?? DJANGO_DB.port);
  const database = process.env.DB_NAME ?? process.env.PGDATABASE ?? DJANGO_DB.database;
  const user = process.env.DB_USER ?? process.env.PGUSER ?? DJANGO_DB.user;
  const password = process.env.DB_PASSWORD ?? process.env.PGPASSWORD ?? DJANGO_DB.password;

  return {
    host,
    port,
    database,
    user,
    password,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 60_000,
    ssl: process.env.DB_SSL === "true" ? { rejectUnauthorized: false } : undefined,
  };
}

function getPool(): pg.Pool {
  if (!pool) {
    pool = new Pool(getConnectionConfig());
    // Un client inactif qui perd la connexion émet `error` sur le pool. Sans
    // écouteur, Node lève une exception non capturée et la fonction serveur
    // s'arrête (FUNCTION_INVOCATION_FAILED) au lieu de renvoyer une erreur JSON.
    pool.on("error", (error) => console.error("[api/tdb] pool", error.message));
  }
  return pool;
}

type QueryInput = Record<string, string | string[] | undefined>;

function firstValue(value: string | string[] | undefined): string | null {
  if (value == null) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}

function parseInteger(raw: string | null | undefined, fallback: number): number {
  if (raw == null || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Paramètre invalide: ${raw}`);
  }
  return value;
}

/** Adapte `pg.Pool` à l'interface attendue par les modules partagés (Deno). */
function asTdbClient(pool: pg.Pool): TdbClient {
  return {
    queryObject: (sql: string, params?: any[]) => pool.query(sql, params),
  };
}

const DREN_ACTIONS = new Set([
  "getTdbDrenData",
  "getTdbDrenNiveau",
  "getTdbDren",
  "getDrens",
  "getAvailableYears",
]);

async function queryDrenReport(
  pool: pg.Pool,
  action: string,
  params: QueryInput,
): Promise<unknown> {
  const client = asTdbClient(pool);
  const codeDren = parseInteger(firstValue(params.code_dren), 0);

  switch (action) {
    case "getDrens": {
      const result = await pool.query(
        'SELECT DISTINCT "CODE_DREN", "DREN" FROM v_dren WHERE "CODE_DREN" IS NOT NULL ORDER BY "DREN"',
      );
      return result.rows;
    }

    case "getAvailableYears": {
      const niveau = (firstValue(params.niveau) ?? "").toLowerCase();
      const niveauCol =
        niveau === "college" ? "EXISTE_COLLEGE"
        : niveau === "lycee" ? "EXISTE_LYCEE"
        : niveau === "primaire" ? "EXISTE_PRIMAIRE"
        : null;
      const codeCisco = parseInteger(firstValue(params.code_cisco), 0);
      const codeZap = parseInteger(firstValue(params.code_zap), 0);
      const codeEtab = parseInteger(firstValue(params.code_etab), 0);
      const scope = [
        codeDren > 0 ? `"CODE_DREN" = ${codeDren}` : "",
        codeCisco > 0 ? `"CODE_CISCO" = ${codeCisco}` : "",
        codeZap > 0 ? `"CODE_ZAP" = ${codeZap}` : "",
        codeEtab > 0 ? `"CODE_ETAB" = ${codeEtab}` : "",
        niveauCol
          ? `"${niveauCol}" = 1`
          : '("EXISTE_PRIMAIRE" = 1 OR "EXISTE_COLLEGE" = 1 OR "EXISTE_LYCEE" = 1)',
      ].filter(Boolean).join(" AND ");
      const result = await pool.query(`
        SELECT DISTINCT "ANNEE_SCOLAIRE" AS annee
        FROM fpe_a1
        WHERE "ANNEE_SCOLAIRE" > 2000
          AND ${scope}
        ORDER BY "ANNEE_SCOLAIRE" DESC
      `);
      return result.rows;
    }

    case "getTdbDrenData": {
      const annee = parseInteger(firstValue(params.annee), 2026);
      if (codeDren <= 0) throw new Error("code_dren requis");
      return await loadTdbDrenData(client, codeDren, annee, (table, filters) =>
        getImportedRow(client, table, filters),
      );
    }

    case "getTdbDrenNiveau": {
      const annee = parseInteger(firstValue(params.annee), 2026);
      const niveau = (firstValue(params.niveau) ?? "college") as NiveauDren;
      if (!["presco", "college", "lycee"].includes(String(niveau))) {
        throw new Error("niveau invalide");
      }
      if (codeDren <= 0) throw new Error("code_dren requis");
      return await loadTdbDrenNiveau(client, codeDren, annee, niveau);
    }

    case "getTdbDren": {
      await ensureTdbTables(client);
      const values: number[] = [];
      let where = "";
      if (codeDren > 0) {
        values.push(codeDren);
        where = 'WHERE "CODE_DREN" = $1';
      }
      const rows = await pool.query(`SELECT * FROM public."tdb_dren" ${where} ORDER BY id ASC`, values);
      return { success: true, data: rows.rows };
    }

    default:
      throw new Error(`Action non supportée: ${action || "(vide)"}`);
  }
}

/**
 * Dernier snapshot TDB importé pour le périmètre, lu dans la base du ministère
 * (tables `tdb_*`). Aucun repli Supabase ici : la source est cette base.
 */
async function getImportedRow(
  client: TdbClient,
  table: TdbTable,
  filters: Record<string, number>,
): Promise<any | null> {
  if (table === "tdb_ref" || table === "tdb_ueas") return null;
  const row = await latestTdbRow(client, table, filters);
  return row ?? null;
}

interface MinimalRequest {
  method?: string;
  url?: string;
  query?: QueryInput;
}

interface MinimalResponse {
  statusCode: number;
  setHeader(name: string, value: string): void;
  end(body?: string): void;
}

function sendJson(res: MinimalResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.end(JSON.stringify(body));
}

export default async function handler(req: MinimalRequest, res: MinimalResponse) {
  if (req.method === "OPTIONS") {
    sendJson(res, 204, null);
    return;
  }
  if (req.method && req.method !== "GET") {
    sendJson(res, 405, { error: "Méthode non autorisée" });
    return;
  }

  try {
    const params = req.query ?? Object.fromEntries(new URL(req.url ?? "/", "http://localhost").searchParams);
    const action = firstValue(params.action) ?? "";
    if (!DREN_ACTIONS.has(action)) {
      sendJson(res, 400, { error: `Action non supportée: ${action || "(vide)"}` });
      return;
    }
    const payload = await queryDrenReport(getPool(), action, params);
    sendJson(res, 200, payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erreur inconnue";
    console.error("[api/tdb]", message);
    sendJson(res, 500, { error: message });
  }
}
