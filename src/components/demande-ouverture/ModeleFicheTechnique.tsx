// @ts-nocheck
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogClose,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { FileDown } from "lucide-react";

// ---BUILDER-START---
const css = `
  @page { size: A4; margin: 15mm; }
  body { font-family: "Times New Roman", Times, serif; font-size: 11pt; line-height: 1.4; color: #000; background: #fff; }
  @media screen { body { max-width: 210mm; margin: 0 auto; padding: 15mm; background: #fff; } }
  h2 { font-size: 13pt; text-decoration: underline; text-align: center; margin: 20px 0 10px 0; }
  h3 { font-size: 11pt; font-weight: bold; margin: 10px 0 5px 0; }
  p { margin: 2px 0; text-align: justify; }
  .info-ligne { margin-left: 20px; margin-bottom: 5px; }
  .info-ligne span { font-weight: bold; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0; font-size: 10pt; }
  th, td { border: 1px solid #000; padding: 4px; text-align: center; vertical-align: middle; }
  th { font-weight: bold; background-color: #f0f0f0; }
  td.gauche { text-align: left; }
  .signature { margin-top: 30px; text-align: right; font-weight: bold; }
  .titre-section { font-weight: bold; text-decoration: underline; margin-top: 15px; }
`;

const normaliser = (s) =>
  String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

// ✅ Le tableau « Evolution d'effectif et redoublant » n'existe QUE pour une régularisation.
//    Nouvelle création (ou type inconnu) : aucun tableau d'évolution.
export const estRegularisation = (typeDemande) =>
  normaliser(typeDemande).includes("regularis");

export const detecterTypeNiveau = (niveau) => {
  const n = normaliser(niveau);
  if (n.includes("presco")) return "prescolaire";
  if (n.includes("col") || n.includes("ceg")) return "college";
  if (n.includes("lyc")) return "lycee";
  return "primaire";
};

const ligne = (label, valeur) =>
  `<div class="info-ligne">${label} : <span>${valeur}</span></div>`;

const vides = (k) => "<td></td>".repeat(k);

// --- Tableaux communs ---------------------------------------------------

const TABLE_INFRA = `
  <table>
    <tr><th>Nombre du bâtiment</th><th>Type du bâtiment (1)</th><th>Nombre de salle de classe</th><th>Nombre de place assise</th><th>Existence de bureau (2)</th><th>Existence de point d'eau (2)</th><th>Nombre de latrine</th><th>Existence du terrain de sport (2)</th><th>Superficie du domaine scolaire (m2)</th></tr>
    <tr>${vides(9)}</tr>
  </table>
  <p><em>(1) : En dur, semi dur, tout en matériaux locaux ; (2) : oui/non</em></p>
`;

const TABLE_PERSONNEL = `
  <table>
    <tr><th>Nom et Prénoms</th><th>Fonction (3)</th><th>Statut (4)</th><th>Diplôme académique le plus élevé</th><th>Spécialité (5)</th><th>Diplôme pédagogique</th><th>Matière enseignée (6)</th><th>Date de prise de service</th></tr>
    <tr>${vides(8)}</tr>
  </table>
  <p><em>(3) : Enseignant, Proviseur, ... ; (4) : Fonctionnaire, Contractuel, FRAM... ; (5) : Gestion, Mathématiques, ... ; (6) : Malagasy, Français, ...</em></p>
`;

const SIGNATURE_HTML = `
  <div class="signature">
    <p>Fait à ........................ ; le ........................</p>
    <p>L'agent ayant vérifié sur terrain</p>
    <p>Titre : ........................</p>
    <p>Nom et prénoms : ........................</p>
    <p>Cachet</p>
  </div>
`;

// "Liste des ... environnant" : `cible` = "EPP" ou "lycée"
const tableEnvironnants = (cible) => `
  <table>
    <tr><th>Nom de l'établissement</th><th>Code établissement</th><th>Distance avec le nouveau ${cible} (km)</th><th>Obstacle avec le nouveau ${cible} (à préciser)</th><th>Effectif total des élèves</th><th>Nombre de salle de classe utilisé</th></tr>
    <tr>${vides(6)}</tr>
    <tr>${vides(6)}</tr>
  </table>
`;

const TABLE_AIRE_VILLAGES = `
  <table>
    <tr><th>Fokontany</th><th>Nom du village</th><th>Distance par rapport au nouveau EPP</th><th>Distance par rapport à l'école la plus proche</th><th>Population par village</th></tr>
    <tr>${vides(5)}</tr>
    <tr>${vides(5)}</tr>
  </table>
`;

const tableAireEcoles = (cible, resultat, effectif) => `
  <table>
    <tr><th>Nom de l'établissement</th><th>Code établissement</th><th>Distance par rapport au nouveau ${cible}</th><th colspan="4">Résultat ${resultat}</th><th colspan="4">Effectif ${effectif}</th></tr>
    <tr><th></th><th></th><th></th><th>Année n-3</th><th>Année n-2</th><th>Année n-1</th><th>Année n</th><th>Année n-3</th><th>Année n-2</th><th>Année n-1</th><th>Année n</th></tr>
    <tr>${vides(11)}</tr>
    <tr>${vides(11)}</tr>
  </table>
`;

// Tableau « Evolution d'effectif et redoublant » (RÉGULARISATION uniquement)
const tableEvolution = (classes, avecTotal = false) => {
  const n = classes.length;
  const annees = ["Année n-2", "Année n-1", "Année n"];
  return `
    <table>
      <tr><th></th>${annees.map((a) => `<th colspan="${n}">${a}</th>`).join("")}</tr>
      <tr><th>Classe</th>${annees.map(() => classes.map((c) => `<th>${c}</th>`).join("")).join("")}</tr>
      <tr><td class="gauche">Effectif</td>${vides(n * 3)}</tr>
      <tr><td class="gauche">Dont redoublant</td>${vides(n * 3)}</tr>
      ${avecTotal ? `<tr><td class="gauche">Total</td>${`<td colspan="${n}"></td>`.repeat(3)}</tr>` : ""}
    </table>
  `;
};

// --- Construction de la fiche -------------------------------------------

export function construireHtmlModele(type, nouvelleCreation, infos = {}) {
  const {
    dren = "", cisco = "", zap = "", commune = "", fokontany = "",
    village = "", nomEtab = "", codeEtab = "",
  } = infos;

  const localisation = (avecVillage, avecCode) => `
    <div class="titre-section">I. LOCALISATION</div>
    ${ligne("DREN", dren)}
    ${ligne("CISCO", cisco)}
    ${ligne("ZAP", zap)}
    ${ligne("Commune", commune)}
    ${ligne("Fokontany", fokontany)}
    ${avecVillage ? ligne("Village", village) : ""}
    ${ligne("Nom d'établissement", nomEtab)}
    ${avecCode ? ligne("Code de l'établissement", codeEtab) : ""}
  `;

  const NIVEAUX = {
    prescolaire: {
      h3: "ETABLISSEMENT D'ENSEIGNEMENT PRIMAIRE DE NIVEAU 1 (Préscolaire)",
      localisation: localisation(true, true),
      complementaires: `
        <p>1. Nombre de l'EPP dans le Fokontany :</p>
        <p>2. Nombre de village dans le fokontany :</p>
        <p>3. Liste des EPP environnant :</p>
        ${tableEnvironnants("EPP")}
      `,
      aire: `
        <div class="titre-section">III. AIRE DE RECRUTEMENT DU NOUVEAU EPP (Liste des villages alimente le futur EPP)</div>
        ${TABLE_AIRE_VILLAGES}
      `,
      titreSituation: "IV. SITUATION DE LA NOUVELLE EPP",
      evolution: tableEvolution(["PS", "MS", "GS"]),
      titreInfra: "Infrastructures existantes de la nouvelle EPP",
    },

    primaire: {
      h3: "ETABLISSEMENT D'ENSEIGNEMENT PRIMAIRE",
      localisation: localisation(true, true),
      complementaires: `
        <p>1. Nombre de l'EPP dans le Fokontany :</p>
        <p>2. Nombre de village dans le fokontany :</p>
        <p>3. Liste des EPP environnant :</p>
        ${tableEnvironnants("EPP")}
      `,
      aire: `
        <div class="titre-section">III. AIRE DE RECRUTEMENT DU NOUVEAU EPP (Liste des villages alimente le futur EPP)</div>
        ${TABLE_AIRE_VILLAGES}
      `,
      titreSituation: "IV. SITUATION DE LA NOUVELLE EPP",
      evolution: tableEvolution(["T1", "T2", "T3", "T4", "T5"]),
      titreInfra: "Infrastructures existantes de la nouvelle EPP",
    },

    college: {
      h3: "ENSEIGNEMENT SECONDAIRE GENERAL Niveau I (Collège d'Enseignement Général Public)",
      localisation: localisation(false, true),
      complementaires: `
        <p>1. Nombre de l'EPP dans la ZAP :</p>
        <p>2. Nombre du collège dans la ZAP :</p>
        <p>3. Liste des collèges environnant :</p>
        ${tableEnvironnants("lycée")}
      `,
      aire: `
        <div class="titre-section">III. AIRE DE RECRUTEMENT DU NOUVEAU COLLÈGE  (Liste des EPP alimente le futur collège)</div>
        ${tableAireEcoles("collège", "CEPE", "T5")}
      `,
      titreSituation: "IV. SITUATION DU NOUVEAU COLLÈGE ",
      evolution: tableEvolution(["T6", "T7", "T8", "T9"]),
      titreInfra: "Infrastructures existantes du nouveau collège ",
    },

    lycee: {
      h3: "ENSEIGNEMENT SECONDAIRE GENERAL Niveau II (Lycée d'Enseignement Général)",
      localisation: localisation(false, false),
      complementaires: `
        <p>1. Nombre de CEG dans la ZAP :</p>
        <p>2. Nombre du Lycée dans la CISCO :</p>
        <p>3. Liste des lycées environnant :</p>
        ${tableEnvironnants("lycée")}
      `,
      aire: `
        <div class="titre-section">III. AIRE DE RECRUTEMENT DU NOUVEAU LYCÉE (Liste des CEG alimente le futur lycée)</div>
        ${tableAireEcoles("lycée", "BEPC", "T9")}
      `,
      titreSituation: "IV. SITUATION DU NOUVEAU LYCÉE",
      evolution: tableEvolution(["2nde", "1ère", "Tle"], true),
      titreInfra: "Infrastructures existantes du nouveau lycée",
    },
  };

  const n = NIVEAUX[type] || NIVEAUX.primaire;

  // ✅ Régularisation : 1. Evolution  2. Infrastructures  3. Personnels
  // ✅ Nouvelle création : 1. Infrastructures  2. Personnels (pas d'évolution d'effectifs)
  const blocEvolution = nouvelleCreation
    ? ""
    : `
      <p>1. Evolution d'effectif et redoublant des élèves de trois dernières années scolaires :</p>
      ${n.evolution}
    `;
  const numInfra = nouvelleCreation ? "1" : "2";
  const numPersonnel = nouvelleCreation ? "2" : "3";

  const body = `
    <h2>FICHE TECHNIQUE POUR UNE DEMANDE D'OUVERTURE OU RÉGULARISATION D'UN ÉTABLISSEMENT SCOLAIRE PUBLIC</h2>
    <h3>${n.h3}</h3>

    ${n.localisation}

    <div class="titre-section">II. INFORMATIONS COMPLEMENTAIRES</div>
    ${n.complementaires}

    ${n.aire}

    <div class="titre-section">${n.titreSituation}</div>
    ${blocEvolution}

    <p>${numInfra}. ${n.titreInfra} :</p>
    ${TABLE_INFRA}

    <p>${numPersonnel}. Renseignement sur les personnels</p>
    ${TABLE_PERSONNEL}

    ${SIGNATURE_HTML}
  `;

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`;
}
// ---BUILDER-END---

export default function ModeleFicheTechnique({ ouvert, onClose, niveau, demande, typeDemande }) {
  const type = detecterTypeNiveau(niveau);

  // Le type de demande peut venir de la prop ou de l'objet `demande`
  const typeEffectif = typeDemande || demande?.type_demande || "";
  const nouvelleCreation = !estRegularisation(typeEffectif);

  const d = demande || {};
  const loc = d.localisation_detail || d.localisation || {};

  const htmlComplet = construireHtmlModele(type, nouvelleCreation, {
    dren: loc.dren || d.code_dren || "",
    cisco: loc.cisco || d.code_cisco || "",
    zap: loc.zap || "",
    commune: loc.commune || "",
    fokontany: loc.fokontany || "",
    village: loc.village || "",
    nomEtab: d.nom_etab || "",
    codeEtab: d.code_etab || "",
  });

  const telechargerModele = () => {
    const blob = new Blob(["\ufeff", htmlComplet], { type: "application/msword;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Modele_Fiche_Technique_${type}${nouvelleCreation ? "_nouvelle_creation" : ""}.doc`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog open={ouvert} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="w-[95vw] sm:w-[90vw] md:w-[85vw] lg:w-[900px] max-w-[900px] max-h-[94dvh] overflow-hidden flex flex-col p-0 gap-0 rounded-2xl border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 shadow-2xl">
        <DialogHeader className="border-b px-6 py-4 shrink-0 bg-white dark:bg-slate-950">
          <div className="flex items-center gap-3 pr-8">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#2f4a8a]">
              <FileDown className="h-4 w-4 text-white" />
            </div>
            <div>
              <DialogTitle className="text-base sm:text-lg font-semibold leading-tight">
                Modèle de fiche technique
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground mt-1">
                Niveau : <strong className="text-foreground/80">{niveau || "—"}</strong>
                {typeEffectif ? (
                  <>
                    {" · "}Demande : <strong className="text-foreground/80">{typeEffectif}</strong>
                  </>
                ) : null}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto p-6 bg-slate-100 dark:bg-slate-900">
          <div className="bg-white shadow-md mx-auto" style={{ maxWidth: "210mm", minHeight: "297mm" }}>
            <iframe
              title="Modèle de fiche technique"
              srcDoc={htmlComplet}
              className="w-full h-full border-0"
              style={{ minHeight: "60vh" }}
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t px-6 py-3 shrink-0 bg-white dark:bg-slate-950">
          <Button onClick={telechargerModele} className="gap-2 bg-[#2f4a8a] hover:bg-[#2f4a8a]/90 text-white">
            <FileDown className="h-4 w-4" /> Télécharger le modèle
          </Button>
          <DialogClose asChild>
            <Button variant="outline">Fermer</Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}