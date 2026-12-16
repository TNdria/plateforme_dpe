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

const echapperXML = (valeur) => {
  return String(valeur ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
};

// Empêche la coupure d'un mot à l'intérieur d'une cellule tout en autorisant
// le retour à la ligne entre plusieurs mots si nécessaire.
const motsSansCoupureHTML = (valeur) => {
  const texte = String(valeur ?? "").trim();
  if (!texte) return "";
  return texte
    .split(/(\s+)/)
    .map((part) => {
      if (!part) return "";
      if (/^\s+$/.test(part)) return " ";
      return `<span style="white-space:nowrap;">${echapperHTML(part)}</span>`;
    })
    .join("");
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
// GÉNÉRATION DU DOCUMENT HTML (APERÇU + PDF)
// ============================================================

const genererProjetDecision = (demande, logoSrc) => {
  if (!demande) return "";

  const nomEtabTitre = echapperHTML(
    String(demande?.nom_etab || VALEUR_VIDE).toUpperCase()
  );

  const nomEtabCell = motsSansCoupureHTML(
    String(demande?.nom_etab || VALEUR_VIDE).toUpperCase()
  );

  const fokotany = motsSansCoupureHTML(
    getLocalisationValue(demande, "fokontany") || VALEUR_VIDE
  );

  const commune = motsSansCoupureHTML(
    getLocalisationValue(demande, "commune") || VALEUR_VIDE
  );

  // La colonne intitulée "District" affiche le nom du CISCO.
  const cisco = motsSansCoupureHTML(
    getLocalisationValue(demande, "cisco") || VALEUR_VIDE
  );

  const dren = echapperHTML(
    getLocalisationValue(demande, "dren") || VALEUR_VIDE
  );

  const drenUpper = dren.toUpperCase();

  const logo = logoSrc || "/logoDecision.png";

  const css = `
    @page {
      size: A4 portrait;
      margin: 0mm 18mm 15mm 18mm;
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
      padding: 0;
      background: #ffffff;
    }

    .logo-wrap {
      margin: 0 0 6pt 0;
      padding: 0;
      text-align: center;
      line-height: 1;
    }

    .logo {
      display: inline-block;
      width: 200px;
      height: auto;
      max-height: 200px;
      object-fit: contain;
      margin: 0;
      padding: 0;
      border: 0;
    }

    .entete {
      width: 100%;
      margin: 0 0 22pt 0;
    }

    .entete-table {
      width: 100%;
      border-collapse: collapse;
      border: none;
    }

    .entete-table td {
      border: none;
      vertical-align: top;
    }

    .bloc-gauche {
      width: 48%;
      text-align: center;
      padding: 0 10pt 0 0;
    }

    .bloc-droit {
      width: 52%;
      text-align: left;
      padding: 0 0 0 10pt;
    }

    .bloc-gauche p {
      margin: 0 0 2pt 0;
      padding: 0;
      font-weight: bold;
      font-size: 10.5pt;
      line-height: 1.3;
      text-align: center;
      text-transform: uppercase;
    }

    .bloc-gauche .separateur-txt {
      margin: 0 0 4pt 0;
      font-weight: bold;
      font-size: 10pt;
      line-height: 1;
      text-align: center;
    }

    .bloc-droit p {
      margin: 0 0 10pt 0;
      font-weight: bold;
      font-size: 10.5pt;
      line-height: 1.35;
      text-align: left;
    }

    .autorite {
      margin: 18pt 0 14pt 0;
      text-align: center;
      font-weight: normal;
      font-size: 11.5pt;
      line-height: 1.45;
      text-transform: uppercase;
    }

    .visa {
      margin: 0 0 14pt 0;
      font-size: 11.5pt;
    }

    .visa p {
      margin: 5pt 0 5pt 14pt;
      text-indent: -14pt;
      text-align: justify;
      line-height: 1.38;
    }

    .proposition {
      margin: 16pt 0 10pt 0;
      font-weight: normal;
      text-align: center;
      text-transform: uppercase;
      font-size: 11.5pt;
    }

    .decision {
      margin: 10pt 0 14pt 0;
      font-weight: normal;
      text-align: center;
      font-size: 14pt;
    }

    .article {
      margin: 10pt 0;
      text-align: justify;
      line-height: 1.4;
    }

    .article p {
      margin: 6pt 0;
    }

    .tab-decision {
      width: 100%;
      border-collapse: collapse;
      table-layout: auto;
      margin: 14pt 0 18pt 0;
      font-size: 10pt;
    }

    .tab-decision th,
    .tab-decision td {
      border: 1px solid #000000;
      padding: 6pt 5pt;
      text-align: center;
      vertical-align: middle;
      word-break: normal;
      overflow-wrap: normal;
      word-wrap: normal;
      hyphens: none;
    }

    .tab-decision th {
      font-weight: normal;
      height: 36pt;
    }

    .tab-decision td {
      height: 32pt;
    }

    .article-deux {
      margin-top: 16pt;
    }

    .signature-table {
      width: 100%;
      margin-top: 28pt;
      border-collapse: collapse;
      border: none;
      page-break-inside: avoid;
    }

    .signature-table td {
      border: none;
      vertical-align: top;
      padding: 0;
    }

    .signature-bloc {
      text-align: center;
      font-weight: normal;
      line-height: 1.45;
    }

    .signature-bloc .lieu-date {
      margin: 0 0 34pt 0;
      text-align: center;
    }

    .signature-bloc .fonction {
      margin: 0;
      text-align: center;
    }

    @media screen {
      body {
        background: #e5e7eb;
        padding: 20px 0;
      }

      .document {
        width: 210mm;
        min-height: 297mm;
        padding: 0mm 18mm 15mm 18mm;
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

      .signature-table {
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
  <title>Projet de décision d'ouverture - ${nomEtabTitre}</title>
  <style>${css}</style>
</head>

<body>
  <div class="document">

    <p class="logo-wrap">
      <img
        class="logo"
        src="${logo}"
        width="140"
        alt="Repoblikan'i Madagasikara"
      />
    </p>

    <div class="entete">
      <table class="entete-table" width="100%" border="0" cellspacing="0" cellpadding="0">
        <tr>
          <td class="bloc-gauche">
            <p>MINISTÈRE DE L'ÉDUCATION NATIONALE</p>
            <p class="separateur-txt">--------------------</p>

            <p>SECRÉTARIAT GÉNÉRAL</p>
            <p class="separateur-txt">--------------------</p>

            <p>DIRECTION RÉGIONALE DE L'ÉDUCATION NATIONALE DE ${drenUpper}</p>
            <p class="separateur-txt">--------------------</p>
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
    </div>

    <p class="autorite">
      LE DIRECTEUR RÉGIONAL DE L'ÉDUCATION NATIONALE DE ${drenUpper}
    </p>

    <div class="visa">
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
    </div>

    <p class="proposition">
      SUR PROPOSITION DU CHEF DE SERVICE DE LA PLANIFICATION RÉGIONALE
    </p>

    <p class="decision">DÉCIDE</p>

    <div class="article">
      <p>
        <strong>Article Premier :</strong>
        est (sont) déclaré(s) ouvert(s) officiellement le (les)
        ${PHRASE_ETABLISSEMENTS} ci-après, à partir de la date
        de la signature de la présente décision.
      </p>

      <table class="tab-decision">
        <thead>
          <tr>
            <th>${motsSansCoupureHTML("Nom de l'Établissement")}</th>
            <th>${motsSansCoupureHTML("Fokontany")}</th>
            <th>${motsSansCoupureHTML("Commune")}</th>
            <th>${motsSansCoupureHTML("District")}</th>
          </tr>
        </thead>

        <tbody>
          <tr>
            <td>${nomEtabCell}</td>
            <td>${fokotany}</td>
            <td>${commune}</td>
            <td>${cisco}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="article article-deux">
      <p>
        <strong>Article 2 :</strong>
        La présente décision sera enregistrée et communiquée
        partout où besoin sera.
      </p>
    </div>

    <table class="signature-table">
      <tr>
        <td width="48%">&nbsp;</td>
        <td class="signature-bloc" width="52%">
          <p class="lieu-date">
            ................................, le ........................
          </p>

          <p class="fonction">
            Le Directeur Régional<br />
            de l'Éducation Nationale de ${drenUpper}
          </p>
        </td>
      </tr>
    </table>

  </div>
</body>
</html>`.trim();
};

// ============================================================
// GÉNÉRATEUR DOCX NATIF (ZIP + OOXML, SANS DÉPENDANCE EXTERNE)
// ============================================================

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

const crc32 = (bytes) => {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const construireZip = (fichiers) => {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { nom, contenu } of fichiers) {
    const nameBytes = encoder.encode(nom);
    const dataBytes =
      contenu instanceof Uint8Array ? contenu : encoder.encode(contenu);
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5421, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  let cdSize = 0;
  for (const part of centralParts) cdSize += part.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, fichiers.length, true);
  ev.setUint16(10, fichiers.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + cdSize + eocd.length;
  const out = new Uint8Array(totalSize);
  let pos = 0;
  for (const p of [...localParts, ...centralParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
};

const extraireImagePourDocx = (logoInfo) => {
  const dataUrl = logoInfo?.src || "";
  if (!dataUrl.startsWith("data:image/")) return null;
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;

  const mime = match[1].toLowerCase();
  const ext = mime.includes("jpeg") || mime.includes("jpg") ? "jpg" : "png";
  if (!mime.includes("png") && !mime.includes("jpeg") && !mime.includes("jpg")) {
    return null;
  }

  const bin = atob(match[2].replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }

  const natW = logoInfo?.width || 140;
  const natH = logoInfo?.height || 140;
  let wPx = 140;
  let hPx = Math.max(1, Math.round((140 * natH) / natW));
  if (hPx > 150) {
    hPx = 150;
    wPx = Math.max(1, Math.round((150 * natW) / natH));
  }

  return {
    bytes,
    ext,
    cx: wPx * 9525,
    cy: hPx * 9525,
  };
};

const runXML = (texte, { sz = 24, bold = false } = {}) => {
  return `<w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>${bold ? "<w:b/><w:bCs/>" : ""}<w:color w:val="000000"/><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr><w:t xml:space="preserve">${echapperXML(texte)}</w:t></w:r>`;
};

const calculerLargeursColonnesDocx = (lignes) => {
  const largeurTotale = 9866;
  const maxParCol = [0, 0, 0, 0];

  for (const ligne of lignes) {
    ligne.forEach((texte, idx) => {
      const mots = String(texte || "").trim().split(/\s+/).filter(Boolean);
      const maxMot = mots.reduce((m, w) => Math.max(m, w.length), 1);
      if (maxMot > maxParCol[idx]) maxParCol[idx] = maxMot;
    });
  }

  // Largeur minimale suffisante pour le plus long mot de chaque colonne
  const poids = maxParCol.map((len) => Math.max(len * 115 + 320, 1400));
  const somme = poids.reduce((a, b) => a + b, 0);
  const largeurs = poids.map((p) => Math.floor((p * largeurTotale) / somme));
  const diff = largeurTotale - largeurs.reduce((a, b) => a + b, 0);
  largeurs[0] += diff;
  return largeurs;
};

const genererDocxBytes = (demande, logoInfo) => {
  const nomEtab = String(demande?.nom_etab || VALEUR_VIDE).toUpperCase();
  const fokotany = getLocalisationValue(demande, "fokontany") || VALEUR_VIDE;
  const commune = getLocalisationValue(demande, "commune") || VALEUR_VIDE;
  const cisco = getLocalisationValue(demande, "cisco") || VALEUR_VIDE;
  const drenUpper = String(getLocalisationValue(demande, "dren") || VALEUR_VIDE).toUpperCase();

  const img = extraireImagePourDocx(logoInfo);

  const logoParagraph = img
    ? `<w:p>
        <w:pPr>
          <w:spacing w:before="0" w:after="120" w:line="240" w:lineRule="auto"/>
          <w:jc w:val="center"/>
        </w:pPr>
        <w:r>
          <w:drawing>
            <wp:inline distT="0" distB="0" distL="0" distR="0">
              <wp:extent cx="${img.cx}" cy="${img.cy}"/>
              <wp:effectExtent l="0" t="0" r="0" b="0"/>
              <wp:docPr id="1" name="Logo"/>
              <wp:cNvGraphicFramePr>
                <a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/>
              </wp:cNvGraphicFramePr>
              <a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
                <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
                  <pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
                    <pic:nvPicPr>
                      <pic:cNvPr id="0" name="logo.${img.ext}"/>
                      <pic:cNvPicPr/>
                    </pic:nvPicPr>
                    <pic:blipFill>
                      <a:blip r:embed="rIdLogo"/>
                      <a:stretch><a:fillRect/></a:stretch>
                    </pic:blipFill>
                    <pic:spPr>
                      <a:xfrm><a:off x="0" y="0"/><a:ext cx="${img.cx}" cy="${img.cy}"/></a:xfrm>
                      <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
                    </pic:spPr>
                  </pic:pic>
                </a:graphicData>
              </a:graphic>
            </wp:inline>
          </w:drawing>
        </w:r>
      </w:p>`
    : "";

  const enteteGauche = [
    { txt: "MINISTÈRE DE L'ÉDUCATION NATIONALE", sz: 21, after: 40 },
    { txt: "--------------------", sz: 20, after: 80 },
    { txt: "SECRÉTARIAT GÉNÉRAL", sz: 21, after: 40 },
    { txt: "--------------------", sz: 20, after: 80 },
    { txt: `DIRECTION RÉGIONALE DE L'ÉDUCATION NATIONALE DE ${drenUpper}`, sz: 21, after: 40 },
    { txt: "--------------------", sz: 20, after: 0 },
  ]
    .map(
      (l) => `<w:p>
        <w:pPr><w:spacing w:before="0" w:after="${l.after}" w:line="280" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>
        ${runXML(l.txt, { sz: l.sz, bold: true })}
      </w:p>`
    )
    .join("");

  const enteteDroite = `
    <w:p>
      <w:pPr><w:spacing w:before="0" w:after="200" w:line="300" w:lineRule="auto"/><w:jc w:val="left"/></w:pPr>
      ${runXML("Projet de DECISION N° 2024          /DREN          /SP", { sz: 21, bold: true })}
    </w:p>
    <w:p>
      <w:pPr><w:spacing w:before="0" w:after="0" w:line="300" w:lineRule="auto"/><w:jc w:val="left"/></w:pPr>
      ${runXML(`Portant l'ouverture officielle d'un (des) ${PHRASE_ETABLISSEMENTS} dans la localité désignée par le présent texte.`, { sz: 21, bold: true })}
    </w:p>`;

  const visas = [
    "- Vu la Constitution ;",
    "- Vu la Loi n° 2022-018 du 30 janvier 2023 portant orientation générale du système éducatif à Madagascar ;",
    "- Vu le Décret n° 2024-007 du 04 janvier 2024 portant nomination du Premier Ministre, Chef du Gouvernement ;",
    "- Vu le Décret n° 2024-020 du 14 janvier 2024 portant nomination des membres du Gouvernement ;",
    "- Vu le Décret n° 2020-1025 du 26 août 2020 modifié et complété par les décrets n° 2021-547 du 19 mai 2021 et n° 2024-063 du 23 janvier 2024 fixant les attributions du Ministre de l'Éducation Nationale ainsi que l'organisation de son Ministère ;",
    `- Vu le Décret n° 202........ du ........ portant nomination du Directeur Régional de l'Éducation Nationale de ${drenUpper} ;`,
  ]
    .map(
      (v) => `<w:p>
        <w:pPr>
          <w:spacing w:before="60" w:after="100" w:line="310" w:lineRule="auto"/>
          <w:ind w:left="280" w:hanging="280"/>
          <w:jc w:val="both"/>
        </w:pPr>
        ${runXML(v, { sz: 23, bold: false })}
      </w:p>`
    )
    .join("");

  const headersTab = ["Nom de l'Établissement", "Fokontany", "Commune", "District"];
  const rowTab = [nomEtab, fokotany, commune, cisco];
  const colWidths = calculerLargeursColonnesDocx([headersTab, rowTab]);

  const cellXML = (texte, width) => `<w:tc>
    <w:tcPr>
      <w:tcW w:w="${width}" w:type="dxa"/>
      <w:tcBorders>
        <w:top w:val="single" w:sz="4" w:space="0" w:color="000000"/>
        <w:left w:val="single" w:sz="4" w:space="0" w:color="000000"/>
        <w:bottom w:val="single" w:sz="4" w:space="0" w:color="000000"/>
        <w:right w:val="single" w:sz="4" w:space="0" w:color="000000"/>
      </w:tcBorders>
      <w:tcMar>
        <w:top w:w="100" w:type="dxa"/>
        <w:left w:w="80" w:type="dxa"/>
        <w:bottom w:w="100" w:type="dxa"/>
        <w:right w:w="80" w:type="dxa"/>
      </w:tcMar>
      <w:vAlign w:val="center"/>
    </w:tcPr>
    <w:p>
      <w:pPr><w:spacing w:before="0" w:after="0" w:line="260" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>
      ${runXML(texte, { sz: 20, bold: false })}
    </w:p>
  </w:tc>`;

  const documentXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document
  xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    ${logoParagraph}

    <w:tbl>
      <w:tblPr>
        <w:tblW w:w="9866" w:type="dxa"/>
        <w:tblBorders>
          <w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>
          <w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>
          <w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>
          <w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>
          <w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>
          <w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        </w:tblBorders>
        <w:tblLayout w:type="fixed"/>
      </w:tblPr>
      <w:tblGrid>
        <w:gridCol w:w="4736"/>
        <w:gridCol w:w="5130"/>
      </w:tblGrid>
      <w:tr>
        <w:tc>
          <w:tcPr>
            <w:tcW w:w="4736" w:type="dxa"/>
            <w:tcMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="200" w:type="dxa"/></w:tcMar>
            <w:vAlign w:val="top"/>
          </w:tcPr>
          ${enteteGauche}
        </w:tc>
        <w:tc>
          <w:tcPr>
            <w:tcW w:w="5130" w:type="dxa"/>
            <w:tcMar><w:top w:w="0" w:type="dxa"/><w:left w:w="200" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tcMar>
            <w:vAlign w:val="top"/>
          </w:tcPr>
          ${enteteDroite}
        </w:tc>
      </w:tr>
    </w:tbl>

    <w:p>
      <w:pPr><w:spacing w:before="320" w:after="240" w:line="320" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>
      ${runXML(`LE DIRECTEUR RÉGIONAL DE L'ÉDUCATION NATIONALE DE ${drenUpper}`, { sz: 23, bold: false })}
    </w:p>

    ${visas}

    <w:p>
      <w:pPr><w:spacing w:before="240" w:after="160" w:line="300" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>
      ${runXML("SUR PROPOSITION DU CHEF DE SERVICE DE LA PLANIFICATION RÉGIONALE", { sz: 23, bold: false })}
    </w:p>

    <w:p>
      <w:pPr><w:spacing w:before="120" w:after="240" w:line="300" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>
      ${runXML("DÉCIDE", { sz: 28, bold: false })}
    </w:p>

    <w:p>
      <w:pPr><w:spacing w:before="120" w:after="220" w:line="320" w:lineRule="auto"/><w:jc w:val="both"/></w:pPr>
      ${runXML("Article Premier :", { sz: 24, bold: true })}
      ${runXML(` est (sont) déclaré(s) ouvert(s) officiellement le (les) ${PHRASE_ETABLISSEMENTS} ci-après, à partir de la date de la signature de la présente décision.`, { sz: 24, bold: false })}
    </w:p>

    <w:tbl>
      <w:tblPr>
        <w:tblW w:w="9866" w:type="dxa"/>
        <w:tblBorders>
          <w:top w:val="single" w:sz="4" w:space="0" w:color="000000"/>
          <w:left w:val="single" w:sz="4" w:space="0" w:color="000000"/>
          <w:bottom w:val="single" w:sz="4" w:space="0" w:color="000000"/>
          <w:right w:val="single" w:sz="4" w:space="0" w:color="000000"/>
          <w:insideH w:val="single" w:sz="4" w:space="0" w:color="000000"/>
          <w:insideV w:val="single" w:sz="4" w:space="0" w:color="000000"/>
        </w:tblBorders>
        <w:tblLayout w:type="autofit"/>
      </w:tblPr>
      <w:tblGrid>
        ${colWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}
      </w:tblGrid>
      <w:tr>
        <w:trPr><w:cantSplit/><w:trHeight w:val="680" w:hRule="atLeast"/><w:tblHeader/></w:trPr>
        ${headersTab.map((h, i) => cellXML(h, colWidths[i])).join("")}
      </w:tr>
      <w:tr>
        <w:trPr><w:cantSplit/><w:trHeight w:val="620" w:hRule="atLeast"/></w:trPr>
        ${rowTab.map((val, i) => cellXML(val, colWidths[i])).join("")}
      </w:tr>
    </w:tbl>

    <w:p>
      <w:pPr><w:spacing w:before="280" w:after="240" w:line="320" w:lineRule="auto"/><w:jc w:val="both"/></w:pPr>
      ${runXML("Article 2 :", { sz: 24, bold: true })}
      ${runXML(" La présente décision sera enregistrée et communiquée partout où besoin sera.", { sz: 24, bold: false })}
    </w:p>

    <w:tbl>
      <w:tblPr>
        <w:tblW w:w="9866" w:type="dxa"/>
        <w:tblBorders>
          <w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>
          <w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>
          <w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>
          <w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>
          <w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>
          <w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>
        </w:tblBorders>
        <w:tblLayout w:type="fixed"/>
      </w:tblPr>
      <w:tblGrid>
        <w:gridCol w:w="4736"/>
        <w:gridCol w:w="5130"/>
      </w:tblGrid>
      <w:tr>
        <w:trPr><w:cantSplit/></w:trPr>
        <w:tc>
          <w:tcPr><w:tcW w:w="4736" w:type="dxa"/></w:tcPr>
          <w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr></w:p>
        </w:tc>
        <w:tc>
          <w:tcPr><w:tcW w:w="5130" w:type="dxa"/></w:tcPr>
          <w:p>
            <w:pPr><w:spacing w:before="240" w:after="560" w:line="300" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>
            ${runXML("................................, le ........................", { sz: 24, bold: false })}
          </w:p>
          <w:p>
            <w:pPr><w:spacing w:before="0" w:after="0" w:line="320" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr>
            ${runXML("Le Directeur Régional", { sz: 24, bold: false })}
            <w:r><w:br/></w:r>
            ${runXML(`de l'Éducation Nationale de ${drenUpper}`, { sz: 24, bold: false })}
          </w:p>
        </w:tc>
      </w:tr>
    </w:tbl>

    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="0" w:right="1020" w:bottom="850" w:left="1020" w:header="0" w:footer="567" w:gutter="0"/>
      <w:cols w:space="708"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const contentTypesXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="jpg" ContentType="image/jpeg"/>
  <Default Extension="jpeg" ContentType="image/jpeg"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rootRelsXML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXML = img
    ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/logo.${img.ext}"/>
</Relationships>`
    : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`;

  const fichiers = [
    { nom: "[Content_Types].xml", contenu: contentTypesXML },
    { nom: "_rels/.rels", contenu: rootRelsXML },
    { nom: "word/_rels/document.xml.rels", contenu: docRelsXML },
    { nom: "word/document.xml", contenu: documentXML },
  ];

  if (img) {
    fichiers.push({ nom: `word/media/logo.${img.ext}`, contenu: img.bytes });
  }

  return construireZip(fichiers);
};

// ============================================================
// TÉLÉCHARGEMENT WORD (.DOCX) DU PROJET DE DÉCISION
// Indépendant de telechargerFicheDOCX()
// ============================================================

const telechargerProjetDecision = (demande, logoInfo) => {
  if (!demande) return;

  const nomEtab = nettoyerNomFichier(demande?.nom_etab);
  const date = new Date().toISOString().slice(0, 10);
  const nomFichier = `Projet_Decision_Ouverture_${nomEtab}_${date}.docx`;

  const docxBytes = genererDocxBytes(demande, logoInfo);
  const blob = new Blob([docxBytes], {
    type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });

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
  const [logoInfo, setLogoInfo] = useState({ src: "", width: 140, height: 140 });

  // Chargement du logo + dimensions naturelles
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
          if (annule || !lecteur.result) return;
          const dataUrl = String(lecteur.result);
          const image = new Image();
          image.onload = () => {
            if (!annule) {
              setLogoInfo({
                src: dataUrl,
                width: image.naturalWidth || 140,
                height: image.naturalHeight || 140,
              });
            }
          };
          image.onerror = () => {
            if (!annule) {
              setLogoInfo({ src: dataUrl, width: 140, height: 140 });
            }
          };
          image.src = dataUrl;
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
    Boolean(demande) &&
    analyseValidee === true &&
    ["prescolaire", "primaire", "college"].includes(niveauKey);

  if (!afficher) return null;

  const ouvrir = () => {
    const html = genererProjetDecision(demande, logoInfo.src);

    setContenu(html);
    setModalOuverte(true);
  };

  const telecharger = () => {
    telechargerProjetDecision(demande, logoInfo);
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
        className="gap-1.5 h-8 shadow-sm font-medium bg-sky-600 hover:bg-sky-700 text-white transition-colors"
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
              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-600">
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
              className="gap-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white"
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