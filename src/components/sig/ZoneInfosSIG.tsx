import { useMemo, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import { FicheEcole } from "@/components/FicheEcole";
import type { FicheEcoleEtablissement } from "@/components/FicheEcole";
import {
  AlertTriangle,
  Droplets,
  GraduationCap,
  Lightbulb,
  Users,
  Building2,
  Armchair,
} from "lucide-react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { sumFields, BE_FIELDS, ME_FIELDS } from "../../utils/sig";

type RecordData = Record<string, any>;

interface ZoneInfosSIGProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  etablissement: RecordData | null;
  niveau: number;
  tablesBancs: RecordData[];
}

function numberValue(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function hasValue(value: unknown): boolean {
  return value !== null && value !== undefined && String(value).trim() !== "";
}

function displayNumber(value: unknown): string {
  return hasValue(value) ? numberValue(value).toLocaleString("fr-FR") : "Non renseigné";
}

function yesNo(value: unknown): string {
  if (!hasValue(value)) return "Non renseigné";
  if (value === true || value === 1 || value === "1") return "Oui";
  if (value === false || value === 0 || value === "0") return "Non";
  const normalized = String(value).trim().toLowerCase();
  if (["oui", "true", "yes"].includes(normalized)) return "Oui";
  if (["non", "false", "no"].includes(normalized)) return "Non";
  return String(value);
}

function InfoMetric({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="rounded-md border bg-muted/20 p-3">
      <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{displayNumber(value)}</div>
    </div>
  );
}

function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-foreground">{children}</h3>;
}

export function ZoneInfosSIG({
  open,
  onOpenChange,
  etablissement,
  niveau,
  tablesBancs,
}: ZoneInfosSIGProps) {
  const ficheEtablissement = useMemo<FicheEcoleEtablissement | null>(() => {
    if (!etablissement) return null;
    return {
      code: etablissement.CODE_ETAB,
      codeDren: etablissement.CODE_DREN ?? etablissement.code_dren,
      codeCisco: etablissement.CODE_CISCO ?? etablissement.code_cisco,
      sigLevel: niveau,
    };
  }, [etablissement, niveau]);

  const effectifs = useMemo(() => {
    if (!etablissement) return [];
    return ["2022", "2023", "2024", "2025"].map((annee) => ({
      annee,
      effectif: hasValue(etablissement[`eff_${annee}`])
        ? numberValue(etablissement[`eff_${annee}`])
        : null,
    }));
  }, [etablissement]);

  const teacherStats = useMemo(() => {
    if (!etablissement) return null;
    return [
      { label: "Personnel total", value: etablissement.pers_total },
      { label: "En classe", value: etablissement.en_classe },
      { label: "Fonctionnaires", value: etablissement.fonctionnaire },
      { label: "FRAM subventionnés", value: etablissement.fram_sub },
      { label: "FRAM non subventionnés", value: etablissement.fram_nonsub },
      { label: "Autres personnels", value: etablissement.autres },
    ];
  }, [etablissement]);

  const latestTablesBancs = useMemo(() => {
    if (!tablesBancs?.length) return null;
    return [...tablesBancs].sort(
      (a, b) => numberValue(b.ANNEE_SCOLAIRE) - numberValue(a.ANNEE_SCOLAIRE),
    )[0];
  }, [tablesBancs]);

  const tablesBancsStats = useMemo(() => {
    if (!latestTablesBancs) return { bon: null, mauvais: null, total: null };
    const bon = sumFields(latestTablesBancs, BE_FIELDS);
    const mauvais = sumFields(latestTablesBancs, ME_FIELDS);
    return { bon, mauvais, total: bon + mauvais };
  }, [latestTablesBancs]);

  const detailTablesBancs = useMemo(() => {
    if (!latestTablesBancs) return [];
    const keys = Object.keys(latestTablesBancs).filter((key) => /_(be|me)$/i.test(key));
    const labels = new Map<string, { bon: number; mauvais: number }>();
    for (const key of keys) {
      const isBon = /_be$/i.test(key);
      const label = key.replace(/_(be|me)$/i, "").replace(/^(presco|prim|coll|lyc)_/i, "").replace(/_/g, " ");
      const current = labels.get(label) ?? { bon: 0, mauvais: 0 };
      current[isBon ? "bon" : "mauvais"] = numberValue(latestTablesBancs[key]);
      labels.set(label, current);
    }
    return [...labels.entries()].map(([label, values]) => ({ label, ...values }));
  }, [latestTablesBancs]);

  const salles = {
    bon: hasValue(etablissement?.sdc_be) ? numberValue(etablissement?.sdc_be) : null,
    mauvais: hasValue(etablissement?.sdc_me) ? numberValue(etablissement?.sdc_me) : null,
  };
  const sallesTotal = salles.bon !== null && salles.mauvais !== null
    ? salles.bon + salles.mauvais
    : null;
  const qualifications = [
    { label: "BEPC", value: etablissement?.bepc },
    { label: "Baccalauréat", value: etablissement?.bacc },
    { label: "Licence", value: etablissement?.licence },
    { label: "BAC+5 et plus", value: etablissement?.bacp5plus },
    { label: "Personnel qualifié", value: etablissement?.qualifiee },
  ];

  return (
    <FicheEcole
      open={open}
      onOpenChange={onOpenChange}
      etablissement={ficheEtablissement}
      level={niveau}
      levelLabel={["Préscolaire", "Primaire", "Collège", "Lycée"][niveau] ?? `N${niveau}`}
    >
      {etablissement && (
        <Tabs defaultValue="etablissement" className="w-full">
          <TabsList className="grid h-auto w-full grid-cols-3">
            <TabsTrigger value="etablissement" className="whitespace-normal px-2 text-xs">Établissement</TabsTrigger>
            <TabsTrigger value="personnels" className="whitespace-normal px-2 text-xs">Personnels</TabsTrigger>
            <TabsTrigger value="autres" className="whitespace-normal px-2 text-xs">Autres informations</TabsTrigger>
          </TabsList>

          <TabsContent value="etablissement" className="mt-4 space-y-4">
            <Card>
              <CardContent className="space-y-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <SectionTitle><GraduationCap className="h-4 w-4 text-primary" /> Évolution des effectifs scolaires</SectionTitle>
                  <Badge variant="secondary">2022–2025</Badge>
                </div>
                {effectifs.some((item) => item.effectif !== null) ? (
                  <>
                    <ResponsiveContainer width="100%" height={220}>
                      <LineChart data={effectifs} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="annee" fontSize={11} />
                        <YAxis fontSize={11} allowDecimals={false} />
                        <Tooltip formatter={(value: number) => [displayNumber(value), "Élèves"]} />
                        <Line type="monotone" dataKey="effectif" name="Effectif total" stroke="hsl(var(--primary))" strokeWidth={2.5} dot={{ r: 4 }} connectNulls={false} />
                      </LineChart>
                    </ResponsiveContainer>
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-xs">
                        <thead><tr className="bg-muted/50"><th className="border p-2 text-left">Année scolaire</th><th className="border p-2 text-right">Effectif total</th></tr></thead>
                        <tbody>{effectifs.map((item) => (
                          <tr key={item.annee}>
                            <td className="border p-2">{Number(item.annee)}–{Number(item.annee) + 1}</td>
                            <td className="border p-2 text-right font-semibold tabular-nums">{displayNumber(item.effectif)}</td>
                          </tr>
                        ))}</tbody>
                      </table>
                    </div>
                    <p className="text-[11px] text-muted-foreground">La vue SIG actuellement utilisée expose l’effectif total. Les effectifs filles/garçons ne sont pas disponibles dans cette réponse.</p>
                  </>
                ) : <p className="text-sm text-muted-foreground">Aucun effectif disponible pour 2022–2025.</p>}
              </CardContent>
            </Card>

            <Card>
              <CardContent className="space-y-3 p-4">
                <SectionTitle><Building2 className="h-4 w-4 text-primary" /> Salles de classe</SectionTitle>
                <div className="grid gap-2 sm:grid-cols-3">
                  <InfoMetric label="Total calculé" value={sallesTotal} />
                  <InfoMetric label="Bon état" value={salles.bon} />
                  <InfoMetric label="Mauvais état" value={salles.mauvais} />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="space-y-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <SectionTitle><Armchair className="h-4 w-4 text-primary" /> Tables-bancs</SectionTitle>
                  {latestTablesBancs?.ANNEE_SCOLAIRE != null && <Badge variant="secondary">Année {latestTablesBancs.ANNEE_SCOLAIRE}</Badge>}
                </div>
                <div className="grid gap-2 sm:grid-cols-3">
                  <InfoMetric label="Total" value={tablesBancsStats.total} />
                  <InfoMetric label="Bon état" value={tablesBancsStats.bon} />
                  <InfoMetric label="Mauvais état" value={tablesBancsStats.mauvais} />
                </div>
                {detailTablesBancs.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-xs">
                      <thead><tr className="bg-muted/50"><th className="border p-2 text-left">Capacité</th><th className="border p-2 text-right">Bon état</th><th className="border p-2 text-right">Mauvais état</th></tr></thead>
                      <tbody>{detailTablesBancs.map((item) => (
                        <tr key={item.label}><td className="border p-2 capitalize">{item.label}</td><td className="border p-2 text-right tabular-nums">{displayNumber(item.bon)}</td><td className="border p-2 text-right tabular-nums">{displayNumber(item.mauvais)}</td></tr>
                      ))}</tbody>
                    </table>
                  </div>
                ) : <p className="text-sm text-muted-foreground">Aucune donnée de tables-bancs disponible.</p>}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="personnels" className="mt-4 space-y-4">
            <Card>
              <CardContent className="space-y-3 p-4">
                <SectionTitle><Users className="h-4 w-4 text-primary" /> Répartition du personnel</SectionTitle>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {teacherStats?.map((item) => <InfoMetric key={item.label} label={item.label} value={item.value} />)}
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="space-y-3 p-4">
                <SectionTitle><GraduationCap className="h-4 w-4 text-primary" /> Qualifications du personnel</SectionTitle>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {qualifications.map((item) => <InfoMetric key={item.label} label={item.label} value={item.value} />)}
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="autres" className="mt-4 space-y-4">
            <Card>
              <CardContent className="space-y-3 p-4">
                <SectionTitle><Lightbulb className="h-4 w-4 text-primary" /> Réseaux et énergie</SectionTitle>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="rounded-md border p-3"><div className="flex items-center gap-2 text-xs text-muted-foreground"><Lightbulb className="h-4 w-4" /> Électricité</div><div className="mt-1 font-semibold">{yesNo(etablissement.elec)}{yesNo(etablissement.elec) === "Oui" && etablissement.TYPE_SOURCE_ELECTRICITE ? ` — ${etablissement.TYPE_SOURCE_ELECTRICITE}` : ""}</div></div>
                  <div className="rounded-md border p-3"><div className="flex items-center gap-2 text-xs text-muted-foreground"><Droplets className="h-4 w-4" /> Point d’eau</div><div className="mt-1 font-semibold">{yesNo(etablissement.point_eau)}{yesNo(etablissement.point_eau) === "Oui" && etablissement.TYPE_SOURCE_EAU ? ` — ${etablissement.TYPE_SOURCE_EAU}` : ""}</div></div>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="space-y-3 p-4">
                <SectionTitle><Droplets className="h-4 w-4 text-primary" /> Assainissement et hygiène</SectionTitle>
                <div className="grid gap-2 sm:grid-cols-3">
                  {[{ label: "Latrines filles", value: etablissement.latrine_f ?? etablissement.latrince_f }, { label: "Latrines garçons", value: etablissement.latrine_g ?? etablissement.latrince_g }, { label: "Latrines communes", value: etablissement.latrine }].map((item) => (
                    <div key={item.label} className="rounded-md border p-3"><div className="text-xs text-muted-foreground">{item.label}</div><div className="mt-1 font-semibold">{yesNo(item.value)}</div></div>
                  ))}
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}
    </FicheEcole>
  );
}

export default ZoneInfosSIG;