import pg from 'pg';
const c = new pg.Client({connectionString: process.env.DATABASE_URL});
await c.connect();
const q = async (label, sql) => { try { const r = await c.query(sql); console.log('\n=== '+label+' ==='); console.table(r.rows); } catch(e) { console.log('\n=== '+label+' ERROR ===', e.message); } };
await q('multi-level accurate', `SELECT COUNT(*)::int multi FROM fpe_p1 WHERE "ANNEE_SCOLAIRE"=2026
  AND (COALESCE(("NIVEAU_TENU_PRIMAIRE"='1')::int,0) + COALESCE(("NIVEAU_TENU_COLLEGE"='1')::int,0) + COALESCE(("NIVEAU_TENU_LYCEE"='1')::int,0)) > 1`);
await q('rows teaching a level vs sum', `SELECT
  SUM(CASE WHEN "NIVEAU_TENU_PRIMAIRE"='1' THEN 1 ELSE 0 END)::int n1,
  SUM(CASE WHEN "NIVEAU_TENU_COLLEGE"='1' THEN 1 ELSE 0 END)::int n2,
  SUM(CASE WHEN "NIVEAU_TENU_LYCEE"='1' THEN 1 ELSE 0 END)::int n3,
  SUM(CASE WHEN "NIVEAU_TENU_PRIMAIRE"='1' OR "NIVEAU_TENU_COLLEGE"='1' OR "NIVEAU_TENU_LYCEE"='1' THEN 1 ELSE 0 END)::int each_row_once,
  COUNT(*)::int all_rows
  FROM fpe_p1 WHERE "ANNEE_SCOLAIRE"=2026`);
await q('distinct person within etab', `SELECT COUNT(*)::int distinct_person_etab FROM (
  SELECT DISTINCT "CODE_ETAB", btrim("NOM_PRENOMS") nom, btrim(coalesce("DATE_NAISS",'')) ddn, btrim(coalesce("SEXE",'')) sexe
  FROM fpe_p1 WHERE "ANNEE_SCOLAIRE"=2026
    AND ("NIVEAU_TENU_PRIMAIRE"='1' OR "NIVEAU_TENU_COLLEGE"='1' OR "NIVEAU_TENU_LYCEE"='1')) x`);
await q('exact duplicate rows sample', `SELECT COUNT(*)::int dup_rows FROM (
  SELECT COUNT(*)::int n, ROW(t.*)::text
  FROM fpe_p1 t WHERE "ANNEE_SCOLAIRE"=2026
  GROUP BY ROW(t.*)::text HAVING COUNT(*)>1) x`);
await c.end();
