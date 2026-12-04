
import { useCallback, useEffect, useState } from "react";
import type { Layer } from "leaflet";
import type {
  ActiveMarkerTooltip,
  MarkerTooltipContent,
} from "./markerTooltip.types";

export function useMarkerTooltip() {
  const [activeTooltip, setActiveTooltip] =
    useState<ActiveMarkerTooltip | null>(null);

  const showTooltip = useCallback(
    (layer: Layer, content: MarkerTooltipContent) => {
      setActiveTooltip({ layer, content });
    },
    [],
  );

  const hideTooltip = useCallback((layer?: Layer) => {
    setActiveTooltip((current) => {
      if (!current || (layer && current.layer !== layer)) return current;
      return null;
    });
  }, []);

  useEffect(() => {
    const layer = activeTooltip?.layer;
    if (!layer) return;

    const handleRemoval = () => {
      setActiveTooltip((current) =>
        current?.layer === layer ? null : current,
      );
    };

    layer.on("remove", handleRemoval);

    return () => {
      layer.off("remove", handleRemoval);
    };
  }, [activeTooltip]);

  return { activeTooltip, showTooltip, hideTooltip };
}
