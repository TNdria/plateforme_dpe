
// @ts-nocheck
import { useEffect, useState } from "react";
import { Gavel, Printer, FileDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogClose,
} from "@/components/ui/dialog";

import {
  niveauToKey,
  getLocalisationValue,
} from "@/utils/demandeHelpers";

// ============================================================
// PROJET DE DÉCISION D'OUVERTURE
// Export indépendant de la fiche technique
// ============================================================

const PHRASE_ETABLISSEMENTS =
  "Écoles Primaires Publiques ou Collèges d’Enseignement Général";

const VALEUR_VIDE = "................................................";

const echapperHTML = (valeur) => {
  return String(valeur ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
};

const nettoyerNomFichier = (valeur) => {
  return String(valeur || "etablissement")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
};

// ============================================================
// GÉNÉRATION DU DOCUMENT HTML
// ============================================================

const genererProjetDecision = (demande, logoSrc) => {
  if (!demande) return "";

  const nomEtab = echapperHTML(
    String(demande?.nom_etab || VALEUR_VIDE).toUpperCase()
  );

  const fokotany = echapperHTML(
    getLocalisationValue(demande, "fokontany") || VALEUR_VIDE
  );

  const commune = echapperHTML(
    getLocalisationValue(demande, "commune") || VALEUR_VIDE
  );

  // La colonne intitulée "District" affiche le nom du CISCO.
  const cisco = echapperHTML(
    getLocalisationValue(demande, "cisco") || VALEUR_VIDE
  );

  const dren = echapperHTML(
    getLocalisationValue(demande, "dren") || VALEUR_VIDE
  );

  const drenUpper = dren.toUpperCase();

  const logo = logoSrc || "/logoDecision.png";

  const niveauKey = niveauToKey(
    demande?.niveau_etab || demande?.niveau
  );

  const niveauLibelle =
    niveauKey === "primaire"
      ? "Écoles Primaires Publiques"
      : "Collèges d’Enseignement Général";

  const dateDuJour = new Date().toLocaleDateString("fr-FR", {
    day: "2-digit",
    month: "long",
    year: "numeric",
  });

  const css = `
    @page {
      size: A4 portrait;
      margin: 18mm 20mm 18mm 20mm;
    }

    * {
      box-sizing: border-box;
    }

    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #000000;
      font-family: "Times New Roman", Times, serif;
      font-size: 12pt;
    }

    body {
      width: 100%;
      line-height: 1.35;
    }

    .document {
      width: 100%;
      max-width: 210mm;
      margin: 0 auto;
      background: #ffffff;
    }

    .logo {
      display: block;
      width: 105px;
      height: auto;
      max-height: 115px;
      object-fit: contain;
      margin: 0 auto 12px auto;
    }

    .entete {
      width: 100%;
      margin-bottom: 30px;
    }

    .entete-table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
    }

    .entete-table td {
      border: none;
      vertical-align: top;
      padding: 0;
    }

    .bloc-gauche {
      width: 48%;
      text-align: center;
      padding-right: 8px !important;
    }

    .bloc-droit {
      width: 52%;
      text-align: left;
      padding-left: 8px !important;
    }

    .bloc-gauche p {
      margin: 4px 0;
      padding: 0 0 3px 0;
      font-weight: bold;
      font-size: 10.5pt;
      line-height: 1.35;
      text-align: center;
      text-transform: uppercase;
    }

    .bloc-gauche .separateur {
      width: 65%;
      margin: 3px auto 6px auto;
      border-bottom: 1px solid #000000;
    }

    .bloc-droit p {
      margin: 3px 0 12px 0;
      font-weight: bold;
      font-size: 10.5pt;
      line-height: 1.4;
      text-align: left;
    }

    .numero-decision {
      margin-bottom: 15px !important;
    }

    .autorite {
      margin: 30px 0 20px 0;
      text-align: center;
      font-weight: bold;
      font-size: 11.5pt;
      line-height: 1.5;
      text-transform: uppercase;
    }

    .visa {
      margin: 0 0 18px 12px;
      font-size: 11.5pt;
    }

    .visa p {
      margin: 7px 0;
      padding-left: 15px;
      text-indent: -15px;
      text-align: justify;
      line-height: 1.4;
    }

    .proposition {
      margin: 20px 0 12px 0;
      font-weight: bold;
      text-align: center;
      text-transform: uppercase;
      font-size: 11.5pt;
    }

    .decision {
      margin: 12px 0 18px 0;
      font-weight: bold;
      text-align: center;
      font-size: 14pt;
    }

    .article {
      margin: 12px 0;
      text-align: justify;
      line-height: 1.45;
    }

    .article p {
      margin: 8px 0;
    }

    .tab-decision {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      margin: 18px 0 22px 0;
      font-size: 10.5pt;
    }

    .tab-decision th,
    .tab-decision td {
      border: 1px solid #000000;
      padding: 8px 5px;
      text-align: center;
      vertical-align: middle;
      overflow-wrap: break-word;
    }

    .tab-decision th {
      font-weight: normal;
      height: 48px;
    }

    .tab-decision td {
      height: 42px;
    }

    .tab-decision th:nth-child(1),
    .tab-decision td:nth-child(1) {
      width: 30%;
    }

    .tab-decision th:nth-child(2),
    .tab-decision td:nth-child(2) {
      width: 23%;
    }

    .tab-decision th:nth-child(3),
    .tab-decision td:nth-child(3) {
      width: 23%;
    }

    .tab-decision th:nth-child(4),
    .tab-decision td:nth-child(4) {
      width: 24%;
    }

    .article-deux {
      margin-top: 22px;
    }

    .signature {
      width: 100%;
      margin-top: 38px;
      page-break-inside: avoid;
      text-align: right;
      font-weight: bold;
      line-height: 1.5;
    }

    .signature .lieu-date {
      margin-bottom: 45px;
    }

    .signature .fonction {
      margin: 0;
    }

    .signature .nom-signataire {
      margin-top: 48px;
    }

    @media screen {
      body {
        background: #e5e7eb;
        padding: 20px 0;
      }

      .document {
        width: 210mm;
        min-height: 297mm;
        padding: 18mm 20mm;
        box-shadow: 0 2px 12px rgba(0,0,0,0.15);
      }
    }

    @media print {
      html, body {
        width: 210mm;
        background: #ffffff;
      }

      .document {
        width: auto;
        max-width: none;
        margin: 0;
        padding: 0;
        box-shadow: none;
      }

      .tab-decision {
        page-break-inside: avoid;
      }

      .signature {
        page-break-inside: avoid;
      }
    }
  `;

  const espacesTitre = "&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;";

  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Projet de décision d'ouverture - ${nomEtab}</title>
  <style>${css}</style>
</head>

<body>
  <main class="document">

    <img
      class="logo"
      src="${logo}"
      alt="Repoblikan'i Madagasikara"
    />

    <section class="entete">
      <table class="entete-table">
        <tr>
          <td class="bloc-gauche">
            <p>MINISTÈRE DE L'ÉDUCATION NATIONALE</p>
            <div class="separateur"></div>

            <p>SECRÉTARIAT GÉNÉRAL</p>
            <div class="separateur"></div>

            <p>
              DIRECTION RÉGIONALE DE L'ÉDUCATION NATIONALE
              DE ${drenUpper}
            </p>
            <div class="separateur"></div>
          </td>

          <td class="bloc-droit">
            <p>Projet de DECISION N° 2024${espacesTitre}/DREN ${espacesTitre}/SP</p>

            <p>
              Portant l'ouverture officielle d'un (des)
              ${PHRASE_ETABLISSEMENTS}
              dans la localité désignée par le présent texte.
            </p>
          </td>
        </tr>
      </table>
    </section>

    <p class="autorite">
      LE DIRECTEUR RÉGIONAL DE L'ÉDUCATION NATIONALE
      DE ${drenUpper}
    </p>

    <section class="visa">
      <p>- Vu la Constitution ;</p>

      <p>
        - Vu la Loi n° 2022-018 du 30 janvier 2023 portant
        orientation générale du système éducatif à Madagascar ;
      </p>

      <p>
        - Vu le Décret n° 2024-007 du 04 janvier 2024 portant
        nomination du Premier Ministre, Chef du Gouvernement ;
      </p>

      <p>
        - Vu le Décret n° 2024-020 du 14 janvier 2024 portant
        nomination des membres du Gouvernement ;
      </p>

      <p>
        - Vu le Décret n° 2020-1025 du 26 août 2020 modifié et
        complété par les décrets n° 2021-547 du 19 mai 2021 et
        n° 2024-063 du 23 janvier 2024 fixant les attributions
        du Ministre de l'Éducation Nationale ainsi que
        l'organisation de son Ministère ;
      </p>

      <p>
        - Vu le Décret n° 202........ du ........ portant
        nomination du Directeur Régional de l'Éducation
        Nationale de ${drenUpper} ;
      </p>
    </section>

    <p class="proposition">
      SUR PROPOSITION DU CHEF DE SERVICE DE LA PLANIFICATION
      RÉGIONALE
    </p>

    <p class="decision">DÉCIDE</p>

    <section class="article">
      <p>
        <strong>Article Premier :</strong>
        est (sont) déclaré(s) ouvert(s) officiellement le (les)
        ${PHRASE_ETABLISSEMENTS} ci-après, à partir de la date
        de la signature de la présente décision.
      </p>

      <table class="tab-decision">
        <thead>
          <tr>
            <th>Nom de l'Établissement</th>
            <th>Fokontany</th>
            <th>Commune</th>
            <th>District</th>
          </tr>
        </thead>

        <tbody>
          <tr>
            <td>${nomEtab}</td>
            <td>${fokotany}</td>
            <td>${commune}</td>
            <td>${cisco}</td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="article article-deux">
      <p>
        <strong>Article 2 :</strong>
        La présente décision sera enregistrée et communiquée
        partout où besoin sera.
      </p>
    </section>

    <section class="signature">
      <p class="lieu-date">
         ................................, le ........................
      </p>

      <p class="fonction">
        Le Directeur Régional<br />
        de l'Éducation Nationale de ${drenUpper}
      </p>
    </section>

  </main>
</body>
</html>`.trim();
};

// ============================================================
// TÉLÉCHARGEMENT WORD DU PROJET DE DÉCISION
// Indépendant de telechargerFicheDOCX()
// ============================================================

const telechargerProjetDecision = (demande, contenu) => {
  if (!demande || !contenu) return;

  const nomEtab = nettoyerNomFichier(demande?.nom_etab);

  const date = new Date().toISOString().slice(0, 10);

  const nomFichier =
    `Projet_Decision_Ouverture_${nomEtab}_${date}.doc`;

  const blob = new Blob(
    ["\ufeff", contenu],
    {
      type: "application/msword;charset=utf-8",
    }
  );

  const url = URL.createObjectURL(blob);
  const lien = document.createElement("a");

  lien.href = url;
  lien.download = nomFichier;

  document.body.appendChild(lien);
  lien.click();
  document.body.removeChild(lien);

  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// ============================================================
// IMPRESSION / ENREGISTREMENT PDF
// Indépendant de imprimerFichePDF()
// ============================================================

const imprimerProjetDecision = (demande, contenu) => {
  if (!demande || !contenu) return;

  const fenetre = window.open("", "_blank");

  if (!fenetre) {
    window.alert(
      "Veuillez autoriser les fenêtres contextuelles pour imprimer le projet de décision."
    );
    return;
  }

  const htmlImpression = contenu.replace(
    "</body>",
    `
      <script>
        window.addEventListener("load", function () {
          const images = Array.from(document.images);

          Promise.all(
            images.map((image) => {
              if (image.complete) return Promise.resolve();

              return new Promise((resolve) => {
                image.onload = resolve;
                image.onerror = resolve;
              });
            })
          ).then(() => {
            setTimeout(() => {
              window.focus();
              window.print();
            }, 500);
          });
        });
      </script>
    </body>`
  );

  fenetre.document.open();
  fenetre.document.write(htmlImpression);
  fenetre.document.close();
};

// ============================================================
// COMPOSANT BOUTON PROJET DE DÉCISION
// ============================================================

export default function BoutonProjetDecision({
  demande,
  analyseValidee,
}) {
  const [modalOuverte, setModalOuverte] = useState(false);
  const [contenu, setContenu] = useState("");
  const [logoBase64, setLogoBase64] = useState("");

  // Chargement du logo
  useEffect(() => {
    let annule = false;

    const chargerLogo = async () => {
      try {
        const reponse = await fetch("/logoDecision.png");

        if (!reponse.ok) {
          throw new Error("Impossible de charger le logo.");
        }

        const blob = await reponse.blob();

        const lecteur = new FileReader();

        lecteur.onloadend = () => {
          if (!annule && lecteur.result) {
            setLogoBase64(String(lecteur.result));
          }
        };

        lecteur.readAsDataURL(blob);
      } catch (erreur) {
        console.warn("Logo du projet de décision non chargé :", erreur);
      }
    };

    chargerLogo();

    return () => {
      annule = true;
    };
  }, []);

  const niveauKey = niveauToKey(
    demande?.niveau_etab || demande?.niveau
  );

  const afficher =
    analyseValidee === true &&
    (niveauKey === "primaire" || niveauKey === "college");

  if (!afficher) return null;

  const ouvrir = () => {
    const html = genererProjetDecision(demande, logoBase64);

    setContenu(html);
    setModalOuverte(true);
  };

  const telecharger = () => {
    telechargerProjetDecision(demande, contenu);
  };

  const imprimer = () => {
    imprimerProjetDecision(demande, contenu);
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

      <Dialog
        open={modalOuverte}
        onOpenChange={setModalOuverte}
      >
        <DialogContent className="w-[95vw] sm:w-[90vw] md:w-[85vw] lg:w-[1000px] max-w-[1000px] max-h-[94dvh] overflow-hidden flex flex-col p-0 gap-0 rounded-2xl border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-foreground shadow-2xl">

          <DialogHeader className="border-b px-6 py-5 shrink-0 bg-white dark:bg-slate-950 space-y-0">
            <div className="flex items-start gap-3 pr-8">
              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-800">
                <Gavel className="h-4 w-4 text-white" />
              </div>

              <div className="min-w-0">
                <DialogTitle className="text-base sm:text-lg font-semibold leading-tight">
                  Projet de décision d'ouverture
                </DialogTitle>

                <DialogDescription className="text-xs text-muted-foreground mt-1">
                  Document officiel préparatoire —{" "}
                  <strong className="text-foreground/80">
                    {demande?.nom_etab || "Établissement"}
                  </strong>
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <div className="flex flex-wrap items-center justify-end gap-2 px-6 py-3 border-b shrink-0 bg-slate-50 dark:bg-slate-900">

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={imprimer}
              disabled={!contenu}
              className="gap-2 rounded-lg bg-white dark:bg-slate-950"
            >
              <Printer className="h-4 w-4" />
              Voir / Imprimer PDF
            </Button>

            <Button
              type="button"
              size="sm"
              onClick={telecharger}
              disabled={!contenu}
              className="gap-2 rounded-lg bg-slate-800 hover:bg-slate-900 text-white"
            >
              <FileDown className="h-4 w-4" />
              Télécharger Word
            </Button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 py-4 bg-slate-100 dark:bg-slate-900">
            <iframe
              title="Aperçu du projet de décision"
              srcDoc={contenu}
              className="w-full bg-white border border-slate-200 rounded-xl shadow-sm"
              style={{
                height: "75vh",
                minHeight: "600px",
              }}
            />
          </div>

          <div className="flex justify-end gap-2 border-t px-6 py-3 shrink-0 bg-white dark:bg-slate-950">
            <DialogClose asChild>
              <Button
                variant="outline"
                size="sm"
                className="rounded-lg"
              >
                Fermer
              </Button>
            </DialogClose>
          </div>

        </DialogContent>
      </Dialog>
    </>
  );
}
