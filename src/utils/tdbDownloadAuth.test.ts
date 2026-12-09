import { describe, expect, it } from 'vitest';
import { canDownloadTdb, issueTdbSession, verifyTdbSession, passwordMatchesSession } from '../../supabase/functions/db-query/tdbDownloadAuth';
import { downloadTargetForScope } from './scopedDownload';

describe('TDB download permissions', () => {
  it('denies guests for all TDB levels', () => {
    for (const level of ['DREN', 'CISCO', 'ZAP', 'ÉCOLE']) expect(canDownloadTdb(null, { level, code: 101 })).toBe(false);
  });

  const P = {
    cisco110: { dren: 11 },
    cisco111: { dren: 11 },
    cisco210: { dren: 21 },
    zap110040: { dren: 11, cisco: 110 },
    zap111040: { dren: 11, cisco: 111 },
    ecole: { dren: 11, cisco: 110, zap: 110040 },
    ecoleAutreZap: { dren: 11, cisco: 110, zap: 110041 },
    ecoleAutreCisco: { dren: 11, cisco: 111, zap: 111040 },
  };

  it('DREN account: own DREN and every CISCO, ZAP and school below it, never another DREN', () => {
    const a = { is_active: true, dren: 11, cisco: 0 };
    expect(canDownloadTdb(a, { level: 'DREN', code: 11 })).toBe(true);
    expect(canDownloadTdb(a, { level: 'CISCO', code: 110 }, P.cisco110)).toBe(true);
    expect(canDownloadTdb(a, { level: 'CISCO', code: 111 }, P.cisco111)).toBe(true);
    expect(canDownloadTdb(a, { level: 'ZAP', code: 111040 }, P.zap111040)).toBe(true);
    expect(canDownloadTdb(a, { level: 'ÉCOLE', code: 110040002 }, P.ecole)).toBe(true);
    expect(canDownloadTdb(a, { level: 'DREN', code: 12 })).toBe(false);
    expect(canDownloadTdb(a, { level: 'CISCO', code: 210 }, P.cisco210)).toBe(false);
  });

  it('CISCO account: own CISCO, its ZAPs and schools; not its DREN nor other CISCOs', () => {
    const a = { is_active: true, dren: 11, cisco: 110 };
    expect(canDownloadTdb(a, { level: 'CISCO', code: 110 }, P.cisco110)).toBe(true);
    expect(canDownloadTdb(a, { level: 'ZAP', code: 110040 }, P.zap110040)).toBe(true);
    expect(canDownloadTdb(a, { level: 'ÉCOLE', code: 110040002 }, P.ecole)).toBe(true);
    expect(canDownloadTdb(a, { level: 'DREN', code: 11 })).toBe(false);
    expect(canDownloadTdb(a, { level: 'CISCO', code: 111 }, P.cisco111)).toBe(false);
    expect(canDownloadTdb(a, { level: 'ZAP', code: 111040 }, P.zap111040)).toBe(false);
    expect(canDownloadTdb(a, { level: 'ÉCOLE', code: 111040003 }, P.ecoleAutreCisco)).toBe(false);
  });

  it('ZAP account: own ZAP and its schools only', () => {
    const a = { is_active: true, dren: 11, cisco: 110, zap: 110040 };
    expect(canDownloadTdb(a, { level: 'ZAP', code: 110040 }, P.zap110040)).toBe(true);
    expect(canDownloadTdb(a, { level: 'ÉCOLE', code: 110040002 }, P.ecole)).toBe(true);
    expect(canDownloadTdb(a, { level: 'ÉCOLE', code: 110041001 }, P.ecoleAutreZap)).toBe(false);
    expect(canDownloadTdb(a, { level: 'CISCO', code: 110 }, P.cisco110)).toBe(false);
    expect(canDownloadTdb(a, { level: 'ZAP', code: 111040 }, P.zap111040)).toBe(false);
  });

  it('School account: only its own school', () => {
    const a = { is_active: true, dren: 11, cisco: 110, zap: 110040, etab: 110040002 };
    expect(canDownloadTdb(a, { level: 'ÉCOLE', code: 110040002 }, P.ecole)).toBe(true);
    expect(canDownloadTdb(a, { level: 'ÉCOLE', code: 110040003 }, P.ecole)).toBe(false);
    expect(canDownloadTdb(a, { level: 'ZAP', code: 110040 }, P.zap110040)).toBe(false);
  });

  it('denies a subordinate target whose parentage is unknown', () => {
    expect(canDownloadTdb({ is_active: true, dren: 11 }, { level: 'ZAP', code: 110040 }, {})).toBe(false);
  });

  it('allows administrators all valid TDB levels regardless of codes', () => {
    for (const role of ['is_superuser', 'is_staff']) for (const level of ['DREN', 'CISCO', 'ZAP', 'ÉCOLE']) {
      expect(canDownloadTdb({ is_active: true, [role]: true }, { level, code: 999 })).toBe(true);
    }
    expect(canDownloadTdb({ is_active: true, is_staff: true, dren: 11, cisco: 110 }, { level: 'DREN', code: 999 })).toBe(true);
  });

  it('denies inactive and unassigned accounts and invalid targets', () => {
    expect(canDownloadTdb({ is_active: false, is_superuser: true }, { level: 'DREN', code: 11 })).toBe(false);
    expect(canDownloadTdb({ is_active: true }, { level: 'DREN', code: 11 })).toBe(false);
    expect(canDownloadTdb({ is_active: true, is_superuser: true }, { level: 'DREN', code: 0 })).toBe(false);
    expect(canDownloadTdb({ is_active: true, dren: 11, cisco: 110 }, { level: 'INVALID', code: 11 })).toBe(false);
  });

  it('validates signed credentials and rejects forgeries and changed passwords', async () => {
    const token = await issueTdbSession(42, 'test-password-hash', 'test-only-secret');
    const session = await verifyTdbSession(token, 'test-only-secret');
    expect(session?.sub).toBe(42);
    expect(await verifyTdbSession(token, 'wrong-secret')).toBeNull();
    expect(await verifyTdbSession('forged.token', 'test-only-secret')).toBeNull();
    expect(await passwordMatchesSession('changed-hash', session?.fingerprint ?? '')).toBe(false);
    expect(await passwordMatchesSession('test-password-hash', session?.fingerprint ?? '')).toBe(true);
  });
});

describe('Données et Besoins download permissions', () => {
  it('uses the finest loaded ZAP perimeter', () => {
    expect(downloadTargetForScope({ dren: 11, cisco: 110, zap: 110040 })).toEqual({ level: 'ZAP', code: 110040 });
  });

  it('uses the loaded CISCO perimeter when no ZAP is selected', () => {
    expect(downloadTargetForScope({ dren: 11, cisco: 110, zap: 0 })).toEqual({ level: 'CISCO', code: 110 });
  });

  it('uses the loaded DREN perimeter when no CISCO or ZAP is selected', () => {
    expect(downloadTargetForScope({ dren: 11, cisco: 0, zap: 0 })).toEqual({ level: 'DREN', code: 11 });
  });

  it('allows a national export only to an active administrator', () => {
    const target = downloadTargetForScope({ dren: 0, cisco: 0, zap: 0 });
    expect(target).toEqual({ level: 'NATIONAL', code: 0 });
    expect(canDownloadTdb({ is_active: true, is_staff: true }, target)).toBe(true);
    expect(canDownloadTdb({ is_active: true, is_superuser: true }, target)).toBe(true);
    expect(canDownloadTdb({ is_active: true, dren: 11 }, target)).toBe(false);
    expect(canDownloadTdb({ is_active: true, cisco: 110 }, target)).toBe(false);
    expect(canDownloadTdb(null, target)).toBe(false);
  });
});