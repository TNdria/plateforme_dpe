// @ts-nocheck
import { useEffect, useState } from "react";
import { Gavel, Printer, FileDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogClose,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { niveauToKey, getLocalisationValue, getNestedLocalisationObjects } from "@/utils/demandeHelpers";
import { telechargerFicheDOCX, imprimerFichePDF } from "@/utils/ficheTechnique";

// ============================================================
// ✅ COMPOSANT : PROJET DE DÉCISION — Fichier séparé
// ============================================================
const PHRASE_ETABLISSEMENTS = "Ecoles Primaires Publiques ou Collèges d'Enseignement Général";

const extraireDistrict = (demande) => {
  for (const source of getNestedLocalisationObjects(demande)) {
    const keys = ["district", "nom_district", "district_nom", "nomDistrict", "libelle_district"];
    for (const k of keys) {
      const val = source?.[k];
      if (val !== null && val !== undefined && String(val).trim() !== "") {
        if (typeof val === "object") return String(val.nom ?? val.name ?? val.libelle ?? "................................");
        return String(val);
      }
    }
  }
  return "................................";
};

// ✅ Génère le HTML du projet de décision — logo injecté en base64
const genererProjetDecision = (demande, logoSrc) => {
  if (!demande) return "";

  // Fallback : si le base64 n'est pas prêt, on utilise le chemin public
  const LOGO = logoSrc || "/logoDecision.png";

  const nomEtab = String(demande?.nom_etab || "................................").toUpperCase();
  const fokotany = getLocalisationValue(demande, "fokontany") || "................................";
  const commune = getLocalisationValue(demande, "commune") || "................................";
  const district = extraireDistrict(demande);
  const dren = getLocalisationValue(demande, "dren") || "................................";
  const drenUpper = dren.toUpperCase();

  // ✅ Espaces non-breaking pour préserver l'écartement dans le titre
  const espacesTitre = "&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;";

  const css = `
    @page { size: A4; margin: 20mm; }
    body { font-family: "Times New Roman", Times, serif; font-size: 12pt; line-height: 1.5; color: #000; background: #fff; }
    @media screen { body { max-width: 210mm; margin: 0 auto; padding: 20mm; background: #fff; } }
    p { margin: 2px 0; text-align: justify; }
    .logo { display: block; margin: 0 auto 14px auto; width: 130px; }
    .entete { margin-bottom: 18px; }
    .entete table { width: 100%; border-collapse: collapse; border: none; }
    .entete td { border: none; vertical-align: top; padding: 0; }
    .bloc-gauche { width: 48%; text-align: center; }
    .bloc-gauche p { display: inline-block; font-weight: bold; text-align: center; border-bottom: 1.5px solid #000; padding-bottom: 2px; margin: 3px auto; line-height: 1.45; }
    .bloc-droit { width: 52%; padding-left: 16px; }
    .bloc-droit p { font-weight: bold; text-align: left; margin: 3px 0; line-height: 1.45; }
    .autorite { text-align: center; font-weight: bold; margin: 22px 0 14px 0; }
    .visa { margin-left: 20px; font-size: 11pt; margin-bottom: 10px; }
    .visa p { margin: 4px 0; text-align: left; }
    .proposition { text-align: center; font-weight: bold; margin: 18px 0; }
    .decision { font-weight: bold; text-align: center; font-size: 14pt; margin: 18px 0; }
    .article { margin-bottom: 12px; }
    .tab-decision { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 11pt; border: 1px solid #000; }
    .tab-decision th, .tab-decision td { border: 1px solid #000; padding: 6px; text-align: center; }
    .signature { margin-top: 45px; text-align: right; font-weight: bold; }
  `.replace(/\s+/g, " ");

  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>Projet de Décision</title><style>${css}</style></head><body>
    <img class="logo" src="${LOGO}" alt="Repoblikan'i Madagasikara" />

    <div class="entete">
      <table>
        <tr>
          <td class="bloc-gauche">
            <p>MINISTERE DE L'EDUCATION NATIONALE</p><br/>
            <p>SECRETARIAT GENERAL</p><br/>
            <p>DIRECTION REGIONALE DE L'EDUCATION NATIONALE DE ${drenUpper}</p>
          </td>
          <td class="bloc-droit">
            <p>Projet de DECISION N° 2024${espacesTitre}/DREN ${espacesTitre}/SP</p>
            <p>Portant l'ouverture officielle d'un (des) ${PHRASE_ETABLISSEMENTS} dans la localité désignée par le présent texte</p>
          </td>
        </tr>
      </table>
    </div>

    <p class="autorite">LE DIRECTEUR REGIONAL DE L'EDUCATION NATIONALE DE ${drenUpper}</p>

    <div class="visa">
      <p>1. Vu la Constitution ;</p>
      <p>2. Vu la Loi n° 2022-018 du 30 Janvier 2023 portant orientation général du système éducatif à Madagascar ;</p>
      <p>3. Vu le Décret n° 2024-007 du 04 Janvier 2024 portant nomination du Premier Ministre, Chef du Gouvernement ;</p>
      <p>4. Vu le Décret n° 2024-020 du 14 janvier 2024 portant nomination des membres du Gouvernement ;</p>
      <p>5. Vu le Décret n° 2020-1025 du 26 Août 2020 modifié et complété par les décrets N° 2021-547 du 19 mai 2021 et N° 2024-063 du 23 janvier 2024 fixant les attributions du Ministre de l'Education Nationale ainsi que l'organisation de son Ministère ;</p>
      <p>6. Vu le Décret n° 202………… du ………… portant nomination du Directeur Régional de l'Education Nationale de ${drenUpper}.</p>
    </div>

    <p class="proposition">SUR PROPOSITION DU CHEF DE SERVICE DE LA PLANIFICATION REGIONALE</p>
    <p class="decision">DECIDE</p>

    <div class="article">
      <p><strong>Article Premier :</strong> est (sont) déclaré ouvert officiellement le (les) ${PHRASE_ETABLISSEMENTS} ci-après, à partir de la date de la signature de la présente décision.</p>
      <table class="tab-decision">
        <tr>
          <th>Nom de l'Etablissement</th>
          <th>Fokotany</th>
          <th>Commune</th>
          <th>District</th>
        </tr>
        <tr>
          <td>${nomEtab}</td>
          <td>${fokotany}</td>
          <td>${commune}</td>
          <td>${district}</td>
        </tr>
      </table>
    </div>

    <div class="article">
      <p><strong>Article 2 :</strong> La présente décision sera enregistrée et communiquée partout où besoin sera.</p>
    </div>

    <div class="signature">
      <p>............... ; le ........................</p>
      <p style="margin-top: 50px;">Le Directeur Regional<br/>de l'Education Nationale de ........................</p>
    </div>
  </body></html>`.trim();
};

export default function BoutonProjetDecision({ demande, analyseValidee }) {
  const [modalOuverte, setModalOuverte] = useState(false);
  const [contenu, setContenu] = useState("");
  const [logoBase64, setLogoBase64] = useState("");

  // ✅ Charge le logo une seule fois au montage (en base64 pour DOCX/PDF)
  useEffect(() => {
    let annule = false;
    (async () => {
      try {
        const res = await fetch("/logoDecision.png");
        const blob = await res.blob();
        const reader = new FileReader();
        reader.onloadend = () => {
          if (!annule) setLogoBase64(String(reader.result));
        };
        reader.readAsDataURL(blob);
      } catch (e) {
        console.warn("Logo non chargé :", e);
      }
    })();
    return () => { annule = true; };
  }, []);

  const niveauKey = niveauToKey(demande?.niveau_etab || demande?.niveau);
  const afficher = analyseValidee && (niveauKey === "primaire" || niveauKey === "college");

  if (!afficher) return null;

  const ouvrir = () => {
    setContenu(genererProjetDecision(demande, logoBase64));
    setModalOuverte(true);
  };

  return (
    <>
      <Button
        type="button"
        size="sm"
        onClick={ouvrir}
        className="gap-1.5 h-8 shadow-sm font-medium bg-slate-800 hover:bg-slate-900 text-white transition-colors"
        title="Projet de décision d'ouverture"
      >
        <Gavel className="h-3.5 w-3.5" />
        Projet de décision
      </Button>

      <Dialog open={modalOuverte} onOpenChange={setModalOuverte}>
        <DialogContent className="w-[95vw] sm:w-[90vw] md:w-[85vw] lg:w-[1000px] max-w-[1000px] max-h-[94dvh] overflow-hidden flex flex-col p-0 gap-0 rounded-2xl border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-foreground shadow-2xl">
          <DialogHeader className="border-b px-6 py-5 shrink-0 bg-white dark:bg-slate-950 space-y-0">
            <div className="flex items-start gap-3 pr-8">
              <div className={cn("mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-800")}>
                <Gavel className="h-4 w-4 text-white" />
              </div>
              <div className="min-w-0">
                <DialogTitle className="text-base sm:text-lg font-semibold leading-tight">
                  Projet de décision d'ouverture
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground mt-1">
                  Dossier <strong className="text-foreground/80">{demande?.nom_etab}</strong>
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <div className="flex flex-wrap items-center justify-end gap-2 px-6 py-3 border-b shrink-0 bg-slate-50 dark:bg-slate-900">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => imprimerFichePDF(demande, contenu)}
              className="gap-2 rounded-lg bg-white dark:bg-slate-950"
            >
              <Printer className="h-4 w-4" />
              Voir / Imprimer PDF
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => telechargerFicheDOCX(demande, contenu)}
              className="gap-2 rounded-lg bg-slate-800 hover:bg-slate-900 text-white"
            >
              <FileDown className="h-4 w-4" />
              Télécharger DOCX
            </Button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 bg-white dark:bg-slate-950">
            <iframe
              title="Aperçu du projet de décision"
              srcDoc={contenu}
              className="w-full bg-white border border-slate-200 rounded-xl shadow-sm"
              style={{ height: "62vh" }}
            />
          </div>

          <div className="flex justify-end gap-2 border-t px-6 py-3 shrink-0 bg-white dark:bg-slate-950">
            <DialogClose asChild>
              <Button variant="outline" size="sm" className="rounded-lg">Fermer</Button>
            </DialogClose>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}