import pg from 'pg';
const c = new pg.Client({connectionString: process.env.DATABASE_URL});
await c.connect();
const q = async (label, sql) => { try { const r = await c.query(sql); console.log('\n=== '+label+' ==='); console.table(r.rows); } catch(e) { console.log('\n=== '+label+' ERROR ===', e.message); } };
await q('p1 2026 distinct persons', `SELECT COUNT(*)::int rows,
  COUNT(DISTINCT NULLIF(btrim("AGENT_ETAT_MATRICULE"),''))::int matricules,
  COUNT(DISTINCT NULLIF(btrim("CIN"),''))::int cins,
  COUNT(DISTINCT (btrim("NOM_PRENOMS"), btrim(coalesce("DATE_NAISS",''))))::int nom_prenoms_ddn
  FROM fpe_p1 WHERE "ANNEE_SCOLAIRE"=2026`);
await q('p1 2026 same matricule same etab', `SELECT COUNT(*)::int groups, SUM(n)::int rows FROM (
  SELECT "CODE_ETAB", btrim("AGENT_ETAT_MATRICULE") m, COUNT(*)::int n
  FROM fpe_p1 WHERE "ANNEE_SCOLAIRE"=2026 AND NULLIF(btrim("AGENT_ETAT_MATRICULE"),'') IS NOT NULL
  GROUP BY 1,2 HAVING COUNT(*)>1) x`);
await q('p1 2026 same person multiple etabs', `SELECT COUNT(*)::int groups FROM (
  SELECT btrim("AGENT_ETAT_MATRICULE") m, COUNT(DISTINCT "CODE_ETAB")::int n
  FROM fpe_p1 WHERE "ANNEE_SCOLAIRE"=2026 AND NULLIF(btrim("AGENT_ETAT_MATRICULE"),'') IS NOT NULL
  GROUP BY 1 HAVING COUNT(DISTINCT "CODE_ETAB")>1) x`);
await q('p1 2026 multi-level rows', `SELECT COUNT(*)::int multi FROM fpe_p1 WHERE "ANNEE_SCOLAIRE"=2026
  AND (("NIVEAU_TENU_PRIMAIRE"='1')::int + ("NIVEAU_TENU_COLLEGE"='1')::int + ("NIVEAU_TENU_LYCEE"='1')::int) > 1`);
await q('p1 2026 en salle per level', `SELECT
  SUM(CASE WHEN "NIVEAU_TENU_PRIMAIRE"='1' THEN 1 ELSE 0 END)::int n1,
  SUM(CASE WHEN "NIVEAU_TENU_COLLEGE"='1' THEN 1 ELSE 0 END)::int n2,
  SUM(CASE WHEN "NIVEAU_TENU_LYCEE"='1' THEN 1 ELSE 0 END)::int n3,
  SUM(GREATEST(("NIVEAU_TENU_PRIMAIRE"='1')::int,("NIVEAU_TENU_COLLEGE"='1')::int,("NIVEAU_TENU_LYCEE"='1')::int))::int any_level,
  SUM(CASE WHEN "EN_SALLE"=1 THEN 1 ELSE 0 END)::int en_salle
  FROM fpe_p1 WHERE "ANNEE_SCOLAIRE"=2026`);
await c.end();
