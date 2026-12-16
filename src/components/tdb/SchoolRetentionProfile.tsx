type SchoolCycle = 'primaire' | 'college' | 'lycee';

interface Props {
  entity: any;
  niveau: SchoolCycle;
}

const WIDTH = 520;
const HEIGHT = 330;
const PLOT = { left: 58, right: 486, top: 62, bottom: 264 };

/** Reprend le taux de rétention déjà affiché dans le TDB, classe par classe. */
export function SchoolRetentionProfile({ entity, niveau }: Props) {
  const resources = entity?.ressources || {};
  const grades = niveau === 'primaire'
    ? [['T1', 't1'], ['T2', 't2'], ['T3', 't3'], ['T4', 't4'], ['T5', 't5']]
    : niveau === 'college'
      ? [['T6', 't1'], ['T7', 't2'], ['T8', 't3'], ['T9', 't4']]
      : [['2nde', 't1'], ['1ère', 't2'], ['Tle', 't3']];
  const first = Number(resources.eff_t1);
  const points = grades.map(([label, key], index) => {
    const value = Number(resources[`eff_${key}`]);
    const retention = first > 0 && Number.isFinite(value) ? value / first * 100 : null;
    const x = PLOT.left + index * (PLOT.right - PLOT.left) / (grades.length - 1);
    const y = retention === null ? null : PLOT.bottom - Math.max(0, Math.min(100, retention)) / 100 * (PLOT.bottom - PLOT.top);
    return { label, retention, x, y };
  });
  const validPoints = points.filter((point) => point.y !== null && point.retention !== null);
  const path = validPoints.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ');
  const format = (value: number) => value.toFixed(1).replace('.0', '').replace('.', ',');

  return (
    <div className="tdb-chart" data-testid="school-retention-profile">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="block mx-auto w-full max-w-[520px] h-auto" role="img" aria-label="Profil de rétention de votre établissement">
        <text x={WIDTH / 2} y={28} textAnchor="middle" fontSize={18} fontWeight="600" fill="currentColor">Profil de Rétention</text>
        {[0, 50, 100].map((tick) => {
          const y = PLOT.bottom - tick / 100 * (PLOT.bottom - PLOT.top);
          return <g key={tick}>
            <line x1={PLOT.left} x2={PLOT.right} y1={y} y2={y} stroke="currentColor" opacity={0.16} />
            <text x={PLOT.left - 12} y={y + 4} textAnchor="end" fontSize={11} fill="currentColor">{tick}</text>
          </g>;
        })}
        <line x1={PLOT.left} x2={PLOT.left} y1={PLOT.top} y2={PLOT.bottom} stroke="currentColor" opacity={0.3} />
        <line x1={PLOT.left} x2={PLOT.right} y1={PLOT.bottom} y2={PLOT.bottom} stroke="currentColor" opacity={0.3} />
        {path && <path d={path} fill="none" stroke="hsl(var(--primary))" strokeWidth={2.5} />}
        {points.map((point) => <g key={point.label}>
          <text x={point.x} y={PLOT.bottom + 25} textAnchor="middle" fontSize={12} fill="currentColor">{point.label}</text>
          {point.y !== null && point.retention !== null && <>
            <circle cx={point.x} cy={point.y} r={5} fill="hsl(var(--primary))" />
            <text x={point.x} y={Math.max(PLOT.top + 12, point.y - 12)} textAnchor="middle" fontSize={11} fontWeight="600" fill="currentColor">{format(point.retention)}</text>
          </>}
        </g>)}
        {validPoints.length === 0 && <text x={WIDTH / 2} y={HEIGHT / 2} textAnchor="middle" fontSize={12} fill="currentColor">Données indisponibles</text>}
        <text x={WIDTH / 2} y={HEIGHT - 12} textAnchor="middle" fontSize={11} fill="currentColor">Profil de rétention de votre établissement</text>
      </svg>
    </div>
  );
}

export default SchoolRetentionProfile;
