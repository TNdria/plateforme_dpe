export type LoadedDownloadScope = {
  dren: number;
  cisco: number;
  zap: number;
  annee: number;
};

export type ScopedDownloadTarget = {
  level: "NATIONAL" | "DREN" | "CISCO" | "ZAP";
  code: number;
};

const positiveCode = (value: number) =>
  Number.isSafeInteger(value) && value > 0 ? value : 0;

/** Le contrôle porte sur le dernier périmètre réellement chargé. */
export function downloadTargetForScope(
  scope: Pick<LoadedDownloadScope, "dren" | "cisco" | "zap">,
): ScopedDownloadTarget {
  const zap = positiveCode(scope.zap);
  if (zap) return { level: "ZAP", code: zap };
  const cisco = positiveCode(scope.cisco);
  if (cisco) return { level: "CISCO", code: cisco };
  const dren = positiveCode(scope.dren);
  if (dren) return { level: "DREN", code: dren };
  return { level: "NATIONAL", code: 0 };
}
