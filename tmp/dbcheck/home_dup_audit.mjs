import pg from 'pg';
const c = new pg.Client({connectionString: process.env.DATABASE_URL});
await c.connect();
const q = async (label, sql) => { try { const r = await c.query(sql); console.log('\n=== '+label+' ==='); console.table(r.rows); } catch(e) { console.log('\n=== '+label+' ERROR ===', e.message); } };
for (const t of ['fpe_a1','fpe_e1','fpe_e4']) {
  await q(t+' rows/etabs per year', `SELECT "ANNEE_SCOLAIRE"::int annee, COUNT(*)::int rows, COUNT(DISTINCT "CODE_ETAB")::int etabs FROM ${t} GROUP BY 1 ORDER BY 1 DESC`);
}
await q('fpe_p1 columns', `SELECT column_name, data_type FROM information_schema.columns WHERE table_name='fpe_p1' ORDER BY ordinal_position`);
await q('fpe_p1 rows/etabs per year', `SELECT "ANNEE_SCOLAIRE"::int annee, COUNT(*)::int rows, COUNT(DISTINCT "CODE_ETAB")::int etabs FROM fpe_p1 GROUP BY 1 ORDER BY 1 DESC LIMIT 6`);
await c.end();
