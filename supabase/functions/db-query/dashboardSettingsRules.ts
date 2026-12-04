export function canManageDashboardYears(account: { is_active?: boolean; is_superuser?: boolean } | null): boolean {
  return account?.is_active === true && account.is_superuser === true;
}

export function validDashboardYears(value: unknown): value is number[] | null {
  return value === null || (Array.isArray(value) && value.length <= 100 &&
    value.every(year => Number.isSafeInteger(year) && year >= 1900 && year <= 2200));
}