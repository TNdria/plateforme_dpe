
import {
  School,
  MapPin,
  Map,
  Landmark,
  Building2,
  MapPinned,
} from "lucide-react";

import type {
  ActiveMarkerTooltip,
  MarkerTooltipKind,
  MarkerTooltipRow,
} from "./markerTooltip.types";

interface MarkerTooltipProps {
  activeTooltip: ActiveMarkerTooltip | null;
}

const ENTITY_CONFIG: Record<
  MarkerTooltipKind,
  { label: string; icon: typeof School }
> = {
  etablissement: { label: "Établissement", icon: School },
  village: { label: "Village", icon: MapPin },
  fokontany: { label: "Fokontany", icon: MapPinned },
  commune: { label: "Commune", icon: Map },
  cisco: { label: "CISCO", icon: Building2 },
  dren: { label: "DREN", icon: Landmark },
};

function TooltipColumn({ row }: { row: MarkerTooltipRow }) {
  return (
    <div className="flex shrink-0 flex-col gap-1">
      <span className="whitespace-nowrap text-[9px] font-medium uppercase tracking-wide text-muted-foreground">
        {row.label}
      </span>

      <span className="whitespace-nowrap text-xs font-medium text-foreground">
        {row.value}
      </span>
    </div>
  );
}

function TooltipDivider() {
  return <div className="h-9 w-px shrink-0 bg-border" />;
}

export function MarkerTooltip({
  activeTooltip,
}: MarkerTooltipProps) {
  if (!activeTooltip) return null;

  const { content } = activeTooltip;
  const config = ENTITY_CONFIG[content.kind];
  const Icon = config.icon;

  const hasCoordinates = Boolean(content.coordinates);
  const secondaryColumns = content.columns ?? [];

  return (
    <div
      className="
        absolute bottom-4 left-1/2 -translate-x-1/2
        z-[1200] pointer-events-none
        w-max max-w-[calc(100%-24px)]
        rounded-xl border border-gray-200
        bg-white/95 px-3 py-2
        shadow-lg backdrop-blur-sm
      "
      role="status"
      aria-live="polite"
    >
      <div className="flex w-max max-w-full flex-wrap items-center gap-3">
        {/* Première colonne : identité de l'entité */}
        <div className="flex shrink-0 items-center gap-2">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            {content.iconHtml ? (
              <span
                className="flex h-5 w-5 items-center justify-center"
                dangerouslySetInnerHTML={{ __html: content.iconHtml }}
              />
            ) : ["dren", "cisco", "commune", "fokontany"].includes(content.kind) ? (
              <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden="true">
                <rect
                  x="3"
                  y="3"
                  width="18"
                  height="18"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                />
              </svg>
            ) : (
              <Icon className="h-5 w-5" />
            )}
          </div>

          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-foreground">
                {content.title || config.label}
              </span>

              {content.primaryBadge && (
                <span
                  className={`
                    shrink-0 rounded-full px-2 py-1
                    text-[10px] font-semibold
                    ${
                      content.primaryBadge.toLowerCase() === "public"
                        ? "bg-emerald-100 text-emerald-700"
                        : "bg-blue-100 text-blue-700"
                    }
                  `}
                >
                  {content.primaryBadge}
                </span>
              )}
            </div>

            {content.primaryDetails?.map((detail, index) => (
              <span
                key={`${detail.label}-${index}`}
                className="whitespace-nowrap text-[10px] text-muted-foreground"
              >
                {detail.label} : {detail.value}
              </span>
            ))}
          </div>
        </div>

        {/* Colonnes secondaires */}
        {secondaryColumns.map((row, index) => (
          <div
            key={`${row.label}-${index}`}
            className="flex shrink-0 items-center gap-3"
          >
            <TooltipDivider />
            <TooltipColumn row={row} />
          </div>
        ))}

        {/* Coordonnées GPS : établissements et villages */}
        {hasCoordinates && content.coordinates && (
          <div className="flex shrink-0 items-center gap-3">
            <TooltipDivider />

            <div className="flex shrink-0 flex-col gap-1">
              <span className="whitespace-nowrap text-[9px] font-medium uppercase tracking-wide text-muted-foreground">
                Coordonnées GPS
              </span>

              <span className="whitespace-nowrap font-mono text-[10px] text-foreground">
                {content.coordinates.latitude.toFixed(6)},{" "}
                {content.coordinates.longitude.toFixed(6)}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
