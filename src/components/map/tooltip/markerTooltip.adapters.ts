
import type {
  MarkerTooltipContent,
  MarkerTooltipKind,
  TooltipAdapterConfig,
  TooltipFieldConfig,
} from "./markerTooltip.types";

type MarkerRecord = Record<string, unknown>;

function getPropertyValue(source: MarkerRecord, key: string): unknown {
  if (Object.prototype.hasOwnProperty.call(source, key)) {
    return source[key];
  }

  const matchingKey = Object.keys(source).find(
    (sourceKey) => sourceKey.toLowerCase() === key.toLowerCase(),
  );

  return matchingKey ? source[matchingKey] : undefined;
}

function firstValue(source: MarkerRecord, keys: string[]): unknown {
  for (const key of keys) {
    const value = getPropertyValue(source, key);

    if (
      value !== null &&
      value !== undefined &&
      String(value).trim() !== ""
    ) {
      return value;
    }
  }

  return undefined;
}

function displayValue(value: unknown): string {
  if (
    value === null ||
    value === undefined ||
    String(value).trim() === ""
  ) {
    return "";
  }

  return String(value).trim();
}

function readField(
  source: MarkerRecord,
  field: TooltipFieldConfig,
): string {
  const rawValue = getPropertyValue(source, field.key);

  return displayValue(
    field.format
      ? field.format(rawValue, source)
      : rawValue,
  );
}

function readCoordinates(
  source: MarkerRecord,
  latitudeFields: string[],
  longitudeFields: string[],
) {
  const latitudeValue = firstValue(source, latitudeFields);
  const longitudeValue = firstValue(source, longitudeFields);

  if (latitudeValue === undefined || longitudeValue === undefined) {
    return undefined;
  }

  const latitude = Number(latitudeValue);
  const longitude = Number(longitudeValue);

  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180 ||
    (latitude === 0 && longitude === 0)
  ) {
    return undefined;
  }

  return { latitude, longitude };
}

function readRows(
  source: MarkerRecord,
  fields: TooltipFieldConfig[] = [],
) {
  return fields
    .map((field) => ({
      label: field.label,
      value: readField(source, field),
    }))
    .filter((row) => row.value !== "");
}

export function createMarkerTooltipContent(
  source: MarkerRecord,
  kind: MarkerTooltipKind,
  config: TooltipAdapterConfig = {},
): MarkerTooltipContent {
  const entityName = displayValue(
    firstValue(
      source,
      config.titleFields ?? ["name", "NOM", "nom"],
    ),
  );

  const title = config.entityTitle ?? (entityName || kind);
  const nameRow = entityName
    ? [{ label: config.nameLabel ?? "Nom", value: entityName }]
    : [];

  const primaryBadge = config.primaryBadgeField
    ? readField(source, config.primaryBadgeField)
    : "";

  return {
    kind,
    title,
    iconHtml: config.iconHtml,
    primaryBadge: primaryBadge || undefined,
    primaryDetails: readRows(source, config.primaryDetails),
    columns: [...nameRow, ...readRows(source, config.fields)],
    coordinates:
      kind === "etablissement" || kind === "village"
        ? readCoordinates(
            source,
            config.latitudeFields ?? ["latitude", "LATITUDE"],
            config.longitudeFields ?? ["longitude", "LONGITUDE"],
          )
        : undefined,
  };
}

export function createEstablishmentTooltip(
  source: MarkerRecord,
  config: TooltipAdapterConfig = {},
): MarkerTooltipContent {
  const defaultConfig: TooltipAdapterConfig = {
    titleFields: ["NOM_ETAB", "nom_etab", "name"],
    entityTitle: "Établissement",
    nameLabel: "Nom établissement",
    latitudeFields: ["latitude", "LATITUDE"],
    longitudeFields: ["longitude", "LONGITUDE"],

    primaryBadgeField: {
      label: "Secteur",
      key: "SECTEUR",
      format: (value) =>
        value === undefined || value === null
          ? ""
          : Number(value) === 0
            ? "Public"
            : "Privé",
    },

    primaryDetails: [
      { label: "Code établissement", key: "CODE_ETAB" },
    ],

    fields: [
      { label: "Fokontany", key: "FOKONTANY" },
    ],
  };

  return createMarkerTooltipContent(source, "etablissement", {
    ...defaultConfig,
    ...config,
    primaryDetails: config.primaryDetails ?? defaultConfig.primaryDetails,
    fields: config.fields ?? defaultConfig.fields,
  });
}

export function createVillageTooltip(
  source: MarkerRecord,
  config: TooltipAdapterConfig = {},
): MarkerTooltipContent {
  const defaultConfig: TooltipAdapterConfig = {
    titleFields: ["name", "NOM", "nom"],
    entityTitle: "Village",
    nameLabel: "Nom village",
    latitudeFields: ["latitude", "LATITUDE"],
    longitudeFields: ["longitude", "LONGITUDE"],
    fields: [
      { label: "Fokontany", key: "FOKONTANY" },
    ],
  };

  return createMarkerTooltipContent(source, "village", {
    ...defaultConfig,
    ...config,
    fields: config.fields ?? defaultConfig.fields,
  });
}

export function createFokontanyTooltip(
  source: MarkerRecord,
  config: TooltipAdapterConfig = {},
): MarkerTooltipContent {
  return createMarkerTooltipContent(source, "fokontany", {
    titleFields: ["NOM_FOKONTANY", "nom_fokontany", "FOKONTANY", "name"],
    entityTitle: "Fokontany",
    nameLabel: "Nom fokontany",
    fields: [
      { label: "Commune", key: "COMMUNE" },
    ],
    ...config,
  });
}

export function createCommuneTooltip(
  source: MarkerRecord,
  config: TooltipAdapterConfig = {},
): MarkerTooltipContent {
  return createMarkerTooltipContent(source, "commune", {
    titleFields: ["NOM_COMMUNE", "nom_commune", "COMMUNE", "name"],
    entityTitle: "Commune",
    nameLabel: "Nom commune",
    fields: [
      { label: "CISCO", key: "CISCO" },
    ],
    primaryDetails: [
      {
        label: "Code commune",
        key: "code",
        format: (value, source) =>
          displayValue(value) ||
          displayValue(firstValue(source, ["CODE_COMMUNE", "code_commune", "COD_COMMUNE"])),
      },
    ],
    ...config,
  });
}

export function createCISCOTooltip(
  source: MarkerRecord,
  config: TooltipAdapterConfig = {},
): MarkerTooltipContent {
  return createMarkerTooltipContent(source, "cisco", {
    titleFields: [
      "NOM_CISCO",
      "nom_cisco",
      "CISCO",
      "name",
      "NAME",
      "NOM",
      "nom",
      "LIBELLE",
      "libelle",
    ],
    entityTitle: "CISCO",
    nameLabel: "Nom CISCO",
    fields: [
      { label: "DREN", key: "DREN" },
    ],
    primaryDetails: [
      {
        label: "Code CISCO",
        key: "code",
        format: (value, source) =>
          displayValue(value) ||
          displayValue(firstValue(source, ["CODE_CISCO", "code_cisco", "COD_CISCO"])),
      },
    ],
    ...config,
  });
}

export function createDRENTooltip(
  source: MarkerRecord,
  config: TooltipAdapterConfig = {},
): MarkerTooltipContent {
  return createMarkerTooltipContent(source, "dren", {
    titleFields: ["NOM_DREN", "nom_dren", "DREN", "name"],
    entityTitle: "DREN",
    nameLabel: "Nom DREN",
    primaryDetails: [
      {
        label: "Code DREN",
        key: "code",
        format: (value, source) =>
          displayValue(value) ||
          displayValue(firstValue(source, ["CODE_DREN", "code_dren", "COD_DREN"])),
      },
    ],
    ...config,
  });
}
