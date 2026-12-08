import { createContext, useContext, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { SchoolCycle } from '@/utils/tdbEfficience';

type Formula = { definition: string; formula: string; data: string };
type Scope = 'ecole' | 'zap' | 'cisco';
const Context = createContext<{ cycle: SchoolCycle; scope: Scope }>({ cycle: 'primaire', scope: 'ecole' });

export function IndicatorFormulaScope({ children, cycle = 'primaire', scope }: { children: ReactNode; cycle?: SchoolCycle; scope: Scope }) {
  return <Context.Provider value={{ cycle, scope }}>{children}</Context.Provider>;
}

function getFormula(key: string, cycle: SchoolCycle, scope: Scope): Formula | undefined {
  const first = cycle === 'primaire' ? 'T1' : cycle === 'college' ? 'T6' : '2nde';
  const last = cycle === 'primaire' ? 'T5' : cycle === 'college' ? 'T9' : 'Terminale';
  const exam = cycle === 'primaire' ? 'CEPE' : cycle === 'college' ? 'BEPC' : 'BAC';
  const entry = (definition: string, formula: string, data: string): Formula => ({ definition, formula, data });
  const formulas: Record<string, Formula> = {
    promotion: entry('Taux de promotion fourni par l’indicateur TPA importé ; le tableau ne reconstitue pas ce taux en l’absence de source.', 'Passants dans la classe suivante en N+1 ÷ effectif de la classe de départ en N × 100. Le taux agrégé TPA est utilisé directement.', 'Effectifs sur deux années consécutives, passants et taux TPA importé.'),
    cohortRetention: entry('Rétention de cohorte utilisée dans les goulots et l’efficience, fournie par txRetentionTotal. Elle est distincte du rapport simple dernière / première classe.', 'Taux de rétention de cohorte txRetentionTotal fourni par la référence importée ; aucune substitution par le rapport des effectifs dernière / première classe.', 'Taux txRetentionTotal de la référence importée et suivi de cohorte.'),
    qualified: entry('Part des enseignants ayant un diplôme pédagogique, utilisée dans les goulots et l’efficience.', 'Indicateur importé ratio_eq prioritaire ; sinon borner entre 0 et 100 [100 − enseignants sans diplôme pédagogique ÷ enseignants en classe × 100].', 'ratio_eq ou enseignants en classe et sans diplôme pédagogique.'),
    remScore: entry('Score normalisé du nombre d’élèves par maître.', 'Borner entre 0 et 100 [50 × (45 + 60) ÷ ratio élèves/maître]. Ratio nul ou négatif : score 0 ; absent : non calculable.', 'Ratio élèves/maître importé ou calculé à partir des effectifs et enseignants.'),
    placeScore: entry('Score normalisé du nombre d’élèves par place assise.', 'Borner entre 0 et 100 [50 × (1 + 1) ÷ ratio élèves/place assise]. Ratio nul ou négatif : score 0 ; absent : non calculable.', 'Ratio élèves/place importé ou effectifs et places assises.'),
    distanceScore: entry('Proximité utilisée dans les goulots et l’efficience ; la référence importée est prioritaire.', 'Pourcentage eleve_2km importé, borné entre 0 et 100 ; sinon effectif eleve_moins_2km (ou eleve_2km) de l’agrégat SQL ÷ effectif total × 100.', 'Pourcentage importé ou effectif de proximité fourni par l’agrégat.'),
    abandon: entry('Part des élèves quittant le cycle entre deux classes, selon le calcul actuellement affiché.', 'max(0 ; (effectif de départ − effectif d’arrivée + redoublants à l’arrivée − redoublants au départ) ÷ effectif de départ × 100). Ensemble : ' + (scope === 'ecole' ? `même calcul entre ${first} et ${last}.` : 'moyenne des transitions calculables.'), 'Effectifs et redoublants des classes comparées.'),
    redoublement: entry('Part des redoublants dans les effectifs de la classe.', 'Redoublants de la classe ÷ effectif de la classe × 100. Ensemble : somme des redoublants ÷ somme des effectifs des classes affichées × 100.', 'Effectifs et redoublants par classe.'),
    redGenre: entry('Part des redoublants, calculée séparément pour les filles, les garçons et l’ensemble.', 'Redoublants du sexe concerné ÷ élèves du même sexe × 100. Ensemble : (redoublants garçons + filles) ÷ effectif total × 100.', 'Effectifs et redoublants par sexe.'),
    retention: entry('Rapport entre les effectifs de dernière et de première classe, par sexe ou pour l’ensemble. Ce rapport affiché est distinct de la rétention de cohorte utilisée pour l’efficience.', `Effectif ${last} ÷ effectif ${first} × 100, pour le même sexe et le même périmètre.`, `Effectifs ${first} et ${last}, par sexe.`),
    exam: entry(`Score moyen sur 20 et proportion de candidats ayant au moins 10/20 au ${exam}, pour la matière sélectionnée.`, 'Score moyen = somme des notes sur 20 ÷ nombre de candidats évalués. Note ≥ 10 = candidats ayant au moins 10/20 ÷ nombre de candidats × 100. Les moyennes et pourcentages déjà agrégés sont lus dans la source.', 'Notes ou moyennes agrégées, candidats et nombres de notes ≥ 10 par matière.'),
    admission: entry(`Part des candidats admis au ${exam}, par sexe et pour l’ensemble.`, `Admis au ${exam} ÷ candidats au ${exam} du même sexe × 100. Ensemble : (admis garçons + filles) ÷ (candidats garçons + filles) × 100. Un taux directement fourni est conservé.`, 'Admis, candidats et taux agrégés par sexe.'),
    efficiency: entry('Positionnement ressources (X) et résultats (Y), selon l’adaptateur commun des TDB. Les indicateurs importés sont prioritaires.', 'X = moyenne de 12 composantes : élèves/maître normalisé, diplôme pédagogique, proximité, eau, électricité, caisse école et 6 dotations de manuels. Normalisation élèves/maître = borner entre 0 et 100 [50 × (45 + 60) ÷ ratio]. Caisse = borner [montant par élève ÷ 20 000 × 100]. Y = moyenne de (100 − part entière du taux de redoublement), rétention de cohorte et admission' + (scope === 'ecole' ? ', plus promotion.' : '.') + ' Composante absente : repli technique 50 ; toutes absentes : score indisponible.', 'Indicateurs importés, effectifs, enseignants, équipements, caisse, manuels, rétention, promotion et admissions.'),
    teachers: entry('Enseignants exerçant en classe pour le cycle concerné, hors personnel administratif.', `Nombre de personnels avec EN_SALLE = 1 et NIVEAU_TENU_${cycle.toUpperCase()} = 1.`, 'Personnels, niveau tenu et présence en salle.'),
    pupils: entry('Effectif d’élèves du cycle dans le périmètre.', 'Somme des effectifs des classes du cycle, garçons et filles.', 'Effectifs par classe et par sexe.'),
    schools: entry('Établissements fonctionnels du cycle.', 'Nombre d’établissements distincts proposant le cycle dans le périmètre et l’année scolaire.', 'Établissements et cycle proposé.'),
    sections: entry('Nombre de groupes pédagogiques du cycle.', 'Somme des classes pédagogiques / sections du périmètre.', 'Sections déclarées par établissement.'),
    sansDiplome: entry('Part des enseignants sans diplôme pédagogique, selon le calcul affiché.', 'min(100 ; enseignants sans diplôme pédagogique ÷ max(enseignants en classe ; enseignants sans diplôme pédagogique) × 100).', 'Enseignants en classe et sans diplôme pédagogique.'),
    rem: entry('Nombre moyen d’élèves par enseignant en classe.', 'Effectif des élèves ÷ enseignants en classe.', 'Effectifs et enseignants en classe du même cycle.'),
    sectionSalle: entry('Nombre moyen de groupes pédagogiques par salle.', 'Nombre de sections ÷ nombre de salles de classe.', 'Sections et salles de classe.'),
    place: entry('Nombre d’élèves par place assise disponible.', 'Effectif des élèves ÷ nombre de places assises.', 'Effectifs et places assises.'),
    latrine: entry('Nombre d’élèves par latrine.', 'Effectif des élèves ÷ nombre de latrines.', 'Effectifs et latrines.'),
    latrineFille: entry('Nombre de filles par latrine destinée aux filles.', 'Effectif des filles ÷ nombre de latrines pour filles.', 'Effectifs filles et latrines pour filles.'),
    manual: entry('Nombre d’élèves par manuel de la matière.', 'Effectif des élèves ÷ nombre de manuels disponibles de la matière.', 'Effectifs et manuels Malagasy, Mathématiques ou Français.'),
    cash: entry('Montant de caisse école rapporté à un élève.', 'Montant de la caisse école ÷ effectif des élèves.', 'Montant de caisse école et effectifs.'),
    distance: entry('Part des élèves habitant à moins de 2 km, selon le calcul affiché dans ce tableau.', '(Effectif total − effectif enregistré dans eleve_2km) ÷ effectif total × 100.', 'Effectif total et champ de distance eleve_2km.'),
    distance5: entry('Part des élèves habitant à plus de 5 km.', 'Élèves habitant à plus de 5 km ÷ effectif total × 100.', 'Effectifs et élèves à plus de 5 km.'),
    children: entry('Enfants déscolarisés ou non scolarisés. Aucune source n’est actuellement raccordée à cette ligne.', 'Somme des enfants déscolarisés et non scolarisés recensés ; aucun nombre n’est calculé en l’absence de source.', 'Recensement des enfants hors de l’école, indisponible dans la réponse actuelle.'),
  };
  if (formulas[key]) return formulas[key];
  const goulots: Record<string, string> = {
    'Taux de promotion': 'promotion',
    'Taux de rétention': 'cohortRetention',
    'Enseignants ayant un diplôme pédagogique': 'qualified',
    'Élèves par maître (score normalisé)': 'remScore',
    'Élèves par place assise (score normalisé)': 'placeScore',
    'Élèves vivant à moins de 2 km de leur école': 'distanceScore',
    'Taux d’admis au CEPE': 'admission',
  };
  if (goulots[key]) return formulas[goulots[key]];
  if (/fonctionnaire|fram/i.test(key)) return entry('Effectif du statut de personnel indiqué, tel que fourni par la source.', 'Effectif agrégé du statut indiqué dans le périmètre et le cycle sélectionnés.', 'Personnel par statut ; champs fonctionnaire, sub ou non_sub.');
  if (/continue|eau|électric|electric|tice|biblioth|fokontany/i.test(key)) {
    return entry('Présence ou couverture de l’équipement / service indiqué.', 'Établissements concernés ÷ nombre d’établissements × 100.' + (scope === 'ecole' ? ' Pour les lignes OUI/NON de l’école : indicateur de présence (1 = OUI, 0 = NON, absent = —), sans conversion en pourcentage.' : '') + (/fokontany/i.test(key) ? ' Pour les fokontany : fokontany avec EPP ÷ nombre de fokontany × 100 ; source non raccordée à cette ligne.' : ''), 'Présence du service et nombre d’établissements, ou recensement des fokontany.');
  }
  if (/enseignant.*classe|enseignants en classe/i.test(key)) return formulas.teachers;
  if (/nombre d.*élèves$/i.test(key)) return formulas.pupils;
  if (/écoles fonctionnelles/i.test(key)) return formulas.schools;
  if (/classes pédagogiques|nombre de sections/i.test(key)) return formulas.sections;
  if (/sans diplôme/i.test(key)) return formulas.sansDiplome;
  if (/maître|par enseignant/i.test(key)) return formulas.rem;
  if (/classes.*salle|section.*salle/i.test(key)) return formulas.sectionSalle;
  if (/latrine.*fill/i.test(key)) return formulas.latrineFille;
  if (/latrine/i.test(key)) return formulas.latrine;
  if (/place/i.test(key)) return formulas.place;
  if (/manuel|^-Mathématique|^-Français/i.test(key)) return formulas.manual;
  if (/caisse/i.test(key)) return formulas.cash;
  if (/2km/i.test(key)) return formulas.distance;
  if (/5km/i.test(key)) return formulas.distance5;
  if (/déscolarisés/i.test(key)) return formulas.children;
  return undefined;
}

export function IndicatorFormula({ children, formulaKey }: { children: ReactNode; formulaKey?: string }) {
  const { cycle, scope } = useContext(Context);
  const [open, setOpen] = useState(false);
  const label = typeof children === 'string' ? children : 'Indicateur';
  const meta = getFormula(formulaKey ?? label, cycle, scope);
  if (!meta) return <>{children}</>;
  return <>
    <Button type="button" variant="link" title="Voir la fiche de l’indicateur" aria-label={`Voir la formule : ${label}`} className="h-auto min-h-0 max-w-full whitespace-normal p-0 text-left font-[inherit] text-[length:inherit] leading-[inherit] text-inherit print:no-underline" onClick={() => setOpen(true)}>{children}</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[85dvh] max-w-2xl overflow-y-auto">
        <DialogHeader><DialogTitle>{label}</DialogTitle><DialogDescription>Fiche indicateur — {scope === 'ecole' ? 'École' : scope.toUpperCase()} · {cycle === 'college' ? 'Collège' : cycle === 'lycee' ? 'Lycée' : 'Primaire'}</DialogDescription></DialogHeader>
        <dl className="grid gap-2 text-sm text-foreground sm:grid-cols-[10rem_minmax(0,1fr)]">
          <dt className="font-semibold">Définition</dt><dd className="break-words">{meta.definition}</dd>
          <dt className="font-semibold">Formule</dt><dd className="break-words">{meta.formula}</dd>
          <dt className="font-semibold">Données nécessaires</dt><dd className="break-words">{meta.data}</dd>
          <dt className="font-semibold">Source</dt><dd>Données du ministère et références importées du rapport chargé.</dd>
        </dl>
      </DialogContent>
    </Dialog>
  </>;
}