/**
 * Adaptateur Leaflet classique utilisé par SIG.tsx.
 */

import L from "leaflet";
import {
  BASE_MAPS,
  DEFAULT_MAP_BACKGROUND,
  type BaseMapId,
} from "../config/baseMaps";

export function createLeafletBaseLayer(
  id: BaseMapId,
): L.Layer {
  const config = BASE_MAPS[id];

  // DEFAULT : groupe vide, sans aucune requête de tuiles.
  if (config.type === "none") {
    return L.layerGroup();
  }

  return L.tileLayer(config.url, {
    attribution: config.attribution,
    maxZoom: config.maxZoom,
    ...config.tileOptions,
  });
}

export function applyLeafletMapBackground(
  map: L.Map,
  color = DEFAULT_MAP_BACKGROUND,
): void {
  map.getContainer().style.backgroundColor = color;
}
