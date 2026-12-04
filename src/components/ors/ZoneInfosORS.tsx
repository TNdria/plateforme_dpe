import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import { FicheEcole } from "@/components/FicheEcole";
import type { FicheEcoleEtablissement } from "@/components/FicheEcole";
import { secteurLabel as getSectorLabel } from "@/components/ors/orsColors";
import type { Etablissement } from "@/hooks/useMapData";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  GraduationCap,
  Users,
} from "lucide-react";

interface ZoneInfosORSProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  etablissement: Etablissement | null;
  niveau: unknown;
  niveauLabel: string;
}

function readValue(
  etablissement: Etablissement,
  ...keys: string[]
): unknown {
  const data = etablissement as unknown as Record<string, unknown>;

  for (const key of keys) {
    const value = data[key];
    if (value !== null && value !== undefined && String(value).trim() !== "") {
      return value;
    }
  }

  return undefined;
}

function numericValue(value: unknown): number | undefined {
  if (value === null || value === undefined || String(value).trim() === "") {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined || String(value).trim() === "") {
    return "Non renseigné";
  }
  if (typeof value === "boolean") return value ? "Oui" : "Non";
  return String(value);
}

function eligibilityValue(value: unknown): boolean | undefined {
  if (value === true || value === 1 || value === "1" || value === "true") {
    return true;
  }
  if (value === false || value === 0 || value === "0" || value === "false") {
    return false;
  }
  return undefined;
}

function InfoCard({
  label,
  value,
  icon,
}: {
  label: string;
  value: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-md border bg-muted/20 p-3">
      <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
        {icon}
        {label}
      </div>
      <div className="mt-1 break-words text-sm font-semibold text-foreground">
        {value}
      </div>
    </div>
  );
}

function EligibilityCard({
  label,
  value,
}: {
  label: string;
  value: unknown;
}) {
  const enabled = eligibilityValue(value);

  return (
    <InfoCard
      label={label}
      icon={<CheckCircle2 className="h-3.5 w-3.5" />}
      value={
        enabled === undefined ? (
          "Non renseigné"
        ) : (
          <Badge variant={enabled ? "default" : "destructive"}>
            {enabled ? "OUI" : "NON"}
          </Badge>
        )
      }
    />
  );
}

export function ZoneInfosORS({
  open,
  onOpenChange,
  etablissement,
  niveau,
  niveauLabel,
}: ZoneInfosORSProps) {
  if (!etablissement) {
    return (
      <FicheEcole
        open={open}
        onOpenChange={onOpenChange}
        etablissement={null}
        level={niveau}
        levelLabel={niveauLabel}
      />
    );
  }

  const get = (...keys: string[]) => readValue(etablissement, ...keys);

  // Le total de salles est lu depuis le résultat ORS consolidé.
  const totalSallesBrut = get("salles_total", "SALLE_TOTAL", "nb_salles_total");
  const sallesDurBrut = get("salles_dur", "SALLE_DUR", "sdc_be");
  const sallesLocauxBrut = get("salles_locaux", "SALLES_LOCAUX", "salle_locaux");
  const sallesDurMauvaisBrut = get(
    "salles_dur_mauvais",
    "SALLE_DUR_MAUVAIS",
    "sdc_me",
  );

  // Ne pas additionner les catégories : les salles en mauvais état
  // peuvent déjà être comprises dans les salles en dur.
  const totalSalles = numericValue(totalSallesBrut);

  const sallesRequises = numericValue(get("sdc_requis", "salles_requises"));
  const besoinsSalles =
    totalSalles !== undefined && sallesRequises !== undefined
      ? Math.max(0, sallesRequises - totalSalles)
      : undefined;

  const effectifReference = get("effectif_2026", "effectifs");
  const effectifTama = get("effectif_corrige");

  const ficheEtablissement: FicheEcoleEtablissement = {
    code: etablissement.CODE_ETAB,
    codeDren: numericValue(get("CODE_DREN", "code_dren")),
    codeCisco: numericValue(get("CODE_CISCO", "code_cisco")),
    sigLevel: numericValue(get("sigLevel")),
  };

  return (
    <FicheEcole
      open={open}
      onOpenChange={onOpenChange}
      etablissement={ficheEtablissement}
      level={niveau}
      levelLabel={niveauLabel}
    >
      <Tabs defaultValue="donnees" className="w-full">
        <TabsList className="grid h-auto w-full grid-cols-2">
          <TabsTrigger value="donnees" className="whitespace-normal text-xs">
            Données établissement
          </TabsTrigger>
          <TabsTrigger value="eligibilites" className="whitespace-normal text-xs">
            Éligibilités
          </TabsTrigger>
        </TabsList>

        <TabsContent value="donnees" className="mt-4 space-y-4">
          <section className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide">
                <Users className="h-4 w-4 text-primary" /> Effectifs scolaires
              </h3>
              <Badge variant="secondary">Année scolaire 2025-2026</Badge>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <InfoCard
                label="Effectif total — année de référence"
                icon={<GraduationCap className="h-3.5 w-3.5" />}
                value={displayValue(effectifReference)}
              />
              <InfoCard
                label="Effectif avec TAMA appliqué"
                icon={<Users className="h-3.5 w-3.5" />}
                value={displayValue(effectifTama)}
              />
            </div>
          </section>

          <section className="space-y-2">
            <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide">
              <Building2 className="h-4 w-4 text-primary" /> Bâtiments et salles de classe
            </h3>
            <div className="grid gap-2 sm:grid-cols-2">
              <InfoCard
                label="Nombre total de salles de classe"
                icon={<Building2 className="h-3.5 w-3.5" />}
                value={displayValue(totalSalles)}
              />
              <InfoCard
                label="Salles en dur"
                value={displayValue(sallesDurBrut)}
              />
              <InfoCard
                label="Salles en matériaux locaux"
                value={displayValue(sallesLocauxBrut)}
              />
              <InfoCard
                label="Salles en dur en mauvais état"
                icon={<AlertTriangle className="h-3.5 w-3.5 text-rose-600" />}
                value={displayValue(sallesDurMauvaisBrut)}
              />
            </div>
          </section>

          <section className="space-y-2">
            <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide">
              <GraduationCap className="h-4 w-4 text-primary" /> Besoins en salles de classe
            </h3>
            <div className="grid gap-2 sm:grid-cols-3">
              <InfoCard label="Existant" value={displayValue(totalSalles)} />
              <InfoCard label="Requises" value={displayValue(sallesRequises)} />
              <InfoCard
                label="Besoins"
                value={displayValue(besoinsSalles)}
                icon={<AlertTriangle className="h-3.5 w-3.5" />}
              />
            </div>
          </section>
        </TabsContent>

        <TabsContent value="eligibilites" className="mt-4 space-y-4">
          <section className="space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wide">
              Éligibilité aux analyses ORS
            </h3>
            <div className="grid gap-2 sm:grid-cols-3">
              <EligibilityCard
                label="Reconstruction"
                value={get("eligible_reconstruction")}
              />
              <EligibilityCard
                label="Réhabilitation"
                value={get("eligible_rehabilitation")}
              />
              <EligibilityCard
                label="Extension"
                value={get("eligible_extension")}
              />
            </div>
          </section>
        </TabsContent>
      </Tabs>
    </FicheEcole>
  );
}

export default ZoneInfosORS;