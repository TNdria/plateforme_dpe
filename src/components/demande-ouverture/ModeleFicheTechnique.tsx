// @ts-nocheck
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogClose,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Printer } from "lucide-react";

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

export default function ModeleFicheTechnique({ ouvert, onClose, niveau, demande }) {
  // ✅ Détection robuste du niveau
  const niveauStr = String(niveau || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  
  let type = "primaire"; 
  if (niveauStr.includes("presco")) type = "prescolaire";
  else if (niveauStr.includes("col") || niveauStr.includes("ceg")) type = "college";
  else if (niveauStr.includes("lyc")) type = "lycee";
  else if (niveauStr.includes("prim") || niveauStr.includes("epp")) type = "primaire";

  const d = demande || {};
  const loc = d.localisation_detail || d.localisation || {};
  
  const dren = loc.dren || d.code_dren || "";
  const cisco = loc.cisco || d.code_cisco || "";
  const zap = loc.zap || "";
  const commune = loc.commune || "";
  const fokontany = loc.fokontany || "";
  const village = loc.village || "";
  const nomEtab = d.nom_etab || "";
  const codeEtab = d.code_etab || "";

  const htmlCommun = (type) => {
    if (type === "prescolaire") {
      return `
        <h2>FICHE TECHNIQUE POUR UNE DEMANDE D'OUVERTURE OU RÉGULARISATION D'UN ÉTABLISSEMENT SCOLAIRE PUBLIC</h2>
        <h3>ETABLISSEMENT D'ENSEIGNEMENT PRIMAIRE DE NIVEAU 1 (Préscolaire)</h3>
        
        <div class="titre-section">I. LOCALISATION</div>
        <div class="info-ligne">DREN : <span>${dren}</span></div>
        <div class="info-ligne">CISCO : <span>${cisco}</span></div>
        <div class="info-ligne">ZAP : <span>${zap}</span></div>
        <div class="info-ligne">Commune : <span>${commune}</span></div>
        <div class="info-ligne">Fokontany : <span>${fokontany}</span></div>
        <div class="info-ligne">Village : <span>${village}</span></div>
        <div class="info-ligne">Nom d'établissement : <span>${nomEtab}</span></div>
        <div class="info-ligne">Code de l'établissement : <span>${codeEtab}</span></div>

        <div class="titre-section">II. INFORMATIONS COMPLEMENTAIRES</div>
        <p>1. Nombre de l'EPP dans le Fokontany :</p>
        <p>2. Nombre de village dans le fokontany :</p>
        <p>3. Liste des EPP environnant :</p>
        <table>
          <tr>
            <th>Nom de l'établissement</th><th>Code établissement</th><th>Distance avec le nouveau EPP (km)</th>
            <th>Obstacle avec le nouveau EPP (à préciser)</th><th>Effectif total des élèves</th><th>Nombre de salle de classe utilisé</th>
          </tr>
          <tr><td></td><td></td><td></td><td></td><td></td><td></td></tr>
          <tr><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        </table>

        <div class="titre-section">III. AIRE DE RECRUTEMENT DU NOUVEAU EPP (Liste des villages alimente le futur EPP)</div>
        <table>
          <tr><th>Fokontany</th><th>Nom du village</th><th>Distance par rapport au nouveau EPP</th><th>Distance par rapport à l'école la plus proche</th><th>Population par village</th></tr>
          <tr><td></td><td></td><td></td><td></td><td></td></tr>
          <tr><td></td><td></td><td></td><td></td><td></td></tr>
        </table>

        <div class="titre-section">IV. SITUATION DE LA NOUVELLE EPP</div>
        <p>1. Evolution d'effectif et redoublant des élèves de trois dernières années scolaires :</p>
        <table>
          <tr><th></th><th colspan="3">Année n-2</th><th colspan="3">Année n-1</th><th colspan="3">Année n</th></tr>
          <tr><th>Classe</th><th>PS</th><th>MS</th><th>GS</th><th>PS</th><th>MS</th><th>GS</th><th>PS</th><th>MS</th><th>GS</th></tr>
          <tr><td class="gauche">Effectif</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
          <tr><td class="gauche">Dont redoublant</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        </table>

        <p>2. Infrastructures existantes de la nouvelle EPP :</p>
        <table>
          <tr><th>Nombre du bâtiment</th><th>Type du bâtiment (1)</th><th>Nombre de salle de classe</th><th>Nombre de place assise</th><th>Existence de bureau (2)</th><th>Existence de point d'eau (2)</th><th>Nombre de latrine</th><th>Existence du terrain de sport (2)</th><th>Superficie du domaine scolaire (m2)</th></tr>
          <tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        </table>
        <p><em>(1) : En dur, semi dur, tout en matériaux locaux ; (2) : oui/non</em></p>

        <p>3. Renseignement sur les personnels</p>
        <table>
          <tr><th>Nom et Prénoms</th><th>Fonction (3)</th><th>Statut (4)</th><th>Diplôme académique le plus élevé</th><th>Spécialité (5)</th><th>Diplôme pédagogique</th><th>Matière enseignée (6)</th><th>Date de prise de service</th></tr>
          <tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        </table>
        <p><em>(3) : Enseignant, Proviseur, ... ; (4) : Fonctionnaire, Contractuel, FRAM... ; (5) : Gestion, Mathématiques, ... ; (6) : Malagasy, Français, ...</em></p>

        <div class="signature">
          <p>Fait à ........................ ; le ........................</p>
          <p>L'agent ayant vérifié sur terrain</p>
          <p>Titre : ........................</p>
          <p>Nom et prénoms : ........................</p>
          <p>Cachet</p>
        </div>
      `;
    }
    if (type === "primaire") {
      return `
        <h2>FICHE TECHNIQUE POUR UNE DEMANDE D'OUVERTURE OU RÉGULARISATION D'UN ÉTABLISSEMENT SCOLAIRE PUBLIC</h2>
        <h3>ETABLISSEMENT D'ENSEIGNEMENT PRIMAIRE</h3>
        
        <div class="titre-section">I. LOCALISATION</div>
        <div class="info-ligne">DREN : <span>${dren}</span></div>
        <div class="info-ligne">CISCO : <span>${cisco}</span></div>
        <div class="info-ligne">ZAP : <span>${zap}</span></div>
        <div class="info-ligne">Commune : <span>${commune}</span></div>
        <div class="info-ligne">Fokontany : <span>${fokontany}</span></div>
        <div class="info-ligne">Village : <span>${village}</span></div>
        <div class="info-ligne">Nom d'établissement : <span>${nomEtab}</span></div>
        <div class="info-ligne">Code de l'établissement : <span>${codeEtab}</span></div>

        <div class="titre-section">II. INFORMATIONS COMPLEMENTAIRES</div>
        <p>1. Nombre de l'EPP dans le Fokontany :</p>
        <p>2. Nombre de village dans le fokontany :</p>
        <p>3. Liste des EPP environnant :</p>
        <table>
          <tr>
            <th>Nom de l'établissement</th><th>Code établissement</th><th>Distance avec le nouveau EPP (km)</th>
            <th>Obstacle avec le nouveau EPP (à préciser)</th><th>Effectif total des élèves</th><th>Nombre de salle de classe utilisé</th>
          </tr>
          <tr><td></td><td></td><td></td><td></td><td></td><td></td></tr>
          <tr><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        </table>

        <div class="titre-section">III. AIRE DE RECRUTEMENT DU NOUVEAU EPP (Liste des villages alimente le futur EPP)</div>
        <table>
          <tr><th>Fokontany</th><th>Nom du village</th><th>Distance par rapport au nouveau EPP</th><th>Distance par rapport à l'école la plus proche</th><th>Population par village</th></tr>
          <tr><td></td><td></td><td></td><td></td><td></td></tr>
          <tr><td></td><td></td><td></td><td></td><td></td></tr>
        </table>

        <div class="titre-section">IV. SITUATION DE LA NOUVELLE EPP</div>
        <p>1. Evolution d'effectif et redoublant des élèves de trois dernières années scolaires :</p>
        <table>
          <tr><th></th><th colspan="5">Année n-2</th><th colspan="5">Année n-1</th><th colspan="5">Année n</th></tr>
          <tr><th>Classe</th><th>T1</th><th>T2</th><th>T3</th><th>T4</th><th>T5</th><th>T1</th><th>T2</th><th>T3</th><th>T4</th><th>T5</th><th>T1</th><th>T2</th><th>T3</th><th>T4</th><th>T5</th></tr>
          <tr><td class="gauche">Effectif</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
          <tr><td class="gauche">Dont redoublant</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        </table>

        <p>2. Infrastructures existantes de la nouvelle EPP :</p>
        <table>
          <tr><th>Nombre du bâtiment</th><th>Type du bâtiment (1)</th><th>Nombre de salle de classe</th><th>Nombre de place assise</th><th>Existence de bureau (2)</th><th>Existence de point d'eau (2)</th><th>Nombre de latrine</th><th>Existence du terrain de sport (2)</th><th>Superficie du domaine scolaire (m2)</th></tr>
          <tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        </table>
        <p><em>(1) : En dur, semi dur, tout en matériaux locaux ; (2) : oui/non</em></p>

        <p>3. Renseignement sur les personnels</p>
        <table>
          <tr><th>Nom et Prénoms</th><th>Fonction (3)</th><th>Statut (4)</th><th>Diplôme académique le plus élevé</th><th>Spécialité (5)</th><th>Diplôme pédagogique</th><th>Matière enseignée (6)</th><th>Date de prise de service</th></tr>
          <tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        </table>
        <p><em>(3) : Enseignant, Proviseur, ... ; (4) : Fonctionnaire, Contractuel, FRAM... ; (5) : Gestion, Mathématiques, ... ; (6) : Malagasy, Français, ...</em></p>

        <div class="signature">
          <p>Fait à ........................ ; le ........................</p>
          <p>L'agent ayant vérifié sur terrain</p>
          <p>Titre : ........................</p>
          <p>Nom et prénoms : ........................</p>
          <p>Cachet</p>
        </div>
      `;
    }
    if (type === "college") {
      return `
        <h2>ENSEIGNEMENT SECONDAIRE GENERAL Niveau I (Collège d'Enseignement Général Public)</h2>
        
        <div class="titre-section">I. LOCALISATION</div>
        <div class="info-ligne">DREN : <span>${dren}</span></div>
        <div class="info-ligne">CISCO : <span>${cisco}</span></div>
        <div class="info-ligne">ZAP : <span>${zap}</span></div>
        <div class="info-ligne">Commune : <span>${commune}</span></div>
        <div class="info-ligne">Fokontany : <span>${fokontany}</span></div>
        <div class="info-ligne">Nom d'établissement : <span>${nomEtab}</span></div>
        <div class="info-ligne">Code de l'établissement : <span>${codeEtab}</span></div>

        <div class="titre-section">II. INFORMATIONS COMPLEMENTAIRES</div>
        <p>1. Nombre de l'EPP dans la ZAP :</p>
        <p>2. Nombre du collège dans la ZAP :</p>
        <p>3. Liste des collèges environnant :</p>
        <table>
          <tr><th>Nom de l'établissement</th><th>Code établissement</th><th>Distance avec le nouveau lycée (km)</th><th>Obstacle avec le nouveau lycée (à préciser)</th><th>Effectif total des élèves</th><th>Nombre de salle de classe utilisé</th></tr>
          <tr><td></td><td></td><td></td><td></td><td></td><td></td></tr>
          <tr><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        </table>

        <div class="titre-section">III. AIRE DE RECRUTEMENT DU NOUVEAU COLLÈGE / COLLÈGE À RÉGULARISER (Liste des EPP alimente le futur collège)</div>
        <table>
          <tr><th>Nom de l'établissement</th><th>Code établissement</th><th>Distance par rapport au nouveau collège</th><th colspan="4">Résultat CEPE</th><th colspan="4">Effectif T5</th></tr>
          <tr><th></th><th></th><th></th><th>Année n-3</th><th>Année n-2</th><th>Année n-1</th><th>Année n</th><th>Année n-3</th><th>Année n-2</th><th>Année n-1</th><th>Année n</th></tr>
          <tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
          <tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        </table>

        <div class="titre-section">IV. SITUATION DU NOUVEAU COLLÈGE / COLLÈGE À RÉGULARISER</div>
        <p>1. Evolution d'effectif et redoublant des élèves de trois dernières années scolaires :</p>
        <table>
          <tr><th></th><th colspan="4">Année n-2</th><th colspan="4">Année n-1</th><th colspan="4">Année n</th></tr>
          <tr><th>Classe</th><th>T6</th><th>T7</th><th>T8</th><th>T9</th><th>T6</th><th>T7</th><th>T8</th><th>T9</th><th>T6</th><th>T7</th><th>T8</th><th>T9</th></tr>
          <tr><td class="gauche">Effectif</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
          <tr><td class="gauche">Dont redoublant</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        </table>

        <p>2. Infrastructures existantes du nouveau collège / collège à régulariser :</p>
        <table>
          <tr><th>Nombre du bâtiment</th><th>Type du bâtiment (1)</th><th>Nombre de salle de classe</th><th>Nombre de place assise</th><th>Existence de bureau (2)</th><th>Existence de point d'eau (2)</th><th>Nombre de latrine</th><th>Existence du terrain de sport (2)</th><th>Superficie du domaine scolaire (m2)</th></tr>
          <tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        </table>
        <p><em>(1) : En dur, semi dur, tout en matériaux locaux ; (2) : oui/non</em></p>

        <p>3. Renseignement sur les personnels</p>
        <table>
          <tr><th>Nom et Prénoms</th><th>Fonction (3)</th><th>Statut (4)</th><th>Diplôme académique le plus élevé</th><th>Spécialité (5)</th><th>Diplôme pédagogique</th><th>Matière enseignée (6)</th><th>Date de prise de service</th></tr>
          <tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        </table>
        <p><em>(3) : Enseignant, Proviseur, ... ; (4) : Fonctionnaire, Contractuel, FRAM... ; (5) : Gestion, Mathématiques, ... ; (6) : Malagasy, Français, ...</em></p>

        <div class="signature">
          <p>Fait à ........................ ; le ........................</p>
          <p>L'agent ayant vérifié sur terrain</p>
          <p>Titre : ........................</p>
          <p>Nom et prénoms : ........................</p>
          <p>Cachet</p>
        </div>
      `;
    }
    // Lycée
    return `
      <h2>C. ENSEIGNEMENT SECONDAIRE GENERAL Niveau II (Lycée d'Enseignement Général)</h2>
      
      <div class="titre-section">I. LOCALISATION</div>
      <div class="info-ligne">DREN : <span>${dren}</span></div>
      <div class="info-ligne">CISCO : <span>${cisco}</span></div>
      <div class="info-ligne">ZAP : <span>${zap}</span></div>
      <div class="info-ligne">Commune : <span>${commune}</span></div>
      <div class="info-ligne">Fokontany : <span>${fokontany}</span></div>
      <div class="info-ligne">Nom d'établissement : <span>${nomEtab}</span></div>

      <div class="titre-section">II. INFORMATIONS COMPLEMENTAIRES</div>
      <p>1. Nombre de CEG dans la ZAP :</p>
      <p>2. Nombre du Lycée dans la CISCO :</p>
      <p>3. Liste des lycées environnant :</p>
      <table>
        <tr><th>Nom de l'établissement</th><th>Code établissement</th><th>Distance avec le nouveau lycée (km)</th><th>Obstacle avec le nouveau lycée (à préciser)</th><th>Effectif total des élèves</th><th>Nombre de salle de classe utilisé</th></tr>
        <tr><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        <tr><td></td><td></td><td></td><td></td><td></td><td></td></tr>
      </table>

      <div class="titre-section">III. AIRE DE RECRUTEMENT DU NOUVEAU LYCÉE / LYCÉE À RÉGULARISER (Liste des CEG alimente le futur lycée)</div>
      <table>
        <tr><th>Nom de l'établissement</th><th>Code établissement</th><th>Distance par rapport au nouveau lycée</th><th colspan="4">Résultat BEPC</th><th colspan="4">Effectif T9</th></tr>
        <tr><th></th><th></th><th></th><th>Année n-3</th><th>Année n-2</th><th>Année n-1</th><th>Année n</th><th>Année n-3</th><th>Année n-2</th><th>Année n-1</th><th>Année n</th></tr>
        <tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        <tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
      </table>

      <div class="titre-section">IV. SITUATION DU NOUVEAU LYCÉE / LYCÉE À RÉGULARISER</div>
      <p>1. Evolution d'effectif et redoublant des élèves de trois dernières années scolaires :</p>
      <table>
        <tr><th></th><th colspan="3">Année n-2</th><th colspan="3">Année n-1</th><th colspan="3">Année n</th></tr>
        <tr><th>Classe</th><th>2nde</th><th>1ère</th><th>Tle</th><th>2nde</th><th>1ère</th><th>Tle</th><th>2nde</th><th>1ère</th><th>Tle</th></tr>
        <tr><td class="gauche">Effectif</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        <tr><td class="gauche">Dont redoublant</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
        <tr><td class="gauche">Total</td><td colspan="3"></td><td colspan="3"></td><td colspan="3"></td></tr>
      </table>

      <p>2. Infrastructures existantes du nouveau lycée / lycée à régulariser :</p>
      <table>
        <tr><th>Nombre du bâtiment</th><th>Type du bâtiment (1)</th><th>Nombre de salle de classe</th><th>Nombre de place assise</th><th>Existence de bureau (2)</th><th>Existence de point d'eau (2)</th><th>Nombre de latrine</th><th>Existence du terrain de sport (2)</th><th>Superficie du domaine scolaire (m2)</th></tr>
        <tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
      </table>
      <p><em>(1) : En dur, semi dur, tout en matériaux locaux ; (2) : oui/non</em></p>

      <p>3. Renseignement sur les personnels</p>
      <table>
        <tr><th>Nom et Prénoms</th><th>Fonction (3)</th><th>Statut (4)</th><th>Diplôme académique le plus élevé</th><th>Spécialité (5)</th><th>Diplôme pédagogique</th><th>Matière enseignée (6)</th><th>Date de prise de service</th></tr>
        <tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
      </table>
      <p><em>(3) : Enseignant, Proviseur, ... ; (4) : Fonctionnaire, Contractuel, FRAM... ; (5) : Gestion, Mathématiques, ... ; (6) : Malagasy, Français, ...</em></p>

      <div class="signature">
        <p>Fait à ........................ ; le ........................</p>
        <p>L'agent ayant vérifié sur terrain</p>
        <p>Titre : ........................</p>
        <p>Nom et prénoms : ........................</p>
        <p>Cachet</p>
      </div>
    `;
  };

  const htmlComplet = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${htmlCommun(type)}</body></html>`;

  return (
    <Dialog open={ouvert} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="w-[95vw] sm:w-[90vw] md:w-[85vw] lg:w-[900px] max-w-[900px] max-h-[94dvh] overflow-hidden flex flex-col p-0 gap-0 rounded-2xl border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 shadow-2xl">
        <DialogHeader className="border-b px-6 py-4 shrink-0 bg-white dark:bg-slate-950">
          <div className="flex items-center gap-3 pr-8">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#2f4a8a]">
              <Printer className="h-4 w-4 text-white" />
            </div>
            <div>
              <DialogTitle className="text-base sm:text-lg font-semibold leading-tight">
                Modèle de fiche technique
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground mt-1">
                Niveau : <strong className="text-foreground/80">{niveau || "—"}</strong>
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
          <Button onClick={() => window.open(`data:text/html;charset=utf-8,${encodeURIComponent(htmlComplet)}`, "_blank")} variant="outline" className="gap-2">
            <Printer className="h-4 w-4" /> Imprimer
          </Button>
          <DialogClose asChild>
            <Button variant="outline">Fermer</Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}