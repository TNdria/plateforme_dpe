// Taux de flux des tableaux de bord École, CISCO et ZAP (données de la même année).
// Identité des flux : taux de promotion + taux de redoublement + taux d'abandon = 100 %.

type Level = { ressources?: Record<string, unknown> | null } | null | undefined;

const num = (value: unknown): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/** Transitions du primaire : libellé, effectif de départ, effectif d'arrivée, redoublants de départ, redoublants d'arrivée. */
export const TRANSITIONS_PRIMAIRES: [string, string, string, string, string][] = [
  ['T1→T2', 'eff_t1', 'eff_t2', 'red_t1', 'red_t2'],
  ['T2→T3', 'eff_t2', 'eff_t3', 'red_t2', 'red_t3'],
  ['T3→T4', 'eff_t3', 'eff_t4', 'red_t3', 'red_t4'],
  ['T4→T5', 'eff_t4', 'eff_t5', 'red_t4', 'red_t5'],
];

/**
 * Taux d'abandon (%) entre deux classes : 100 − promotion − redoublement.
 * Promotion = (effectif d'arrivée − redoublants d'arrivée) ÷ effectif de départ × 100.
 * Redoublement = redoublants de la classe de départ ÷ effectif de départ × 100.
 * Effectif de départ absent ou nul : null.
 */
export function fluxAbandon(
  lvl: Level,
  from: string,
  to: string,
  redFrom: string,
  redTo: string,
): number | null {
  const r = lvl?.ressources;
  const effFrom = num(r?.[from]);
  if (effFrom <= 0) return null;
  const effTo = num(r?.[to]);
  const redFromValue = num(r?.[redFrom]);
  const redToValue = num(r?.[redTo]);
  const promotion = ((effTo - redToValue) / effFrom) * 100;
  const redoublement = (redFromValue / effFrom) * 100;
  return 100 - promotion - redoublement;
}

/** Moyenne des taux d'abandon calculables sur les transitions du primaire. */
export function fluxAbandonMoyen(lvl: Level): number | null {
  const values = TRANSITIONS_PRIMAIRES
    .map(([, from, to, redFrom, redTo]) => fluxAbandon(lvl, from, to, redFrom, redTo))
    .filter((value): value is number => value !== null);
  return values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

/** Formate un taux d'abandon en pourcentage à une décimale, ou « - » s'il est non calculable. */
export function fluxAbandonTexte(lvl: Level, from: string, to: string, redFrom: string, redTo: string): string {
  const value = fluxAbandon(lvl, from, to, redFrom, redTo);
  return value === null ? '-' : `${value.toFixed(1)}%`;
}
