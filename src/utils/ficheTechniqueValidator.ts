// @ts-nocheck

// ⚠️ NE PAS MODIFIER ce texte : l'interface s'en sert pour afficher le lien « voir modèle ».
// Toute précision supplémentaire va dans le champ `detail` du résultat.
export const MESSAGE_FICHE_NON_CONFORME =
  "Votre fiche technique ne respecte pas le modèle, voir modèle.";

const MESSAGE_FORMAT =
  "Format non accepté : Word (.docx) ou PDF uniquement.";

const MESSAGE_PDF_SANS_TEXTE =
  "Le document ne contient pas de texte exploitable (PDF scanné ou image ?). " +
  "Enregistrez la fiche complétée en Word (.docx) ou exportez-la en PDF depuis Word, sans la scanner.";

// ============================================================
// 1. NORMALISATION
// ============================================================

// Supprime accents, espaces, ponctuation et met en minuscules.
// ⚠️ Conséquence : "Niveau I" -> "niveaui" est CONTENU dans "Niveau II" -> "niveauii".
const compacter = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

// `texte` doit déjà être compacté.
const contient = (texte, libelle) =>
  texte.includes(compacter(libelle));

// Message précis listant les rubriques introuvables.
const messageManquants = (manquants) => {
  const liste = manquants.slice(0, 4).join(", ");
  const suite =
    manquants.length > 4 ? ` et ${manquants.length - 4} autre(s)` : "";
  return (
    `Fiche non conforme au modèle. Rubrique(s) introuvable(s) : ${liste}${suite}. ` +
    "Téléchargez le modèle, complétez-le sans modifier les titres, " +
    "puis joignez-le en Word (.docx) ou PDF."
  );
};

// ============================================================
// 2. TYPE DE DEMANDE
// ============================================================

// Le tableau « Evolution d'effectif et redoublant » n'est exigé QUE pour une
// régularisation explicite. Nouvelle création (ou type non précisé) : non exigé.
export function estRegularisation(typeDemande) {
  return compacter(typeDemande).includes("regularis");
}

// ============================================================
// 3. LIBELLÉS COMMUNS
// ============================================================

const LOCALISATION = [
  "DREN",
  "CISCO",
  "ZAP",
  "Commune",
  "Fokontany",
  "Nom d'établissement",
];

const LOCALISATION_VILLAGE = [
  ...LOCALISATION,
  "Village",
  "Code de l'établissement",
];

const ENVIRONNANTS = [
  "Nom de l'établissement",
  "Code établissement",
  "Effectif total des élèves",
  "Nombre de salle de classe utilisé",
];

const INFRASTRUCTURES = [
  "Nombre du bâtiment",
  "Type du bâtiment",
  "Nombre de salle de classe",
  "Nombre de place assise",
  "Existence de bureau",
  "Existence de point d'eau",
  "Nombre de latrine",
  "Existence du terrain de sport",
  "Superficie du domaine scolaire",
];

const PERSONNELS = [
  "Nom et Prénoms",
  "Fonction",
  "Statut",
  "Diplôme académique le plus élevé",
  "Spécialité",
  "Diplôme pédagogique",
  "Matière enseignée",
  "Date de prise de service",
];

const ANNEES_3 = ["Année n-2", "Année n-1", "Année n"];

const ANNEES_4 = ["Année n-3", "Année n-2", "Année n-1", "Année n"];

const SIGNATURE = [
  "L'agent ayant vérifié sur terrain",
  "Titre",
  "Nom et prénoms",
  "Cachet",
];

const TITRE_FICHE =
  "FICHE TECHNIQUE POUR UNE DEMANDE D'OUVERTURE OU RÉGULARISATION D'UN ÉTABLISSEMENT SCOLAIRE PUBLIC";

const TITRE_EVOLUTION =
  "Evolution d'effectif et redoublant des élèves de trois dernières années scolaires";

// ============================================================
// 4. MODÈLE PRÉSCOLAIRE
// ============================================================

const MODELE_PRESCOLAIRE = {
  identifiants: [
    "ETABLISSEMENT D'ENSEIGNEMENT PRIMAIRE DE NIVEAU 1 (Préscolaire)",
  ],

  exclus: [],

  // Rubriques exigées POUR TOUTES les demandes
  obligatoires: [
    TITRE_FICHE,

    // I. LOCALISATION
    ...LOCALISATION_VILLAGE,

    // II. INFORMATIONS COMPLEMENTAIRES
    "INFORMATIONS COMPLEMENTAIRES",
    "Nombre de l'EPP dans le Fokontany",
    "Nombre de village dans le fokontany",
    "Liste des EPP environnant",
    ...ENVIRONNANTS,
    "Distance avec le nouveau EPP",
    "Obstacle avec le nouveau EPP",

    // III. AIRE DE RECRUTEMENT
    "AIRE DE RECRUTEMENT DU NOUVEAU EPP",
    "Fokontany",
    "Nom du village",
    "Distance par rapport au nouveau EPP",
    "Distance par rapport à l'école la plus proche",
    "Population par village",

    // IV. SITUATION
    "SITUATION DE LA NOUVELLE EPP",

    // Infrastructures
    "Infrastructures existantes de la nouvelle EPP",
    ...INFRASTRUCTURES,

    // Personnel
    "Renseignement sur les personnels",
    ...PERSONNELS,

    // Signature
    ...SIGNATURE,
  ],

  // Rubriques exigées UNIQUEMENT pour une régularisation
  evolution: [
    TITRE_EVOLUTION,
    "Classe",
    "PS",
    "MS",
    "GS",
    ...ANNEES_3,
    "Effectif",
    "Dont redoublant",
  ],
};

// ============================================================
// 5. MODÈLE PRIMAIRE
// ============================================================

const MODELE_PRIMAIRE = {
  identifiants: ["ETABLISSEMENT D'ENSEIGNEMENT PRIMAIRE"],

  // Une fiche préscolaire contient aussi "Préscolaire" : on la refuse ici.
  exclus: ["Préscolaire"],

  obligatoires: [
    TITRE_FICHE,

    // I. LOCALISATION
    ...LOCALISATION_VILLAGE,

    // II. INFORMATIONS COMPLEMENTAIRES
    "INFORMATIONS COMPLEMENTAIRES",
    "Nombre de l'EPP dans le Fokontany",
    "Nombre de village dans le fokontany",
    "Liste des EPP environnant",
    ...ENVIRONNANTS,
    "Distance avec le nouveau EPP",
    "Obstacle avec le nouveau EPP",

    // III. AIRE DE RECRUTEMENT
    "AIRE DE RECRUTEMENT DU NOUVEAU EPP",
    "Fokontany",
    "Nom du village",
    "Distance par rapport au nouveau EPP",
    "Distance par rapport à l'école la plus proche",
    "Population par village",

    // IV. SITUATION
    "SITUATION DE LA NOUVELLE EPP",

    // Infrastructures
    "Infrastructures existantes de la nouvelle EPP",
    ...INFRASTRUCTURES,

    // Personnel
    "Renseignement sur les personnels",
    ...PERSONNELS,

    // Signature
    ...SIGNATURE,
  ],

  evolution: [
    TITRE_EVOLUTION,
    "Classe",
    "T1",
    "T2",
    "T3",
    "T4",
    "T5",
    ...ANNEES_3,
    "Effectif",
    "Dont redoublant",
  ],
};

// ============================================================
// 6. MODÈLE COLLÈGE
// ============================================================

const MODELE_COLLEGE = {
  identifiants: [
    "ENSEIGNEMENT SECONDAIRE GENERAL Niveau I",
    "Collège d'Enseignement Général Public",
  ],

  // "Niveau II" est bien un exclu valable ici :
  // "niveauii" n'apparaît jamais dans une fiche collège.
  exclus: ["Niveau II", "Lycée d'Enseignement Général"],

  obligatoires: [
    // Titre
    "ENSEIGNEMENT SECONDAIRE GENERAL Niveau I",
    "Collège d'Enseignement Général Public",

    // I. LOCALISATION
    ...LOCALISATION,
    "Code de l'établissement",

    // II. INFORMATIONS COMPLEMENTAIRES
    "INFORMATIONS COMPLEMENTAIRES",
    "Nombre de l'EPP dans la ZAP",
    "Nombre du collège dans la ZAP",
    "Liste des collèges environnant",
    ...ENVIRONNANTS,
    "Distance avec le nouveau lycée",
    "Obstacle avec le nouveau lycée",

    // III. AIRE DE RECRUTEMENT
    "AIRE DE RECRUTEMENT DU NOUVEAU COLLEGE",
    "Distance par rapport au nouveau collège",
    "Résultat CEPE",
    "Effectif T5",
    ...ANNEES_4,

    // IV. SITUATION
    "SITUATION DU NOUVEAU COLLEGE",

    // Infrastructures
    "Infrastructures existantes du nouveau collège",
    ...INFRASTRUCTURES,

    // Personnel
    "Renseignement sur les personnels",
    ...PERSONNELS,

    // Signature
    ...SIGNATURE,
  ],

  evolution: [
    TITRE_EVOLUTION,
    "Classe",
    "T6",
    "T7",
    "T8",
    "T9",
    ...ANNEES_3,
    "Effectif",
    "Dont redoublant",
  ],
};

// ============================================================
// 7. MODÈLE LYCÉE
// ============================================================

const MODELE_LYCEE = {
  identifiants: [
    "ENSEIGNEMENT SECONDAIRE GENERAL Niveau II",
    "Lycée d'Enseignement Général",
  ],

  // "Niveau I" volontairement absent : une fois compacté, "niveaui" est
  // contenu dans "niveauii" (titre du lycée). Un collège est de toute façon
  // refusé car il ne contient pas "Niveau II".
  exclus: ["Collège d'Enseignement Général Public"],

  obligatoires: [
    // Titre
    "ENSEIGNEMENT SECONDAIRE GENERAL Niveau II",
    "Lycée d'Enseignement Général",

    // I. LOCALISATION
    ...LOCALISATION,

    // II. INFORMATIONS COMPLEMENTAIRES
    "INFORMATIONS COMPLEMENTAIRES",
    "Nombre de CEG dans la ZAP",
    "Nombre du Lycée dans la CISCO",
    "Liste des lycées environnant",
    ...ENVIRONNANTS,
    "Distance avec le nouveau lycée",
    "Obstacle avec le nouveau lycée",

    // III. AIRE DE RECRUTEMENT
    "AIRE DE RECRUTEMENT DU NOUVEAU LYCEE",
    "Distance par rapport au nouveau lycée",
    "Résultat BEPC",
    "Effectif T9",
    ...ANNEES_4,

    // IV. SITUATION
    "SITUATION DU NOUVEAU LYCEE",

    // Infrastructures
    "Infrastructures existantes du nouveau lycée",
    ...INFRASTRUCTURES,

    // Personnel
    "Renseignement sur les personnels",
    ...PERSONNELS,

    // Signature
    ...SIGNATURE,
  ],

  evolution: [
    TITRE_EVOLUTION,
    "Classe",
    "2nde",
    "1ère",
    "Tle",
    ...ANNEES_3,
    "Effectif",
    "Dont redoublant",
    "Total",
  ],
};

// ============================================================
// 8. REGISTRE DES MODÈLES
// ============================================================

const MODELES = {
  prescolaire: MODELE_PRESCOLAIRE,
  primaire: MODELE_PRIMAIRE,
  college: MODELE_COLLEGE,
  lycee: MODELE_LYCEE,
};

// Liste des rubriques à exiger selon le type de demande.
function rubriquesAttendues(modele, nouvelleCreation) {
  return nouvelleCreation
    ? modele.obligatoires
    : [...modele.obligatoires, ...(modele.evolution || [])];
}

// ============================================================
// 9. DÉTERMINATION DU MODÈLE SELON LE NIVEAU
// ============================================================

export function modeleDepuisNiveau(niveau) {
  const n = compacter(niveau);

  // Préscolaire
  if (
    n.includes("presco") ||
    n.includes("prescolaire") ||
    n.includes("maternelle")
  ) {
    return "prescolaire";
  }

  // Lycée
  if (n.includes("lycee") || n.includes("niveauii")) {
    return "lycee";
  }

  // Collège
  if (n.includes("college") || n.includes("ceg") || n.includes("niveaui")) {
    return "college";
  }

  // Primaire
  if (
    n.includes("primaire") ||
    n.includes("epp") ||
    n.includes("elementaire")
  ) {
    return "primaire";
  }

  throw new Error("Niveau d'établissement non reconnu : " + niveau);
}

// ============================================================
// 10. EXTRACTION WORD DOCX
// ============================================================

async function extraireDocx(file) {
  const mod = await import("mammoth");
  const mammoth = mod.default ?? mod;

  const arrayBuffer = await file.arrayBuffer();

  const { value } = await mammoth.extractRawText({ arrayBuffer });

  return value || "";
}

// ============================================================
// 11. EXTRACTION PDF
// ============================================================

async function extrairePdf(file) {
  const pdfjs = await import("pdfjs-dist");

  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");

  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;

  const data = new Uint8Array(await file.arrayBuffer());

  const pdf = await pdfjs.getDocument({ data }).promise;

  let texte = "";

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const contenu = await page.getTextContent();

    texte += contenu.items.map((item) => item.str).join(" ") + "\n";
  }

  return texte;
}

// ============================================================
// 12. EXTRACTION SELON LE FORMAT
// ============================================================

async function extraireTexte(file) {
  const nom = String(file?.name || "").toLowerCase();

  if (nom.endsWith(".docx")) {
    return extraireDocx(file);
  }

  if (nom.endsWith(".pdf")) {
    return extrairePdf(file);
  }

  throw new Error("FORMAT");
}

// ============================================================
// 13. VÉRIFICATION DU TYPE DE MODÈLE
// ============================================================

function verifierIdentiteModele(texte, modele) {
  const t = compacter(texte);

  // Les identifiants du modèle demandé doivent être présents.
  for (const identifiant of modele.identifiants) {
    if (!contient(t, identifiant)) {
      return false;
    }
  }

  // Refuser les identifiants caractéristiques d'un autre modèle.
  for (const interdit of modele.exclus || []) {
    if (contient(t, interdit)) {
      return false;
    }
  }

  return true;
}

// ============================================================
// 14. VÉRIFICATION DU CONTENU (indépendante de la mise en page)
// ============================================================
// Seuls comptent les TITRES et les EN-TÊTES de tableaux. Le nombre de pages,
// de lignes de données, les retours à la ligne ou une cellule coupée par un
// saut de page n'ont aucune importance.
//
// 1) On cherche d'abord le libellé d'un seul tenant (espaces/accents ignorés).
// 2) Sinon (cellules d'en-tête mélangées par le PDF/Word : "Nombre du | Type du
//    bâtiment | ... | bâtiment (1)"), on accepte le libellé si TOUS ses mots
//    apparaissent dans l'ordre, dans une courte fenêtre de texte.

const FENETRE_MAX_MOTS = 80;

const motsDe = (s) =>
  String(s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

const contientMotsProches = (mots, libelle) => {
  const cible = motsDe(libelle);
  if (!cible.length) return false;

  for (let i = 0; i < mots.length; i++) {
    if (mots[i] !== cible[0]) continue;

    let k = 1;
    let j = i;
    while (k < cible.length && j + 1 < mots.length && j + 1 - i < FENETRE_MAX_MOTS) {
      j++;
      if (mots[j] === cible[k]) k++;
    }
    if (k === cible.length) return true;
  }
  return false;
};

function verifierContenu(texte, modele, nouvelleCreation = false) {
  const t = compacter(texte);
  const mots = motsDe(texte);

  const manquants = [];

  // Toutes les rubriques sont recherchées dans l'ensemble
  // du document, sans imposer un ordre particulier.
  for (const information of rubriquesAttendues(modele, nouvelleCreation)) {
    if (contient(t, information)) continue;
    if (contientMotsProches(mots, information)) continue;
    manquants.push(information);
  }

  return {
    conforme: manquants.length === 0,
    manquants,
  };
}

// ============================================================
// 15. VALIDATION PRINCIPALE
// ============================================================
// typeDemande : "Nouvelle création" | "Régularisation"
//   - Nouvelle création : le tableau d'évolution des effectifs n'est PAS exigé.
//   - Régularisation : il est exigé.

export async function verifierFicheTechnique(file, niveau, typeDemande) {
  const nouvelleCreation = !estRegularisation(typeDemande);

  // Le niveau de la demande choisit le modèle.
  let modeleKey;

  try {
    modeleKey = modeleDepuisNiveau(niveau);
  } catch (e) {
    console.error("Niveau non reconnu :", e);

    return {
      statut: "done",
      modele: null,
      conforme: false,
      message: MESSAGE_FICHE_NON_CONFORME,
    };
  }

  const modele = MODELES[modeleKey];

  // Extraction du document.
  let texte = "";

  try {
    texte = await extraireTexte(file);
  } catch (e) {
    if (e?.message === "FORMAT") {
      return {
        statut: "done",
        modele: modeleKey,
        conforme: false,
        message: MESSAGE_FORMAT,
      };
    }

    console.error("Erreur extraction fiche technique :", e);

    return {
      statut: "done",
      modele: modeleKey,
      conforme: false,
      message: MESSAGE_FICHE_NON_CONFORME,
    };
  }

  // Vérifier que le document contient du texte exploitable.
  const texteNormalise = compacter(texte);

  if (texteNormalise.length < 100) {
    return {
      statut: "done",
      modele: modeleKey,
      conforme: false,
      message: MESSAGE_FICHE_NON_CONFORME,
      detail: MESSAGE_PDF_SANS_TEXTE,
    };
  }

  // 1. Vérifier que le document correspond au niveau demandé.
  if (!verifierIdentiteModele(texte, modele)) {
    console.warn(
      "Le modèle de la fiche ne correspond pas au niveau demandé :",
      modeleKey
    );

    return {
      statut: "done",
      modele: modeleKey,
      conforme: false,
      message: MESSAGE_FICHE_NON_CONFORME,
      detail:
        `Cette fiche ne correspond pas au modèle du niveau « ${niveau} ». ` +
        "Téléchargez le modèle correspondant à ce niveau.",
    };
  }

  // 2. Vérifier les rubriques obligatoires (selon le type de demande).
  const resultat = verifierContenu(texte, modele, nouvelleCreation);

  if (!resultat.conforme) {
    console.warn(
      "Fiche technique non conforme.",
      "Modèle attendu :",
      modeleKey,
      "Type de demande :",
      nouvelleCreation ? "nouvelle création" : "régularisation",
      "Informations manquantes :",
      resultat.manquants
    );

    return {
      statut: "done",
      modele: modeleKey,
      conforme: false,
      message: MESSAGE_FICHE_NON_CONFORME,
      detail: messageManquants(resultat.manquants),
      manquants: resultat.manquants,
    };
  }

  // 3. Fiche conforme.
  return {
    statut: "done",
    modele: modeleKey,
    conforme: true,
    message: "",
  };
}