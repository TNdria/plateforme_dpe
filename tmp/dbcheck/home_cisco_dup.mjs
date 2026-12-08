import pg from 'pg';
const c = new pg.Client({connectionString: process.env.DATABASE_URL});
await c.connect();
const q = async (label, sql) => { try { const r = await c.query(sql); console.log('\n=== '+label+' ==='); console.table(r.rows); } catch(e) { console.log('\n=== '+label+' ERROR ===', e.message); } };
await q('cisco codes with >1 dren', `WITH referentiel AS (
  SELECT "CODE_CISCO"::int code_cisco, "CODE_DREN"::int code_dren FROM v_cisco WHERE "CODE_DREN">0 AND "CODE_CISCO" IS NOT NULL
  UNION ALL
  SELECT "CODE_CISCO"::int, "CODE_DREN"::int FROM fpe_a1
  WHERE "ANNEE_SCOLAIRE"=(SELECT MAX("ANNEE_SCOLAIRE") FROM fpe_a1) AND "CODE_DREN">0 AND "CODE_CISCO" IS NOT NULL)
  SELECT code_cisco, COUNT(DISTINCT code_dren)::int drens FROM referentiel GROUP BY 1 HAVING COUNT(DISTINCT code_dren)>1`);
await q('totals', `WITH referentiel AS (
  SELECT "CODE_CISCO"::int code_cisco, "CODE_DREN"::int code_dren FROM v_cisco WHERE "CODE_DREN">0 AND "CODE_CISCO" IS NOT NULL
  UNION ALL
  SELECT "CODE_CISCO"::int, "CODE_DREN"::int FROM fpe_a1
  WHERE "ANNEE_SCOLAIRE"=(SELECT MAX("ANNEE_SCOLAIRE") FROM fpe_a1) AND "CODE_DREN">0 AND "CODE_CISCO" IS NOT NULL)
  SELECT COUNT(*)::int grouped_rows, COUNT(DISTINCT code_cisco)::int distinct_cisco FROM (SELECT code_cisco, code_dren FROM referentiel GROUP BY 1,2) x`);
await c.end();
