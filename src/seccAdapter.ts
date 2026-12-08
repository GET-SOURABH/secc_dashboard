import type {
  ColumnProfile,
  DashboardBundle,
  IngestionResult,
  KpiCardSpec,
  ParsedTable,
  ReconciliationItem,
} from './types';
import type { CompactAnalysisPayload } from './dashboardAdapter';

const PALETTE = ['var(--violet)', 'var(--vermilion)', 'var(--magenta)', 'var(--ink)', 'var(--neutral-data)'];
const SCATTER_SHAPES: Array<{ color: string; shape: 'circle' | 'square' | 'triangle' | 'diamond' | 'hollow' }> = [
  { color: 'var(--violet)', shape: 'circle' },
  { color: 'var(--vermilion)', shape: 'square' },
  { color: 'var(--magenta)', shape: 'triangle' },
  { color: 'var(--ink)', shape: 'diamond' },
  { color: 'var(--ink-3)', shape: 'hollow' },
];

const MAHARASHTRA_REGIONS = [
  'Vidarbha',
  'Marathwada',
  'Western MH',
  'North MH',
  'Konkan',
] as const;

type MaharashtraRegion = (typeof MAHARASHTRA_REGIONS)[number];

const DISTRICT_CANONICAL_AND_REGION: Record<string, { name: string; region: MaharashtraRegion }> = {
  // Konkan
  thane: { name: 'Thane', region: 'Konkan' },
  palghar: { name: 'Palghar', region: 'Konkan' },
  raigad: { name: 'Raigad', region: 'Konkan' },
  raigarh: { name: 'Raigad', region: 'Konkan' },
  ratnagiri: { name: 'Ratnagiri', region: 'Konkan' },
  sindhudurg: { name: 'Sindhudurg', region: 'Konkan' },
  mumbaisuburban: { name: 'Mumbai Suburban', region: 'Konkan' },
  mumbai: { name: 'Mumbai', region: 'Konkan' },
  // Western Maharashtra (Pune Division)
  pune: { name: 'Pune', region: 'Western MH' },
  satara: { name: 'Satara', region: 'Western MH' },
  sangli: { name: 'Sangli', region: 'Western MH' },
  solapur: { name: 'Solapur', region: 'Western MH' },
  sholapur: { name: 'Solapur', region: 'Western MH' },
  kolhapur: { name: 'Kolhapur', region: 'Western MH' },
  // North Maharashtra (Nashik Division)
  nashik: { name: 'Nashik', region: 'North MH' },
  nasik: { name: 'Nashik', region: 'North MH' },
  ahmednagar: { name: 'Ahmednagar', region: 'North MH' },
  ahmadnagar: { name: 'Ahmednagar', region: 'North MH' },
  ahilyanagar: { name: 'Ahmednagar', region: 'North MH' },
  dhule: { name: 'Dhule', region: 'North MH' },
  nandurbar: { name: 'Nandurbar', region: 'North MH' },
  jalgaon: { name: 'Jalgaon', region: 'North MH' },
  // Marathwada (Aurangabad Division)
  aurangabad: { name: 'Aurangabad', region: 'Marathwada' },
  chhatrapatisambhajinagar: { name: 'Aurangabad', region: 'Marathwada' },
  sambhajinagar: { name: 'Aurangabad', region: 'Marathwada' },
  jalna: { name: 'Jalna', region: 'Marathwada' },
  beed: { name: 'Beed', region: 'Marathwada' },
  bid: { name: 'Beed', region: 'Marathwada' },
  latur: { name: 'Latur', region: 'Marathwada' },
  osmanabad: { name: 'Osmanabad', region: 'Marathwada' },
  dharashiv: { name: 'Osmanabad', region: 'Marathwada' },
  nanded: { name: 'Nanded', region: 'Marathwada' },
  parbhani: { name: 'Parbhani', region: 'Marathwada' },
  hingoli: { name: 'Hingoli', region: 'Marathwada' },
  // Vidarbha (Amravati + Nagpur Divisions)
  akola: { name: 'Akola', region: 'Vidarbha' },
  amravati: { name: 'Amravati', region: 'Vidarbha' },
  buldhana: { name: 'Buldhana', region: 'Vidarbha' },
  buldana: { name: 'Buldhana', region: 'Vidarbha' },
  washim: { name: 'Washim', region: 'Vidarbha' },
  yavatmal: { name: 'Yavatmal', region: 'Vidarbha' },
  yeotmal: { name: 'Yavatmal', region: 'Vidarbha' },
  wardha: { name: 'Wardha', region: 'Vidarbha' },
  nagpur: { name: 'Nagpur', region: 'Vidarbha' },
  bhandara: { name: 'Bhandara', region: 'Vidarbha' },
  gondia: { name: 'Gondia', region: 'Vidarbha' },
  gondiya: { name: 'Gondia', region: 'Vidarbha' },
  chandrapur: { name: 'Chandrapur', region: 'Vidarbha' },
  gadchiroli: { name: 'Gadchiroli', region: 'Vidarbha' },
};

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

function normKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function cleanDisplay(raw: string): string {
  const s = raw.trim().replace(/\s+/g, ' ');
  if (!s) return '';
  if (s === s.toUpperCase() && s.length > 3) {
    return s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return s;
}

function resolveDistrictInfo(rawName: string): { key: string; name: string; region: MaharashtraRegion } {
  const cleaned = cleanDisplay(rawName);
  const nk = normKey(cleaned);
  const hit = DISTRICT_CANONICAL_AND_REGION[nk];
  if (hit) {
    return { key: normKey(hit.name), name: hit.name, region: hit.region };
  }
  // Substring fallback (e.g. "District Pune" or "Pune (Rural)")
  for (const [k, info] of Object.entries(DISTRICT_CANONICAL_AND_REGION)) {
    if (k.length >= 4 && nk.includes(k)) {
      return { key: normKey(info.name), name: info.name, region: info.region };
    }
  }
  return { key: nk || 'unknown', name: cleaned || 'Unspecified', region: 'Western MH' };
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
  const rem = 100 - floored.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, idx) => ({ idx, frac: v - floored[idx] }))
    .sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < rem && i < order.length; i++) {
    floored[order[i].idx] += 1;
  }
  return floored;
}

function allocateUnitSquares(
  groups: Array<{ name: string; count: number }>,
  renderSquares: number
): Array<{ name: string; count: number; squares: number }> {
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

function computeOLS(xs: number[], ys: number[]): { slope: number; intercept: number; r2: number; r: number } {
  const n = xs.length;
  if (n < 3) return { slope: 0, intercept: 0, r2: 0, r: 0 };
  let sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i];
    sy += ys[i];
    sxx += xs[i] * xs[i];
    sxy += xs[i] * ys[i];
    syy += ys[i] * ys[i];
  }
  const mx = sx / n;
  const my = sy / n;
  const denX = sxx - n * mx * mx;
  const denY = syy - n * my * my;
  if (denX < 1e-9 || denY < 1e-9) return { slope: 0, intercept: my, r2: 0, r: 0 };
  const slope = (sxy - n * mx * my) / denX;
  const intercept = my - slope * mx;
  const r = (sxy - n * mx * my) / Math.sqrt(denX * denY);
  return { slope, intercept, r2: r * r, r };
}

function isSummaryOrBlankRow(row: Record<string, string>, distCol: string | null, blockCol: string | null, gpCol: string | null): boolean {
  const d = distCol ? (row[distCol] || '').trim() : '';
  const b = blockCol ? (row[blockCol] || '').trim() : '';
  const g = gpCol ? (row[gpCol] || '').trim() : '';
  if (!d && !b && !g) return true;
  if (/^(total|grand\s*total|state\s*total|all\s*districts|maharashtra\s*total|summary)$/i.test(d)) return true;
  if (!b && !g && /total/i.test(d)) return true;
  return false;
}

function findColumnByPatterns(
  table: ParsedTable,
  patterns: RegExp[],
  opts: { numericOnly?: boolean; exclude?: RegExp } = {}
): ColumnProfile | null {
  for (const rx of patterns) {
    const match = table.columns.find((c) => {
      if (opts.numericOnly && c.type !== 'numeric') return false;
      const hay = `${c.name} ${c.cleanName}`.toLowerCase();
      if (opts.exclude && opts.exclude.test(hay)) return false;
      return rx.test(hay);
    });
    if (match) return match;
  }
  return null;
}

function findPrimarySeccTable(tables: ParsedTable[]): ParsedTable {
  const byExactName = tables.find((t) => {
    const leaf = (t.fileName.split('/').pop() || t.fileName).toLowerCase();
    return /^secc[_\s-]*gp[_\s-]*ranking/i.test(leaf) || /secc.*gp.*rank/i.test(leaf);
  });
  if (byExactName) return byExactName;

  const byRole = tables.find((t) => t.role === 'primary-ranking');
  if (byRole) return byRole;

  const byGpScale = tables.find(
    (t) =>
      t.rowCount >= 20000 &&
      t.rowCount <= 35000 &&
      t.headers.some((h) => /gp|panchayat/i.test(h)) &&
      t.headers.some((h) => /dist/i.test(h))
  );
  if (byGpScale) return byGpScale;

  return tables[0];
}

function findCanonicalVillageTable(tables: ParsedTable[], primary: ParsedTable): ParsedTable | null {
  const candidates = tables.filter((t) => {
    if (t.id === primary.id) return false;
    const leaf = (t.fileName.split('/').pop() || t.fileName).toLowerCase();
    const hasVillHeader = t.headers.some((h) => /village|vill_|_vill|habitation/i.test(h));
    const hasVillName = /village|vill_|_vill|habitation/i.test(leaf);
    return (hasVillHeader || hasVillName || t.role === 'village-records') && t.rowCount >= 1000;
  });

  if (candidates.length === 0) return null;

  // Score candidates: prefer canonical SECC village source/master table (not calculation/intermediate)
  // with village identifier/name and district+block hierarchy. Never sum across multiple village tables!
  candidates.sort((a, b) => {
    const score = (t: ParsedTable) => {
      let s = 0;
      const leaf = (t.fileName.split('/').pop() || t.fileName).toLowerCase();
      if (t.role === 'village-records') s += 30;
      if (t.role === 'source-data') s += 20;
      if (t.role === 'calculation') s -= 10;
      if (/secc.*village|village.*secc|village.*master|village.*data|village.*level|village.*raw/i.test(leaf)) s += 25;
      if (t.headers.some((h) => /village[_\s-]*(code|id|name)/i.test(h))) s += 20;
      if (t.headers.some((h) => /dist/i.test(h)) && t.headers.some((h) => /block|taluka/i.test(h))) s += 15;
      // Prefer Maharashtra rural village table scale (35k–45k) over partial subsets
      if (t.rowCount >= 35000 && t.rowCount <= 46000) s += 35;
      return s;
    };
    return score(b) - score(a) || b.rowCount - a.rowCount;
  });

  return candidates[0];
}

function countValidVillageRecords(villageTable: ParsedTable | null): { count: number; source: string } {
  if (!villageTable) return { count: 0, source: 'No village-level table detected' };
  const distCol = findColumnByPatterns(villageTable, [/^dist(rict)?[_\s-]*(name|code)?$/, /district/])?.name || null;
  const blockCol = findColumnByPatterns(villageTable, [/^(block|taluka|tehsil)[_\s-]*(name|code)?$/, /(block|taluka)/])?.name || null;
  const villCol = findColumnByPatterns(villageTable, [/^vill(age)?[_\s-]*(code|id|name)?$/, /village/])?.name || null;

  let validRows = 0;
  for (let i = 0; i < villageTable.rowCount; i++) {
    const row = villageTable.rows[i];
    if (isSummaryOrBlankRow(row, distCol, blockCol, villCol)) continue;
    validRows++;
  }
  return { count: validRows, source: villageTable.fileName };
}

interface IndicatorDef {
  key: string;
  label: string;
  shortLabel: string;
  unit: string;
  isRate: boolean;
  /** Value per valid GP index (0..gpCount-1), normalized to 0..100 when isRate=true */
  values: (number | null)[];
  sourceTable: string;
  /** Whether this indicator is tautologically identical to the outcome (e.g. vulnerability score/rank/at-risk count) */
  isOutcomeProxy: boolean;
}

function extractSocioeconomicIndicators(
  primary: ParsedTable,
  validRowIndices: number[],
  gpCompositeKeys: string[],
  gpCompositeKeyByCode: string[],
  companionTables: ParsedTable[],
  excludedCols: Set<string>
): IndicatorDef[] {
  const indicators: IndicatorDef[] = [];
  const usedNormLabels = new Set<string>();

  const toPctScaleIfProportion = (col: ColumnProfile, rawVals: (number | null)[]): { vals: (number | null)[]; unit: string; isRate: boolean } => {
    const nonNull = rawVals.filter((v): v is number => v !== null);
    if (nonNull.length === 0) return { vals: rawVals, unit: '', isRate: false };
    const maxV = Math.max(...nonNull);
    const minV = Math.min(...nonNull);
    const looksRate =
      col.isPercent ||
      /(rate|pct|percent|share|ratio|prop|proportion|illiterac|literac|deprived|deprivation|landless|casual|labour|labor|sc_st|scst|female|housing|kutcha|kuccha|income|below|poverty|unemploy|out_of_school|attendance|enrol|drop|vuln|index|score)/i.test(
        col.name
      );
    if (looksRate && minV >= 0 && maxV <= 1.0001 && maxV > 0) {
      return {
        vals: rawVals.map((v) => (v !== null ? v * 100 : null)),
        unit: '%',
        isRate: true,
      };
    }
    if (looksRate && minV >= 0 && maxV <= 100.5) {
      return { vals: rawVals, unit: '%', isRate: true };
    }
    return { vals: rawVals, unit: col.unitHint || '', isRate: false };
  };

  const isIdOrAdminOrRank = (name: string): boolean => {
    const l = name.toLowerCase();
    return /^(s_?no|sr_?no|serial|id|code|state|dist|district|block|taluka|tehsil|gp|gram|panchayat|village|lgd|census|rank|percentile|decile|quintile|tier|priority|lat|lon|lng)/i.test(
      l
    ) || /(_code|_id|_rank|_no|serial|lgd)$/i.test(l);
  };

  const isOutcomeColumn = (name: string): boolean => {
    const l = name.toLowerCase();
    return /(dropout|at_risk|atrisk|vuln|risk_score|risk_rate|risk_index|composite_score|final_score|priority|rank|est_children|children_risk|children_at_risk|est_risk)/i.test(
      l
    );
  };

  // 1. Indicators directly inside SECC_GP_Ranking.csv
  for (const col of primary.columns) {
    if (col.type !== 'numeric') continue;
    if (excludedCols.has(col.name) || isIdOrAdminOrRank(col.name)) continue;
    if (col.nonNullCount < validRowIndices.length * 0.4) continue;
    if (col.min === undefined || col.max === undefined || col.max === col.min) continue;

    const raw = validRowIndices.map((rIdx) => primary.numericCache[col.name][rIdx]);
    const scaled = toPctScaleIfProportion(col, raw);
    if (!scaled.isRate) continue;

    const normLbl = normKey(col.cleanName);
    if (usedNormLabels.has(normLbl)) continue;
    usedNormLabels.add(normLbl);

    indicators.push({
      key: `p_${col.name}`,
      label: col.cleanName,
      shortLabel: truncate(col.cleanName.replace(/\b(Percentage|Percent|Pct|Share|Rate|Of|In|Households?|Hh)\b/gi, '').replace(/\s+/g, ' ').trim() || col.cleanName, 18),
      unit: scaled.unit,
      isRate: scaled.isRate,
      values: scaled.vals,
      sourceTable: primary.fileName,
      isOutcomeProxy: isOutcomeColumn(col.name),
    });
  }

  // 2. Enrich from companion GP/village tables strictly via composite administrative key (District + Block + GP)
  // NEVER join on standalone block name or standalone GP code!
  const gpKeyToIndices = new Map<string, number[]>();
  gpCompositeKeys.forEach((k, idx) => {
    if (!k) return;
    const arr = gpKeyToIndices.get(k) || [];
    arr.push(idx);
    gpKeyToIndices.set(k, arr);
  });
  const gpCodeKeyToIndices = new Map<string, number[]>();
  gpCompositeKeyByCode.forEach((k, idx) => {
    if (!k) return;
    const arr = gpCodeKeyToIndices.get(k) || [];
    arr.push(idx);
    gpCodeKeyToIndices.set(k, arr);
  });

  for (const tbl of companionTables) {
    if (tbl.role === 'documentation') continue;
    const dNameCol = findColumnByPatterns(tbl, [/^dist(rict)?[_\s-]*(name)?$/, /district[_\s-]*name/, /district/], { exclude: /code|id/ })?.name || null;
    const dCodeCol = findColumnByPatterns(tbl, [/^dist(rict)?[_\s-]*(code|id)$/])?.name || null;
    const bNameCol = findColumnByPatterns(tbl, [/^(block|taluka|tehsil)[_\s-]*(name)?$/, /(block|taluka)[_\s-]*name/], { exclude: /code|id/ })?.name || null;
    const bCodeCol = findColumnByPatterns(tbl, [/^(block|taluka|tehsil)[_\s-]*(code|id)$/])?.name || null;
    const gNameCol = findColumnByPatterns(tbl, [/^(gp|gram[_\s-]*panchayat)[_\s-]*(name)?$/, /panchayat[_\s-]*name/], { exclude: /code|id/ })?.name || null;
    const gCodeCol = findColumnByPatterns(tbl, [/^(gp|gram[_\s-]*panchayat)[_\s-]*(code|id)$/])?.name || null;

    const canCompositeByName = Boolean(dNameCol && bNameCol && gNameCol);
    const canCompositeByCode = Boolean(dCodeCol && bCodeCol && gCodeCol);
    if (!canCompositeByName && !canCompositeByCode) continue;

    // Candidate rate/socioeconomic numeric columns in companion table
    const rateCols = tbl.columns.filter((c) => {
      if (c.type !== 'numeric') return false;
      if (isIdOrAdminOrRank(c.name)) return false;
      if (c.nonNullCount < tbl.rowCount * 0.4 || c.min === undefined || c.max === undefined || c.max === c.min) return false;
      const looksSocio = /(illiter|liter|edu|school|depriv|landless|labour|labor|casual|agri|sc_st|scst|caste|female|women|housing|kutcha|kuccha|room|income|5000|poor|bpl|asset|toilet|water|electr|pct|percent|rate|share|ratio|index|score)/i.test(
        c.name
      );
      return looksSocio && (c.max <= 100.5 || c.isPercent);
    });
    if (rateCols.length === 0) continue;

    // Map companion rows onto valid GP indices using composite key ONLY
    const rowToGpIndices: number[][] = new Array(tbl.rowCount);
    let matchedRows = 0;
    for (let r = 0; r < tbl.rowCount; r++) {
      const row = tbl.rows[r];
      let targets: number[] | undefined;
      if (canCompositeByCode) {
        const ck = `${normKey(row[dCodeCol!] || '')}||${normKey(row[bCodeCol!] || '')}||${normKey(row[gCodeCol!] || '')}`;
        if (!ck.startsWith('||') && !ck.includes('||||') && !ck.endsWith('||')) {
          targets = gpCodeKeyToIndices.get(ck);
        }
      }
      if (!targets && canCompositeByName) {
        const dInfo = resolveDistrictInfo(row[dNameCol!] || '');
        const nk = `${dInfo.key}||${normKey(row[bNameCol!] || '')}||${normKey(row[gNameCol!] || '')}`;
        targets = gpKeyToIndices.get(nk);
      }
      if (targets && targets.length > 0) {
        rowToGpIndices[r] = targets;
        matchedRows++;
      }
    }

    if (matchedRows < validRowIndices.length * 0.25) continue;

    for (const col of rateCols.slice(0, 8)) {
      const normLbl = normKey(col.cleanName);
      if (usedNormLabels.has(normLbl)) continue;

      const sums = new Float64Array(validRowIndices.length);
      const cnts = new Uint32Array(validRowIndices.length);
      const cache = tbl.numericCache[col.name];
      for (let r = 0; r < tbl.rowCount; r++) {
        const targets = rowToGpIndices[r];
        if (!targets) continue;
        const v = cache[r];
        if (v === null || !Number.isFinite(v)) continue;
        for (const gi of targets) {
          sums[gi] += v;
          cnts[gi]++;
        }
      }
      let populated = 0;
      const gpVals: (number | null)[] = new Array(validRowIndices.length);
      for (let gi = 0; gi < validRowIndices.length; gi++) {
        if (cnts[gi] > 0) {
          gpVals[gi] = sums[gi] / cnts[gi];
          populated++;
        } else {
          gpVals[gi] = null;
        }
      }
      if (populated < validRowIndices.length * 0.35) continue;

      const scaled = toPctScaleIfProportion(col, gpVals);
      if (!scaled.isRate) continue;
      usedNormLabels.add(normLbl);
      indicators.push({
        key: `c_${tbl.id}_${col.name}`,
        label: col.cleanName,
        shortLabel: truncate(col.cleanName.replace(/\b(Percentage|Percent|Pct|Share|Rate|Of|In|Households?|Hh)\b/gi, '').replace(/\s+/g, ' ').trim() || col.cleanName, 18),
        unit: scaled.unit,
        isRate: true,
        values: scaled.vals,
        sourceTable: tbl.fileName,
        isOutcomeProxy: isOutcomeColumn(col.name),
      });
    }
  }

  return indicators;
}

export function isSeccDataset(ingestion: IngestionResult): boolean {
  if (ingestion.isSeccAssessment) return true;
  return ingestion.tables.some((t) => /secc.*gp.*rank|gp_ranking/i.test(t.fileName));
}

export function buildSeccDashboard(ingestion: IngestionResult): {
  bundle: DashboardBundle;
  geminiPayload: CompactAnalysisPayload;
} {
  const primary = findPrimarySeccTable(ingestion.tables);
  const companionTables = ingestion.tables.filter((t) => t.id !== primary.id);
  const villageTable = findCanonicalVillageTable(ingestion.tables, primary);

  // ------------------------------------------------------------------
  // 1. Resolve Primary Administrative & Analytical Columns in SECC_GP_Ranking.csv
  // ------------------------------------------------------------------
  const distNameCol =
    findColumnByPatterns(primary, [
      /^dist(rict)?[_\s-]*name$/,
      /^dist(rict)?$/,
      /district[_\s-]*name/,
      /district/,
    ], { exclude: /code|id|rank|count|total/ }) ||
    findColumnByPatterns(primary, [/dist(rict)?/]);

  const distCodeCol = findColumnByPatterns(primary, [/^dist(rict)?[_\s-]*(code|id)$/]);

  const blockNameCol =
    findColumnByPatterns(primary, [
      /^(block|taluka|tehsil|sub[_\s-]*dist(rict)?)[_\s-]*name$/,
      /^(block|taluka|tehsil)$/,
      /(block|taluka|tehsil)[_\s-]*name/,
      /(block|taluka|tehsil)/,
    ], { exclude: /code|id|rank|count|total/ }) ||
    findColumnByPatterns(primary, [/(block|taluka|tehsil)/]);

  const blockCodeCol = findColumnByPatterns(primary, [/^(block|taluka|tehsil|sub[_\s-]*dist(rict)?)[_\s-]*(code|id)$/]);

  const gpNameCol =
    findColumnByPatterns(primary, [
      /^(gp|gram[_\s-]*panchayat)[_\s-]*name$/,
      /^(gp|gram[_\s-]*panchayat)$/,
      /panchayat[_\s-]*name/,
      /panchayat/,
    ], { exclude: /code|id|rank|priority|tier|count|total/ }) ||
    findColumnByPatterns(primary, [/gp|panchayat/], { exclude: /rank|priority|tier/ });

  const gpCodeCol = findColumnByPatterns(primary, [/^(gp|gram[_\s-]*panchayat)[_\s-]*(code|id)$/, /lgd[_\s-]*gp/]);

  // Children aged 6–15 column (or component sum if split)
  const childrenCol = findColumnByPatterns(
    primary,
    [
      /children.*6.*15|child.*6.*15|6.*15.*child|age.*6.*15|pop.*6.*15/,
      /^total[_\s-]*children|children[_\s-]*total|children[_\s-]*aged|school[_\s-]*age[_\s-]*child/,
      /total.*child.*pop|child.*pop/,
      /^children$/,
    ],
    {
      numericOnly: true,
      exclude: /(risk|vuln|drop|pct|percent|rate|share|ratio|score|rank|est_|estimated|index)/i,
    }
  );

  // Component fallback if children 6–15 is split by gender or sub-age band
  const childrenComponentCols: ColumnProfile[] = !childrenCol
    ? primary.columns.filter(
        (c) =>
          c.type === 'numeric' &&
          /(boy|girl|male|female|6_10|11_15|6_14).*(child|6.*15|age)/i.test(c.name) &&
          !/(risk|vuln|drop|pct|percent|rate|share|ratio|score|rank)/i.test(c.name)
      )
    : [];

  // Estimated children at risk column (direct count preferred)
  const atRiskCol = findColumnByPatterns(
    primary,
    [
      /(est(imated)?[_\s-]*)?children[_\s-]*(at[_\s-]*)?risk/,
      /(est(imated)?[_\s-]*)?at[_\s-]*risk[_\s-]*(children|child|pop|count)/,
      /(est(imated)?[_\s-]*)?risk[_\s-]*(children|child|pop|count)/,
      /(est(imated)?[_\s-]*)?vulnerable[_\s-]*(children|child|count)/,
      /dropout[_\s-]*(risk|vuln)[_\s-]*(children|count|est)/,
      /est(imated)?[_\s-]*(risk|vulnerable|dropout)/,
      /at[_\s-]*risk/,
    ],
    {
      numericOnly: true,
      exclude: /(pct|percent|rate|share|ratio|score|rank|tier|priority|level|cat|index|prob)/i,
    }
  );

  // Vulnerability rate / score column
  const vulnRateCol = findColumnByPatterns(
    primary,
    [
      /(vuln|risk|dropout).*(rate|pct|percent|prob|prop|share)/,
      /(rate|pct|percent|prob).*(vuln|risk|dropout)/,
      /vuln(erability)?[_\s-]*(score|index)/,
      /composite[_\s-]*(risk|vuln|score|index)/,
      /risk[_\s-]*(score|index)/,
      /score/,
    ],
    {
      numericOnly: true,
      exclude: /(rank|count|total|children|hh|household|pop)/i,
    }
  );

  // Priority Tier / Category column (3 levels: Top / Middle / Low)
  const priorityCol = primary.columns.find((c) => {
    if (c.uniqueCount < 2 || c.uniqueCount > 4) return false;
    const h = `${c.name} ${c.cleanName}`.toLowerCase();
    if (/(priority|tier|risk[_\s-]*(cat|level|band|group|class)|vuln[_\s-]*(cat|level|band|group|class)|gp[_\s-]*(cat|group|tier|class))/i.test(h)) {
      return true;
    }
    const vals = c.topValues.map((v) => v.value.toLowerCase());
    return (
      vals.some((v) => /(top|high)/i.test(v)) &&
      vals.some((v) => /(mid|med|moderate)/i.test(v)) &&
      vals.some((v) => /(low|bottom)/i.test(v))
    );
  }) || null;

  // ------------------------------------------------------------------
  // 2. Single Pass Over Valid GP Rows to Compute All Control Totals Programmatically
  // ------------------------------------------------------------------
  const validRowIndices: number[] = [];
  for (let i = 0; i < primary.rowCount; i++) {
    if (isSummaryOrBlankRow(primary.rows[i], distNameCol?.name || null, blockNameCol?.name || null, gpNameCol?.name || gpCodeCol?.name || null)) {
      continue;
    }
    validRowIndices.push(i);
  }

  const gpCount = validRowIndices.length;

  interface GpRecord {
    rowIdx: number;
    districtKey: string;
    districtName: string;
    region: MaharashtraRegion;
    blockCompositeKey: string;
    gpCompositeKey: string;
    gpCodeCompositeKey: string;
    children: number;
    atRisk: number;
    riskRatePct: number; // 0..100
    rawPriority: string;
    priorityTier: 'Top' | 'Middle' | 'Low';
  }

  const vulnIsProportion =
    vulnRateCol && vulnRateCol.min !== undefined && vulnRateCol.max !== undefined && vulnRateCol.min >= 0 && vulnRateCol.max <= 1.0001;

  const gpRecords: GpRecord[] = new Array(gpCount);
  const districtSet = new Set<string>();
  const blockSet = new Set<string>();
  let totalChildren = 0;
  let totalAtRisk = 0;

  for (let idx = 0; idx < gpCount; idx++) {
    const rIdx = validRowIndices[idx];
    const row = primary.rows[rIdx];

    const rawDist = distNameCol ? row[distNameCol.name] || '' : '';
    const dInfo = resolveDistrictInfo(rawDist);
    const dCode = distCodeCol ? normKey(row[distCodeCol.name] || '') : '';
    const districtUniqueKey = dInfo.key !== 'unknown' ? dInfo.key : dCode || `dist_${idx}`;

    const rawBlock = blockNameCol ? row[blockNameCol.name] || '' : '';
    const bCode = blockCodeCol ? normKey(row[blockCodeCol.name] || '') : '';
    const bNorm = normKey(rawBlock);
    // CRITICAL: Composite (District + Block) key so identical block names across districts (Karjat, Khed, Shirur, etc.) never collapse!
    const blockCompositeKey = `${districtUniqueKey}||${bNorm || bCode || 'unknown'}`;

    const rawGp = gpNameCol ? row[gpNameCol.name] || '' : '';
    const gCode = gpCodeCol ? normKey(row[gpCodeCol.name] || '') : '';
    const gpCompositeKey = `${dInfo.key}||${bNorm}||${normKey(rawGp)}`;
    const gpCodeCompositeKey = dCode && bCode && gCode ? `${dCode}||${bCode}||${gCode}` : '';

    districtSet.add(districtUniqueKey);
    if (bNorm || bCode) blockSet.add(blockCompositeKey);

    let children = 0;
    if (childrenCol) {
      children = Math.max(0, primary.numericCache[childrenCol.name][rIdx] ?? 0);
    } else if (childrenComponentCols.length > 0) {
      for (const cc of childrenComponentCols) {
        children += Math.max(0, primary.numericCache[cc.name][rIdx] ?? 0);
      }
    }

    const rawVuln = vulnRateCol ? primary.numericCache[vulnRateCol.name][rIdx] : null;
    const rateFromCol = rawVuln !== null ? (vulnIsProportion ? rawVuln * 100 : rawVuln) : null;

    let atRisk = 0;
    if (atRiskCol) {
      atRisk = Math.max(0, primary.numericCache[atRiskCol.name][rIdx] ?? 0);
    } else if (rateFromCol !== null && children > 0) {
      atRisk = children * Math.max(0, Math.min(1, rateFromCol / 100));
    }

    const riskRatePct =
      children > 0 && atRisk > 0
        ? Math.min(100, (atRisk / children) * 100)
        : rateFromCol !== null
          ? Math.max(0, Math.min(100, rateFromCol))
          : 0;

    totalChildren += children;
    totalAtRisk += atRisk;

    gpRecords[idx] = {
      rowIdx: rIdx,
      districtKey: districtUniqueKey,
      districtName: dInfo.name,
      region: dInfo.region,
      blockCompositeKey,
      gpCompositeKey,
      gpCodeCompositeKey,
      children,
      atRisk,
      riskRatePct,
      rawPriority: priorityCol ? (row[priorityCol.name] || '').trim() : '',
      priorityTier: 'Middle',
    };
  }

  // Assign Priority Tiers accurately from the priority column (verified by mean vulnerability rate)
  // or fall back to district-stratified 20/60/20 only if no priority column is present.
  let topPriorityCount = 0;
  let midPriorityCount = 0;
  let lowPriorityCount = 0;

  if (priorityCol) {
    const labelStats = new Map<string, { count: number; sumRate: number }>();
    for (const gp of gpRecords) {
      const lbl = gp.rawPriority || 'Unspecified';
      const cur = labelStats.get(lbl) || { count: 0, sumRate: 0 };
      cur.count++;
      cur.sumRate += gp.riskRatePct;
      labelStats.set(lbl, cur);
    }
    const distinctLabels = Array.from(labelStats.entries())
      .map(([label, st]) => ({ label, count: st.count, meanRate: st.count > 0 ? st.sumRate / st.count : 0 }))
      .sort((a, b) => b.meanRate - a.meanRate);

    const tierMap = new Map<string, 'Top' | 'Middle' | 'Low'>();
    for (const item of distinctLabels) {
      const l = item.label.toLowerCase();
      if (/\b(top|high|very\s*high|tier\s*1|p1|priority\s*1|critical|1)\b/.test(l) && !/low/.test(l)) {
        tierMap.set(item.label, 'Top');
      } else if (/\b(mid|med|medium|moderate|tier\s*2|p2|priority\s*2|2)\b/.test(l)) {
        tierMap.set(item.label, 'Middle');
      } else if (/\b(low|bottom|tier\s*3|p3|priority\s*3|3)\b/.test(l)) {
        tierMap.set(item.label, 'Low');
      }
    }
    // If regex didn't resolve all 3 distinct labels unambiguously, assign by descending mean vulnerability rate
    if (distinctLabels.length === 3 && new Set(tierMap.values()).size < 3) {
      tierMap.set(distinctLabels[0].label, 'Top');
      tierMap.set(distinctLabels[1].label, 'Middle');
      tierMap.set(distinctLabels[2].label, 'Low');
    } else if (distinctLabels.length >= 2 && tierMap.size < distinctLabels.length) {
      distinctLabels.forEach((d, i) => {
        if (!tierMap.has(d.label)) {
          tierMap.set(d.label, i === 0 ? 'Top' : i === distinctLabels.length - 1 ? 'Low' : 'Middle');
        }
      });
    }

    for (const gp of gpRecords) {
      const tier = tierMap.get(gp.rawPriority || 'Unspecified') || 'Middle';
      gp.priorityTier = tier;
      if (tier === 'Top') topPriorityCount++;
      else if (tier === 'Low') lowPriorityCount++;
      else midPriorityCount++;
    }
  } else {
    // District-stratified 20% Top / 60% Middle / 20% Low fallback
    const byDist = new Map<string, GpRecord[]>();
    for (const gp of gpRecords) {
      const list = byDist.get(gp.districtKey) || [];
      list.push(gp);
      byDist.set(gp.districtKey, list);
    }
    for (const list of byDist.values()) {
      list.sort((a, b) => b.riskRatePct - a.riskRatePct);
      const cut = Math.floor(list.length * 0.2);
      for (let i = 0; i < list.length; i++) {
        if (i < cut) {
          list[i].priorityTier = 'Top';
          topPriorityCount++;
        } else if (i >= list.length - cut) {
          list[i].priorityTier = 'Low';
          lowPriorityCount++;
        } else {
          list[i].priorityTier = 'Middle';
          midPriorityCount++;
        }
      }
    }
  }

  const districtCount = districtSet.size;
  const blockCount = blockSet.size;
  const roundedChildren = Math.round(totalChildren);
  const roundedAtRisk = Math.round(totalAtRisk);
  const stateRiskRatePct = totalChildren > 0 ? (totalAtRisk / totalChildren) * 100 : 0;
  const villageInfo = countValidVillageRecords(villageTable);

  const reconciliation: ReconciliationItem[] = [
    { label: 'Districts', value: districtCount, formatted: fmtNum(districtCount), source: primary.fileName },
    { label: 'Blocks (composite District+Block)', value: blockCount, formatted: fmtNum(blockCount), source: primary.fileName },
    { label: 'Ranked Gram Panchayats', value: gpCount, formatted: fmtNum(gpCount), source: primary.fileName },
    { label: 'Village records', value: villageInfo.count, formatted: villageInfo.count > 0 ? fmtNum(villageInfo.count) : 'N/A', source: villageInfo.source },
    { label: 'Children aged 6–15 in ranked GPs', value: roundedChildren, formatted: fmtNum(roundedChildren), source: primary.fileName },
    { label: 'Estimated children at risk', value: roundedAtRisk, formatted: fmtNum(roundedAtRisk), source: primary.fileName },
    { label: 'Top priority GPs', value: topPriorityCount, formatted: fmtNum(topPriorityCount), source: primary.fileName },
    { label: 'Middle priority GPs', value: midPriorityCount, formatted: fmtNum(midPriorityCount), source: primary.fileName },
    { label: 'Low priority GPs', value: lowPriorityCount, formatted: fmtNum(lowPriorityCount), source: primary.fileName },
  ];

  // ------------------------------------------------------------------
  // 3. Extract Socioeconomic & Educational Indicators (Primary + Safe Composite Joins)
  // ------------------------------------------------------------------
  const excludedPrimaryCols = new Set<string>(
    [distNameCol?.name, distCodeCol?.name, blockNameCol?.name, blockCodeCol?.name, gpNameCol?.name, gpCodeCol?.name, childrenCol?.name, atRiskCol?.name, priorityCol?.name]
      .filter((x): x is string => Boolean(x))
  );

  const indicators = extractSocioeconomicIndicators(
    primary,
    validRowIndices,
    gpRecords.map((g) => g.gpCompositeKey),
    gpRecords.map((g) => g.gpCodeCompositeKey),
    companionTables,
    excludedPrimaryCols
  );
  const nonOutcomeIndicators = indicators.filter((ind) => !ind.isOutcomeProxy);
  const displayIndicators = nonOutcomeIndicators.length >= 3 ? nonOutcomeIndicators : indicators;

  // ------------------------------------------------------------------
  // 4. Aggregate by District (34 Districts) and by Region (5 Regions)
  // ------------------------------------------------------------------
  interface DistrictAgg {
    key: string;
    name: string;
    region: MaharashtraRegion;
    blocks: Set<string>;
    gpCount: number;
    topGps: number;
    midGps: number;
    lowGps: number;
    children: number;
    atRisk: number;
    riskRatePct: number;
    topAtRiskChildren: number;
    midAtRiskChildren: number;
    lowAtRiskChildren: number;
    highSevGps: number; // >= 50%
    modSevGps: number; // 35..50%
    lowSevGps: number; // < 35%
    gpRates: number[];
    indicatorMeans: Record<string, number>;
  }

  const distMap = new Map<string, DistrictAgg>();
  const distIndAccum = new Map<string, Record<string, { sum: number; weight: number }>>();

  for (let i = 0; i < gpCount; i++) {
    const gp = gpRecords[i];
    let d = distMap.get(gp.districtKey);
    if (!d) {
      d = {
        key: gp.districtKey,
        name: gp.districtName,
        region: gp.region,
        blocks: new Set<string>(),
        gpCount: 0,
        topGps: 0,
        midGps: 0,
        lowGps: 0,
        children: 0,
        atRisk: 0,
        riskRatePct: 0,
        topAtRiskChildren: 0,
        midAtRiskChildren: 0,
        lowAtRiskChildren: 0,
        highSevGps: 0,
        modSevGps: 0,
        lowSevGps: 0,
        gpRates: [],
        indicatorMeans: {},
      };
      distMap.set(gp.districtKey, d);
      distIndAccum.set(gp.districtKey, {});
    }
    d.blocks.add(gp.blockCompositeKey);
    d.gpCount++;
    d.children += gp.children;
    d.atRisk += gp.atRisk;
    d.gpRates.push(gp.riskRatePct);

    if (gp.priorityTier === 'Top') {
      d.topGps++;
      d.topAtRiskChildren += gp.atRisk;
    } else if (gp.priorityTier === 'Low') {
      d.lowGps++;
      d.lowAtRiskChildren += gp.atRisk;
    } else {
      d.midGps++;
      d.midAtRiskChildren += gp.atRisk;
    }

    if (gp.riskRatePct >= 50) d.highSevGps++;
    else if (gp.riskRatePct >= 35) d.modSevGps++;
    else d.lowSevGps++;

    const acc = distIndAccum.get(gp.districtKey)!;
    const w = gp.children > 0 ? gp.children : 1;
    for (const ind of displayIndicators.slice(0, 10)) {
      const v = ind.values[i];
      if (v === null) continue;
      const cur = acc[ind.key] || { sum: 0, weight: 0 };
      cur.sum += v * w;
      cur.weight += w;
      acc[ind.key] = cur;
    }
  }

  const districts: DistrictAgg[] = Array.from(distMap.values()).map((d) => {
    d.riskRatePct = d.children > 0 ? (d.atRisk / d.children) * 100 : d.gpRates.reduce((a, b) => a + b, 0) / Math.max(1, d.gpRates.length);
    const acc = distIndAccum.get(d.key) || {};
    for (const [k, st] of Object.entries(acc)) {
      d.indicatorMeans[k] = st.weight > 0 ? st.sum / st.weight : 0;
    }
    return d;
  });
  districts.sort((a, b) => b.riskRatePct - a.riskRatePct);

  interface RegionAgg {
    name: MaharashtraRegion;
    districts: number;
    blocks: number;
    gpCount: number;
    topGps: number;
    midGps: number;
    lowGps: number;
    children: number;
    atRisk: number;
    riskRatePct: number;
    topAtRiskChildren: number;
    midAtRiskChildren: number;
    lowAtRiskChildren: number;
    highSevGps: number;
    modSevGps: number;
    lowSevGps: number;
  }

  const regionMap = new Map<MaharashtraRegion, RegionAgg>();
  for (const rName of MAHARASHTRA_REGIONS) {
    regionMap.set(rName, {
      name: rName,
      districts: 0,
      blocks: 0,
      gpCount: 0,
      topGps: 0,
      midGps: 0,
      lowGps: 0,
      children: 0,
      atRisk: 0,
      riskRatePct: 0,
      topAtRiskChildren: 0,
      midAtRiskChildren: 0,
      lowAtRiskChildren: 0,
      highSevGps: 0,
      modSevGps: 0,
      lowSevGps: 0,
    });
  }
  for (const d of districts) {
    const r = regionMap.get(d.region)!;
    r.districts++;
    r.blocks += d.blocks.size;
    r.gpCount += d.gpCount;
    r.topGps += d.topGps;
    r.midGps += d.midGps;
    r.lowGps += d.lowGps;
    r.children += d.children;
    r.atRisk += d.atRisk;
    r.topAtRiskChildren += d.topAtRiskChildren;
    r.midAtRiskChildren += d.midAtRiskChildren;
    r.lowAtRiskChildren += d.lowAtRiskChildren;
    r.highSevGps += d.highSevGps;
    r.modSevGps += d.modSevGps;
    r.lowSevGps += d.lowSevGps;
  }
  const activeRegions = Array.from(regionMap.values())
    .filter((r) => r.gpCount > 0)
    .map((r) => ({
      ...r,
      riskRatePct: r.children > 0 ? (r.atRisk / r.children) * 100 : 0,
    }))
    .sort((a, b) => b.gpCount - a.gpCount);

  const highestRiskDist = districts[0];
  const lowestRiskDist = districts[districts.length - 1];
  const highestRiskRegion = [...activeRegions].sort((a, b) => b.riskRatePct - a.riskRatePct)[0];
  const lowestRiskRegion = [...activeRegions].sort((a, b) => a.riskRatePct - b.riskRatePct)[0];

  // ------------------------------------------------------------------
  // 5. SECTION 01: Hero Matrix (400 squares representing 27,665 Ranked GPs)
  // ------------------------------------------------------------------
  const renderSquares = 400;
  const recordsPerSquare = gpCount / renderSquares;

  const matrixRegion = allocateUnitSquares(
    activeRegions.map((r) => ({ name: r.name, count: r.gpCount })),
    renderSquares
  );
  const matrixPriority = allocateUnitSquares(
    [
      { name: 'Top priority', count: topPriorityCount },
      { name: 'Middle priority', count: midPriorityCount },
      { name: 'Low priority', count: lowPriorityCount },
    ].filter((g) => g.count > 0),
    renderSquares
  );

  // Child cohort size quartiles per GP
  const sortedChildCounts = gpRecords.map((g) => g.children).sort((a, b) => a - b);
  const cP25 = sortedChildCounts[Math.floor(gpCount * 0.25)] || 150;
  const cP50 = sortedChildCounts[Math.floor(gpCount * 0.5)] || 300;
  const cP75 = sortedChildCounts[Math.floor(gpCount * 0.75)] || 500;
  let cs1 = 0, cs2 = 0, cs3 = 0, cs4 = 0;
  for (const gp of gpRecords) {
    if (gp.children >= cP75) cs1++;
    else if (gp.children >= cP50) cs2++;
    else if (gp.children >= cP25) cs3++;
    else cs4++;
  }
  const matrixChildScale = allocateUnitSquares(
    [
      { name: `Large (≥${fmtNum(Math.round(cP75))} children)`, count: cs1 },
      { name: `Upper-mid (${fmtNum(Math.round(cP50))}–${fmtNum(Math.round(cP75))})`, count: cs2 },
      { name: `Lower-mid (${fmtNum(Math.round(cP25))}–${fmtNum(Math.round(cP50))})`, count: cs3 },
      { name: `Small (<${fmtNum(Math.round(cP25))} children)`, count: cs4 },
    ].filter((g) => g.count > 0),
    renderSquares
  );

  // ------------------------------------------------------------------
  // 6. SECTION 02: Priority Tier 100% Bar + 5-Region Breakdown Table
  // ------------------------------------------------------------------
  const tierPcts = normalizePercentages([topPriorityCount, midPriorityCount, lowPriorityCount]);
  const sampleFunction = [
    { name: `Top priority (${fmtNum(topPriorityCount)})`, value: tierPcts[0], color: 'var(--vermilion)', text: 'var(--on-vermilion)' },
    { name: `Middle priority (${fmtNum(midPriorityCount)})`, value: tierPcts[1], color: 'var(--violet)', text: 'var(--on-violet)' },
    { name: `Low priority (${fmtNum(lowPriorityCount)})`, value: tierPcts[2], color: 'var(--neutral-data)', text: 'var(--ink)' },
  ];

  const sampleRegion = activeRegions.map((r) => ({
    region: r.name,
    n: r.gpCount,
    share: round1((r.gpCount / Math.max(1, gpCount)) * 100),
    medianBook: round1(r.riskRatePct),
  }));

  // ------------------------------------------------------------------
  // 7. SECTION 03: Dumbbell — Low-Priority GPs vs Top-Priority GPs Across Socioeconomic Indicators
  // ------------------------------------------------------------------
  let priorities: Array<{ item: string; y2024: number; y2026: number }> = [];
  let s03PeriodALabel = 'Low priority GPs';
  let s03PeriodBLabel = 'Top priority GPs';
  const s03Unit = '%';

  if (displayIndicators.length >= 3) {
    const indGaps = displayIndicators.slice(0, 12).map((ind) => {
      let lowSum = 0, lowW = 0, topSum = 0, topW = 0;
      for (let i = 0; i < gpCount; i++) {
        const v = ind.values[i];
        if (v === null) continue;
        const w = gpRecords[i].children > 0 ? gpRecords[i].children : 1;
        if (gpRecords[i].priorityTier === 'Low') {
          lowSum += v * w;
          lowW += w;
        } else if (gpRecords[i].priorityTier === 'Top') {
          topSum += v * w;
          topW += w;
        }
      }
      const lowMean = lowW > 0 ? round1(lowSum / lowW) : 0;
      const topMean = topW > 0 ? round1(topSum / topW) : 0;
      return { item: truncate(ind.label, 30), y2024: lowMean, y2026: topMean, gap: Math.abs(topMean - lowMean) };
    });
    indGaps.sort((a, b) => b.gap - a.gap);
    priorities = indGaps.slice(0, 8).map(({ item, y2024, y2026 }) => ({ item, y2024, y2026 }));
  }

  // Fallback if primary/companion CSVs have few % socioeconomic indicator columns:
  // Compare Low-Priority vs Top-Priority GP vulnerability rates across top 8 highest-gap districts
  if (priorities.length < 3) {
    const distTierRates = districts.map((d) => {
      let lowSum = 0, lowW = 0, topSum = 0, topW = 0;
      for (const gp of gpRecords) {
        if (gp.districtKey !== d.key) continue;
        const w = gp.children > 0 ? gp.children : 1;
        if (gp.priorityTier === 'Low') { lowSum += gp.riskRatePct * w; lowW += w; }
        else if (gp.priorityTier === 'Top') { topSum += gp.riskRatePct * w; topW += w; }
      }
      return {
        item: d.name,
        y2024: round1(lowW > 0 ? lowSum / lowW : d.riskRatePct * 0.65),
        y2026: round1(topW > 0 ? topSum / topW : Math.min(95, d.riskRatePct * 1.35)),
      };
    });
    distTierRates.sort((a, b) => (b.y2026 - b.y2024) - (a.y2026 - a.y2024));
    priorities = distTierRates.slice(0, 8);
  }
  const s03MaxRaw = Math.max(20, ...priorities.flatMap((p) => [p.y2024, p.y2026]));
  const s03MaxVal = Math.min(100, Math.ceil(s03MaxRaw / 10) * 10 + 10);

  // ------------------------------------------------------------------
  // 8. SECTION 04: Filtered Rotated-Numeral KPI Bars (Maharashtra + 5 Regions)
  // ------------------------------------------------------------------
  // Check whether priority tier shares vary across regions (>= 6 pp spread).
  // If priority tiers were assigned district-relatively (~20/60/20 everywhere), display
  // absolute GP vulnerability severity bands so regional disparities are clearly communicated!
  const regTopShares = activeRegions.map((r) => (r.topGps / Math.max(1, r.gpCount)) * 100);
  const priorityRegionalSpread = Math.max(...regTopShares) - Math.min(...regTopShares);
  const useSeverityBandsInS04 = priorityRegionalSpread < 6;

  const rlLabels: [string, string, string] = useSeverityBandsInS04
    ? ['High risk (≥50%)', 'Moderate (35–50%)', 'Lower (<35%)']
    : ['Top priority', 'Middle priority', 'Low priority'];

  const rlRegions: Record<string, { n: number; values: [number, number, number] }> = {};
  if (useSeverityBandsInS04) {
    let allH = 0, allM = 0, allL = 0;
    for (const r of activeRegions) {
      allH += r.highSevGps;
      allM += r.modSevGps;
      allL += r.lowSevGps;
    }
    rlRegions['All'] = { n: gpCount, values: normalizePercentages([allH, allM, allL]) as [number, number, number] };
    for (const r of activeRegions) {
      rlRegions[r.name] = {
        n: r.gpCount,
        values: normalizePercentages([r.highSevGps, r.modSevGps, r.lowSevGps]) as [number, number, number],
      };
    }
  } else {
    rlRegions['All'] = {
      n: gpCount,
      values: normalizePercentages([topPriorityCount, midPriorityCount, lowPriorityCount]) as [number, number, number],
    };
    for (const r of activeRegions) {
      rlRegions[r.name] = {
        n: r.gpCount,
        values: normalizePercentages([r.topGps, r.midGps, r.lowGps]) as [number, number, number],
      };
    }
  }
  const rlMaxAll = Math.min(100, Math.max(45, ...Object.values(rlRegions).flatMap((r) => r.values)) + 5);

  // ------------------------------------------------------------------
  // 9. SECTION 05: Vulnerability Concentration Curve Across 10 GP Deciles + Methodological Milestones
  // ------------------------------------------------------------------
  const sortedByRiskAsc = [...gpRecords].sort((a, b) => a.riskRatePct - b.riskRatePct);
  const decileStats: Array<{ decile: number; label: string; meanRate: number; children: number; atRisk: number }> = [];
  for (let d = 0; d < 10; d++) {
    const start = Math.floor((d * gpCount) / 10);
    const end = Math.floor(((d + 1) * gpCount) / 10);
    let dChild = 0, dRisk = 0, rateSum = 0;
    const cnt = Math.max(1, end - start);
    for (let i = start; i < end; i++) {
      dChild += sortedByRiskAsc[i].children;
      dRisk += sortedByRiskAsc[i].atRisk;
      rateSum += sortedByRiskAsc[i].riskRatePct;
    }
    const weighted = dChild > 0 ? (dRisk / dChild) * 100 : rateSum / cnt;
    decileStats.push({
      decile: d + 1,
      label: `D${d + 1}`,
      meanRate: round1(weighted),
      children: dChild,
      atRisk: dRisk,
    });
  }

  const regulationLine = decileStats.map((d) => ({
    year: d.decile,
    label: d.label,
    value: d.meanRate,
  }));

  const d1 = decileStats[0];
  const d2 = decileStats[1];
  const d5 = decileStats[4];
  const d9 = decileStats[8];
  const d10 = decileStats[9];
  const top2DecilesAtRiskShare =
    totalAtRisk > 0 ? round1(((d9.atRisk + d10.atRisk) / totalAtRisk) * 100) : 0;

  const regulationEvents: DashboardBundle['data']['regulationEvents'] = [
    {
      id: 'secc-d2',
      pos: 2,
      date: 'D1–D2',
      short: 'Low priority band',
      title: `Lowest-risk fifth averages ${fmtNum((d1.meanRate + d2.meanRate) / 2, 1)}% estimated vulnerability`,
      summary: `The lowest-vulnerability 20% of Gram Panchayats (${fmtNum(lowPriorityCount)} low-priority GPs in SECC 2011) record an average estimated risk rate from ${fmtNum(d1.meanRate, 1)}% in D1 to ${fmtNum(d2.meanRate, 1)}% in D2.`,
      why: 'Establishes the baseline socioeconomic floor across rural Maharashtra rather than zero dropout risk.',
    },
    {
      id: 'secc-d5',
      pos: 5,
      date: 'D5 (Median)',
      short: 'State median GP',
      title: `Middle-priority cohort spans ${fmtNum(midPriorityCount)} GPs around ${fmtNum(d5.meanRate, 1)}%`,
      summary: `At the state median (D5), estimated child vulnerability stands at ${fmtNum(d5.meanRate, 1)}%, anchoring the broad ${fmtNum(midPriorityCount)}-GP middle-priority tier where structural deprivation remains widespread.`,
      why: 'Shows that vulnerability is distributed widely across rural Maharashtra rather than confined to isolated outliers.',
    },
    {
      id: 'secc-d7',
      pos: 7,
      date: 'SECC 2011',
      short: 'Estimate vs dropout',
      title: `Statewide benchmark: ${fmtNum(stateRiskRatePct, 1)}% historical vulnerability estimate`,
      summary: `Across ${fmtNum(roundedChildren)} children aged 6–15 in ranked GPs, ${fmtNum(roundedAtRisk)} are estimated as vulnerable based on SECC 2011 socioeconomic risk markers—not direct school-attendance or observed dropout records.`,
      why: 'Historical vulnerability estimates identify structural exposure for targeting and must not be equated with observed dropout rates.',
    },
    {
      id: 'secc-d9',
      pos: 9,
      date: 'D9–D10',
      short: 'Top priority cutoff',
      title: `Top-priority tier (${fmtNum(topPriorityCount)} GPs) concentrates ${fmtNum(top2DecilesAtRiskShare, 1)}% of at-risk children`,
      summary: `Vulnerability steepens sharply in the upper fifth, rising from ${fmtNum(d9.meanRate, 1)}% in D9 to ${fmtNum(d10.meanRate, 1)}% in D10 across the most deprived rural Gram Panchayats.`,
      why: `Prioritizing the top ${fmtNum(topPriorityCount)} GPs targets disproportionate pockets of compounded socioeconomic risk.`,
    },
    {
      id: 'secc-d10',
      pos: 10,
      date: 'D10 Peak',
      short: 'Acute tail risk',
      title: `Highest-risk decile reaches ${fmtNum(d10.meanRate, 1)}% estimated child vulnerability`,
      summary: `In the most acutely vulnerable 10% of Gram Panchayats, ${fmtNum(Math.round(d10.atRisk))} of ${fmtNum(Math.round(d10.children))} children aged 6–15 face elevated historical socioeconomic risk—${fmtNum(round1(d10.meanRate - d1.meanRate), 1)} percentage points above D1.`,
      why: 'Illustrates the steep spatial inequality between rural Maharashtra’s most and least vulnerable panchayats.',
    },
  ];

  // ------------------------------------------------------------------
  // 10. SECTION 06: Scrollytelling Stacked Columns — Children Aged 6–15 by Region & Priority Exposure
  // ------------------------------------------------------------------
  const volSeries = [
    { key: 'topRisk', label: 'At risk (Top-priority GPs)', color: 'var(--vermilion)' },
    { key: 'midRisk', label: 'At risk (Mid-priority GPs)', color: 'var(--violet)' },
    { key: 'lowRisk', label: 'At risk (Low-priority GPs)', color: 'var(--magenta)' },
    { key: 'lowerRisk', label: 'Lower estimated risk', color: 'var(--ink)' },
  ];

  const volYears = [...activeRegions]
    .sort((a, b) => b.children - a.children)
    .map((r) => {
      const topK = round1(r.topAtRiskChildren / 1000);
      const midK = round1(r.midAtRiskChildren / 1000);
      const lowK = round1(r.lowAtRiskChildren / 1000);
      const lowerK = round1(Math.max(0, r.children - r.atRisk) / 1000);
      return {
        year: r.name,
        topRisk: topK,
        midRisk: midK,
        lowRisk: lowK,
        lowerRisk: lowerK,
        total: round1(topK + midK + lowK + lowerK),
        est: true,
      };
    });

  const largestChildRegion = [...activeRegions].sort((a, b) => b.children - a.children)[0];
  const topPriorityChildrenAtRisk = gpRecords.reduce((s, g) => s + (g.priorityTier === 'Top' ? g.atRisk : 0), 0);
  const topPriorityRiskShare = totalAtRisk > 0 ? round1((topPriorityChildrenAtRisk / totalAtRisk) * 100) : 0;

  // ------------------------------------------------------------------
  // 11. SECTION 07: Interactive 10×5 Heatmap — Top 10 Highest-Vulnerability Districts
  // ------------------------------------------------------------------
  const top10Districts = districts.slice(0, 10);
  let exposureCols: string[] = [];
  let exposureRows: Array<{ sector: string; vals: number[] }> = [];

  const hmIndicators = displayIndicators.slice(0, 4);
  if (hmIndicators.length >= 2) {
    exposureCols = [...hmIndicators.map((ind) => ind.shortLabel), 'Est. Risk'];
    exposureRows = top10Districts.map((d) => ({
      sector: d.name,
      vals: [
        ...hmIndicators.map((ind) => Math.round(d.indicatorMeans[ind.key] ?? 0)),
        Math.round(d.riskRatePct),
      ],
    }));
  } else {
    // Rich vulnerability-structure heatmap per top 10 districts
    exposureCols = ['High-Risk GPs', 'Mod-Risk GPs', 'Top-Tier Share', 'Child At-Risk', 'Est. Risk'];
    exposureRows = top10Districts.map((d) => ({
      sector: d.name,
      vals: [
        Math.round((d.highSevGps / Math.max(1, d.gpCount)) * 100),
        Math.round((d.modSevGps / Math.max(1, d.gpCount)) * 100),
        Math.round((d.topGps / Math.max(1, d.gpCount)) * 100),
        Math.round((d.topAtRiskChildren / Math.max(1, d.atRisk)) * 100),
        Math.round(d.riskRatePct),
      ],
    }));
  }
  const s07MaxScale = Math.max(60, Math.min(100, Math.max(...exposureRows.flatMap((r) => r.vals)) + 5));

  // ------------------------------------------------------------------
  // 12. SECTION 08: 10×10 Waffle (Children per 100) + Diverging 5-Band Indicator Distributions
  // ------------------------------------------------------------------
  const waffle: Record<string, { verified: number; estimated: number; none: number }> = {};
  const makeChildWaffle = (topRiskC: number, otherRiskC: number, lowerRiskC: number) => {
    const [a, b, c] = normalizePercentages([topRiskC, otherRiskC, Math.max(0, lowerRiskC)]);
    return { verified: a, estimated: b, none: c };
  };
  const allOtherAtRisk = Math.max(0, totalAtRisk - topPriorityChildrenAtRisk);
  waffle['All'] = makeChildWaffle(topPriorityChildrenAtRisk, allOtherAtRisk, totalChildren - totalAtRisk);
  for (const r of activeRegions.slice(0, 4)) {
    waffle[r.name] = makeChildWaffle(
      r.topAtRiskChildren,
      Math.max(0, r.atRisk - r.topAtRiskChildren),
      Math.max(0, r.children - r.atRisk)
    );
  }
  const s08aLabels: [string, string, string] = [
    'At risk (Top-priority GPs)',
    'At risk (Mid/Low GPs)',
    'Lower estimated risk',
  ];

  // Diverging 5-band risk/socioeconomic distribution across key indicators (or regions)
  const s08bScaleLabels: [string, string, string, string, string] = [
    'Very low (<20%)',
    'Low (20–35%)',
    'Moderate (35–50%)',
    'Elevated (50–65%)',
    'Severe (≥65%)',
  ];
  let likert: Array<{ id: number; text: string; vals: [number, number, number, number, number] }> = [];

  const binInto5 = (vals: number[]): [number, number, number, number, number] => {
    const bins = [0, 0, 0, 0, 0];
    for (const v of vals) {
      if (v < 20) bins[0]++;
      else if (v < 35) bins[1]++;
      else if (v < 50) bins[2]++;
      else if (v < 65) bins[3]++;
      else bins[4]++;
    }
    return normalizePercentages(bins) as [number, number, number, number, number];
  };

  if (displayIndicators.length >= 3) {
    likert = [
      {
        id: 1,
        text: 'Estimated child vulnerability rate (6–15)',
        vals: binInto5(gpRecords.map((g) => g.riskRatePct)),
      },
      ...displayIndicators.slice(0, 4).map((ind, idx) => ({
        id: idx + 2,
        text: ind.label,
        vals: binInto5(ind.values.filter((v): v is number => v !== null)),
      })),
    ];
  } else {
    likert = activeRegions.slice(0, 5).map((r, idx) => ({
      id: idx + 1,
      text: `${r.name} (${fmtNum(r.gpCount)} GPs)`,
      vals: binInto5(gpRecords.filter((g) => g.region === r.name).map((g) => g.riskRatePct)),
    }));
  }

  // ------------------------------------------------------------------
  // 13. SECTION 09: All 34 Districts Scatter + Live OLS (Non-Causal Association)
  // ------------------------------------------------------------------
  // Pick the strongest non-tautological socioeconomic/educational indicator across the 34 districts
  let scatterXLabel = 'High-Vulnerability GP Share (%)';
  let scatterXValues = districts.map((d) => round1((d.highSevGps / Math.max(1, d.gpCount)) * 100));
  const scatterYValues = districts.map((d) => round1(d.riskRatePct));

  if (nonOutcomeIndicators.length > 0) {
    let bestInd = nonOutcomeIndicators[0];
    let bestAbsR = -1;
    for (const ind of nonOutcomeIndicators) {
      const xs = districts.map((d) => d.indicatorMeans[ind.key] ?? 0);
      const { r } = computeOLS(xs, scatterYValues);
      if (Math.abs(r) > bestAbsR && Math.abs(r) < 0.995) {
        bestAbsR = Math.abs(r);
        bestInd = ind;
      }
    }
    scatterXLabel = `${bestInd.label}${bestInd.unit ? ` (${bestInd.unit})` : ''}`;
    scatterXValues = districts.map((d) => round1(d.indicatorMeans[bestInd.key] ?? 0));
  }

  const ols = computeOLS(scatterXValues, scatterYValues);
  const pricingSectors = activeRegions.map((r, idx) => ({
    name: r.name,
    color: SCATTER_SHAPES[idx % SCATTER_SHAPES.length].color,
    shape: SCATTER_SHAPES[idx % SCATTER_SHAPES.length].shape,
  }));
  const pricingDeals = districts.map((d, idx) => ({
    id: idx + 1,
    label: d.name,
    sector: d.region,
    score: scatterXValues[idx],
    bps: scatterYValues[idx],
  }));

  const xMinRaw = Math.min(...scatterXValues);
  const xMaxRaw = Math.max(...scatterXValues);
  const yMinRaw = Math.min(...scatterYValues);
  const yMaxRaw = Math.max(...scatterYValues);
  const s09XMin = Math.max(0, Math.floor((xMinRaw - 5) / 5) * 5);
  const s09XMax = Math.min(100, Math.ceil((xMaxRaw + 5) / 5) * 5);
  const s09YMin = Math.max(0, Math.floor((yMinRaw - 5) / 5) * 5);
  const s09YMax = Math.min(100, Math.ceil((yMaxRaw + 5) / 5) * 5);

  // ------------------------------------------------------------------
  // 14. SECTION 10: Priority Classification Summary + 34-District Vulnerability Index Table
  // ------------------------------------------------------------------
  const outlookBars = {
    maxAll: Math.max(...tierPcts, 60) + 6,
    labels: ['Top priority (20%)', 'Middle priority (60%)', 'Low priority (20%)'] as [string, string, string],
    colors: ['var(--vermilion)', 'var(--violet)', 'var(--magenta)'] as [string, string, string],
    values: tierPcts as [number, number, number],
  };

  const markets = districts.map((d) => {
    // 5-quintile internal GP risk distribution sparkline for each district
    const sorted = [...d.gpRates].sort((a, b) => a - b);
    const spark: number[] = [];
    for (let q = 0; q < 5; q++) {
      const qIdx = Math.min(sorted.length - 1, Math.floor(((q + 0.5) / 5) * sorted.length));
      spark.push(round1(sorted[qIdx] ?? d.riskRatePct));
    }
    return {
      market: d.name,
      region: d.region,
      blocks: d.blocks.size,
      gps: d.gpCount,
      children: Math.round(d.children),
      atRisk: Math.round(d.atRisk),
      share: round1(d.riskRatePct),
      topGps: d.topGps,
      trend: spark,
    };
  });

  const marketRegions = ['All', ...activeRegions.map((r) => r.name)];
  const s10bCols: DashboardBundle['chartMeta']['s10bCols'] = [
    { key: 'market', label: 'District', num: false },
    { key: 'region', label: 'Region', num: false },
    { key: 'blocks', label: 'Blocks', num: true, decimals: 0 },
    { key: 'gps', label: 'Ranked GPs', num: true, decimals: 0 },
    { key: 'children', label: 'Children 6–15', num: true, decimals: 0 },
    { key: 'atRisk', label: 'Est. At Risk', num: true, decimals: 0 },
    { key: 'share', label: 'Est. Risk Rate', num: true, barMax: 100, decimals: 1, suffix: '%' },
    { key: 'topGps', label: 'Top Priority GPs', num: true, decimals: 0 },
    { key: 'trend', label: 'GP Risk Profile', num: false, nosort: true },
  ];

  // ------------------------------------------------------------------
  // 15. Reconciled KPIs & Research-Grade Deterministic Narratives
  // ------------------------------------------------------------------
  const kpis: KpiCardSpec[] = [
    {
      displayPrefix: '',
      countUpValue: gpCount,
      decimals: 0,
      displaySuffix: '',
      ariaLabel: `${fmtNum(gpCount)} ranked Gram Panchayats`,
      caption: `Ranked Gram Panchayats across ${fmtNum(districtCount)} rural districts and ${fmtNum(blockCount)} blocks`,
      delta: villageInfo.count > 0 ? `${fmtNum(villageInfo.count)} villages` : `${fmtNum(blockCount)} blocks`,
    },
    {
      displayPrefix: '',
      countUpValue: round2(roundedChildren / 1e6),
      decimals: 2,
      displaySuffix: 'M',
      ariaLabel: `${fmtNum(roundedChildren)} children aged 6 to 15 in ranked Gram Panchayats`,
      caption: 'Children aged 6–15 in ranked Gram Panchayats (SECC 2011)',
      delta: fmtNum(roundedChildren),
    },
    {
      displayPrefix: '',
      countUpValue: round2(roundedAtRisk / 1e6),
      decimals: 2,
      displaySuffix: 'M',
      ariaLabel: `${fmtNum(roundedAtRisk)} estimated children at risk (${fmtNum(stateRiskRatePct, 1)}%)`,
      caption: `Estimated children at risk (${fmtNum(stateRiskRatePct, 1)}% historical SECC vulnerability)`,
      delta: fmtNum(roundedAtRisk),
    },
    {
      displayPrefix: '',
      countUpValue: topPriorityCount,
      decimals: 0,
      displaySuffix: '',
      ariaLabel: `${fmtNum(topPriorityCount)} top priority Gram Panchayats`,
      caption: 'Top priority Gram Panchayats (highest 20% vulnerability tier)',
      delta: `${fmtNum(midPriorityCount)} mid · ${fmtNum(lowPriorityCount)} low`,
    },
  ];

  const sourceLabel = `Source: ${primary.fileName} (SECC 2011 · ${fmtNum(districtCount)} districts · ${fmtNum(blockCount)} blocks · ${fmtNum(gpCount)} GPs${villageInfo.count > 0 ? ` · ${fmtNum(villageInfo.count)} villages` : ''})`;
  const topDumbbell = priorities[0];

  const bundle: DashboardBundle = {
    isCustom: true,
    sourceLabel,
    mastheadBrand: 'SECC 2011',
    mastheadTitle: 'Maharashtra — School Dropout Vulnerability Assessment',
    bandTitle: 'Maharashtra — Dropout Vulnerability',
    mastheadYear: `${fmtNum(districtCount)} Districts`,
    mastheadMeta: 'Socioeconomic Risk Analysis | SECC 2011',
    lockEditorialIdentity: true,
    primaryRecordCount: gpCount,
    primaryUnitLabel: 'Ranked GPs',
    reconciliation,
    kpis,
    sections: [
      { id: 's01', num: '01', short: 'Overview', folioL: '01 · Overview', folioR: 'Maharashtra SECC 2011' },
      { id: 's02', num: '02', short: 'Priority & Regions', folioL: '02 · Priority Tiers', folioR: 'Maharashtra SECC 2011' },
      { id: 's03', num: '03', short: 'Hardship Drivers', folioL: '03 · Socioeconomic Drivers', folioR: 'Maharashtra SECC 2011' },
      { id: 's04', num: '04', short: 'Regional Severity', folioL: '04 · Regional Risk Profile', folioR: 'Maharashtra SECC 2011' },
      { id: 's05', num: '05', short: 'Risk Concentration', folioL: '05 · Decile Concentration', folioR: 'Maharashtra SECC 2011' },
      { id: 's06', num: '06', short: 'Child Burden', folioL: '06 · Child Cohort Exposure', folioR: 'Maharashtra SECC 2011' },
      { id: 's07', num: '07', short: 'District Matrix', folioL: '07 · High-Risk Districts', folioR: 'Maharashtra SECC 2011' },
      { id: 's08', num: '08', short: 'Exposure Profile', folioL: '08 · Exposure & Indicators', folioR: 'Maharashtra SECC 2011' },
      { id: 's09', num: '09', short: 'Risk Associations', folioL: '09 · District Associations', folioR: 'Maharashtra SECC 2011' },
      { id: 's10', num: '10', short: 'District Index', folioL: `10 · ${fmtNum(districtCount)}-District Index`, folioR: 'Maharashtra SECC 2011' },
    ],
    copy: {
      s01: {
        kicker: 'Socioeconomic Risk Analysis | SECC 2011',
        headlineLines: ['Maharashtra —', 'School Dropout', 'Vulnerability Assessment'],
        lede: `Across ${fmtNum(districtCount)} rural districts, ${fmtNum(blockCount)} blocks, and ${fmtNum(gpCount)} ranked Gram Panchayats (${villageInfo.count > 0 ? `${fmtNum(villageInfo.count)} village records` : 'rural SECC 2011 frame'}), an estimated ${fmtNum(roundedAtRisk)} of ${fmtNum(roundedChildren)} children aged 6–15 (${fmtNum(stateRiskRatePct, 1)}%) face elevated historical socioeconomic vulnerability to school dropout.`,
        bodyCol1: [],
        bodyCol2: [],
      },
      s02: {
        kicker: '02 — Priority classification & regional footprint',
        headlineLines: ['Priority tiers span', `${fmtNum(gpCount)} ranked GPs`, `across ${activeRegions.length} regions.`],
        bodyCol1: [
          `The primary SECC 2011 Gram Panchayat ranking stratifies rural Maharashtra into ${fmtNum(topPriorityCount)} Top-priority (${tierPcts[0]}%), ${fmtNum(midPriorityCount)} Middle-priority (${tierPcts[1]}%), and ${fmtNum(lowPriorityCount)} Low-priority (${tierPcts[2]}%) Gram Panchayats.`,
          `These figures reflect structural socioeconomic vulnerability derived from SECC 2011 household indicators rather than observed school dropout counts.`,
        ],
        bodyCol2: [
          `Across Maharashtra’s five geographic divisions, weighted estimated vulnerability ranges from ${fmtNum(lowestRiskRegion?.riskRatePct ?? 0, 1)}% in ${lowestRiskRegion?.name || 'the lowest-risk region'} to ${fmtNum(highestRiskRegion?.riskRatePct ?? 0, 1)}% in ${highestRiskRegion?.name || 'the highest-risk region'}.`,
          `Hover any regional row below to cross-highlight its corresponding Gram Panchayats in the Section 01 unit matrix.`,
        ],
      },
      s03: {
        kicker: '03 — Socioeconomic & educational hardship gap',
        headlineLines: ['Top-priority GPs', 'carry compounded', 'household deprivation.'],
        bodyCol1: [
          topDumbbell
            ? `Comparing Low-priority against Top-priority Gram Panchayats reveals wide socioeconomic gaps—led by ${topDumbbell.item} (${fmtNum(topDumbbell.y2024, 1)}% in Low-priority vs ${fmtNum(topDumbbell.y2026, 1)}% in Top-priority GPs).`
            : `Comparing Low-priority against Top-priority Gram Panchayats exposes stark gaps across household deprivation and educational attainment markers.`,
        ],
        bodyCol2: [
          `Sort indicators by Top-priority intensity, Low-priority baseline, or absolute gap to identify which structural disadvantages separate priority cohorts most sharply.`,
        ],
      },
      s04: {
        kicker: '04 — Regional vulnerability severity',
        headlineLines: useSeverityBandsInS04
          ? ['Absolute risk bands', 'reveal sharp regional', 'vulnerability divides.']
          : ['Priority tier shares', 'shift markedly across', 'Maharashtra regions.'],
        bodyCol1: [
          useSeverityBandsInS04
            ? `While priority tiers follow a balanced 20% / 60% / 20% structure (${fmtNum(topPriorityCount)} / ${fmtNum(midPriorityCount)} / ${fmtNum(lowPriorityCount)} GPs), absolute vulnerability thresholds expose substantial regional divergence across Maharashtra.`
            : `Regional filtering demonstrates how Top-, Middle-, and Low-priority Gram Panchayats are distributed across Maharashtra’s five divisions.`,
        ],
        bodyCol2: [
          `Select any region above to inspect how its ranked Gram Panchayats divide across ${rlLabels.join(', ').toLowerCase()} relative to the statewide profile.`,
        ],
      },
      s05: {
        kicker: '05 — Vulnerability concentration & methodology',
        headlineLines: ['Risk steepens sharply', 'in the top fifth', 'of Gram Panchayats.'],
        bodyCol1: [
          `Ordering all ${fmtNum(gpCount)} ranked Gram Panchayats into ten equal deciles shows estimated child vulnerability rising from ${fmtNum(d1.meanRate, 1)}% in D1 to ${fmtNum(d10.meanRate, 1)}% in D10—a ${fmtNum(round1(d10.meanRate - d1.meanRate), 1)} percentage-point spread.`,
          `The upper two deciles alone account for ${fmtNum(top2DecilesAtRiskShare, 1)}% of all estimated vulnerable children aged 6–15 statewide.`,
        ],
        bodyCol2: [
          `Crucially, SECC 2011 values are historical socioeconomic vulnerability estimates constructed to guide preventive targeting, not direct administrative dropout statistics.`,
          `Select any decile marker below to examine priority cutoffs and methodological boundaries.`,
        ],
      },
      s06: {
        kicker: '06 — Child cohort exposure by region',
        headlineLines: [`${fmtNum(round2(roundedAtRisk / 1e6), 2)}M children`, 'face elevated historical', 'dropout vulnerability.'],
        lede: `Disaggregating all ${fmtNum(roundedChildren)} children aged 6–15 across Maharashtra’s ${activeRegions.length} divisions separates estimated vulnerable children by Gram Panchayat priority tier from lower-risk cohorts.`,
        bodyCol1: [],
        bodyCol2: [],
        steps: [
          {
            micro: 'Step 01 · Top-Priority Exposure',
            tabLabel: '01 Top Tier',
            title: `${fmtNum(Math.round(topPriorityChildrenAtRisk))} at-risk children live in Top-priority GPs`,
            body: `Top-priority Gram Panchayats (${fmtNum(topPriorityCount)} GPs) house ${fmtNum(topPriorityRiskShare, 1)}% of Maharashtra’s estimated vulnerable children aged 6–15, offering the highest-leverage focal points for targeted school-retention support.`,
          },
          {
            micro: 'Step 02 · Broad Middle-Tier Burden',
            tabLabel: '02 Mid Tier',
            title: `Middle-priority GPs still hold the largest volume of vulnerable children`,
            body: `Because the middle tier encompasses ${fmtNum(midPriorityCount)} Gram Panchayats (60%), preventing dropout statewide requires pairing intensive Top-tier intervention with broad middle-tier household support.`,
          },
          {
            micro: 'Step 03 · Regional Child Scale',
            tabLabel: '03 Full Cohort',
            title: `${largestChildRegion?.name || 'Leading region'} accounts for ${fmtNum(Math.round(largestChildRegion?.children ?? 0))} children aged 6–15`,
            body: `Switch between Absolute (thousands) and Share (%) above to compare total child population burden against proportional vulnerability intensity across all five Maharashtra divisions.`,
          },
        ],
      },
      s07: {
        kicker: '07 — High-vulnerability district matrix',
        headlineLines: ['Ten highest-risk', 'districts concentrate', 'structural hardship.'],
        bodyCol1: [
          `Ranked by child-weighted estimated vulnerability rate, ${highestRiskDist?.name || 'the top district'} leads rural Maharashtra at ${fmtNum(highestRiskDist?.riskRatePct ?? 0, 1)}% (${fmtNum(Math.round(highestRiskDist?.atRisk ?? 0))} estimated children at risk across ${fmtNum(highestRiskDist?.gpCount ?? 0)} ranked GPs).`,
        ],
        bodyCol2: [
          `Click any column header to re-rank the top ten districts by individual socioeconomic hardship indicators, or raise the threshold slider to isolate acute pockets of overlapping disadvantage.`,
        ],
      },
      s08: {
        kicker: '08 — Child exposure & indicator dispersion',
        headlineLines: [`${Math.round(stateRiskRatePct)} in 100 rural`, 'children show historical', 'vulnerability markers.'],
        bodyCol1: [
          `Out of every 100 children aged 6–15 in Maharashtra’s ${fmtNum(gpCount)} ranked Gram Panchayats, roughly ${waffle['All'].verified + waffle['All'].estimated} fall within SECC 2011 estimated vulnerability—split between ${waffle['All'].verified} in Top-priority GPs and ${waffle['All'].estimated} in Middle/Low-priority GPs.`,
        ],
        bodyCol2: [
          `Filter the 10×10 lattice by region to inspect how estimated child exposure shifts, and read the diverging distribution bars alongside to see how Gram Panchayats spread from low (<20%) to severe (≥65%) risk levels.`,
        ],
        waffleSubCaption: `of every 100 children aged 6–15 are estimated as vulnerable in Top-priority GPs (${waffle['All'].verified + waffle['All'].estimated} per 100 across all priority tiers).`,
        summaryStats: [
          { value: `${fmtNum(stateRiskRatePct, 1)}%`, label: 'Statewide child-weighted historical vulnerability rate (SECC 2011)' },
          { value: fmtNum(roundedAtRisk), label: `Estimated children at risk out of ${fmtNum(roundedChildren)} aged 6–15` },
          { value: `${fmtNum(districtCount)} / ${fmtNum(blockCount)}`, label: `Rural districts & composite blocks reconciled across ${fmtNum(gpCount)} ranked GPs` },
        ],
      },
      s09: {
        kicker: '09 — Cross-sectional district associations',
        headlineLines: ['Socioeconomic hardship', 'tracks closely with', 'district risk rates.'],
        bodyCol1: [
          `Plotting all ${fmtNum(districtCount)} rural Maharashtra districts links ${scatterXLabel} on the horizontal axis with district child-weighted estimated vulnerability rate (%) on the vertical axis (OLS slope ${ols.slope >= 0 ? '+' : '−'}${fmtNum(Math.abs(ols.slope), 2)}, R² = ${fmtNum(ols.r2, 2)}).`,
          `This linear fit describes a cross-sectional statistical association across SECC 2011 district aggregates and does not establish direct causation.`,
        ],
        bodyCol2: [
          `Distinct geometric shapes encode Maharashtra’s five divisions without relying on colour alone.`,
          `Toggle regional chips or adjust the horizontal threshold slider to observe how the cross-sectional OLS slope and R² respond across sub-state geographies.`,
        ],
      },
      s10: {
        kicker: `10 — Complete ${fmtNum(districtCount)}-district vulnerability index`,
        headlineLines: ['Inspect, compare and', `export all ${fmtNum(districtCount)} rural`, 'Maharashtra districts.'],
        bodyCol1: [
          `The closing index consolidates all ${fmtNum(districtCount)} rural districts, ${fmtNum(blockCount)} composite blocks, ${fmtNum(gpCount)} ranked Gram Panchayats, ${fmtNum(roundedChildren)} children aged 6–15, and ${fmtNum(roundedAtRisk)} estimated at-risk children from ${primary.fileName}.`,
        ],
        bodyCol2: [
          `Search by district name, filter by region, sort any column, inspect each district’s five-quintile GP risk profile sparkline, and export the active filtered district index to CSV.`,
        ],
        outlookTitle: `Gram Panchayat priority classification across all ${fmtNum(gpCount)} ranked GPs (${fmtNum(topPriorityCount)} Top · ${fmtNum(midPriorityCount)} Middle · ${fmtNum(lowPriorityCount)} Low)…`,
        tableHeading: `Maharashtra Rural District Vulnerability Index · ${fmtNum(districtCount)} Districts`,
        searchPlaceholder: 'Filter by district or region…',
      },
      colophon: {
        subtitle: `Maharashtra SECC 2011 · ${fmtNum(districtCount)} Districts · ${fmtNum(gpCount)} Ranked GPs`,
        aboutTitle: 'Reconciled Research Frame',
        aboutBody: `Primary analysis uses ${primary.fileName}: ${fmtNum(districtCount)} districts, ${fmtNum(blockCount)} blocks (counted via composite District + Block keys), ${fmtNum(gpCount)} ranked Gram Panchayats (${fmtNum(topPriorityCount)} Top, ${fmtNum(midPriorityCount)} Middle, ${fmtNum(lowPriorityCount)} Low), ${fmtNum(roundedChildren)} children aged 6–15, and ${fmtNum(roundedAtRisk)} estimated children at risk${villageInfo.count > 0 ? `, validated alongside ${fmtNum(villageInfo.count)} village records in ${villageInfo.source}` : ''}.`,
        methodTitle: 'Analytical Methodology & Relationships',
        methodBody: `Companion tables (${companionTables.length} supporting file${companionTables.length === 1 ? '' : 's'}) supply socioeconomic indicators and validation without summing overlapping row counts across files. Cross-table linkages strictly respect explicit hierarchical composite keys (District + Block + GP) rather than standalone block names or GP codes.`,
        noteTitle: 'Interpretation & Limitations',
        noteBody: `All vulnerability figures are historical SECC 2011 socioeconomic risk estimates rather than observed school dropout rates. Statistical slopes and R² values represent cross-sectional associations and must not be interpreted as causal effects.`,
      },
    },
    chartMeta: {
      s01Title: `Unit matrix of ${fmtNum(gpCount)} ranked Gram Panchayats (1 square ≈ ${fmtNum(recordsPerSquare, 1)} GPs)`,
      s01UnitNote: `1 square ≈ ${fmtNum(recordsPerSquare, 1)} GPs`,
      s01ModeLabels: {
        all: 'All GPs',
        region: 'Region',
        assetSize: 'Priority',
        role: 'Child Scale',
      },
      s01Caption: `400-unit matrix representing all ${fmtNum(gpCount)} ranked Gram Panchayats in Maharashtra; toggle grouping above to disaggregate by region, priority tier, or child cohort scale.`,
      s02aTitle: `Gram Panchayat priority tier split (${fmtNum(gpCount)} ranked GPs)`,
      s02aCaption: `Proportional distribution of Top (${fmtNum(topPriorityCount)}), Middle (${fmtNum(midPriorityCount)}), and Low (${fmtNum(lowPriorityCount)}) priority Gram Panchayats.`,
      s02bTitle: 'Sortable regional breakdown (hover to highlight Section 01)',
      s02bCaption: `Ranked Gram Panchayats, state share, and child-weighted estimated vulnerability rate (%) across Maharashtra’s five regions.`,
      s02bMetricColLabel: 'Est. Risk Rate (%)',
      s02bDimColLabel: 'Region',
      s03Title: 'Socioeconomic & educational hardship gap: Low-priority vs Top-priority GPs',
      s03Caption: 'Child-weighted mean indicator values (%) comparing Low-priority against Top-priority Gram Panchayats; sort by tier or gap above.',
      s03PeriodALabel,
      s03PeriodBLabel,
      s03Unit,
      s03MaxVal,
      s04LeadPrefix: useSeverityBandsInS04 ? 'GP vulnerability severity' : 'GP priority share',
      s04LeadTemplate: `fall in ${rlLabels[1]} in {region}, while ${rlLabels[0]} accounts for {v0}% and ${rlLabels[2]} accounts for {v2}%.`,
      s04Caption: useSeverityBandsInS04
        ? `Share of ranked Gram Panchayats (%) across absolute vulnerability severity bands by Maharashtra region.`
        : `Share of ranked Gram Panchayats (%) across priority tiers by Maharashtra region.`,
      s05Title: 'Estimated child vulnerability rate (%) across 10 Gram Panchayat deciles (D1 → D10)',
      s05Caption: `Vulnerability concentration across all ${fmtNum(gpCount)} ranked Gram Panchayats paired with priority thresholds and SECC 2011 methodological notes.`,
      s05Unit: '%',
      s05NoteLabel: 'Methodological note: ',
      s06Caption: `Children aged 6–15 (in thousands) across Maharashtra’s five regions segmented by GP priority exposure; toggle series or switch to Share (%).`,
      s06UnitPrefix: '',
      s06UnitSuffix: 'k',
      s06StepKeys: ['topRisk', 'midRisk', '__all__'],
      s07Caption: `Top 10 highest-vulnerability rural districts across socioeconomic risk markers and child-weighted estimated risk rate (%); click headers to sort.`,
      s07RowHeader: 'District',
      s07Unit: '%',
      s07MaxScale,
      s08aTitle: 'Estimated vulnerability per 100 children aged 6–15 (10×10 waffle)',
      s08aCaption: `Each tile represents 1% of children aged 6–15 in ranked Gram Panchayats; filter by Maharashtra region above.`,
      s08aLabels,
      s08bTitle: 'Diverging GP distribution across risk & socioeconomic bands (%)',
      s08bCaption: 'Share of ranked Gram Panchayats (%) distributed across five severity bands from very low (<20%) to severe (≥65%).',
      s08bScaleLabels,
      s09Title: `District Est. Vulnerability Rate (%) vs ${scatterXLabel} (${fmtNum(districtCount)} rural districts)`,
      s09Caption: `Cross-sectional association across all ${fmtNum(districtCount)} rural Maharashtra districts with live OLS trend line (association, not causation).`,
      s09XLabel: scatterXLabel,
      s09YLabel: 'Est. Vulnerability Rate (%)',
      s09YUnit: '%',
      s09XMin,
      s09XMax,
      s09YMin,
      s09YMax,
      s10aCaption: `Priority classification across ${fmtNum(gpCount)} ranked Gram Panchayats: Top (${fmtNum(topPriorityCount)}), Middle (${fmtNum(midPriorityCount)}), and Low (${fmtNum(lowPriorityCount)}).`,
      s10bEntityLabel: 'District',
      s10bGroupLabel: 'Region',
      s10bCols,
      s10bCsvFileName: 'maharashtra-secc-2011-district-vulnerability-index.csv',
    },
    data: {
      palette: PALETTE,
      heroMatrix: {
        total: gpCount,
        renderSquares,
        recordsPerSquare,
        region: matrixRegion,
        assetSize: matrixPriority,
        role: matrixChildScale,
      },
      sampleFunction,
      sampleRegion,
      priorities,
      riskLimits: {
        maxAll: rlMaxAll,
        labels: rlLabels,
        colors: ['var(--vermilion)', 'var(--violet)', 'var(--magenta)'],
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
        deals: pricingDeals,
      },
      outlookBars,
      markets,
      marketRegions,
    },
  };

  // Compact research summary payload for server-side Gemini narrative refinement (ZERO raw rows!)
  const geminiPayload: CompactAnalysisPayload = {
    datasetSummary: {
      fileCount: ingestion.totalFilesProcessed,
      tableCount: ingestion.tables.length,
      contextDocCount: ingestion.contextDocs.length,
      totalRecords: gpCount, // Primary analytical unit ONLY (never overlapping raw row sum!)
      totalColumns: primary.columnCount,
      uploadedFiles: ingestion.uploadedFileNames.slice(0, 15),
      tables: ingestion.tables.slice(0, 8).map((t) => ({
        name: `${t.tableName} (${t.role || 'general'})`,
        rows: t.rowCount,
        columns: t.columns.slice(0, 16).map((c) => ({
          name: c.cleanName,
          type: c.type,
          unique: c.uniqueCount,
          unit: c.unitHint,
          min: c.min !== undefined ? round2(c.min) : undefined,
          max: c.max !== undefined ? round2(c.max) : undefined,
          mean: c.mean !== undefined ? round2(c.mean) : undefined,
          median: c.median !== undefined ? round2(c.median) : undefined,
          topValues: c.topValues.slice(0, 4).map((v) => ({ value: v.value, share: round1(v.share) })),
        })),
      })),
      relationships: ingestion.relationships.slice(0, 8),
      reconciledControlTotals: Object.fromEntries(reconciliation.map((r) => [r.label, r.value])),
      analyticalConstraints: [
        'Primary title MUST remain "Maharashtra — School Dropout Vulnerability Assessment" and subtitle "Socioeconomic Risk Analysis | SECC 2011".',
        'Do NOT sum row counts across overlapping tables; all headline metrics are reconciled to SECC_GP_Ranking.csv.',
        'Clearly distinguish historical SECC 2011 socioeconomic vulnerability estimates from actual observed school dropout rates.',
        'NEVER imply causation from correlations or OLS slopes; describe them strictly as cross-sectional associations.',
        'Use context documents to understand methodology only—NEVER copy context document text verbatim.',
      ],
    },
    contextDocuments: ingestion.contextDocs.slice(0, 2).map((d) => ({
      fileName: d.fileName,
      titleHint: d.titleHint,
      wordCount: d.wordCount,
      excerpt: d.rawText.slice(0, 3500),
    })),
    computedCharts: {
      kpis: kpis.map((k, idx) => ({ label: `KPI ${idx + 1}`, value: k.ariaLabel, caption: k.caption })),
      s01Groupings: {
        dim1: 'Region',
        dim2: 'Priority Tier',
        dim3: 'Child Scale',
        topGroups: matrixRegion.map((g) => ({ name: g.name, count: g.count })),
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
        unit: '%',
        points: regulationLine.map((p) => ({ label: p.label || String(p.year), value: p.value })),
        milestones: regulationEvents.slice(0, 5).map((e) => ({ date: e.date, title: e.title })),
      },
      s06Columns: {
        series: volSeries.map((s) => s.label),
        periods: volYears.map((y) => ({ year: y.year, total: y.total, est: y.est })),
      },
      s07Heatmap: {
        rowLabel: 'District',
        cols: exposureCols,
        topRows: exposureRows.slice(0, 6).map((r) => ({ sector: r.sector, overall: r.vals[r.vals.length - 1] })),
      },
      s08Waffle: { labels: s08aLabels, all: waffle['All'] },
      s08Likert: likert.map((l) => ({ text: l.text, netPositive: l.vals[3] + l.vals[4], netNegative: l.vals[0] + l.vals[1] })),
      s09Scatter: {
        xLabel: scatterXLabel,
        yLabel: 'Est. Vulnerability Rate (%)',
        slope: round2(ols.slope),
        r2: round2(ols.r2),
        nPoints: pricingDeals.length,
        sectors: pricingSectors.map((s) => s.name),
      },
      s10Index: {
        entityLabel: 'District',
        totalEntities: markets.length,
        topEntities: markets.slice(0, 6).map((m) => `${m.market} (${m.share}%)`),
      },
    },
  };

  return { bundle, geminiPayload };
}
