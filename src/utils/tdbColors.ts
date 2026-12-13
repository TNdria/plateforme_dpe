/**
 * Palette d'état unique des tableaux de bord (DREN, CISCO, ZAP, École).
 * Toute cellule colorée doit utiliser l'une de ces trois couleurs afin que
 * l'affichage reste aligné sur la légende du rapport.
 */
export const TDB_STATUS_COLORS = {
  missing: 'hsl(var(--tdb-cell-missing))',
  review: 'hsl(var(--tdb-cell-review))',
  attention: 'hsl(var(--tdb-cell-attention))',
} as const;

export const TDB_LEGEND = [
  { color: TDB_STATUS_COLORS.missing, label: 'Données non disponibles' },
  { color: TDB_STATUS_COLORS.review, label: 'Données à vérifier' },
  { color: TDB_STATUS_COLORS.attention, label: 'Attention' },
] as const;
