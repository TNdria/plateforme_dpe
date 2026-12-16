/** Presentation-only rules shared by every TDB. Never changes the reported value. */
export type TdbCellStatus = 'ok' | 'missing' | 'review' | 'attention';
export interface TdbColorRule {
  indicator?: string;
  section?: string;
  max?: number;
  /** False for comparison columns; missing and aberrant values remain highlighted. */
  allowAttention?: boolean;
}

export function tdbColorNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/\s/g, '').replace(',', '.').replace(/%$/, '');
  if (!text || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

export function tdbCellStatus(value: unknown, rule: TdbColorRule = {}): TdbCellStatus {
  // Presence flags are not numeric indicators.
  if (typeof value === 'string' && /^(oui|non)$/i.test(value.trim())) return 'ok';
  const number = tdbColorNumber(value);
  if (number === null) return 'missing';
  const indicator = rule.indicator ?? '';
  const score = indicator === 'score' || (!indicator.startsWith('ueas_') && /(?:^|_)sm(?:_|$)/.test(indicator));
  const positive = ['tbs', 'tba', 'tns', 'tna', 'achevement', 'promotion', 'admis', 'admission'].includes(indicator);
  const loss = ['abandon', 'redoublement', 'redGenre'].includes(indicator);
  // Gross enrolment/access can legitimately exceed 100: do not invent an upper bound.
  const max = ['tbs', 'tba'].includes(indicator) ? undefined
    : score ? 20 : positive || loss || indicator === 'retention' ? 100
    : rule.max ?? (typeof value === 'string' && value.trim().endsWith('%') ? 100 : undefined);
  if (number < 0 || (max !== undefined && number > max)) return 'review';
  if (rule.section === 'ressources' || rule.allowAttention === false) return 'ok';
  if ((score && number < 10) || (positive && number < 50) || (loss && number > 10)) return 'attention';
  return 'ok';
}

export function tdbCellClass(value: unknown, rule: TdbColorRule = {}): string {
  return `tdb-cell-${tdbCellStatus(value, rule)}`;
}