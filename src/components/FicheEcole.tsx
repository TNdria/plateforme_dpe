import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Image as ImageIcon, Loader2, MapPin } from "lucide-react";
import { secteurLabel as getSectorLabel } from "@/components/ors/orsColors";

const DJANGO_BASE_URL = "https://dpe-men.mg";

type Scalar = string | number | null | undefined;
type SigEtablissement = Record<string, unknown> & {
  CODE_ETAB?: Scalar;
  NOM_ETAB?: Scalar;
  SECTEUR?: Scalar;
  DREN?: Scalar;
  CISCO?: Scalar;
  COMMUNE?: Scalar;
  ZAP?: Scalar;
  FOKONTANY?: Scalar;
  VILLAGE?: Scalar;
  PHOTO_URL?: string | null;
  latitude?: Scalar;
  longitude?: Scalar;
};

/** Identifiants minimaux nécessaires pour retrouver l'objet complet dans SIG. */
export interface FicheEcoleEtablissement {
  code?: Scalar;
  codeDren?: Scalar;
  codeCisco?: Scalar;
  /** Niveau réel de la couche SIG source : 0, 1, 2 ou 3. */
  sigLevel?: Scalar;
}

interface FicheEcoleProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  etablissement: FicheEcoleEtablissement | null;
  level?: unknown;
  levelLabel?: string;
  children?: ReactNode;
}

function readField(data: SigEtablissement | null, ...keys: string[]): unknown {
  if (!data) return undefined;
  for (const key of keys) {
    const value = data[key];
    if (value !== null && value !== undefined && String(value).trim() !== "") {
      return value;
    }
  }
  return undefined;
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined || String(value).trim() === "") {
    return "Non renseigné";
  }
  return String(value);
}

function normalizeCode(value: unknown): string {
  const digits = String(value ?? "").trim().replace(/\D/g, "");
  return digits ? digits.padStart(9, "0") : "";
}

function sigLevel(value: unknown): number | null {
  const normalized = String(value ?? "").trim().toLowerCase();
  const levels: Record<string, number> = {
    "0": 0,
    n0: 0,
    prescolaire: 0,
    préscolaire: 0,
    "1": 1,
    n1: 1,
    primaire: 1,
    "2": 2,
    n2: 2,
    college: 2,
    collège: 2,
    "3": 3,
    n3: 3,
    lycee: 3,
    lycée: 3,
  };
  return Object.prototype.hasOwnProperty.call(levels, normalized)
    ? levels[normalized]
    : null;
}

function coordinateValue(data: SigEtablissement | null): string {
  const latitude = readField(data, "latitude", "LATITUDE");
  const longitude = readField(data, "longitude", "LONGITUDE");
  if (
    latitude === null || latitude === undefined || String(latitude).trim() === "" ||
    longitude === null || longitude === undefined || String(longitude).trim() === ""
  ) {
    return "Non renseignées";
  }
  return `${latitude}, ${longitude}`;
}

export function FicheEcole({
  open,
  onOpenChange,
  etablissement,
  level,
  levelLabel,
  children,
}: FicheEcoleProps) {
  const code = etablissement?.code;
  const codeDren = etablissement?.codeDren;
  const codeCisco = etablissement?.codeCisco;
  const niveauSig = useMemo(
    () => sigLevel(etablissement?.sigLevel),
    [etablissement?.sigLevel],
  );

  const [fiche, setFiche] = useState<SigEtablissement | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [photoError, setPhotoError] = useState(false);

  useEffect(() => {
    if (!open || !code) {
      setFiche(null);
      setLoading(false);
      setLoadError(null);
      setPhotoError(false);
      return;
    }

    const drenNumber = Number(codeDren);
    const ciscoNumber = Number(codeCisco);
    if (
      !Number.isInteger(drenNumber) || drenNumber <= 0 ||
      !Number.isInteger(ciscoNumber) || ciscoNumber <= 0 ||
      niveauSig === null
    ) {
      setFiche(null);
      setLoading(false);
      setLoadError("Identifiants incomplets pour charger les informations supplémentaires de l'établissement.");
      setPhotoError(false);
      return;
    }

    const controller = new AbortController();
    setFiche(null);
    setLoading(true);
    setLoadError(null);
    setPhotoError(false);

    const endpoint = `/sig/layer-etab-n${niveauSig}/${drenNumber}/${ciscoNumber}/`;

    fetch(`${DJANGO_BASE_URL}${endpoint}`, {
      method: "GET",
      credentials: "include",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`Django GET ${endpoint} → ${response.status}`);
        }
        return response.json();
      })
      .then((payload: unknown) => {
        const rows = Array.isArray(payload)
          ? payload
          : payload && typeof payload === "object" && Array.isArray((payload as { data?: unknown }).data)
            ? (payload as { data: unknown[] }).data
            : [];
        const targetCode = normalizeCode(code);
        const match = rows.find((row): row is SigEtablissement => {
          if (!row || typeof row !== "object") return false;
          return normalizeCode((row as SigEtablissement).CODE_ETAB) === targetCode;
        });

        if (!match) {
          throw new Error(`Établissement ${String(code)} introuvable dans la couche établissement N${niveauSig}.`);
        }
        if (!controller.signal.aborted) setFiche(match);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setFiche(null);
        setLoadError(error instanceof Error ? error.message : "Impossible de charger la fiche établissement.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [open, code, codeDren, codeCisco, niveauSig]);

  const nom = displayValue(readField(fiche, "NOM_ETAB", "nom"));
  const secteurBrut = readField(fiche, "SECTEUR", "secteur");
  const secteur = fiche
    ? getSectorLabel(secteurBrut as string | number | null | undefined)
    : "Non renseigné";
  const photoUrl = typeof fiche?.PHOTO_URL === "string" ? fiche.PHOTO_URL : "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto p-4 sm:p-5">
        <DialogHeader className="flex-row items-start gap-3 space-y-0 border-b pb-3">
          <div className="flex h-[104px] w-[104px] shrink-0 items-center justify-center overflow-hidden rounded-lg border border-dashed bg-muted/20">
            {photoUrl && !photoError ? (
              <img
                key={`${String(code)}-${photoUrl}`}
                src={photoUrl}
                alt={`Photo de ${nom === "Non renseigné" ? "l'établissement" : nom}`}
                className="h-full w-full object-cover"
                onError={() => setPhotoError(true)}
              />
            ) : (
              <div className="flex flex-col items-center gap-1 text-muted-foreground">
                <ImageIcon className="h-7 w-7" />
                <span className="text-xs">Photo indisponible</span>
              </div>
            )}
          </div>

          <div className="min-w-0 flex-1 space-y-2">
            <DialogTitle className="break-words text-base sm:text-lg">
              {loading ? "Vérification de l'identité de l'établissement…" : nom === "Non renseigné" ? "Établissement sans nom renseigné" : nom}
            </DialogTitle>

            <div className="flex flex-wrap items-center gap-2">
              {levelLabel && <Badge variant="secondary" className="shrink-0">{levelLabel}</Badge>}
              <Badge variant="outline" className="shrink-0">{secteur}</Badge>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t pt-2 text-sm">
              <span className="min-w-0">
                <span className="text-xs text-muted-foreground">Code Etab :</span>{" "}
                <strong className="break-all">{displayValue(readField(fiche, "CODE_ETAB", "code") ?? code)}</strong>
              </span>
              <span className="flex min-w-0 items-center gap-1">
                <MapPin className="h-3.5 w-3.5 shrink-0 text-primary" />
                <span className="text-xs text-muted-foreground">Coordonnée géographique :</span>{" "}
                <strong className="break-all text-xs">{coordinateValue(fiche)}</strong>
              </span>
            </div>
            {loading && <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Chargement de ses informations supplémentaires…</p>}
            {loadError && <p role="alert" className="text-xs text-destructive">{loadError}</p>}
          </div>
        </DialogHeader>

        {(fiche || children) && (
          <div className="space-y-4 pt-1">
            {fiche && (
              <section>
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
                  <span><strong>DREN :</strong> {displayValue(readField(fiche, "DREN", "dren", "NOM_DREN"))}</span>
                  <span className="text-muted-foreground">-</span>
                  <span><strong>CISCO :</strong> {displayValue(readField(fiche, "CISCO", "cisco", "NOM_CISCO"))}</span>
                  <span className="text-muted-foreground">-</span>
                  <span><strong>Commune :</strong> {displayValue(readField(fiche, "COMMUNE", "commune"))}</span>
                  <span className="text-muted-foreground">-</span>
                  <span><strong>ZAP :</strong> {displayValue(readField(fiche, "ZAP", "zap"))}</span>
                  <span className="text-muted-foreground">-</span>
                  <span><strong>Fokontany :</strong> {displayValue(readField(fiche, "FOKONTANY", "fokontany"))}</span>
                  <span className="text-muted-foreground">-</span>
                  <span><strong>Village :</strong> {displayValue(readField(fiche, "VILLAGE", "village"))}</span>
                </div>
              </section>
            )}
            {children && <section className="space-y-3 border-t pt-4">{children}</section>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default FicheEcole;