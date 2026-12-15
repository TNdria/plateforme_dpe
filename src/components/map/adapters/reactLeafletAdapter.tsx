/**
 * Adaptateur React-Leaflet utilisé par ORSMap.tsx et DataViz.tsx.
 */

import { useEffect } from "react";
import { LayerGroup, TileLayer, useMap } from "react-leaflet";
import {
  BASE_MAPS,
  DEFAULT_MAP_BACKGROUND,
  type BaseMapId,
} from "../config/baseMaps";

/**
 * Produit la couche de tuiles correspondant au fond demandé.
 * Pour DEFAULT, un groupe vide est rendu, sans aucune tuile.
 */
export function ReactLeafletBaseMapLayer({
  id,
}: {
  id: BaseMapId;
}) {
  const config = BASE_MAPS[id];
  const name = id.toUpperCase();

  if (config.type === "none") {
    return <LayerGroup />;
  }

  return (
    <TileLayer
      key={name}
      url={config.url}
      attribution={config.attribution}
      maxZoom={config.maxZoom}
      {...config.tileOptions}
    />
  );
}

/**
 * Définit le fond gris du conteneur cartographique.
 * Les couches métier restent indépendantes de cette couleur.
 */
export function ReactLeafletMapBackground({
  color = DEFAULT_MAP_BACKGROUND,
}: {
  color?: string;
}) {
  const map = useMap();

  useEffect(() => {
    const container = map.getContainer();
    const previousColor = container.style.backgroundColor;

    container.style.backgroundColor = color;

    return () => {
      container.style.backgroundColor = previousColor;
    };
  }, [map, color]);

  return null;
}
