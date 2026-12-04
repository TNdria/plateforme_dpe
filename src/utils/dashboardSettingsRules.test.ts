import { describe, expect, it } from 'vitest';
import { canManageDashboardYears, validDashboardYears } from '../../supabase/functions/db-query/dashboardSettingsRules';

describe('Dashboard years security', () => {
  it('only active superusers may change shared school years', () => {
    expect(canManageDashboardYears({ is_active: true, is_superuser: true })).toBe(true);
    expect(canManageDashboardYears({ is_active: true, is_superuser: false })).toBe(false);
    expect(canManageDashboardYears({ is_active: false, is_superuser: true })).toBe(false);
    expect(canManageDashboardYears(null)).toBe(false);
  });
  it('accepts school-year arrays and reset, not injected values', () => {
    expect(validDashboardYears([2025, 2026])).toBe(true);
    expect(validDashboardYears(null)).toBe(true);
    expect(validDashboardYears(['2026'])).toBe(false);
    expect(validDashboardYears({ key: 'another_setting' })).toBe(false);
  });
});