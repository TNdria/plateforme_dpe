import pg from 'pg';
const c = new pg.Client({connectionString: process.env.DATABASE_URL});
await c.connect();
const q = async (label, sql) => { try { const r = await c.query(sql); console.log('\n=== '+label+' ==='); console.table(r.rows); } catch(e) { console.log('\n=== '+label+' ERROR ===', e.message); } };
await q('national distinct persons (level rows)', `SELECT
  COUNT(*)::int rows_level,
  COUNT(DISTINCT (btrim("NOM_PRENOMS"), btrim(coalesce("DATE_NAISS",'')), btrim(coalesce("SEXE",''))))::int distinct_person,
  COUNT(DISTINCT ("CODE_ETAB", btrim("NOM_PRENOMS"), btrim(coalesce("DATE_NAISS",'')), btrim(coalesce("SEXE",''))))::int distinct_person_etab
  FROM fpe_p1 WHERE "ANNEE_SCOLAIRE"=2026
    AND ("NIVEAU_TENU_PRIMAIRE"='1' OR "NIVEAU_TENU_COLLEGE"='1' OR "NIVEAU_TENU_LYCEE"='1')`);
await q('distinct by matricule', `SELECT COUNT(DISTINCT btrim("AGENT_ETAT_MATRICULE"))::int n FROM fpe_p1 WHERE "ANNEE_SCOLAIRE"=2026
    AND ("NIVEAU_TENU_PRIMAIRE"='1' OR "NIVEAU_TENU_COLLEGE"='1' OR "NIVEAU_TENU_LYCEE"='1') AND NULLIF(btrim("AGENT_ETAT_MATRICULE"),'') IS NOT NULL`);
await q('sample same-person-same-etab dups', `SELECT "CODE_ETAB", btrim("NOM_PRENOMS") nom, btrim(coalesce("DATE_NAISS",'')) ddn, btrim(coalesce("SEXE",'')) sexe, COUNT(*)::int n
  FROM fpe_p1 WHERE "ANNEE_SCOLAIRE"=2026 AND ("NIVEAU_TENU_PRIMAIRE"='1' OR "NIVEAU_TENU_COLLEGE"='1' OR "NIVEAU_TENU_LYCEE"='1')
  GROUP BY 1,2,3,4 HAVING COUNT(*)>1 ORDER BY n DESC LIMIT 10`);
await c.end();
