
// @ts-nocheck
import { AlertTriangle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

import {
  INPUT_CLS,
  COLONNES_PERSONNEL_ORS,
  COLONNES_PERSONNEL_DETAIL,
} from "@/constants/demandeOuvertureConfig";

import {
  SectionBar,
  ReadOnlyField,
  Field,
} from "./FormulaireUI";

import DynamicTable from "./DynamicTable";

export default function StepRegularisation({
  regularisation,
  changeRegularisation,
  personnelExistant,
  personnelDetail,
  setPersonnelExistant,
  setPersonnelDetail,
  getFieldErrorMessage,
  getFieldErrorClass,
}) {
  const donnees = regularisation || {};

  return (
    <div className="space-y-5">
      <SectionBar
        num="3"
        title="Informations de régularisation"
        sub=""
        accent="amber"
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
        {/* Nombre de salles : récupéré depuis l'ORS */}
        <ReadOnlyField
          label="Nombre de salle de classe"
          value={donnees.nbr_salle ?? ""}
          error={getFieldErrorMessage?.("nbr_salle")}
        />

        {/* Date d'ouverture : récupérée depuis l'ORS */}
        <ReadOnlyField
          label="Date d'ouverture"
          type="date"
          value={donnees.date_ouverture ?? ""}
          error={getFieldErrorMessage?.("date_ouverture")}
        />

        {/* Nombre de table-bancs : récupéré depuis l'ORS */}
        <ReadOnlyField
          label="Nombre de table-bancs"
          value={donnees.nbr_tablebanc ?? ""}
          error={getFieldErrorMessage?.("nbr_tablebanc")}
        />

        {/* Surface du terrain : saisie obligatoire */}
        <Field
          label="Surface de terrain (m²)"
          error={getFieldErrorMessage?.("surface_terrain")}
        >
          <Input
            type="text"
            className={cn(
              INPUT_CLS,
              getFieldErrorClass?.("surface_terrain")
            )}
            value={donnees.surface_terrain ?? ""}
            onChange={(e) =>
              changeRegularisation(
                "surface_terrain",
                e.target.value
              )
            }
          />
        </Field>

        {/* Nombre d'années d'existence */}
        <ReadOnlyField
          label="Nombre d'années d'existant"
          value={donnees.nombre_annee ?? ""}
          error={getFieldErrorMessage?.("nombre_annee")}
        />

        {/* Latrines filles */}
        <ReadOnlyField
          label="Nombre de latrines Filles"
          value={donnees.latrine_f ?? 0}
          error={getFieldErrorMessage?.("latrine_f")}
        />

        {/* Latrines garçons */}
        <ReadOnlyField
          label="Nombre de latrines Garçons"
          value={donnees.latrine_g ?? 0}
          error={getFieldErrorMessage?.("latrine_g")}
        />

        {/* Total latrines */}
        <ReadOnlyField
          label="Total latrines"
          value={donnees.latrine_total ?? 0}
          error={getFieldErrorMessage?.("latrine_total")}
        />
      </div>

      {/* Personnel enseignant existant */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm sm:text-base">
            Personnel enseignant existant (historique ORS)
          </CardTitle>
        </CardHeader>

        <CardContent>
          {!personnelExistant || personnelExistant.length === 0 ? (
            <div className="p-3 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-lg text-amber-700 dark:text-amber-400 text-xs flex items-start gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />

              <span>
                Aucune donnée de personnel enseignant n'a été retrouvée
                dans l'ORS pour cet établissement.
              </span>
            </div>
          ) : (
            <DynamicTable
              columns={COLONNES_PERSONNEL_ORS}
              rows={personnelExistant}
              onChangeRows={setPersonnelExistant}
              addLabel=""
              readOnly
            />
          )}
        </CardContent>
      </Card>

      {/* Détails du personnel */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm sm:text-base">
            Renseignements du personnel
          </CardTitle>
        </CardHeader>

        <CardContent>
          {!personnelDetail || personnelDetail.length === 0 ? (
            <div className="p-3 bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-lg text-amber-700 dark:text-amber-400 text-xs flex items-start gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />

              <span>
                Aucune information détaillée du personnel n'a été retrouvée
                dans l'ORS.
              </span>
            </div>
          ) : (
            <DynamicTable
              columns={COLONNES_PERSONNEL_DETAIL}
              rows={personnelDetail}
              onChangeRows={setPersonnelDetail}
              addLabel=""
              readOnly
            />
          )}
        </CardContent>
      </Card>
    </div>
  );
}
