/**
 * Catalogue central des fonds de carte communs à SIG, ORS et DataViz.
 * Ce fichier ne dépend d'aucun module métier.
 */

export type BaseMapId = "default" | "osm" | "imagery" | "mapbox" | "topo";

export interface TileBaseMapConfig {
  type: "tile";
  label: string;
  url: string;
  attribution: string;
  maxZoom: number;
  tileOptions?: {
    tileSize?: number;
    zoomOffset?: number;
  };
}

export interface EmptyBaseMapConfig {
  type: "none";
  label: string;
  background: string;
}

export type BaseMapConfig = TileBaseMapConfig | EmptyBaseMapConfig;


const MAPBOX_TOKEN =
  "pk.eyJ1IjoidG9reSIsImEiOiJjbTE4djVndXIxNmQwMmxzam1nY3JzcWU0In0.KtMOpNhicsXZkbmcFtVd8w";

export const DEFAULT_MAP_BACKGROUND = "#e5e7eb";

export const BASE_MAPS: Record<BaseMapId, BaseMapConfig> = {
  default: {
    type: "none",
    label: "Fond gris",
    background: DEFAULT_MAP_BACKGROUND,
  },

  osm: {
    type: "tile",
    label: "OpenStreetMap",
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: "&copy; OpenStreetMap contributors",
    maxZoom: 19,
  },

  imagery: {
    type: "tile",
    label: "Esri World Imagery",
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attribution: "&copy; Esri",
    maxZoom: 22,
  },

  mapbox: {
    type: "tile",
    label: "Mapbox Streets",
    url: `https://api.mapbox.com/styles/v1/mapbox/streets-v11/tiles/{z}/{x}/{y}?access_token=${MAPBOX_TOKEN}`,
    attribution: "&copy; Mapbox",
    maxZoom: 24,
    tileOptions: {
      tileSize: 512,
      zoomOffset: -1,
    },
  },

  topo: {
    type: "tile",
    label: "OpenTopoMap",
    url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
    attribution: "&copy; OpenTopoMap contributors",
    maxZoom: 19,
  },
};

export const DEFAULT_BASE_MAP: BaseMapId = "default";

export function getBaseMapConfig(id: BaseMapId): BaseMapConfig & { name: string } {
  const config = BASE_MAPS[id];

  return {
    ...config,
    name: id.toUpperCase(),
  };
}
