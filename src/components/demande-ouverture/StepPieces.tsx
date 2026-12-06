// @ts-nocheck
import { useState } from "react";
import { FileText, Upload, AlertCircle, FileDown } from "lucide-react"; // Ajout de FileDown
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button"; // Ajout de Button
import { cn } from "@/lib/utils";
import { SectionBar } from "./FormulaireUI";
import ModeleFicheTechnique from "./ModeleFicheTechnique"; // Ajout de l'import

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
          const hasError = errors.some((e) => e.field === `piece.${index}`);
          return (
            <Card key={piece.code} className={cn(
              "transition-all hover:shadow-md",
              piece.fichier && !hasError && "border-emerald-300 bg-emerald-50/50 dark:bg-emerald-950/10",
              hasError && "border-red-300 bg-red-50/50 dark:bg-red-950/10"
            )}>
              <CardContent className="p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <FileText className={cn("h-4 w-4", piece.fichier && !hasError ? "text-emerald-600" : "text-muted-foreground")} />
                  <Badge variant={piece.fichier && !hasError ? "default" : "outline"}
                    className={cn("text-[10px]", piece.fichier && !hasError && "bg-emerald-600 hover:bg-emerald-600")}>
                    {piece.fichier && !hasError ? "✓ Joint" : "Requis"}
                  </Badge>
                </div>

                <p className="text-xs font-medium text-foreground line-clamp-2 min-h-[32px]">{piece.nom}</p>

                {/* ✅ Bouton pour voir le modèle si c'est une fiche technique */}
                {piece.code === "fiche_technique" && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="w-full text-[10px] h-7 gap-1"
                    onClick={() => setModeleOuvert(true)}
                  >
                    <FileDown className="h-3 w-3" />
                    Voir le modèle
                  </Button>
                )}

                {piece.fichier && (
                  <p className={cn(
                    "text-[11px] truncate px-2 py-1 rounded",
                    hasError ? "bg-red-100 text-red-700" : "bg-muted text-muted-foreground"
                  )} title={piece.fichier.name}>
                    {piece.fichier.name}
                  </p>
                )}

                <label className={cn(
                  "flex items-center justify-center gap-2 w-full py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors",
                  hasError ? "bg-red-100 text-red-700 hover:bg-red-200" : "bg-primary/10 text-primary hover:bg-primary/20"
                )}>
                  <Upload className="h-3.5 w-3.5" />
                  {piece.fichier ? "Remplacer" : "Choisir un fichier"}
                  <input type="file" className="hidden"
                    onChange={(e) => changePiece(index, e.target.files?.[0] || null)} />
                </label>

                {hasError && (
                  <div className="flex items-start gap-1.5 text-[11px] text-red-500 mt-1">
                    <AlertCircle className="h-3 w-3 shrink-0 mt-0.5" />
                    <p>{getFieldErrorMessage(`piece.${index}`)}</p>
                  </div>
                )}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* ✅ Modale du modèle */}
      <ModeleFicheTechnique
        ouvert={modeleOuvert}
        onClose={() => setModeleOuvert(false)}
        niveau={form.niveau_etab}
      />
    </div>
  );
}