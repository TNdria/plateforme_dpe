export type TdbLevel = 'DREN' | 'CISCO' | 'ZAP' | 'ÉCOLE';
export type TdbTerritory = Partial<Record<TdbLevel, number>>;
export const administrativeCode = (value: unknown): number | null => asPositiveInteger(value);

export type TdbDownloadTarget = { level: string; code: number };
export type DownloadAccount = {
  is_active: boolean; is_staff?: boolean; is_superuser?: boolean;
  dren?: unknown; cisco?: unknown; zap?: unknown; etab?: unknown;
};
/**
 * Rattachement réel de l'entité demandée, résolu en base côté serveur
 * (DREN → CISCO → ZAP → École). Sans rattachement connu, on refuse.
 */
export type TdbTargetParents = { dren?: number | null; cisco?: number | null; zap?: number | null; etab?: number | null };

const LEVELS = ['NATIONAL', 'DREN', 'CISCO', 'ZAP', 'ÉCOLE'] as const;
const RANK: Record<string, number> = { NATIONAL: -1, DREN: 0, CISCO: 1, ZAP: 2, 'ÉCOLE': 3 };

function asPositiveInteger(value: unknown): number | null {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

/** Niveau le plus fin du compte : École > ZAP > CISCO > DREN. */
export function accountScope(account: DownloadAccount): { level: string; code: number } | null {
  const etab = asPositiveInteger(account.etab);
  if (etab) return { level: 'ÉCOLE', code: etab };
  const zap = asPositiveInteger(account.zap);
  if (zap) return { level: 'ZAP', code: zap };
  const cisco = asPositiveInteger(account.cisco);
  if (cisco) return { level: 'CISCO', code: cisco };
  const dren = asPositiveInteger(account.dren);
  if (dren) return { level: 'DREN', code: dren };
  return null;
}

// Un compte peut télécharger le document de son entité et de toutes les
// entités subordonnées, jamais celui d'une entité de niveau supérieur ni d'une
// autre branche. La filiation vient de la base (pas des préfixes de codes).
export function canDownloadTdb(
  account: DownloadAccount | null,
  target: TdbDownloadTarget,
  parents: TdbTargetParents = {},
): boolean {
  const validCode = target.level === 'NATIONAL'
    ? target.code === 0
    : Number.isSafeInteger(target.code) && target.code > 0;
  if (!account?.is_active || !validCode ||
      !(LEVELS as readonly string[]).includes(target.level)) return false;
  // Seuls les administrateurs peuvent exporter le périmètre national.
  if (account.is_superuser || account.is_staff) return true;
  if (target.level === 'NATIONAL') return false;

  const scope = accountScope(account);
  if (!scope) return false;
  if (RANK[target.level] < RANK[scope.level]) return false;
  if (target.level === scope.level) return target.code === scope.code;

  const chain: Record<string, number | null> = {
    DREN: asPositiveInteger(parents.dren),
    CISCO: asPositiveInteger(parents.cisco),
    ZAP: asPositiveInteger(parents.zap),
  };
  return chain[scope.level] === scope.code;
}

const encoder = new TextEncoder();
const toBase64 = (value: Uint8Array) => btoa(String.fromCharCode(...value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromBase64 = (value: string) => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function signingKey(secret: string) {
  if (!secret) throw new Error('Session signing unavailable');
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
export type SessionScope = { dren?: unknown; cisco?: unknown; admin?: boolean };
export type TdbSessionClaims = {
  sub: number;
  fingerprint: string;
  dren: number | null;
  cisco: number | null;
  admin: boolean;
};

const sessionCode = (value: unknown): number | null => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
};

export async function issueTdbSession(
  userId: number,
  passwordHash: string,
  secret: string,
  scope: SessionScope = {},
): Promise<string> {
  const fingerprint = toBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(passwordHash))));
  const payload = toBase64(encoder.encode(JSON.stringify({
    sub: userId,
    exp: Math.floor(Date.now() / 1000) + 3600,
    fingerprint,
    dren: sessionCode(scope.dren),
    cisco: sessionCode(scope.cisco),
    admin: scope.admin === true,
  })));
  const signature = await crypto.subtle.sign('HMAC', await signingKey(secret), encoder.encode(payload));
  return `${payload}.${toBase64(new Uint8Array(signature))}`;
}
export async function verifyTdbSession(token: string, secret: string): Promise<TdbSessionClaims | null> {
  try {
    const [payload, signature, extra] = token.split('.');
    if (!payload || !signature || extra) return null;
    if (!await crypto.subtle.verify('HMAC', await signingKey(secret), fromBase64(signature), encoder.encode(payload))) return null;
    const claims = JSON.parse(new TextDecoder().decode(fromBase64(payload)));
    if (!Number.isSafeInteger(claims.sub) || claims.sub <= 0 || claims.exp <= Math.floor(Date.now() / 1000) || typeof claims.fingerprint !== 'string') return null;
    return {
      sub: claims.sub,
      fingerprint: claims.fingerprint,
      dren: sessionCode(claims.dren),
      cisco: sessionCode(claims.cisco),
      admin: claims.admin === true,
    };
  } catch { return null; }
}
export async function passwordMatchesSession(hash: string, fingerprint: string): Promise<boolean> {
  return toBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(hash)))) === fingerprint;
}