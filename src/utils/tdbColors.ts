/**
 * Palette d'état unique des tableaux de bord (DREN, CISCO, ZAP, École).
 * Toute cellule colorée doit utiliser l'une de ces trois couleurs afin que
 * l'affichage reste aligné sur la légende du rapport.
 */
export const TDB_STATUS_COLORS = {
  missing: '#7EB6EA',
  review: '#FFFF00',
  attention: '#FF0000',
} as const;

export const TDB_LEGEND = [
  { color: TDB_STATUS_COLORS.missing, label: 'Données non disponibles' },
  { color: TDB_STATUS_COLORS.review, label: 'Données à vérifier' },
  { color: TDB_STATUS_COLORS.attention, label: 'Attention' },
] as const;
