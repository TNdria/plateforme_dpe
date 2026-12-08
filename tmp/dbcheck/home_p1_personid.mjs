import pg from 'pg';
const c = new pg.Client({connectionString: process.env.DATABASE_URL});
await c.connect();
const personId = `COALESCE(
  NULLIF('M:' || btrim(p1."AGENT_ETAT_MATRICULE"::text), 'M:'),
  NULLIF('C:' || btrim(p1."CIN"::text), 'C:'),
  NULLIF('P:' || btrim(p1."PASSEPORT"::text), 'P:'),
  CASE WHEN NULLIF(btrim(p1."NOM_PRENOMS"::text), '') IS NULL THEN p1.ctid::text
    ELSE md5(concat_ws('|', p1."CODE_ETAB", upper(btrim(p1."NOM_PRENOMS"::text)), COALESCE(p1."DATE_NAISS"::text, ''))) END
)`;
const q = async (label, sql) => { const r = await c.query(sql); console.log('\n=== '+label+' ==='); console.table(r.rows); };
await q('distinct personId per year (levels N1-N3)', `SELECT "ANNEE_SCOLAIRE"::int annee,
  COUNT(*)::int rows,
  COUNT(*) FILTER (WHERE "NIVEAU_TENU_PRIMAIRE"='1' OR "NIVEAU_TENU_COLLEGE"='1' OR "NIVEAU_TENU_LYCEE"='1')::int level_rows,
  COUNT(DISTINCT CASE WHEN "NIVEAU_TENU_PRIMAIRE"='1' OR "NIVEAU_TENU_COLLEGE"='1' OR "NIVEAU_TENU_LYCEE"='1' THEN ${personId} END)::int distinct_person
  FROM fpe_p1 p1 WHERE "ANNEE_SCOLAIRE">=2022 GROUP BY 1 ORDER BY 1 DESC`);
await c.end();
