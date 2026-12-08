import type {
  ColumnProfile,
  ContextDocument,
  DashboardBundle,
  IngestionResult,
  KpiCardSpec,
  ParsedTable,
} from './types';
import { buildSeccDashboard, isSeccDataset } from './seccAdapter';

const PALETTE = ['var(--violet)', 'var(--vermilion)', 'var(--magenta)', 'var(--ink)', 'var(--neutral-data)'];
const STACK_STYLES = [
  { color: 'var(--violet)', text: 'var(--on-violet)' },
  { color: 'var(--vermilion)', text: 'var(--on-vermilion)' },
  { color: 'var(--magenta)', text: 'var(--on-magenta)' },
  { color: 'var(--ink)', text: 'var(--paper)' },
  { color: 'var(--neutral-data)', text: 'var(--ink)' },
];
const SCATTER_SHAPES: Array<{ color: string; shape: 'circle' | 'square' | 'triangle' | 'diamond' | 'hollow' }> = [
  { color: 'var(--violet)', shape: 'circle' },
  { color: 'var(--vermilion)', shape: 'square' },
  { color: 'var(--magenta)', shape: 'triangle' },
  { color: 'var(--ink)', shape: 'diamond' },
  { color: 'var(--ink-3)', shape: 'hollow' },
];

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function fmtNum(n: number, dec = 0): string {
  return new Intl.NumberFormat('en-GB', {
    minimumFractionDigits: dec,
    maximumFractionDigits: dec,
  }).format(n);
}

function truncate(s: string, maxLen: number): string {
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, maxLen - 1).trim()}…` : s;
}

function splitThreeLines(headline: string, maxPerLine = 19): [string, string, string] {
  const words = headline.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 3) {
    return [words[0] || 'Uploaded', words[1] || 'dataset', words[2] || 'overview.'];
  }
  const lines: string[] = ['', '', ''];
  let lineIdx = 0;
  for (const w of words) {
    const candidate = lines[lineIdx] ? `${lines[lineIdx]} ${w}` : w;
    if (lineIdx < 2 && candidate.length > maxPerLine && lines[lineIdx].length > 0) {
      lineIdx++;
      lines[lineIdx] = w;
    } else {
      lines[lineIdx] = candidate;
    }
  }
  return [
    lines[0] || 'Dataset',
    lines[1] || 'structure &',
    lines[2] || 'insights.',
  ];
}

function normalizePercentages(rawCounts: number[]): number[] {
  const total = rawCounts.reduce((a, b) => a + b, 0);
  if (total <= 0) {
    const even = Math.floor(100 / Math.max(1, rawCounts.length));
    const arr = rawCounts.map(() => even);
    if (arr.length > 0) arr[0] += 100 - arr.reduce((a, b) => a + b, 0);
    return arr;
  }
  const exact = rawCounts.map((c) => (c / total) * 100);
  const floored = exact.map((v) => Math.floor(v));
  let rem = 100 - floored.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, idx) => ({ idx, frac: v - floored[idx] }))
    .sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < rem && i < order.length; i++) {
    floored[order[i].idx] += 1;
  }
  return floored;
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function formatCompactMetric(val: number, unitHint: string): { prefix: string; num: number; decimals: number; suffix: string; label: string } {
  const isCurr = ['$', '€', '£', '¥', '₹'].includes(unitHint);
  const prefix = isCurr ? unitHint : '';
  const abs = Math.abs(val);
  if (unitHint === '%') {
    return { prefix: '', num: round1(val), decimals: 1, suffix: '%', label: `${fmtNum(val, 1)}%` };
  }
  if (abs >= 1e12) {
    const scaled = round2(val / 1e12);
    return { prefix, num: scaled, decimals: 2, suffix: 'tn', label: `${prefix}${fmtNum(scaled, 2)}tn` };
  }
  if (abs >= 1e9) {
    const scaled = round2(val / 1e9);
    return { prefix, num: scaled, decimals: 2, suffix: 'bn', label: `${prefix}${fmtNum(scaled, 2)}bn` };
  }
  if (abs >= 1e6) {
    const scaled = round1(val / 1e6);
    return { prefix, num: scaled, decimals: 1, suffix: 'M', label: `${prefix}${fmtNum(scaled, 1)}M` };
  }
  if (abs >= 1e4) {
    const scaled = round1(val / 1e3);
    return { prefix, num: scaled, decimals: 1, suffix: 'k', label: `${prefix}${fmtNum(scaled, 1)}k` };
  }
  const dec = Number.isInteger(val) ? 0 : abs < 10 ? 2 : 1;
  const suffix = !isCurr && unitHint ? ` ${unitHint}` : '';
  return { prefix, num: dec === 0 ? Math.round(val) : round2(val), decimals: dec, suffix, label: `${prefix}${fmtNum(val, dec)}${suffix}` };
}

function pickPrimaryTable(tables: ParsedTable[]): ParsedTable {
  let best = tables[0];
  let bestScore = -1;
  for (const t of tables) {
    const numCols = t.columns.filter((c) => c.type === 'numeric').length;
    const catCols = t.columns.filter((c) => c.type === 'categorical').length;
    const score = Math.log10(t.rowCount + 10) * (numCols * 2 + catCols * 1.5 + 1);
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}

function pickTimeTable(tables: ParsedTable[], fallback: ParsedTable): { table: ParsedTable; timeCol: ColumnProfile | null } {
  for (const t of tables) {
    const yr = t.columns.find((c) => (c.type === 'year' || c.type === 'date') && c.uniqueCount >= 3);
    const num = t.columns.find((c) => c.type === 'numeric');
    if (yr && num) return { table: t, timeCol: yr };
  }
  const yrFallback = fallback.columns.find((c) => c.type === 'year' || c.type === 'date') || null;
  return { table: fallback, timeCol: yrFallback };
}

function pickLikertTable(tables: ParsedTable[]): { table: ParsedTable; cols: ColumnProfile[] } | null {
  for (const t of tables) {
    const lCols = t.columns.filter((c) => c.type === 'likert' && c.likertDist);
    if (lCols.length >= 2) return { table: t, cols: lCols.slice(0, 6) };
  }
  return null;
}

function getCategoricalCols(table: ParsedTable): ColumnProfile[] {
  return table.columns
    .filter((c) => (c.type === 'categorical' || c.type === 'boolean') && c.uniqueCount >= 2 && c.nonNullCount > 0)
    .sort((a, b) => {
      // Prefer cardinality in sweet spot 3..12
      const score = (c: ColumnProfile) => {
        const card = c.uniqueCount;
        const cardScore = card >= 3 && card <= 12 ? 100 - Math.abs(card - 5) * 4 : card <= 25 ? 55 : 20;
        const nameBoost = /(region|country|market|sector|category|segment|tier|department|group|type|status|industry|channel|product)/i.test(c.name) ? 30 : 0;
        return cardScore + nameBoost;
      };
      return score(b) - score(a);
    });
}

function getNumericCols(table: ParsedTable): ColumnProfile[] {
  return table.columns
    .filter((c) => c.type === 'numeric' && c.nonNullCount >= 2 && c.min !== undefined && c.max !== undefined && c.max !== c.min)
    .sort((a, b) => {
      const score = (c: ColumnProfile) => {
        const completeness = c.nonNullCount / Math.max(1, table.rowCount);
        const nameBoost = /(rate|share|score|index|revenue|volume|total|amount|adoption|value|cost|price|growth|margin|pct|percent|kpi)/i.test(c.name) ? 25 : 0;
        return completeness * 50 + nameBoost;
      };
      return score(b) - score(a);
    });
}

function parseSortablePeriod(raw: string): { sortKey: number; label: string; isEst: boolean } {
  const s = raw.trim();
  const isEst = /(e|est|proj|forecast|f)$/i.test(s);
  const yrMatch = s.match(/(19\d{2}|20\d{2})/);
  if (yrMatch) {
    const yr = parseInt(yrMatch[1], 10);
    const qMatch = s.match(/Q([1-4])/i);
    if (qMatch) {
      return { sortKey: yr + (parseInt(qMatch[1], 10) - 1) * 0.25, label: s, isEst };
    }
    const isoMatch = s.match(/^(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?/);
    if (isoMatch) {
      const mo = parseInt(isoMatch[2], 10);
      const day = isoMatch[3] ? parseInt(isoMatch[3], 10) : 1;
      return { sortKey: yr + (mo - 1) / 12 + (day - 1) / 365, label: s.slice(0, 7), isEst };
    }
    return { sortKey: yr, label: s, isEst };
  }
  const ts = Date.parse(s);
  if (!Number.isNaN(ts)) {
    const d = new Date(ts);
    return { sortKey: d.getUTCFullYear() + d.getUTCMonth() / 12, label: s, isEst };
  }
  return { sortKey: 0, label: s, isEst };
}

function buildQuantileBuckets(table: ParsedTable, numCol: ColumnProfile): Array<{ name: string; count: number; rowIndices: number[] }> {
  const vals = table.numericCache[numCol.name] || [];
  const p25 = numCol.p25 ?? numCol.min ?? 0;
  const med = numCol.median ?? numCol.mean ?? 0;
  const p75 = numCol.p75 ?? numCol.max ?? 0;
  const unit = numCol.unitHint === '%' ? '%' : '';
  const pre = ['$', '€', '£'].includes(numCol.unitHint) ? numCol.unitHint : '';

  const b1: number[] = [];
  const b2: number[] = [];
  const b3: number[] = [];
  const b4: number[] = [];

  for (let i = 0; i < table.rowCount; i++) {
    const v = vals[i];
    if (v === null || v === undefined) continue;
    if (v >= p75) b1.push(i);
    else if (v >= med) b2.push(i);
    else if (v >= p25) b3.push(i);
    else b4.push(i);
  }

  return [
    { name: `Top quartile (≥${pre}${fmtNum(p75, p75 < 10 ? 1 : 0)}${unit})`, count: b1.length, rowIndices: b1 },
    { name: `Upper-mid (${pre}${fmtNum(med, med < 10 ? 1 : 0)}–${fmtNum(p75, p75 < 10 ? 1 : 0)}${unit})`, count: b2.length, rowIndices: b2 },
    { name: `Lower-mid (${pre}${fmtNum(p25, p25 < 10 ? 1 : 0)}–${fmtNum(med, med < 10 ? 1 : 0)}${unit})`, count: b3.length, rowIndices: b3 },
    { name: `Bottom quartile (<${pre}${fmtNum(p25, p25 < 10 ? 1 : 0)}${unit})`, count: b4.length, rowIndices: b4 },
  ].filter((b) => b.count > 0);
}

function topCategoriesWithOther(
  table: ParsedTable,
  colName: string,
  maxBuckets = 4
): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (let i = 0; i < table.rowCount; i++) {
    const raw = (table.rows[i][colName] || '').trim() || 'Unspecified';
    counts.set(raw, (counts.get(raw) || 0) + 1);
  }
  const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  if (sorted.length <= maxBuckets) {
    return sorted.map(([name, count]) => ({ name, count }));
  }
  const top = sorted.slice(0, maxBuckets - 1).map(([name, count]) => ({ name, count }));
  const otherCount = sorted.slice(maxBuckets - 1).reduce((acc, [, c]) => acc + c, 0);
  if (otherCount > 0) top.push({ name: 'Other', count: otherCount });
  return top;
}

function allocateUnitSquares(groups: Array<{ name: string; count: number }>, renderSquares: number): Array<{ name: string; count: number; squares: number }> {
  const total = groups.reduce((acc, g) => acc + g.count, 0) || 1;
  const exact = groups.map((g) => (g.count / total) * renderSquares);
  const sq = exact.map((v, i) => (groups[i].count > 0 ? Math.max(1, Math.floor(v)) : 0));
  let diff = renderSquares - sq.reduce((a, b) => a + b, 0);

  if (diff > 0) {
    const order = exact.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac);
    for (let k = 0; k < diff; k++) {
      sq[order[k % order.length].i] += 1;
    }
  } else if (diff < 0) {
    const order = sq.map((v, i) => ({ i, v })).sort((a, b) => b.v - a.v);
    let idx = 0;
    while (diff < 0 && idx < order.length * 4) {
      const target = order[idx % order.length].i;
      if (sq[target] > 1) {
        sq[target] -= 1;
        diff++;
      }
      idx++;
    }
  }

  return groups.map((g, i) => ({ name: g.name, count: g.count, squares: sq[i] }));
}

function computePearson(xs: number[], ys: number[]): number {
  const n = xs.length;
  if (n < 3) return 0;
  let sx = 0, sy = 0;
  for (let i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; }
  const mx = sx / n, my = sy / n;
  let num = 0, dx2 = 0, dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const den = Math.sqrt(dx2 * dy2);
  return den > 1e-9 ? num / den : 0;
}

function niceCeil(val: number): number {
  if (val <= 0) return 100;
  const mag = Math.pow(10, Math.floor(Math.log10(val)));
  const norm = val / mag;
  if (norm <= 1.2) return 1.2 * mag;
  if (norm <= 1.5) return 1.5 * mag;
  if (norm <= 2) return 2 * mag;
  if (norm <= 2.5) return 2.5 * mag;
  if (norm <= 5) return 5 * mag;
  if (norm <= 7.5) return 7.5 * mag;
  return 10 * mag;
}

export interface CompactAnalysisPayload {
  datasetSummary: {
    fileCount: number;
    tableCount: number;
    contextDocCount: number;
    totalRecords: number;
    totalColumns: number;
    uploadedFiles: string[];
    tables: Array<{
      name: string;
      rows: number;
      columns: Array<{
        name: string;
        type: string;
        unique: number;
        unit: string;
        min?: number;
        max?: number;
        mean?: number;
        median?: number;
        topValues: Array<{ value: string; share: number }>;
      }>;
    }>;
    relationships: IngestionResult['relationships'];
    reconciledControlTotals?: Record<string, number>;
    analyticalConstraints?: string[];
  };
  contextDocuments: Array<{
    fileName: string;
    titleHint: string;
    wordCount: number;
    excerpt: string;
  }>;
  computedCharts: {
    kpis: Array<{ label: string; value: string; caption: string }>;
    s01Groupings: { dim1: string; dim2: string; dim3: string; topGroups: Array<{ name: string; count: number }> };
    s02Stacked: Array<{ name: string; pct: number }>;
    s02Table: Array<{ group: string; n: number; share: number; metric: number }>;
    s03Dumbbell: { periodA: string; periodB: string; unit: string; items: Array<{ item: string; a: number; b: number; delta: number }> };
    s04Bars: { labels: string[]; regions: Record<string, { n: number; values: number[] }> };
    s05Timeline: { unit: string; points: Array<{ label: string; value: number }>; milestones: Array<{ date: string; title: string }> };
    s06Columns: { series: string[]; periods: Array<{ year: string; total: number; est: boolean }> };
    s07Heatmap: { rowLabel: string; cols: string[]; topRows: Array<{ sector: string; overall: number }> };
    s08Waffle: { labels: string[]; all: { verified: number; estimated: number; none: number } };
    s08Likert: Array<{ text: string; netPositive: number; netNegative: number }>;
    s09Scatter: { xLabel: string; yLabel: string; slope: number; r2: number; nPoints: number; sectors: string[] };
    s10Index: { entityLabel: string; totalEntities: number; topEntities: string[] };
  };
}

export function buildDashboardFromIngestion(ingestion: IngestionResult): {
  bundle: DashboardBundle;
  geminiPayload: CompactAnalysisPayload;
} {
  if (isSeccDataset(ingestion)) {
    return buildSeccDashboard(ingestion);
  }

  const primary = pickPrimaryTable(ingestion.tables);
  const { table: timeTable, timeCol } = pickTimeTable(ingestion.tables, primary);
  const likertMatch = pickLikertTable(ingestion.tables);

  const catCols = getCategoricalCols(primary);
  const numCols = getNumericCols(primary);
  const primaryCat = catCols[0] || null;
  const secondCat = catCols[1] || null;
  const thirdCat = catCols[2] || null;

  const primaryNum = numCols[0] || null;
  const secondNum = numCols[1] || null;
  const thirdNum = numCols[2] || null;

  const mainContext: ContextDocument | null = ingestion.contextDocs[0] || null;
  const datasetTitle = mainContext?.titleHint || primary.tableName || 'Uploaded Dataset';
  const sourceLabel =
    ingestion.tables.length === 1
      ? `Source: ${primary.fileName} (n = ${fmtNum(primary.rowCount)})`
      : `Source: ${ingestion.tables.length} uploaded tables (n = ${fmtNum(ingestion.totalRecords)} total records)`;

  // ------------------------------------------------------------------
  // 1. SECTION 01: Hero Unit Matrix
  // ------------------------------------------------------------------
  const totalRows = primary.rowCount;
  const renderSquares = totalRows <= 480 ? totalRows : 400;
  const recordsPerSquare = totalRows / Math.max(1, renderSquares);

  const rawDim1 = primaryCat
    ? topCategoriesWithOther(primary, primaryCat.name, 4)
    : primaryNum
      ? buildQuantileBuckets(primary, primaryNum).map((b) => ({ name: b.name, count: b.count }))
      : [{ name: 'All records', count: totalRows }];

  const rawDim2 = secondCat
    ? topCategoriesWithOther(primary, secondCat.name, 4)
    : primaryNum
      ? buildQuantileBuckets(primary, primaryNum).map((b) => ({ name: b.name, count: b.count }))
      : rawDim1;

  const rawDim3 = thirdCat
    ? topCategoriesWithOther(primary, thirdCat.name, 4)
    : secondNum
      ? buildQuantileBuckets(primary, secondNum).map((b) => ({ name: b.name, count: b.count }))
      : rawDim2;

  const dim1Label = primaryCat ? primaryCat.cleanName : primaryNum ? `${primaryNum.cleanName} Tier` : 'Group';
  const dim2Label = secondCat ? secondCat.cleanName : primaryNum ? `${primaryNum.cleanName} Quartile` : 'Tier';
  const dim3Label = thirdCat ? thirdCat.cleanName : secondNum ? `${secondNum.cleanName} Band` : 'Segment';

  const matrixDim1 = allocateUnitSquares(rawDim1, renderSquares);
  const matrixDim2 = allocateUnitSquares(rawDim2, renderSquares);
  const matrixDim3 = allocateUnitSquares(rawDim3, renderSquares);

  // ------------------------------------------------------------------
  // 2. SECTION 02: 100% Stacked Bar + Sortable Group Breakdown Table
  // ------------------------------------------------------------------
  const stackSource = secondCat ? topCategoriesWithOther(primary, secondCat.name, 5) : rawDim1.slice(0, 5);
  const stackColLabel = secondCat ? secondCat.cleanName : dim1Label;
  const stackPcts = normalizePercentages(stackSource.map((s) => s.count));
  const sampleFunction = stackSource.map((s, idx) => ({
    name: truncate(s.name, 26),
    value: stackPcts[idx],
    color: STACK_STYLES[idx % STACK_STYLES.length].color,
    text: STACK_STYLES[idx % STACK_STYLES.length].text,
  }));

  // Group breakdown table aligned with Dim1 (so row hover cross-highlights Section 01!)
  const dim1MetricBuckets = new Map<string, { n: number; vals: number[] }>();
  const dim1Names = new Set(matrixDim1.map((g) => g.name));
  const hasOtherDim1 = dim1Names.has('Other');
  for (let i = 0; i < totalRows; i++) {
    const rawVal = primaryCat ? ((primary.rows[i][primaryCat.name] || '').trim() || 'Unspecified') : 'All records';
    const key = dim1Names.has(rawVal) ? rawVal : hasOtherDim1 ? 'Other' : matrixDim1[0]?.name || 'All records';
    let entry = dim1MetricBuckets.get(key);
    if (!entry) {
      entry = { n: 0, vals: [] };
      dim1MetricBuckets.set(key, entry);
    }
    entry.n++;
    if (primaryNum) {
      const nv = primary.numericCache[primaryNum.name][i];
      if (nv !== null) entry.vals.push(nv);
    }
  }
  const sampleRegion = matrixDim1.map((g) => {
    const entry = dim1MetricBuckets.get(g.name) || { n: g.count, vals: [] };
    const med = entry.vals.length > 0 ? round1(computeMedian(entry.vals)) : g.count;
    return {
      region: g.name,
      n: g.count,
      share: round1((g.count / Math.max(1, totalRows)) * 100),
      medianBook: med,
    };
  });
  const s02bMetricColLabel = primaryNum
    ? `Median ${primaryNum.cleanName}${primaryNum.unitHint ? ` (${primaryNum.unitHint})` : ''}`
    : 'Count';

  // ------------------------------------------------------------------
  // 3. SECTION 03: Dumbbell Comparison
  // ------------------------------------------------------------------
  let s03PeriodALabel = 'Baseline';
  let s03PeriodBLabel = 'Current';
  let s03Unit = '%';
  let priorities: Array<{ item: string; y2024: number; y2026: number }> = [];

  // Check if there are two time periods in timeTable or two paired numeric columns
  const pairCat = catCols.find((c) => c.uniqueCount >= 3 && c.uniqueCount <= 20) || primaryCat;
  if (timeCol && pairCat && primaryNum && timeTable === primary && timeCol.uniqueCount >= 2) {
    const periodVals = new Map<string, { sortKey: number; label: string }>();
    for (let i = 0; i < primary.rowCount; i++) {
      const raw = (primary.rows[i][timeCol.name] || '').trim();
      if (!raw) continue;
      if (!periodVals.has(raw)) {
        const p = parseSortablePeriod(raw);
        periodVals.set(raw, { sortKey: p.sortKey, label: p.label });
      }
    }
    const sortedPeriods = Array.from(periodVals.entries()).sort((a, b) => a[1].sortKey - b[1].sortKey);
    const firstP = sortedPeriods[0];
    const lastP = sortedPeriods[sortedPeriods.length - 1];
    if (firstP && lastP && firstP[0] !== lastP[0]) {
      s03PeriodALabel = firstP[1].label;
      s03PeriodBLabel = lastP[1].label;
      s03Unit = primaryNum.unitHint || '';
      const catBuckets = new Map<string, { a: number[]; b: number[] }>();
      for (let i = 0; i < primary.rowCount; i++) {
        const pRaw = (primary.rows[i][timeCol.name] || '').trim();
        if (pRaw !== firstP[0] && pRaw !== lastP[0]) continue;
        const cRaw = (primary.rows[i][pairCat.name] || '').trim();
        const nv = primary.numericCache[primaryNum.name][i];
        if (!cRaw || nv === null) continue;
        let b = catBuckets.get(cRaw);
        if (!b) { b = { a: [], b: [] }; catBuckets.set(cRaw, b); }
        if (pRaw === firstP[0]) b.a.push(nv);
        else b.b.push(nv);
      }
      priorities = Array.from(catBuckets.entries())
        .filter(([, b]) => b.a.length > 0 && b.b.length > 0)
        .map(([item, b]) => ({
          item: truncate(item, 28),
          y2024: round1(b.a.reduce((s, v) => s + v, 0) / b.a.length),
          y2026: round1(b.b.reduce((s, v) => s + v, 0) / b.b.length),
        }))
        .sort((a, b) => b.y2026 - a.y2026)
        .slice(0, 8);
    }
  }

  if (priorities.length < 3 && pairCat && primaryNum) {
    // Compare Q1/p25 vs Q3/p75 or Mean vs Top Quartile across top 8 categories of pairCat
    const catGroups = new Map<string, number[]>();
    for (let i = 0; i < primary.rowCount; i++) {
      const cRaw = (primary.rows[i][pairCat.name] || '').trim();
      const nv = primary.numericCache[primaryNum.name][i];
      if (!cRaw || nv === null) continue;
      const arr = catGroups.get(cRaw) || [];
      arr.push(nv);
      catGroups.set(cRaw, arr);
    }
    const overallMean = primaryNum.mean ?? 0;
    s03Unit = primaryNum.unitHint || '';
    if (secondNum && Math.abs((secondNum.max || 1) / Math.max(1e-6, primaryNum.max || 1)) < 5 && Math.abs((secondNum.max || 1) / Math.max(1e-6, primaryNum.max || 1)) > 0.2) {
      // Comparable numeric columns
      s03PeriodALabel = truncate(primaryNum.cleanName, 16);
      s03PeriodBLabel = truncate(secondNum.cleanName, 16);
      const secGroups = new Map<string, number[]>();
      for (let i = 0; i < primary.rowCount; i++) {
        const cRaw = (primary.rows[i][pairCat.name] || '').trim();
        const nv = primary.numericCache[secondNum.name][i];
        if (!cRaw || nv === null) continue;
        const arr = secGroups.get(cRaw) || [];
        arr.push(nv);
        secGroups.set(cRaw, arr);
      }
      priorities = Array.from(catGroups.entries())
        .filter(([k]) => (secGroups.get(k)?.length || 0) > 0)
        .map(([item, arrA]) => {
          const arrB = secGroups.get(item)!;
          return {
            item: truncate(item, 28),
            y2024: round1(arrA.reduce((s, v) => s + v, 0) / arrA.length),
            y2026: round1(arrB.reduce((s, v) => s + v, 0) / arrB.length),
          };
        })
        .sort((a, b) => b.y2026 - a.y2026)
        .slice(0, 8);
    } else {
      s03PeriodALabel = 'Overall avg';
      s03PeriodBLabel = 'Group avg';
      priorities = Array.from(catGroups.entries())
        .map(([item, arr]) => ({
          item: truncate(item, 28),
          y2024: round1(overallMean),
          y2026: round1(arr.reduce((s, v) => s + v, 0) / arr.length),
        }))
        .sort((a, b) => b.y2026 - a.y2026)
        .slice(0, 8);
    }
  }

  if (priorities.length < 2) {
    // Fallback: compare top numeric columns' median vs p75 normalized or direct
    s03PeriodALabel = 'Median';
    s03PeriodBLabel = 'Top quartile';
    s03Unit = primaryNum?.unitHint || '';
    priorities = numCols.slice(0, 8).map((c) => ({
      item: truncate(c.cleanName, 28),
      y2024: round1(c.median ?? c.mean ?? 0),
      y2026: round1(c.p75 ?? c.max ?? 0),
    }));
  }

  const s03MaxRaw = Math.max(10, ...priorities.flatMap((p) => [Math.abs(p.y2024), Math.abs(p.y2026)]));
  const s03MaxVal = s03Unit === '%' && s03MaxRaw <= 100 ? Math.min(100, Math.ceil(s03MaxRaw / 10) * 10 + 10) : niceCeil(s03MaxRaw * 1.12);

  // ------------------------------------------------------------------
  // 4. SECTION 04: Filtered Rotated-Numeral KPI Bars (3-way breakdown by filter)
  // ------------------------------------------------------------------
  const threeWayCol = catCols.find((c) => c !== primaryCat && c.uniqueCount === 3);
  let rlLabels: [string, string, string] = ['High tier', 'Mid tier', 'Lower tier'];
  const classifyRow3Way = (idx: number): 0 | 1 | 2 => {
    if (threeWayCol) {
      const top3 = threeWayCol.topValues.slice(0, 3).map((v) => v.value);
      const val = (primary.rows[idx][threeWayCol.name] || '').trim();
      if (val === top3[0]) return 0;
      if (val === top3[1]) return 1;
      return 2;
    }
    if (primaryNum) {
      const v = primary.numericCache[primaryNum.name][idx];
      const p75 = primaryNum.p75 ?? primaryNum.mean ?? 0;
      const p25 = primaryNum.p25 ?? primaryNum.min ?? 0;
      if (v !== null && v >= p75) return 0;
      if (v !== null && v >= p25) return 1;
      return 2;
    }
    return (idx % 3) as 0 | 1 | 2;
  };
  if (threeWayCol) {
    const t3 = threeWayCol.topValues.slice(0, 3).map((v) => truncate(v.value, 18));
    rlLabels = [t3[0] || 'Group A', t3[1] || 'Group B', t3[2] || 'Group C'];
  } else if (primaryNum) {
    rlLabels = [`High ${truncate(primaryNum.cleanName, 14)}`, `Mid ${truncate(primaryNum.cleanName, 14)}`, `Lower ${truncate(primaryNum.cleanName, 14)}`];
  }

  const rlRegions: Record<string, { n: number; values: [number, number, number] }> = {};
  const overallCounts: [number, number, number] = [0, 0, 0];
  const groupCounts = new Map<string, [number, number, number]>();
  const rlFilterNames = matrixDim1.slice(0, 4).map((g) => g.name);
  for (const name of rlFilterNames) groupCounts.set(name, [0, 0, 0]);

  for (let i = 0; i < totalRows; i++) {
    const bucket = classifyRow3Way(i);
    overallCounts[bucket]++;
    if (primaryCat) {
      const gRaw = (primary.rows[i][primaryCat.name] || '').trim() || 'Unspecified';
      const target = groupCounts.has(gRaw) ? gRaw : groupCounts.has('Other') ? 'Other' : null;
      if (target) groupCounts.get(target)![bucket]++;
    }
  }

  const overallPcts = normalizePercentages(overallCounts) as [number, number, number];
  rlRegions['All'] = { n: totalRows, values: overallPcts };
  for (const [name, counts] of groupCounts.entries()) {
    const sum = counts[0] + counts[1] + counts[2];
    if (sum > 0) {
      rlRegions[name] = { n: sum, values: normalizePercentages(counts) as [number, number, number] };
    }
  }
  const rlMaxAll = Math.max(40, ...Object.values(rlRegions).flatMap((r) => r.values)) + 4;

  // ------------------------------------------------------------------
  // 5. SECTION 05: Trajectory Line + Milestones
  // ------------------------------------------------------------------
  const timeNumCols = getNumericCols(timeTable);
  const lineMetric = timeNumCols[0] || primaryNum;
  const s05Unit = lineMetric?.unitHint || '';
  let regulationLine: Array<{ year: number; label?: string; value: number }> = [];

  if (timeCol && lineMetric) {
    const periodAgg = new Map<string, { sortKey: number; label: string; sum: number; count: number }>();
    for (let i = 0; i < timeTable.rowCount; i++) {
      const rawP = (timeTable.rows[i][timeCol.name] || '').trim();
      const nv = timeTable.numericCache[lineMetric.name][i];
      if (!rawP || nv === null) continue;
      const parsed = parseSortablePeriod(rawP);
      let entry = periodAgg.get(parsed.label);
      if (!entry) {
        entry = { sortKey: parsed.sortKey, label: parsed.label, sum: 0, count: 0 };
        periodAgg.set(parsed.label, entry);
      }
      entry.sum += nv;
      entry.count++;
    }
    const sorted = Array.from(periodAgg.values()).sort((a, b) => a.sortKey - b.sortKey);
    // Downsample evenly if > 12 periods
    const step = sorted.length > 12 ? Math.ceil(sorted.length / 10) : 1;
    const picked = sorted.filter((_, idx) => idx % step === 0 || idx === sorted.length - 1).slice(0, 12);
    const useAvg = lineMetric.isPercent || picked.some((p) => p.count > 1);
    regulationLine = picked.map((p, idx) => ({
      year: Number.isFinite(p.sortKey) && p.sortKey > 1900 ? Math.round(p.sortKey * 100) / 100 : idx + 1,
      label: p.label,
      value: round1(useAvg ? p.sum / p.count : p.sum),
    }));
  }

  if (regulationLine.length < 2) {
    // Non-temporal progression across top categories or deciles
    const items = sampleRegion.length >= 3
      ? sampleRegion.map((r, i) => ({ year: i + 1, label: truncate(r.region, 12), value: r.medianBook }))
      : priorities.slice(0, 6).map((p, i) => ({ year: i + 1, label: truncate(p.item, 12), value: p.y2026 }));
    regulationLine = items.length >= 2 ? items : [
      { year: 1, label: 'Start', value: round1(primaryNum?.min ?? 0) },
      { year: 2, label: 'Median', value: round1(primaryNum?.median ?? 50) },
      { year: 3, label: 'Peak', value: round1(primaryNum?.max ?? 100) },
    ];
  }

  // Build milestones grounded in context doc dates + trajectory inflection points
  const minX = regulationLine[0].year;
  const maxX = regulationLine[regulationLine.length - 1].year;
  const spanX = Math.max(0.5, maxX - minX);
  const regulationEvents: DashboardBundle['data']['regulationEvents'] = [];

  const ctxDates = ingestion.contextDocs.flatMap((d) => d.detectedDates);
  const matchingCtxDates = ctxDates.filter((d) => d.pos >= minX - 0.5 && d.pos <= maxX + 0.5).slice(0, 5);

  matchingCtxDates.forEach((d, idx) => {
    regulationEvents.push({
      id: `ctx-ev-${idx}`,
      pos: Math.max(minX, Math.min(maxX, d.pos)),
      date: d.date,
      short: truncate(d.snippet.split(/[.,;:—-]/)[0], 18),
      title: truncate(d.snippet.split(/[.!?]/)[0], 68),
      summary: d.snippet,
      why: 'Extracted directly from the uploaded research context document and aligned to the dataset timeline.',
    });
  });

  // Always guarantee at least 4 data-grounded inflection milestones if context had fewer
  if (regulationEvents.length < 4) {
    const firstPt = regulationLine[0];
    const lastPt = regulationLine[regulationLine.length - 1];
    let maxPt = regulationLine[0];
    let biggestJumpIdx = 1;
    let biggestJump = -Infinity;
    for (let i = 0; i < regulationLine.length; i++) {
      if (regulationLine[i].value > maxPt.value) maxPt = regulationLine[i];
      if (i > 0) {
        const diff = regulationLine[i].value - regulationLine[i - 1].value;
        if (diff > biggestJump) {
          biggestJump = diff;
          biggestJumpIdx = i;
        }
      }
    }
    const candidates = [
      {
        id: 'ev-start',
        pos: firstPt.year,
        date: firstPt.label || String(firstPt.year),
        short: 'Baseline',
        title: `Opening ${lineMetric?.cleanName || 'metric'} baseline (${fmtNum(firstPt.value, 1)}${s05Unit})`,
        summary: `The series opens at ${fmtNum(firstPt.value, 1)}${s05Unit} in ${firstPt.label || firstPt.year}, establishing the starting benchmark for the uploaded dataset.`,
        why: `Computed programmatically from ${timeTable.fileName}.`,
      },
      {
        id: 'ev-jump',
        pos: regulationLine[Math.min(biggestJumpIdx, regulationLine.length - 1)].year,
        date: regulationLine[Math.min(biggestJumpIdx, regulationLine.length - 1)].label || String(regulationLine[Math.min(biggestJumpIdx, regulationLine.length - 1)].year),
        short: 'Largest shift',
        title: `Sharpest step change (${biggestJump >= 0 ? '+' : '−'}${fmtNum(Math.abs(biggestJump), 1)}${s05Unit})`,
        summary: `The single steepest period-to-period movement occurs at ${regulationLine[Math.min(biggestJumpIdx, regulationLine.length - 1)].label || ''}, shifting to ${fmtNum(regulationLine[Math.min(biggestJumpIdx, regulationLine.length - 1)].value, 1)}${s05Unit}.`,
        why: 'Identifies the primary inflection point across the observed sequence.',
      },
      {
        id: 'ev-peak',
        pos: maxPt.year,
        date: maxPt.label || String(maxPt.year),
        short: 'Series peak',
        title: `Peak ${lineMetric?.cleanName || 'metric'} reached (${fmtNum(maxPt.value, 1)}${s05Unit})`,
        summary: `Observed values peak at ${fmtNum(maxPt.value, 1)}${s05Unit} in ${maxPt.label || maxPt.year}.`,
        why: 'Marks the upper bound of performance across all records in this view.',
      },
      {
        id: 'ev-latest',
        pos: lastPt.year,
        date: lastPt.label || String(lastPt.year),
        short: 'Latest reading',
        title: `Closing observation at ${fmtNum(lastPt.value, 1)}${s05Unit}`,
        summary: `Across the full span, ${lineMetric?.cleanName || 'the primary indicator'} moved by ${lastPt.value - firstPt.value >= 0 ? '+' : '−'}${fmtNum(Math.abs(lastPt.value - firstPt.value), 1)}${s05Unit} from start to finish.`,
        why: 'Anchors the closing value reflected in the overview KPI strip.',
      },
    ];
    for (const c of candidates) {
      if (!regulationEvents.some((e) => Math.abs(e.pos - c.pos) < spanX * 0.05 && e.short === c.short)) {
        regulationEvents.push(c);
      }
    }
  }
  regulationEvents.sort((a, b) => a.pos - b.pos);

  // ------------------------------------------------------------------
  // 6. SECTION 06: Scrollytelling Stacked Columns
  // ------------------------------------------------------------------
  const volSeriesColors = ['var(--violet)', 'var(--vermilion)', 'var(--magenta)', 'var(--ink)'];
  const volMetric = timeNumCols.find((c) => !c.isPercent) || lineMetric;
  const volCatCols = getCategoricalCols(timeTable);
  const stackDim = volCatCols[0] || primaryCat;

  let volSeries: Array<{ key: string; label: string; color: string }> = [];
  let volYears: Array<Record<string, any> & { year: string; total: number; est: boolean }> = [];
  let s06UnitPrefix = volMetric && ['$', '€', '£'].includes(volMetric.unitHint) ? volMetric.unitHint : '';
  let s06UnitSuffix = volMetric && !s06UnitPrefix && volMetric.unitHint ? volMetric.unitHint : '';

  if (timeCol && stackDim && timeCol.uniqueCount >= 2) {
    const topSeriesVals = topCategoriesWithOther(timeTable, stackDim.name, 4);
    volSeries = topSeriesVals.map((s, idx) => ({
      key: `s${idx}`,
      label: truncate(s.name, 22),
      color: volSeriesColors[idx % volSeriesColors.length],
    }));
    const keyMap = new Map(topSeriesVals.map((s, idx) => [s.name, `s${idx}`]));
    const hasOther = keyMap.has('Other');

    const byPeriod = new Map<string, { sortKey: number; label: string; est: boolean; vals: Record<string, number> }>();
    for (let i = 0; i < timeTable.rowCount; i++) {
      const rawP = (timeTable.rows[i][timeCol.name] || '').trim();
      if (!rawP) continue;
      const pInfo = parseSortablePeriod(rawP);
      let rowObj = byPeriod.get(pInfo.label);
      if (!rowObj) {
        const initVals: Record<string, number> = {};
        volSeries.forEach((s) => { initVals[s.key] = 0; });
        rowObj = { sortKey: pInfo.sortKey, label: pInfo.label, est: pInfo.isEst, vals: initVals };
        byPeriod.set(pInfo.label, rowObj);
      }
      const rawC = (timeTable.rows[i][stackDim.name] || '').trim() || 'Unspecified';
      const sk = keyMap.get(rawC) || (hasOther ? 's3' : volSeries[0]?.key || 's0');
      const nv = volMetric ? (timeTable.numericCache[volMetric.name][i] ?? 0) : 1;
      rowObj.vals[sk] = (rowObj.vals[sk] || 0) + Math.max(0, nv);
    }

    const sortedPeriods = Array.from(byPeriod.values()).sort((a, b) => a.sortKey - b.sortKey);
    const step = sortedPeriods.length > 8 ? Math.ceil(sortedPeriods.length / 8) : 1;
    const picked = sortedPeriods.filter((_, idx) => idx % step === 0 || idx === sortedPeriods.length - 1).slice(0, 8);

    volYears = picked.map((p) => {
      const entry: Record<string, any> = { year: p.label, est: p.est };
      let total = 0;
      volSeries.forEach((s) => {
        const v = round1(p.vals[s.key] || 0);
        entry[s.key] = v;
        total += v;
      });
      entry.total = round1(total);
      return entry as any;
    });
  } else if (primaryCat && numCols.length >= 2) {
    // Non-temporal: top 6-8 groups of primaryCat stacked by up to 4 numeric columns (or secondCat counts)
    const stackedCols = secondCat
      ? topCategoriesWithOther(primary, secondCat.name, 4)
      : numCols.slice(0, 4).map((c) => ({ name: c.cleanName, count: 0 }));

    if (secondCat) {
      volSeries = stackedCols.map((s, idx) => ({
        key: `s${idx}`,
        label: truncate(s.name, 22),
        color: volSeriesColors[idx % volSeriesColors.length],
      }));
      const keyMap = new Map(stackedCols.map((s, idx) => [s.name, `s${idx}`]));
      const hasOther = keyMap.has('Other');
      const topGroups = topCategoriesWithOther(primary, primaryCat.name, 8).filter((g) => g.name !== 'Other').slice(0, 7);
      const groupSet = new Set(topGroups.map((g) => g.name));
      const agg = new Map<string, Record<string, number>>();
      topGroups.forEach((g) => {
        const o: Record<string, number> = {};
        volSeries.forEach((s) => { o[s.key] = 0; });
        agg.set(g.name, o);
      });
      for (let i = 0; i < primary.rowCount; i++) {
        const g = (primary.rows[i][primaryCat.name] || '').trim();
        if (!groupSet.has(g)) continue;
        const c = (primary.rows[i][secondCat.name] || '').trim() || 'Unspecified';
        const sk = keyMap.get(c) || (hasOther ? volSeries[volSeries.length - 1].key : volSeries[0].key);
        const nv = volMetric ? Math.max(0, primary.numericCache[volMetric.name][i] ?? 0) : 1;
        agg.get(g)![sk] += nv;
      }
      volYears = topGroups.map((g) => {
        const vals = agg.get(g.name)!;
        const entry: Record<string, any> = { year: truncate(g.name, 10), est: false };
        let total = 0;
        volSeries.forEach((s) => {
          const v = round1(vals[s.key]);
          entry[s.key] = v;
          total += v;
        });
        entry.total = round1(total);
        return entry as any;
      });
    } else {
      const pickedCols = numCols.slice(0, 4);
      volSeries = pickedCols.map((c, idx) => ({
        key: `s${idx}`,
        label: truncate(c.cleanName, 22),
        color: volSeriesColors[idx % volSeriesColors.length],
      }));
      const topGroups = topCategoriesWithOther(primary, primaryCat.name, 7);
      volYears = topGroups.map((g) => {
        const entry: Record<string, any> = { year: truncate(g.name, 10), est: false };
        let total = 0;
        pickedCols.forEach((c, idx) => {
          let sum = 0;
          for (let i = 0; i < primary.rowCount; i++) {
            if ((primary.rows[i][primaryCat.name] || '').trim() === g.name) {
              sum += Math.max(0, primary.numericCache[c.name][i] ?? 0);
            }
          }
          const v = round1(sum);
          entry[`s${idx}`] = v;
          total += v;
        });
        entry.total = round1(total);
        return entry as any;
      });
    }
  } else {
    // Minimal fallback using primary quantiles
    volSeries = [{ key: 's0', label: primaryNum?.cleanName || 'Records', color: 'var(--violet)' }];
    volYears = matrixDim1.map((g) => ({ year: truncate(g.name, 10), s0: g.count, total: g.count, est: false }));
    s06UnitPrefix = '';
    s06UnitSuffix = '';
  }

  // Scale down huge volume numbers to readable units (k / M / bn) so labels stay crisp
  const maxVolTotal = Math.max(1, ...volYears.map((y) => y.total));
  let volDivisor = 1;
  if (maxVolTotal >= 1e9) {
    volDivisor = 1e9;
    s06UnitSuffix = 'bn';
  } else if (maxVolTotal >= 1e6) {
    volDivisor = 1e6;
    s06UnitSuffix = 'M';
  } else if (maxVolTotal >= 1e4) {
    volDivisor = 1e3;
    s06UnitSuffix = 'k';
  }
  if (volDivisor > 1) {
    volYears = volYears.map((y) => {
      const next: Record<string, any> = { year: y.year, est: y.est };
      let sum = 0;
      volSeries.forEach((s) => {
        const scaled = round1((y[s.key] || 0) / volDivisor);
        next[s.key] = scaled;
        sum += scaled;
      });
      next.total = round1(sum);
      return next as any;
    });
  }

  const s06StepKeys: [string, string, string] = [
    volSeries[0]?.key || 's0',
    volSeries[Math.min(2, volSeries.length - 1)]?.key || volSeries[0]?.key || 's0',
    '__all__',
  ];

  // ------------------------------------------------------------------
  // 7. SECTION 07: Interactive Heatmap (Up to 10 rows x up to 4 cols + Overall)
  // ------------------------------------------------------------------
  const hmRowCol = catCols.find((c) => c !== primaryCat && c.uniqueCount >= 3) || secondCat || primaryCat;
  const hmColDim = primaryCat && primaryCat !== hmRowCol ? primaryCat : thirdCat;
  let exposureCols: string[] = [];
  let exposureRows: Array<{ sector: string; vals: number[] }> = [];
  let s07RowHeader = hmRowCol ? hmRowCol.cleanName : 'Category';
  let s07Unit = primaryNum?.unitHint || '%';

  if (hmRowCol && hmColDim && primaryNum) {
    const colNames = topCategoriesWithOther(primary, hmColDim.name, 4).filter((c) => c.name !== 'Other').slice(0, 4).map((c) => c.name);
    const rowNames = topCategoriesWithOther(primary, hmRowCol.name, 10).filter((r) => r.name !== 'Other').slice(0, 10).map((r) => r.name);
    exposureCols = [...colNames, 'Overall'];

    const cellSums = new Map<string, { sum: number; count: number }>();
    for (let i = 0; i < primary.rowCount; i++) {
      const rName = (primary.rows[i][hmRowCol.name] || '').trim();
      const cName = (primary.rows[i][hmColDim.name] || '').trim();
      const nv = primary.numericCache[primaryNum.name][i];
      if (nv === null || !rowNames.includes(rName)) continue;
      const gKey = `${rName}::Overall`;
      const gCur = cellSums.get(gKey) || { sum: 0, count: 0 };
      gCur.sum += nv; gCur.count++;
      cellSums.set(gKey, gCur);

      if (colNames.includes(cName)) {
        const key = `${rName}::${cName}`;
        const cur = cellSums.get(key) || { sum: 0, count: 0 };
        cur.sum += nv; cur.count++;
        cellSums.set(key, cur);
      }
    }

    exposureRows = rowNames.map((rn) => {
      const vals = exposureCols.map((cn) => {
        const entry = cellSums.get(`${rn}::${cn}`);
        return entry && entry.count > 0 ? Math.round(entry.sum / entry.count) : 0;
      });
      return { sector: truncate(rn, 28), vals };
    }).sort((a, b) => b.vals[b.vals.length - 1] - a.vals[a.vals.length - 1]);
  } else if (hmRowCol && numCols.length >= 2) {
    const pickedCols = numCols.slice(0, 4);
    exposureCols = [...pickedCols.map((c) => truncate(c.cleanName, 16)), 'Average'];
    const rowNames = topCategoriesWithOther(primary, hmRowCol.name, 10).slice(0, 10).map((r) => r.name);
    s07Unit = pickedCols[0].unitHint || '';
    exposureRows = rowNames.map((rn) => {
      const colVals = pickedCols.map((c) => {
        let sum = 0, cnt = 0;
        for (let i = 0; i < primary.rowCount; i++) {
          if ((primary.rows[i][hmRowCol.name] || '').trim() === rn) {
            const v = primary.numericCache[c.name][i];
            if (v !== null) { sum += v; cnt++; }
          }
        }
        return cnt > 0 ? Math.round(sum / cnt) : 0;
      });
      const avg = Math.round(colVals.reduce((a, b) => a + b, 0) / Math.max(1, colVals.length));
      return { sector: truncate(rn, 28), vals: [...colVals, avg] };
    });
  } else {
    // Share-of-row contingency matrix
    exposureCols = ['Count', 'Share (%)'];
    s07Unit = '%';
    exposureRows = matrixDim1.map((g) => ({
      sector: truncate(g.name, 28),
      vals: [g.count, Math.round((g.count / Math.max(1, totalRows)) * 100)],
    }));
  }

  const allHmVals = exposureRows.flatMap((r) => r.vals);
  const s07MaxScale = Math.max(10, ...allHmVals);

  // ------------------------------------------------------------------
  // 8. SECTION 08: 10x10 Waffle Lattice + Diverging Likert Bars
  // ------------------------------------------------------------------
  const waffleSegCol = secondCat || primaryCat;
  const waffleSegNames = waffleSegCol
    ? topCategoriesWithOther(primary, waffleSegCol.name, 3).filter((x) => x.name !== 'Other').slice(0, 3).map((x) => x.name)
    : [];
  const waffle: Record<string, { verified: number; estimated: number; none: number }> = {};

  const s08aLabels: [string, string, string] = threeWayCol
    ? rlLabels
    : primaryNum
      ? ['Top quartile', 'Middle half', 'Bottom quartile']
      : ['Primary', 'Secondary', 'Other'];

  const computeWaffleSplit = (rowPredicate: (i: number) => boolean) => {
    const counts: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < totalRows; i++) {
      if (!rowPredicate(i)) continue;
      counts[classifyRow3Way(i)]++;
    }
    const [a, b, c] = normalizePercentages(counts);
    return { verified: a, estimated: b, none: c };
  };

  waffle['All'] = computeWaffleSplit(() => true);
  for (const seg of waffleSegNames) {
    waffle[truncate(seg, 18)] = computeWaffleSplit((i) => (primary.rows[i][waffleSegCol!.name] || '').trim() === seg);
  }

  // Section 08B: Diverging Likert
  let likert: Array<{ id: number; text: string; vals: [number, number, number, number, number] }> = [];
  let s08bScaleLabels: [string, string, string, string, string] = [
    'Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree',
  ];

  if (likertMatch) {
    likert = likertMatch.cols.map((col, idx) => ({
      id: idx + 1,
      text: col.cleanName,
      vals: col.likertDist!,
    }));
  } else {
    // Programmatically compute 5-band distribution across top 5 numeric columns
    s08bScaleLabels = ['Very low', 'Low', 'Moderate', 'High', 'Very high'];
    const targetNums = numCols.slice(0, 5);
    likert = targetNums.map((c, idx) => {
      const vals = primary.numericCache[c.name].filter((v): v is number => v !== null);
      const min = c.min ?? 0;
      const max = c.max ?? 1;
      const span = max - min || 1;
      const bins = [0, 0, 0, 0, 0];
      for (const v of vals) {
        const b = Math.min(4, Math.max(0, Math.floor(((v - min) / span) * 5)));
        bins[b]++;
      }
      const pcts = normalizePercentages(bins) as [number, number, number, number, number];
      return {
        id: idx + 1,
        text: `${c.cleanName} distribution (${fmtNum(min, min < 10 ? 1 : 0)}–${fmtNum(max, max < 10 ? 1 : 0)}${c.unitHint ? ` ${c.unitHint}` : ''})`,
        vals: pcts,
      };
    });
    if (likert.length === 0) {
      likert = [{ id: 1, text: `${primary.tableName} overall distribution`, vals: [10, 20, 40, 20, 10] }];
    }
  }

  // ------------------------------------------------------------------
  // 9. SECTION 09: Scatter Plot + Live OLS Linear Regression
  // ------------------------------------------------------------------
  let bestX = numCols[0] || null;
  let bestY = numCols[1] || numCols[0] || null;
  let bestAbsR = -1;

  const candidateNums = numCols.slice(0, 8);
  for (let a = 0; a < candidateNums.length; a++) {
    for (let b = a + 1; b < candidateNums.length; b++) {
      const cA = candidateNums[a];
      const cB = candidateNums[b];
      const xs: number[] = [];
      const ys: number[] = [];
      const step = Math.max(1, Math.floor(primary.rowCount / 2000));
      for (let i = 0; i < primary.rowCount; i += step) {
        const xv = primary.numericCache[cA.name][i];
        const yv = primary.numericCache[cB.name][i];
        if (xv !== null && yv !== null) { xs.push(xv); ys.push(yv); }
      }
      if (xs.length >= 6) {
        const r = Math.abs(computePearson(xs, ys));
        if (r > bestAbsR) {
          bestAbsR = r;
          bestX = cA;
          bestY = cB;
        }
      }
    }
  }

  const scatterCatCol = primaryCat || secondCat;
  const scatterCatTop = scatterCatCol
    ? topCategoriesWithOther(primary, scatterCatCol.name, 5).map((g) => g.name)
    : ['All records'];

  const pricingSectors = scatterCatTop.slice(0, 5).map((name, idx) => ({
    name: truncate(name, 20),
    color: SCATTER_SHAPES[idx % SCATTER_SHAPES.length].color,
    shape: SCATTER_SHAPES[idx % SCATTER_SHAPES.length].shape,
  }));
  const sectorLabelMap = new Map(scatterCatTop.slice(0, 5).map((raw, idx) => [raw, pricingSectors[idx].name]));
  const hasOtherSector = sectorLabelMap.has('Other');

  const rawPoints: Array<{ id: number; label: string; sector: string; score: number; bps: number }> = [];
  const labelCol = primary.columns.find((c) => c.type === 'text' || c.type === 'id' || c.type === 'categorical');
  if (bestX && bestY) {
    const maxPts = 120;
    const stride = primary.rowCount > maxPts ? primary.rowCount / maxPts : 1;
    let idCounter = 1;
    for (let k = 0; k < Math.min(primary.rowCount, maxPts); k++) {
      const rowIdx = Math.min(primary.rowCount - 1, Math.floor(k * stride));
      const xv = primary.numericCache[bestX.name][rowIdx];
      const yv = primary.numericCache[bestY.name][rowIdx];
      if (xv === null || yv === null) continue;
      const rawSec = scatterCatCol ? ((primary.rows[rowIdx][scatterCatCol.name] || '').trim() || 'Unspecified') : 'All records';
      const secName = sectorLabelMap.get(rawSec) || (hasOtherSector ? 'Other' : pricingSectors[0].name);
      const ptLabel = labelCol ? truncate((primary.rows[rowIdx][labelCol.name] || `Record ${rowIdx + 1}`).trim(), 24) : `Record ${rowIdx + 1}`;
      rawPoints.push({ id: idCounter++, label: ptLabel, sector: secName, score: round2(xv), bps: round2(yv) });
    }
  }
  if (rawPoints.length < 3) {
    sampleRegion.forEach((r, idx) => {
      rawPoints.push({
        id: idx + 1,
        label: r.region,
        sector: pricingSectors[idx % pricingSectors.length].name,
        score: r.share,
        bps: r.medianBook,
      });
    });
  }

  const allX = rawPoints.map((p) => p.score);
  const allY = rawPoints.map((p) => p.bps);
  const rawXMin = Math.min(...allX, 0);
  const rawXMax = Math.max(...allX, 10);
  const rawYMin = Math.min(...allY);
  const rawYMax = Math.max(...allY);
  const xPad = (rawXMax - rawXMin || 10) * 0.08;
  const yPad = (rawYMax - rawYMin || 10) * 0.12;
  const s09XMin = Math.floor((rawXMin >= 0 ? Math.max(0, rawXMin - xPad) : rawXMin - xPad));
  const s09XMax = Math.ceil(rawXMax + xPad);
  const s09YMin = Math.floor(rawYMin - yPad);
  const s09YMax = Math.ceil(rawYMax + yPad);

  // Compute OLS summary for Gemini payload
  const nPts = rawPoints.length;
  const mx = allX.reduce((a, b) => a + b, 0) / Math.max(1, nPts);
  const my = allY.reduce((a, b) => a + b, 0) / Math.max(1, nPts);
  let sxy = 0, sxx = 0, ssTot = 0, ssRes = 0;
  for (const p of rawPoints) {
    sxy += (p.score - mx) * (p.bps - my);
    sxx += (p.score - mx) ** 2;
  }
  const olsSlope = sxx > 1e-9 ? sxy / sxx : 0;
  const olsInt = my - olsSlope * mx;
  for (const p of rawPoints) {
    ssRes += (p.bps - (olsSlope * p.score + olsInt)) ** 2;
    ssTot += (p.bps - my) ** 2;
  }
  const olsR2 = ssTot > 1e-9 ? Math.max(0, 1 - ssRes / ssTot) : 0;

  // ------------------------------------------------------------------
  // 10. SECTION 10: Compact 3-Bar Outlook + Full-Width Searchable Index Table
  // ------------------------------------------------------------------
  const outlookBars = {
    maxAll: Math.max(40, ...overallPcts) + 4,
    labels: rlLabels,
    colors: ['var(--vermilion)', 'var(--violet)', 'var(--magenta)'] as [string, string, string],
    values: overallPcts,
  };

  // Pick entity table (prefer dedicated medium entity table if uploaded, else aggregate/sample primary)
  const entityCol =
    primary.columns.find((c) => /(market|country|company|org|entity|product|account|city|state|name|title|customer|item)/i.test(c.name) && c.uniqueCount >= 3) ||
    catCols.find((c) => c.uniqueCount >= 4 && c.uniqueCount <= 250) ||
    primaryCat;

  const groupCol = catCols.find((c) => c !== entityCol && c.uniqueCount >= 2 && c.uniqueCount <= 12) || primaryCat;
  const tableMetricCols = numCols.slice(0, 3);
  const s10bEntityLabel = entityCol ? entityCol.cleanName : 'Record';
  const s10bGroupLabel = groupCol ? groupCol.cleanName : 'Group';

  let markets: Array<Record<string, any>> = [];
  if (entityCol && primary.rowCount > entityCol.uniqueCount && entityCol.uniqueCount <= 250) {
    // Aggregate records by entity!
    const byEnt = new Map<string, {
      entity: string;
      groupFreq: Map<string, number>;
      n: number;
      m0: number[];
      m1: number[];
      m2: number[];
      timeSeries: Map<number, number[]>;
    }>();
    for (let i = 0; i < primary.rowCount; i++) {
      const eName = (primary.rows[i][entityCol.name] || '').trim();
      if (!eName) continue;
      let rec = byEnt.get(eName);
      if (!rec) {
        rec = { entity: eName, groupFreq: new Map(), n: 0, m0: [], m1: [], m2: [], timeSeries: new Map() };
        byEnt.set(eName, rec);
      }
      rec.n++;
      if (groupCol) {
        const gVal = (primary.rows[i][groupCol.name] || '').trim() || 'Other';
        rec.groupFreq.set(gVal, (rec.groupFreq.get(gVal) || 0) + 1);
      }
      if (tableMetricCols[0]) {
        const v = primary.numericCache[tableMetricCols[0].name][i];
        if (v !== null) {
          rec.m0.push(v);
          if (timeCol && timeTable === primary) {
            const pKey = parseSortablePeriod((primary.rows[i][timeCol.name] || '').trim()).sortKey;
            const arr = rec.timeSeries.get(pKey) || [];
            arr.push(v);
            rec.timeSeries.set(pKey, arr);
          }
        }
      }
      if (tableMetricCols[1]) {
        const v = primary.numericCache[tableMetricCols[1].name][i];
        if (v !== null) rec.m1.push(v);
      }
      if (tableMetricCols[2]) {
        const v = primary.numericCache[tableMetricCols[2].name][i];
        if (v !== null) rec.m2.push(v);
      }
    }

    markets = Array.from(byEnt.values()).map((rec) => {
      const topGrp = Array.from(rec.groupFreq.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] || 'All';
      const avg = (arr: number[]) => (arr.length > 0 ? round1(arr.reduce((a, b) => a + b, 0) / arr.length) : 0);
      const m0Val = avg(rec.m0);
      const m1Val = avg(rec.m1);
      const m2Val = avg(rec.m2);

      let trend: number[] = [];
      if (rec.timeSeries.size >= 2) {
        trend = Array.from(rec.timeSeries.entries())
          .sort((a, b) => a[0] - b[0])
          .slice(-8)
          .map(([, arr]) => round1(arr.reduce((a, b) => a + b, 0) / arr.length));
      } else if (rec.m0.length >= 3) {
        const step = Math.max(1, Math.floor(rec.m0.length / 6));
        trend = rec.m0.filter((_, idx) => idx % step === 0).slice(0, 6);
      } else {
        trend = [m0Val, m1Val || m0Val, m2Val || m0Val];
      }
      const delta = trend.length >= 2 ? round1(trend[trend.length - 1] - trend[0]) : 0;

      return {
        market: rec.entity,
        region: topGrp,
        n: rec.n,
        m0: m0Val,
        m1: m1Val,
        m2: m2Val,
        delta,
        trend,
      };
    }).sort((a, b) => b.m0 - a.m0 || b.n - a.n).slice(0, 200);
  } else {
    // Direct rows (up to 200)
    const slice = primary.rows.slice(0, 200);
    markets = slice.map((r, idx) => {
      const eName = entityCol ? (r[entityCol.name] || `Row ${idx + 1}`).trim() : `Row ${idx + 1}`;
      const gVal = groupCol ? (r[groupCol.name] || 'All').trim() : 'All';
      const m0Val = tableMetricCols[0] ? round1(primary.numericCache[tableMetricCols[0].name][idx] ?? 0) : idx + 1;
      const m1Val = tableMetricCols[1] ? round1(primary.numericCache[tableMetricCols[1].name][idx] ?? 0) : 0;
      const m2Val = tableMetricCols[2] ? round1(primary.numericCache[tableMetricCols[2].name][idx] ?? 0) : 0;
      const trend = tableMetricCols.map((c) => round1(primary.numericCache[c.name][idx] ?? 0));
      return {
        market: eName,
        region: gVal,
        n: 1,
        m0: m0Val,
        m1: m1Val,
        m2: m2Val,
        delta: tableMetricCols.length >= 2 ? round1(m1Val - m0Val) : 0,
        trend: trend.length >= 2 ? trend : [0, m0Val],
      };
    });
  }

  const m0Max = Math.max(1, ...markets.map((m) => Math.abs(m.m0)));
  const m1Max = Math.max(1, ...markets.map((m) => Math.abs(m.m1)));

  const s10bCols: DashboardBundle['chartMeta']['s10bCols'] = [
    { key: 'market', label: s10bEntityLabel, num: false },
    { key: 'region', label: s10bGroupLabel, num: false },
    { key: 'n', label: 'Records', num: true, decimals: 0 },
  ];
  if (tableMetricCols[0]) {
    s10bCols.push({
      key: 'm0',
      label: `${tableMetricCols[0].cleanName}${tableMetricCols[0].unitHint ? ` (${tableMetricCols[0].unitHint})` : ''}`,
      num: true,
      barMax: m0Max,
      decimals: tableMetricCols[0].isPercent || m0Max < 100 ? 1 : 0,
    });
  }
  if (tableMetricCols[1]) {
    s10bCols.push({
      key: 'm1',
      label: `${tableMetricCols[1].cleanName}${tableMetricCols[1].unitHint ? ` (${tableMetricCols[1].unitHint})` : ''}`,
      num: true,
      barMax: m1Max,
      decimals: tableMetricCols[1].isPercent || m1Max < 100 ? 1 : 0,
    });
  }
  if (tableMetricCols[2]) {
    s10bCols.push({
      key: 'm2',
      label: `${tableMetricCols[2].cleanName}${tableMetricCols[2].unitHint ? ` (${tableMetricCols[2].unitHint})` : ''}`,
      num: true,
      decimals: 1,
    });
  }
  s10bCols.push({ key: 'delta', label: 'Δ Spread', num: true, decimals: 1, isDelta: true });
  s10bCols.push({ key: 'trend', label: timeCol ? 'Trend' : 'Profile', num: false, nosort: true });

  const marketRegions = ['All', ...Array.from(new Set(markets.map((m) => m.region))).slice(0, 5)];

  // ------------------------------------------------------------------
  // 11. Headline KPI Strip (4 KPIs strictly computed from real data)
  // ------------------------------------------------------------------
  const kpi3Metric = numCols.find((c) => !c.isPercent) || primaryNum;
  const kpi3Fmt = kpi3Metric
    ? formatCompactMetric(kpi3Metric.sum ?? kpi3Metric.mean ?? 0, kpi3Metric.unitHint)
    : { prefix: '', num: ingestion.totalColumns, decimals: 0, suffix: '', label: String(ingestion.totalColumns) };

  const rateCol = numCols.find((c) => c.isPercent) || primaryNum;
  const kpi4Val = rateCol ? round1(rateCol.mean ?? 0) : round1(sampleRegion[0]?.share ?? 0);
  const kpi4Suffix = rateCol ? (rateCol.unitHint === '%' ? '%' : rateCol.unitHint ? ` ${rateCol.unitHint}` : '') : '%';
  const kpi4Prefix = rateCol && ['$', '€', '£'].includes(rateCol.unitHint) ? rateCol.unitHint : '';
  const lineDiff = regulationLine.length >= 2 ? round1(regulationLine[regulationLine.length - 1].value - regulationLine[0].value) : null;

  const kpis: KpiCardSpec[] = [
    {
      displayPrefix: '',
      countUpValue: ingestion.totalRecords,
      decimals: 0,
      displaySuffix: '',
      ariaLabel: fmtNum(ingestion.totalRecords),
      caption: `total records processed programmatically across ${ingestion.tables.length} CSV table${ingestion.tables.length === 1 ? '' : 's'}`,
    },
    {
      displayPrefix: '',
      countUpValue: entityCol ? entityCol.uniqueCount : primary.columnCount,
      decimals: 0,
      displaySuffix: '',
      ariaLabel: fmtNum(entityCol ? entityCol.uniqueCount : primary.columnCount),
      caption: entityCol
        ? `distinct ${entityCol.cleanName.toLowerCase()} entities indexed across ${dim1Label.toLowerCase()} groups`
        : `structured columns profiled in ${primary.tableName}`,
    },
    {
      displayPrefix: kpi3Fmt.prefix,
      countUpValue: kpi3Fmt.num,
      decimals: kpi3Fmt.decimals,
      displaySuffix: kpi3Fmt.suffix,
      ariaLabel: kpi3Fmt.label,
      caption: kpi3Metric
        ? `cumulative ${kpi3Metric.cleanName.toLowerCase()} across ${fmtNum(kpi3Metric.nonNullCount)} valid observations`
        : `total profiled schema attributes across uploaded files`,
    },
    {
      displayPrefix: kpi4Prefix,
      countUpValue: kpi4Val,
      decimals: 1,
      displaySuffix: kpi4Suffix,
      ariaLabel: `${kpi4Prefix}${fmtNum(kpi4Val, 1)}${kpi4Suffix}`,
      caption: rateCol
        ? `mean ${rateCol.cleanName.toLowerCase()} (median: ${fmtNum(rateCol.median ?? kpi4Val, 1)}${kpi4Suffix})`
        : `leading ${dim1Label.toLowerCase()} share in uploaded dataset`,
      delta: lineDiff !== null
        ? `${lineDiff >= 0 ? '↑' : '↓'} ${fmtNum(Math.abs(lineDiff), 1)}${s05Unit ? ` ${s05Unit}` : ''}`
        : undefined,
    },
  ];

  // Programmatic editorial defaults (never copy context document prose verbatim onto the dashboard)
  const methodSummary = mainContext
    ? `Analyzed ${primary.tableName} (${fmtNum(primary.rowCount)} rows, ${primary.columnCount} columns) alongside ${ingestion.tables.length - 1} supporting table(s) and research guidance from ${mainContext.fileName} (${fmtNum(mainContext.wordCount)} words).`
    : `Programmatically ingested ${fmtNum(primary.rowCount)} primary records in ${primary.tableName} across ${ingestion.tables.length} dataset table(s) and ${ingestion.totalColumns} profiled columns${ingestion.relationships.length > 0 ? `, verifying ${ingestion.relationships.length} cross-table relationship(s)` : ''}.`;

  const topGroup = sampleRegion[0];
  const topStack = sampleFunction[0];
  const topDumb = priorities[0];
  const topHm = exposureRows[0];

  const bundle: DashboardBundle = {
    isCustom: true,
    sourceLabel,
    mastheadBrand: 'folio',
    mastheadTitle: truncate(datasetTitle, 32),
    mastheadYear: String(new Date().getFullYear()),
    mastheadMeta: `Uploaded Dataset · ${ingestion.tables.length} CSV${ingestion.tables.length === 1 ? '' : 's'}${ingestion.contextDocs.length > 0 ? ` · ${ingestion.contextDocs.length} Context Doc` : ''} · ${fmtNum(ingestion.totalRecords)} Records`,
    kpis,
    sections: [
      { id: 's01', num: '01', short: 'Overview', folioL: '002', folioR: '003' },
      { id: 's02', num: '02', short: truncate(stackColLabel, 14), folioL: '010', folioR: '011' },
      { id: 's03', num: '03', short: 'Comparison', folioL: '018', folioR: '019' },
      { id: 's04', num: '04', short: 'KPI Split', folioL: '026', folioR: '027' },
      { id: 's05', num: '05', short: timeCol ? 'Trajectory' : 'Progression', folioL: '034', folioR: '035' },
      { id: 's06', num: '06', short: truncate(volMetric?.cleanName || 'Volume', 14), folioL: '042', folioR: '043' },
      { id: 's07', num: '07', short: 'Matrix', folioL: '050', folioR: '051' },
      { id: 's08', num: '08', short: likertMatch ? 'Sentiment' : 'Distribution', folioL: '058', folioR: '059' },
      { id: 's09', num: '09', short: 'Correlation', folioL: '066', folioR: '067' },
      { id: 's10', num: '10', short: 'Data Index', folioL: '074', folioR: '075' },
    ],
    copy: {
      s01: {
        kicker: '01 — Overview',
        headlineLines: splitThreeLines(`${truncate(datasetTitle, 44)}`),
        lede: methodSummary,
        bodyCol1: [],
        bodyCol2: [],
      },
      s02: {
        kicker: `02 — ${stackColLabel} & ${dim1Label}`,
        headlineLines: splitThreeLines(`${topStack?.name || 'Primary'} leads ${stackColLabel.toLowerCase()} at ${topStack?.value ?? 0}%`),
        bodyCol1: [
          `This spread combines a 100 % composition bar for ${stackColLabel} with a sortable summary breakdown across ${dim1Label}. Hovering or focusing any row cross-highlights matching units in the Section 01 matrix above.`,
          `${topStack?.name || 'The largest segment'} accounts for ${topStack?.value ?? 0} % of the ${fmtNum(totalRows)} records in ${primary.tableName}.`,
        ],
        bodyCol2: [
          `Across ${dim1Label}, ${topGroup?.region || 'the top group'} contributes ${fmtNum(topGroup?.n ?? 0)} records (${fmtNum(topGroup?.share ?? 0, 1)} % of total) with a median ${primaryNum?.cleanName.toLowerCase() || 'count'} of ${fmtNum(topGroup?.medianBook ?? 0, 1)}.`,
          `Every visual figure remains paired with an expandable HTML data table for verification and keyboard access.`,
        ],
      },
      s03: {
        kicker: `03 — ${s03PeriodALabel} vs ${s03PeriodBLabel}`,
        headlineLines: splitThreeLines(`Comparing ${s03PeriodALabel} against ${s03PeriodBLabel}`),
        bodyCol1: [
          `This dumbbell comparison tracks ${priorities.length} leading categories between ${s03PeriodALabel} (hollow marker) and ${s03PeriodBLabel} (filled marker).`,
          `${topDumb?.item || 'The top category'} leads at ${fmtNum(topDumb?.y2026 ?? 0, 1)}${s03Unit}, representing a shift of ${((topDumb?.y2026 ?? 0) - (topDumb?.y2024 ?? 0)) >= 0 ? '+' : '−'}${fmtNum(Math.abs((topDumb?.y2026 ?? 0) - (topDumb?.y2024 ?? 0)), 1)}${s03Unit}.`,
        ],
        bodyCol2: [
          `Positive shifts render in primary accent ink while negative movements highlight in signal vermilion for immediate scanning.`,
          `Use the segmented controls opposite to re-sort by ${s03PeriodBLabel}, net delta, or ${s03PeriodALabel}.`,
        ],
      },
      s04: {
        kicker: `04 — ${dim1Label} KPI breakdown`,
        headlineLines: splitThreeLines(`Tiered distribution across ${dim1Label.toLowerCase()}`),
        bodyCol1: [
          `Filter the vertical KPI bars across ${dim1Label} to compare how ${rlLabels[0]}, ${rlLabels[1]}, and ${rlLabels[2]} shift by group.`,
          `Overall (n = ${fmtNum(totalRows)}), ${overallPcts[1]} % sit in ${rlLabels[1]}, ${overallPcts[0]} % in ${rlLabels[0]}, and ${overallPcts[2]} % in ${rlLabels[2]}.`,
        ],
        bodyCol2: [
          `Selecting any group filter animates bar heights, rolling rotated numerals, and the synchronized headline stat callout together.`,
          `All bar values are computed directly from the ${fmtNum(totalRows)} ingested records with zero client-side sampling.`,
        ],
      },
      s05: {
        kicker: `05 — ${timeCol ? 'Chronological trajectory' : 'Ordered progression'}`,
        headlineLines: splitThreeLines(`${lineMetric?.cleanName || 'Headline metric'} trajectory & milestones`),
        bodyCol1: [
          `Tracking ${lineMetric?.cleanName || 'the primary metric'} across ${regulationLine.length} intervals from ${regulationLine[0]?.label || regulationLine[0]?.year} (${fmtNum(regulationLine[0]?.value ?? 0, 1)}${s05Unit}) to ${regulationLine[regulationLine.length - 1]?.label || regulationLine[regulationLine.length - 1]?.year} (${fmtNum(regulationLine[regulationLine.length - 1]?.value ?? 0, 1)}${s05Unit}).`,
          `The SVG path draws progressively as you scroll into view while remaining paired to the milestone track directly below.`,
        ],
        bodyCol2: [
          `Select any milestone marker—or step through using Left and Right arrow keys—to inspect key inflection points and context document annotations.`,
          `${ingestion.contextDocs.length > 0 ? `Methodology context from ${mainContext?.fileName} has been aligned with the series timeline.` : 'Milestones reflect programmatically detected baseline, peak, and inflection intervals.'}`,
        ],
      },
      s06: {
        kicker: `06 — Stacked ${volMetric?.cleanName || 'volume'}`,
        headlineLines: splitThreeLines(`Composition across ${volYears.length} observed intervals`),
        lede: `Stacked column breakdown across ${volSeries.length} active series totaling ${s06UnitPrefix}${fmtNum(volYears[volYears.length - 1]?.total ?? 0, 1)}${s06UnitSuffix} in the latest interval.`,
        bodyCol1: [],
        bodyCol2: [],
        steps: [
          {
            micro: 'Step 01 · Primary series focus',
            tabLabel: truncate(volSeries[0]?.label || 'Series 1', 14),
            title: `${volSeries[0]?.label || 'Leading series'} anchors total mix`,
            body: `Step 01 isolates ${volSeries[0]?.label || 'Series 1'}, moving from ${s06UnitPrefix}${fmtNum(volYears[0]?.[volSeries[0]?.key] ?? 0, 1)}${s06UnitSuffix} in ${volYears[0]?.year || 'start'} to ${s06UnitPrefix}${fmtNum(volYears[volYears.length - 1]?.[volSeries[0]?.key] ?? 0, 1)}${s06UnitSuffix} in ${volYears[volYears.length - 1]?.year || 'latest'}.`,
          },
          {
            micro: 'Step 02 · Secondary contributor',
            tabLabel: truncate(volSeries[Math.min(2, volSeries.length - 1)]?.label || 'Series 2', 14),
            title: `${volSeries[Math.min(2, volSeries.length - 1)]?.label || 'Secondary series'} comparative trajectory`,
            body: `Step 02 highlights ${volSeries[Math.min(2, volSeries.length - 1)]?.label || 'the comparative series'} across all ${volYears.length} columns so structural mix shifts stand out cleanly.`,
          },
          {
            micro: 'Step 03 · Full composition',
            tabLabel: 'Full stack',
            title: `Combined total across all ${volSeries.length} series`,
            body: `Step 03 restores all ${volSeries.length} series in full colour. Toggle individual chips or switch between Absolute and Share of total views opposite.`,
          },
        ],
      },
      s07: {
        kicker: `07 — Cross-tabulated matrix`,
        headlineLines: splitThreeLines(`${s07RowHeader} intensity matrix`),
        bodyCol1: [
          `This ${exposureRows.length}×${exposureCols.length} matrix cross-tabulates ${s07RowHeader} against ${hmColDim ? hmColDim.cleanName : 'key metrics'}, led by ${topHm?.sector || 'the top category'} (${topHm?.vals[topHm.vals.length - 1] ?? 0}${s07Unit}).`,
        ],
        bodyCol2: [
          `Click any column header to sort live, hover for row/column crosshairs, or drag the threshold slider to isolate cells above your cutoff.`,
        ],
      },
      s08: {
        kicker: `08 — ${likertMatch ? 'Coverage & sentiment' : 'Proportions & distributions'}`,
        headlineLines: splitThreeLines(`Parts-of-a-whole and 5-band spread`),
        bodyCol1: [
          `The 10×10 waffle lattice breaks ${fmtNum(totalRows)} records into 100 proportional units: ${waffle['All'].verified} % ${s08aLabels[0].toLowerCase()}, ${waffle['All'].estimated} % ${s08aLabels[1].toLowerCase()}, and ${waffle['All'].none} % ${s08aLabels[2].toLowerCase()}.`,
          `Switch between ${waffleSegCol ? waffleSegCol.cleanName.toLowerCase() : 'segment'} filters opposite to watch the waffle cells and rotated stat update live.`,
        ],
        bodyCol2: [
          `Below the waffle, diverging 5-point stacked bars display ${likertMatch ? 'survey sentiment responses' : 'quintile distributions across key numeric indicators'} centred around the middle band.`,
          `Reorder items by net upper-band share using the sort controls.`,
        ],
        waffleSubCaption: `in 100 records fall into ${s08aLabels[0].toLowerCase()}`,
        summaryStats: [
          { value: `${waffle['All'].verified} %`, label: `classified as ${s08aLabels[0].toLowerCase()} across all records` },
          { value: `${waffle['All'].estimated} %`, label: `classified as ${s08aLabels[1].toLowerCase()} across all records` },
          { value: `${likert[0] ? likert[0].vals[3] + likert[0].vals[4] : 0} %`, label: `in upper two bands for ${truncate(likert[0]?.text || 'lead indicator', 32)}` },
        ],
      },
      s09: {
        kicker: '09 — Scatter & OLS regression',
        headlineLines: splitThreeLines(`${bestY?.cleanName || 'Y'} vs ${bestX?.cleanName || 'X'} correlation`),
        bodyCol1: [
          `Plotting ${bestY?.cleanName || 'Y'} against ${bestX?.cleanName || 'X'} across ${rawPoints.length} plotted observations reveals an OLS slope of ${olsSlope < 0 ? '−' : '+'}${fmtNum(Math.abs(olsSlope), 2)} per unit (R² = ${fmtNum(olsR2, 2)}).`,
          `Geometric marker shapes keep all ${pricingSectors.length} ${scatterCatCol?.cleanName.toLowerCase() || 'group'} series distinct without relying on colour alone.`,
        ],
        bodyCol2: [
          `Filter categories or raise the minimum ${bestX?.cleanName.toLowerCase() || 'X'} threshold to watch the OLS trend line, slope, and R² recalculate in real time.`,
          `Keyboard users can focus the scatter plot and move spatially between points using arrow keys.`,
        ],
      },
      s10: {
        kicker: '10 — Searchable data index',
        headlineLines: splitThreeLines(`Filter, sort and export uploaded data`),
        bodyCol1: [
          `The closing spread pairs a three-bar summary split with a full-width searchable index of ${fmtNum(markets.length)} ${s10bEntityLabel.toLowerCase()} entries derived from your uploaded dataset.`,
        ],
        bodyCol2: [
          `Search by keyword, filter by ${s10bGroupLabel.toLowerCase()}, sort any numeric column, and export the active filtered view straight to CSV.`,
        ],
        outlookTitle: `Overall 3-band composition across ${fmtNum(totalRows)} uploaded records…`,
        tableHeading: `Interactive Data Index · ${fmtNum(markets.length)} ${s10bEntityLabel}${markets.length === 1 ? '' : 's'}`,
        searchPlaceholder: `Filter by ${s10bEntityLabel.toLowerCase()}…`,
      },
      colophon: {
        subtitle: `Custom Dataset Analysis · ${fmtNum(ingestion.totalRecords)} Records`,
        aboutTitle: 'Uploaded Dataset Scope',
        aboutBody: `Processed ${ingestion.tables.length} CSV table(s) (${ingestion.tables.map((t) => `${t.fileName}: ${fmtNum(t.rowCount)} rows`).slice(0, 4).join('; ')})${ingestion.relationships.length > 0 ? ` with ${ingestion.relationships.length} detected cross-table link(s).` : '.'}`,
        methodTitle: 'Research Methodology & Context',
        methodBody: methodSummary,
        noteTitle: 'Data Processing Note',
        noteBody: `All charts, KPIs, regression statistics, and tables on this page are computed programmatically in-browser from your uploaded files. Open the Control Panel anytime to replace datasets or restore the default sample.`,
      },
    },
    chartMeta: {
      s01Title: recordsPerSquare > 1
        ? `Unit matrix chart (1 square ≈ ${fmtNum(recordsPerSquare, 1)} records; n = ${fmtNum(totalRows)})`
        : `Unit matrix chart, one square per uploaded record (n = ${fmtNum(totalRows)})`,
      s01UnitNote: recordsPerSquare > 1 ? `1 square ≈ ${fmtNum(recordsPerSquare, 1)} records` : '1 square = 1 record',
      s01ModeLabels: {
        all: 'All',
        region: truncate(dim1Label, 14),
        assetSize: truncate(dim2Label, 14),
        role: truncate(dim3Label, 14),
      },
      s01Caption: `Unit matrix of ${fmtNum(totalRows)} uploaded records in ${primary.tableName}; select a grouping above to animate and disaggregate.`,
      s02aTitle: `Composition by ${stackColLabel} (100% stacked bar)`,
      s02aCaption: `Proportional ${stackColLabel.toLowerCase()} breakdown across ${fmtNum(totalRows)} uploaded records.`,
      s02bTitle: `Sortable ${dim1Label} breakdown`,
      s02bCaption: `${dim1Label} distribution and ${s02bMetricColLabel.toLowerCase()} across ${fmtNum(totalRows)} records; hover rows to highlight Section 01.`,
      s02bMetricColLabel,
      s02bDimColLabel: dim1Label,
      s03Title: `${primaryNum?.cleanName || 'Metric'} comparison across ${pairCat?.cleanName || 'categories'}, ${s03PeriodALabel} vs ${s03PeriodBLabel}`,
      s03Caption: `Animated dumbbell comparison of ${s03PeriodALabel} vs ${s03PeriodBLabel} across ${priorities.length} categories with live sorting.`,
      s03PeriodALabel,
      s03PeriodBLabel,
      s03Unit,
      s03MaxVal,
      s04LeadPrefix: `${primary.tableName} KPI`,
      s04LeadTemplate: `fall in ${rlLabels[1]} for {region}, while ${rlLabels[2]} accounts for {v2}% and ${rlLabels[0]} accounts for {v0}%.`,
      s04Caption: `Animated vertical KPI bars filtered by ${dim1Label} with rolling rotated percentage labels.`,
      s05Title: `${lineMetric?.cleanName || 'Metric'} trajectory paired with milestone markers`,
      s05Caption: `Scroll-scrubbed SVG trajectory of ${lineMetric?.cleanName || 'metric'} paired with keyboard-accessible milestone notes.`,
      s05Unit,
      s05NoteLabel: ingestion.contextDocs.length > 0 ? 'Context note: ' : 'Data note: ',
      s06Caption: `Scrollytelling stacked columns (${s06UnitPrefix || s06UnitSuffix || 'units'}) with toggleable series chips and absolute/share modes.`,
      s06UnitPrefix,
      s06UnitSuffix,
      s06StepKeys,
      s07Caption: `Interactive ${exposureRows.length}×${exposureCols.length} matrix heatmap with column sorting, crosshair focus, and threshold slider.`,
      s07RowHeader,
      s07Unit,
      s07MaxScale,
      s08aTitle: `10×10 proportion waffle chart (${s08aLabels[0]} / ${s08aLabels[1]} / ${s08aLabels[2]})`,
      s08aCaption: `10×10 waffle lattice showing ${s08aLabels.join(', ').toLowerCase()} per 100 uploaded records.`,
      s08aLabels,
      s08bTitle: likertMatch ? 'Diverging Likert sentiment bars' : 'Diverging 5-band indicator distributions',
      s08bCaption: likertMatch
        ? 'Diverging 5-point Likert response bars (%) centred on neutral midpoint.'
        : 'Diverging 5-band distribution bars (%) across top numeric indicators centred on the middle band.',
      s08bScaleLabels,
      s09Title: `${bestY?.cleanName || 'Y'} (y) vs ${bestX?.cleanName || 'X'} (x), ${rawPoints.length} plotted observations`,
      s09Caption: `${bestY?.cleanName || 'Y'} plotted against ${bestX?.cleanName || 'X'} with live OLS regression trend line.`,
      s09XLabel: bestX?.cleanName || 'X Metric',
      s09YLabel: bestY?.cleanName || 'Y Metric',
      s09YUnit: bestY?.unitHint || '',
      s09XMin,
      s09XMax,
      s09YMin,
      s09YMax,
      s10aCaption: `Compact three-bar summary split across ${fmtNum(totalRows)} uploaded records.`,
      s10bEntityLabel,
      s10bGroupLabel,
      s10bCols,
      s10bCsvFileName: `${primary.id}-filtered-export.csv`,
    },
    data: {
      palette: PALETTE,
      heroMatrix: {
        total: totalRows,
        renderSquares,
        recordsPerSquare,
        region: matrixDim1,
        assetSize: matrixDim2,
        role: matrixDim3,
      },
      sampleFunction,
      sampleRegion,
      priorities,
      riskLimits: {
        maxAll: rlMaxAll,
        labels: rlLabels,
        colors: ['var(--violet)', 'var(--vermilion)', 'var(--magenta)'],
        regions: rlRegions,
      },
      regulationLine,
      regulationEvents,
      volume: {
        series: volSeries,
        years: volYears,
      },
      exposure: {
        cols: exposureCols,
        rows: exposureRows,
      },
      waffle,
      likert,
      pricing: {
        sectors: pricingSectors,
        deals: rawPoints,
      },
      outlookBars,
      markets,
      marketRegions,
    },
  };

  // Build compact JSON summary for Gemini synthesis (NO raw record arrays!)
  const geminiPayload: CompactAnalysisPayload = {
    datasetSummary: {
      fileCount: ingestion.totalFilesProcessed,
      tableCount: ingestion.tables.length,
      contextDocCount: ingestion.contextDocs.length,
      totalRecords: ingestion.totalRecords,
      totalColumns: ingestion.totalColumns,
      uploadedFiles: ingestion.uploadedFileNames.slice(0, 15),
      tables: ingestion.tables.slice(0, 8).map((t) => ({
        name: t.tableName,
        rows: t.rowCount,
        columns: t.columns.slice(0, 20).map((c) => ({
          name: c.cleanName,
          type: c.type,
          unique: c.uniqueCount,
          unit: c.unitHint,
          min: c.min !== undefined ? round2(c.min) : undefined,
          max: c.max !== undefined ? round2(c.max) : undefined,
          mean: c.mean !== undefined ? round2(c.mean) : undefined,
          median: c.median !== undefined ? round2(c.median) : undefined,
          topValues: c.topValues.slice(0, 5).map((v) => ({ value: v.value, share: round1(v.share) })),
        })),
      })),
      relationships: ingestion.relationships.slice(0, 8),
    },
    contextDocuments: ingestion.contextDocs.slice(0, 4).map((d) => ({
      fileName: d.fileName,
      titleHint: d.titleHint,
      wordCount: d.wordCount,
      excerpt: d.rawText.slice(0, 5000),
    })),
    computedCharts: {
      kpis: kpis.map((k, idx) => ({ label: `KPI ${idx + 1}`, value: k.ariaLabel, caption: k.caption })),
      s01Groupings: {
        dim1: dim1Label,
        dim2: dim2Label,
        dim3: dim3Label,
        topGroups: matrixDim1.map((g) => ({ name: g.name, count: g.count })),
      },
      s02Stacked: sampleFunction.map((s) => ({ name: s.name, pct: s.value })),
      s02Table: sampleRegion.map((r) => ({ group: r.region, n: r.n, share: r.share, metric: r.medianBook })),
      s03Dumbbell: {
        periodA: s03PeriodALabel,
        periodB: s03PeriodBLabel,
        unit: s03Unit,
        items: priorities.map((p) => ({ item: p.item, a: p.y2024, b: p.y2026, delta: round1(p.y2026 - p.y2024) })),
      },
      s04Bars: {
        labels: rlLabels,
        regions: rlRegions,
      },
      s05Timeline: {
        unit: s05Unit,
        points: regulationLine.map((p) => ({ label: p.label || String(p.year), value: p.value })),
        milestones: regulationEvents.slice(0, 6).map((e) => ({ date: e.date, title: e.title })),
      },
      s06Columns: {
        series: volSeries.map((s) => s.label),
        periods: volYears.map((y) => ({ year: y.year, total: y.total, est: y.est })),
      },
      s07Heatmap: {
        rowLabel: s07RowHeader,
        cols: exposureCols,
        topRows: exposureRows.slice(0, 5).map((r) => ({ sector: r.sector, overall: r.vals[r.vals.length - 1] })),
      },
      s08Waffle: { labels: s08aLabels, all: waffle['All'] },
      s08Likert: likert.map((l) => ({ text: l.text, netPositive: l.vals[3] + l.vals[4], netNegative: l.vals[0] + l.vals[1] })),
      s09Scatter: {
        xLabel: bestX?.cleanName || 'X',
        yLabel: bestY?.cleanName || 'Y',
        slope: round2(olsSlope),
        r2: round2(olsR2),
        nPoints: rawPoints.length,
        sectors: pricingSectors.map((s) => s.name),
      },
      s10Index: {
        entityLabel: s10bEntityLabel,
        totalEntities: markets.length,
        topEntities: markets.slice(0, 6).map((m) => String(m.market)),
      },
    },
  };

  return { bundle, geminiPayload };
}

export interface GeminiEditorialSynthesis {
  mastheadTitle?: string;
  heroHeadline?: string;
  heroLede?: string;
  kpiCaptions?: string[];
  sections?: Record<
    string,
    {
      headline?: string;
      col1?: string[];
      col2?: string[];
      lede?: string;
    }
  >;
  scrollySteps?: Array<{ title: string; body: string }>;
  methodologySummary?: string;
}

export function mergeEditorialSynthesis(
  bundle: DashboardBundle,
  synthesis: GeminiEditorialSynthesis
): DashboardBundle {
  const next: DashboardBundle = JSON.parse(JSON.stringify(bundle));
  const locked = Boolean(bundle.lockEditorialIdentity);

  if (!locked && synthesis.mastheadTitle && synthesis.mastheadTitle.trim().length > 2) {
    next.mastheadTitle = truncate(synthesis.mastheadTitle.trim(), 34);
  }
  if (!locked && synthesis.heroHeadline && synthesis.heroHeadline.trim().length > 5) {
    next.copy.s01.headlineLines = splitThreeLines(synthesis.heroHeadline.trim(), 20);
  }
  if (synthesis.heroLede && synthesis.heroLede.trim().length > 15) {
    next.copy.s01.lede = synthesis.heroLede.trim();
  }
  if (!locked && Array.isArray(synthesis.kpiCaptions)) {
    synthesis.kpiCaptions.forEach((cap, idx) => {
      if (next.kpis[idx] && typeof cap === 'string' && cap.trim().length > 6) {
        next.kpis[idx].caption = truncate(cap.trim(), 86);
      }
    });
  }

  if (synthesis.sections) {
    const keys = ['s02', 's03', 's04', 's05', 's06', 's07', 's08', 's09', 's10'] as const;
    for (const k of keys) {
      const patch = synthesis.sections[k];
      if (!patch) continue;
      if (patch.headline && patch.headline.trim().length > 5) {
        next.copy[k].headlineLines = splitThreeLines(patch.headline.trim(), 19);
      }
      if (Array.isArray(patch.col1) && patch.col1.length > 0) {
        next.copy[k].bodyCol1 = patch.col1.map((s) => String(s).trim()).filter(Boolean).slice(0, 2);
      }
      if (Array.isArray(patch.col2) && patch.col2.length > 0) {
        next.copy[k].bodyCol2 = patch.col2.map((s) => String(s).trim()).filter(Boolean).slice(0, 2);
      }
      if (k === 's06' && patch.lede && patch.lede.trim().length > 12) {
        next.copy.s06.lede = patch.lede.trim();
      }
    }
  }

  if (Array.isArray(synthesis.scrollySteps)) {
    synthesis.scrollySteps.slice(0, 3).forEach((st, idx) => {
      if (next.copy.s06.steps[idx]) {
        if (st.title?.trim()) next.copy.s06.steps[idx].title = truncate(st.title.trim(), 56);
        if (st.body?.trim()) next.copy.s06.steps[idx].body = st.body.trim();
      }
    });
  }

  if (synthesis.methodologySummary && synthesis.methodologySummary.trim().length > 15) {
    next.copy.colophon.methodBody = synthesis.methodologySummary.trim();
  }

  return next;
}
