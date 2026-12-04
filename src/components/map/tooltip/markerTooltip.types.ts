
import type { Layer } from "leaflet";

export type MarkerTooltipKind =
  | "etablissement"
  | "village"
  | "fokontany"
  | "commune"
  | "cisco"
  | "dren";

export interface MarkerTooltipRow {
  label: string;
  value: string;
}

export interface MarkerTooltipCoordinates {
  latitude: number;
  longitude: number;
}

export interface MarkerTooltipContent {
  kind: MarkerTooltipKind;
  title: string;
  iconHtml?: string;

  // Informations complémentaires dans la première colonne
  primaryBadge?: string;
  primaryDetails?: MarkerTooltipRow[];

  // Colonnes secondaires
  columns: MarkerTooltipRow[];

  coordinates?: MarkerTooltipCoordinates;
}

export interface ActiveMarkerTooltip {
  layer: Layer;
  content: MarkerTooltipContent;
}

export interface TooltipFieldConfig {
  label: string;
  key: string;
  format?: (
    value: unknown,
    source: Record<string, unknown>
  ) => string;
}

export interface TooltipAdapterConfig {
  titleFields?: string[];
  entityTitle?: string;
  nameLabel?: string;
  iconHtml?: string;
  latitudeFields?: string[];
  longitudeFields?: string[];
  fields?: TooltipFieldConfig[];
  primaryBadgeField?: TooltipFieldConfig;
  primaryDetails?: TooltipFieldConfig[];
}
