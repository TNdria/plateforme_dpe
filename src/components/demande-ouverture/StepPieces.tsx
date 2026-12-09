// @ts-nocheck
import { useState } from "react";
import {
  FileText, Upload, AlertCircle, Loader2, CheckCircle2,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { SectionBar } from "./FormulaireUI";
import ModeleFicheTechnique from "./ModeleFicheTechnique";

export default function StepPieces({ form, pieces, changePiece, errors, getFieldErrorMessage }) {
  const [modeleOuvert, setModeleOuvert] = useState(false);

  return (
    <div className="space-y-5">
      <SectionBar
        num={form.type_demande === "Régularisation" ? "8" : "7"}
        title="Pièces jointes des dossiers à fournir"
        sub="Toutes les pièces sont obligatoires"
        accent=""
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
        {pieces.map((piece, index) => {
          const estFiche = piece.code === "fiche_technique";
          const v = piece.verification;

          const verifEnCours = estFiche && v?.statut === "checking";
          const nonConforme = estFiche && v?.statut === "done" && v.conforme === false;
          const conforme = estFiche && v?.statut === "done" && v.conforme === true;

          const hasError = errors.some((e) => e.field === `piece.${index}`) || nonConforme;
          const valide = Boolean(piece.fichier) && !hasError && !verifEnCours;

          return (
            <Card
              key={piece.code}
              className={cn(
                "transition-all hover:shadow-md",
                valide && "border-emerald-300 bg-emerald-50/50 dark:bg-emerald-950/10",
                hasError && "border-red-300 bg-red-50/50 dark:bg-red-950/10"
              )}
            >
              <CardContent className="p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <FileText className={cn("h-4 w-4", valide ? "text-emerald-600" : "text-muted-foreground")} />
                  <Badge
                    variant={valide ? "default" : "outline"}
                    className={cn("text-[10px]", valide && "bg-emerald-600 hover:bg-emerald-600")}
                  >
                    {verifEnCours ? "Vérification…" : valide ? "✓ Joint" : "Requis"}
                  </Badge>
                </div>

                <p className="text-xs font-medium text-foreground line-clamp-2 min-h-[32px]">
                  {piece.nom}
                </p>

                {piece.fichier && (
                  <p
                    className={cn(
                      "text-[11px] truncate px-2 py-1 rounded",
                      hasError ? "bg-red-100 text-red-700" : "bg-muted text-muted-foreground"
                    )}
                    title={piece.fichier.name}
                  >
                    {piece.fichier.name}
                  </p>
                )}

                {verifEnCours && (
                  <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Vérification du modèle…
                  </p>
                )}

                {conforme && !hasError && (
                  <p className="flex items-center gap-1.5 text-[11px] text-emerald-700">
                    <CheckCircle2 className="h-3 w-3" />
                    Conforme au modèle
                  </p>
                )}

                <label
                  className={cn(
                    "flex items-center justify-center gap-2 w-full py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors",
                    hasError ? "bg-red-100 text-red-700 hover:bg-red-200" : "bg-primary/10 text-primary hover:bg-primary/20"
                  )}
                >
                  <Upload className="h-3.5 w-3.5" />
                  {piece.fichier ? "Remplacer" : "Choisir un fichier"}
                  <input
                    type="file"
                    className="hidden"
                    accept={estFiche ? ".docx,.pdf" : undefined}
                    onChange={(e) => {
                      const f = e.target.files?.[0] || null;
                      changePiece(index, f);
                      e.target.value = "";
                    }}
                  />
                </label>

                {/* Fiche technique non conforme */}
                {nonConforme ? (
                  <div className="flex items-start gap-1.5 text-[11px] text-red-600 mt-1">
                    <AlertCircle className="h-3 w-3 shrink-0 mt-0.5" />
                    <p>
                      {String(v.message || "").replace(/,?\s*voir modèle\.?$/i, "")}
                      {String(v.message || "").toLowerCase().includes("voir modèle") && (
                        <>
                          {", "}
                          <button
                            type="button"
                            className="underline font-semibold hover:text-red-800"
                            onClick={() => setModeleOuvert(true)}
                          >
                            voir modèle
                          </button>
                          .
                        </>
                      )}
                    </p>
                  </div>
                ) : (
                  errors.some((e) => e.field === `piece.${index}`) && (
                    <div className="flex items-start gap-1.5 text-[11px] text-red-500 mt-1">
                      <AlertCircle className="h-3 w-3 shrink-0 mt-0.5" />
                      <p>{getFieldErrorMessage(`piece.${index}`)}</p>
                    </div>
                  )
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* ✅ Le modèle dépend du niveau ET du type de demande
          (Nouvelle création : sans tableau d'évolution des effectifs) */}
      <ModeleFicheTechnique
        ouvert={modeleOuvert}
        onClose={() => setModeleOuvert(false)}
        niveau={form.niveau_etab}
        typeDemande={form.type_demande}
      />
    </div>
  );
}