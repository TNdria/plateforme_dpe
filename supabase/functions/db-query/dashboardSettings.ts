import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { passwordMatchesSession, verifyTdbSession } from './tdbDownloadAuth.ts';
import { canManageDashboardYears, validDashboardYears } from './dashboardSettingsRules.ts';

export async function saveDashboardYears(req: Request, client: any): Promise<Response> {
  const respond = (status: number, data: unknown) => new Response(JSON.stringify(data), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
  if (req.method !== 'POST') return respond(405, { error: 'Méthode non autorisée.' });
  const body = await req.json().catch(() => null);
  if (!body || !validDashboardYears(body.years)) return respond(400, { error: 'Années scolaires invalides.' });
  const session = await verifyTdbSession(typeof body.sessionToken === 'string' ? body.sessionToken : '', Deno.env.get('TDB_SESSION_SECRET') || '');
  if (!session) return respond(401, { error: 'Reconnectez-vous pour continuer.' });
  const result = await client.queryObject('SELECT password, is_active, is_superuser FROM login_customuser WHERE id = $1', [session.sub]);
  const account = result.rows[0];
  if (!canManageDashboardYears(account) || !await passwordMatchesSession(account.password, session.fingerprint)) {
    return respond(403, { error: 'Modification réservée aux administrateurs.' });
  }
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) return respond(503, { error: 'Enregistrement indisponible.' });
  const cloud = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const settings = cloud.from('app_settings');
  const { error } = body.years === null
    ? await settings.delete().eq('key', 'dashboard_enabled_years')
    : await settings.upsert({ key: 'dashboard_enabled_years', value: [...new Set(body.years)].sort((a: number, b: number) => a - b), updated_at: new Date().toISOString() });
  if (error) return respond(500, { error: 'Impossible d’enregistrer les années scolaires.' });
  return respond(200, { saved: true });
}