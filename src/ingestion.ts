import { unzip } from 'fflate';
import type {
  ColumnProfile,
  ColumnType,
  ContextDocument,
  IngestionProgress,
  IngestionResult,
  ParsedTable,
  TableRelationship,
  TableRole,
  ValidationIssue,
} from './types';

const MAX_ZIP_BYTES = 50 * 1024 * 1024; // 50 MB compressed archive cap
const MAX_UNZIPPED_TOTAL_BYTES = 100 * 1024 * 1024; // 100 MB uncompressed total cap
const MAX_ZIP_ENTRIES = 60;
const CHUNK_ROWS = 4000;

function yieldFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}

function sanitizeFileName(rawPath: string): string {
  const parts = rawPath.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.' && p !== '..');
  return parts.join('/') || 'uploaded_file';
}

function baseNameWithoutExt(fileName: string): string {
  const leaf = fileName.split('/').pop() || fileName;
  return leaf.replace(/\.[^.]+$/, '');
}

function prettifyName(raw: string): string {
  return raw
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\w/, (c) => c.toUpperCase());
}

function detectDelimiter(sample: string): string {
  const firstLines = sample.split(/\r?\n/).slice(0, 8).filter((l) => l.trim().length > 0);
  if (firstLines.length === 0) return ',';
  const candidates = [',', '\t', ';', '|'];
  let best = ',';
  let bestScore = -1;
  for (const delim of candidates) {
    const counts = firstLines.map((line) => {
      let inQ = false;
      let c = 0;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') inQ = !inQ;
        else if (ch === delim && !inQ) c++;
      }
      return c;
    });
    const minC = Math.min(...counts);
    const maxC = Math.max(...counts);
    if (minC > 0) {
      const consistency = maxC === minC ? 2 : 1;
      const score = minC * consistency;
      if (score > bestScore) {
        bestScore = score;
        best = delim;
      }
    }
  }
  return best;
}

/**
 * Chunked RFC-4180 CSV/TSV parser that yields to the main thread for large datasets.
 */
async function parseCsvText(
  rawText: string,
  fileName: string,
  onChunk?: (rowsParsed: number) => void
): Promise<{ headers: string[]; rows: Record<string, string>[]; raggedRowCount: number }> {
  const text = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  const delim = fileName.toLowerCase().endsWith('.tsv') ? '\t' : detectDelimiter(text.slice(0, 4096));

  const matrix: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const len = text.length;

  for (let i = 0; i < len; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < len && text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"' && field.length === 0) {
        inQuotes = true;
      } else if (ch === delim) {
        row.push(field.trim());
        field = '';
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && i + 1 < len && text[i + 1] === '\n') i++;
        row.push(field.trim());
        field = '';
        if (row.some((cell) => cell.length > 0)) {
          matrix.push(row);
        }
        row = [];
        if (matrix.length > 0 && matrix.length % CHUNK_ROWS === 0) {
          onChunk?.(matrix.length);
          await yieldFrame();
        }
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      matrix.push(row);
    }
  }

  if (matrix.length === 0) {
    return { headers: [], rows: [], raggedRowCount: 0 };
  }

  const rawHeaders = matrix[0];
  const seen = new Map<string, number>();
  const headers = rawHeaders.map((h, idx) => {
    const base = h.trim() || `Column_${idx + 1}`;
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });

  const rows: Record<string, string>[] = [];
  let raggedRowCount = 0;
  for (let r = 1; r < matrix.length; r++) {
    const cells = matrix[r];
    if (cells.length !== headers.length) raggedRowCount++;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = c < cells.length ? cells[c] : '';
    }
    rows.push(obj);
    if (r % CHUNK_ROWS === 0) {
      onChunk?.(r);
      await yieldFrame();
    }
  }

  return { headers, rows, raggedRowCount };
}

export function parseNumericValue(raw: string): { value: number | null; unitHint: string } {
  if (!raw) return { value: null, unitHint: '' };
  const s = raw.trim();
  if (!s || s === '-' || s === '—' || /^(n\/a|na|null|none|nan|\.+)$/i.test(s)) {
    return { value: null, unitHint: '' };
  }

  let unitHint = '';
  let cleaned = s;
  let negative = false;

  // Accounting negatives: (123.4)
  if (/^\([^()]+\)$/.test(cleaned)) {
    negative = true;
    cleaned = cleaned.slice(1, -1).trim();
  }

  // Leading currency symbols
  const currMatch = cleaned.match(/^([$€£¥₹]|USD|EUR|GBP)\s*/i);
  if (currMatch) {
    const sym = currMatch[1].toUpperCase();
    unitHint = sym === 'USD' ? '$' : sym === 'EUR' ? '€' : sym === 'GBP' ? '£' : currMatch[1];
    cleaned = cleaned.slice(currMatch[0].length);
  }

  // Trailing percent / bps / scale
  let multiplier = 1;
  if (/%$/.test(cleaned)) {
    unitHint = '%';
    cleaned = cleaned.slice(0, -1).trim();
  } else if (/\bbps$/i.test(cleaned)) {
    unitHint = 'bps';
    cleaned = cleaned.replace(/\bbps$/i, '').trim();
  } else if (/\bpp$/i.test(cleaned)) {
    unitHint = 'pp';
    cleaned = cleaned.replace(/\bpp$/i, '').trim();
  } else if (/tn$/i.test(cleaned)) {
    unitHint = unitHint || 'tn';
    cleaned = cleaned.replace(/tn$/i, '').trim();
  } else if (/bn$/i.test(cleaned)) {
    unitHint = unitHint || 'bn';
    cleaned = cleaned.replace(/bn$/i, '').trim();
  } else if (/m$/i.test(cleaned) && /[0-9]/.test(cleaned)) {
    unitHint = unitHint || 'M';
    cleaned = cleaned.replace(/m$/i, '').trim();
  } else if (/k$/i.test(cleaned) && /[0-9]/.test(cleaned)) {
    multiplier = 1000;
    cleaned = cleaned.replace(/k$/i, '').trim();
  }

  // Strip thousand separators (commas) and leading plus
  cleaned = cleaned.replace(/,/g, '').replace(/^\+/, '').replace(/^−/, '-');
  if (!/^-?\d*(\.\d+)?([eE][+-]?\d+)?$/.test(cleaned) || cleaned === '' || cleaned === '-' || cleaned === '.') {
    return { value: null, unitHint: '' };
  }
  const num = Number(cleaned) * multiplier * (negative ? -1 : 1);
  if (!Number.isFinite(num)) return { value: null, unitHint: '' };
  return { value: num, unitHint };
}

const LIKERT_TEXT_MAP: Record<string, number> = {
  'strongly disagree': 0,
  'very dissatisfied': 0,
  'very low': 0,
  'never': 0,
  '1': 0,
  'disagree': 1,
  'somewhat disagree': 1,
  'dissatisfied': 1,
  'low': 1,
  'rarely': 1,
  '2': 1,
  'neutral': 2,
  'neither': 2,
  'neither agree nor disagree': 2,
  'moderate': 2,
  'sometimes': 2,
  '3': 2,
  'agree': 3,
  'somewhat agree': 3,
  'satisfied': 3,
  'high': 3,
  'often': 3,
  '4': 3,
  'strongly agree': 4,
  'very satisfied': 4,
  'very high': 4,
  'always': 4,
  '5': 4,
};

function isYearLikeValue(raw: string): boolean {
  const s = raw.trim();
  if (/^(19\d{2}|20\d{2})(e|p|f|Q[1-4])?$/i.test(s)) return true;
  if (/^FY\s?(19\d{2}|20\d{2})$/i.test(s)) return true;
  return false;
}

function isDateLikeValue(raw: string): boolean {
  const s = raw.trim();
  if (/^\d{4}[-/]\d{1,2}([-/]\d{1,2})?$/.test(s)) return true;
  if (/^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}$/.test(s)) return true;
  if (/^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s,-]+\d{4}$/i.test(s)) return true;
  if (/^Q[1-4]\s*\d{4}$/i.test(s)) return true;
  return false;
}

function computePercentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

async function profileTable(
  fileName: string,
  headers: string[],
  rows: Record<string, string>[],
  raggedRowCount: number,
  sourceArchive?: string
): Promise<ParsedTable> {
  const rowCount = rows.length;
  const numericCache: Record<string, (number | null)[]> = {};
  const columns: ColumnProfile[] = [];

  // Approximate duplicate detection on up to first 10k rows
  const dupSet = new Set<string>();
  let duplicateRowCount = 0;
  const dupCheckLimit = Math.min(rowCount, 10000);
  for (let i = 0; i < dupCheckLimit; i++) {
    const sig = headers.map((h) => rows[i][h]).join('\u0001');
    if (dupSet.has(sig)) duplicateRowCount++;
    else dupSet.add(sig);
  }

  for (let cIdx = 0; cIdx < headers.length; cIdx++) {
    const colName = headers[cIdx];
    const cleanName = prettifyName(colName);
    const freq = new Map<string, number>();
    const nums: (number | null)[] = new Array(rowCount);
    const validNums: number[] = [];

    let nonNullCount = 0;
    let numericCount = 0;
    let yearCount = 0;
    let dateCount = 0;
    let boolCount = 0;
    let likertTextCount = 0;
    const likertCounts: [number, number, number, number, number] = [0, 0, 0, 0, 0];
    const unitFreq = new Map<string, number>();

    for (let r = 0; r < rowCount; r++) {
      const raw = (rows[r][colName] ?? '').trim();
      if (!raw || /^(n\/a|na|null|none|nan|-|—)$/i.test(raw)) {
        nums[r] = null;
        continue;
      }
      nonNullCount++;
      freq.set(raw, (freq.get(raw) || 0) + 1);

      const lower = raw.toLowerCase();
      if (/^(true|false|yes|no|y|n)$/i.test(lower)) boolCount++;
      if (isYearLikeValue(raw)) yearCount++;
      if (isDateLikeValue(raw)) dateCount++;

      if (lower in LIKERT_TEXT_MAP) {
        likertTextCount++;
        likertCounts[LIKERT_TEXT_MAP[lower]]++;
      }

      const parsed = parseNumericValue(raw);
      nums[r] = parsed.value;
      if (parsed.value !== null) {
        numericCount++;
        validNums.push(parsed.value);
        if (parsed.unitHint) {
          unitFreq.set(parsed.unitHint, (unitFreq.get(parsed.unitHint) || 0) + 1);
        }
      }
    }

    numericCache[colName] = nums;
    const uniqueCount = freq.size;
    const nullCount = rowCount - nonNullCount;

    // Infer dominant unit from header or values
    let unitHint = '';
    let topUnitCount = 0;
    for (const [u, cnt] of unitFreq.entries()) {
      if (cnt > topUnitCount) {
        topUnitCount = cnt;
        unitHint = u;
      }
    }
    const nameLower = colName.toLowerCase();
    if (!unitHint) {
      if (/(%|pct|percent|rate|share|ratio)/.test(nameLower)) unitHint = '%';
      else if (/\bbps\b/.test(nameLower)) unitHint = 'bps';
      else if (/(\$|\busd\b|revenue|cost|price|budget|volume|sales|amount|value|aum)/.test(nameLower)) unitHint = '$';
      else if (/\beur\b|€/.test(nameLower)) unitHint = '€';
      else if (/\bgbp\b|£/.test(nameLower)) unitHint = '£';
    }

    const isPercent = unitHint === '%' || /(%|pct|percent|rate|share)/.test(nameLower);
    const isCurrency = ['$', '€', '£', '¥', '₹'].includes(unitHint) || /(usd|eur|gbp|revenue|sales|budget|cost|price|aum)/.test(nameLower);

    // Determine column type
    let type: ColumnType = 'text';
    const ratio = (cnt: number) => (nonNullCount > 0 ? cnt / nonNullCount : 0);
    const looksLikeId = /(^id$|_id$|id$|^code$|^uuid$|^index$|^row_?id$)/i.test(colName);

    if (nonNullCount === 0) {
      type = 'text';
    } else if (ratio(yearCount) >= 0.85 && /(year|yr|period|fy|date|time)/i.test(nameLower)) {
      type = 'year';
    } else if (ratio(dateCount) >= 0.8) {
      type = 'date';
    } else if (ratio(yearCount) >= 0.9 && uniqueCount <= 40 && !isCurrency && !isPercent) {
      type = 'year';
    } else if (ratio(likertTextCount) >= 0.85 && (uniqueCount <= 5) && !looksLikeId && (
      // Either actual Likert words or 1-5 survey column
      Array.from(freq.keys()).some((k) => /agree|disagree|neutral|satisfied/i.test(k)) ||
      /(likert|agree|sentiment|rating|survey|opinion|statement|score_1_5|q\d+)/i.test(nameLower)
    )) {
      type = 'likert';
    } else if (ratio(boolCount) >= 0.9 && uniqueCount <= 2) {
      type = 'boolean';
    } else if (ratio(numericCount) >= 0.8) {
      if (looksLikeId && uniqueCount / Math.max(1, nonNullCount) > 0.85 && !isPercent && !isCurrency) {
        type = 'id';
      } else {
        type = 'numeric';
      }
    } else if (looksLikeId && uniqueCount / Math.max(1, nonNullCount) > 0.85) {
      type = 'id';
    } else if (uniqueCount <= Math.max(40, Math.floor(nonNullCount * 0.45))) {
      type = 'categorical';
    } else {
      type = 'text';
    }

    const sortedFreq = Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([value, count]) => ({
        value,
        count,
        share: nonNullCount > 0 ? (count / nonNullCount) * 100 : 0,
      }));

    const profile: ColumnProfile = {
      name: colName,
      cleanName,
      type,
      nonNullCount,
      nullCount,
      uniqueCount,
      unitHint,
      isPercent,
      isCurrency,
      topValues: sortedFreq,
      sampleValues: sortedFreq.slice(0, 5).map((v) => v.value),
    };

    if (type === 'numeric' || type === 'year' || type === 'likert') {
      if (validNums.length > 0) {
        const sorted = [...validNums].sort((a, b) => a - b);
        const sum = sorted.reduce((acc, v) => acc + v, 0);
        const mean = sum / sorted.length;
        const variance = sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / sorted.length;
        profile.min = sorted[0];
        profile.max = sorted[sorted.length - 1];
        profile.sum = sum;
        profile.mean = mean;
        profile.median = computePercentile(sorted, 0.5);
        profile.p25 = computePercentile(sorted, 0.25);
        profile.p75 = computePercentile(sorted, 0.75);
        profile.stdDev = Math.sqrt(variance);
      }
    }

    if (type === 'likert' && likertTextCount > 0) {
      const pcts = likertCounts.map((c) => Math.round((c / likertTextCount) * 100));
      const diff = 100 - pcts.reduce((a, b) => a + b, 0);
      const maxIdx = pcts.indexOf(Math.max(...pcts));
      pcts[maxIdx] = Math.max(0, pcts[maxIdx] + diff);
      profile.likertDist = pcts as [number, number, number, number, number];
    }

    columns.push(profile);
    if (cIdx % 10 === 9) await yieldFrame();
  }

  return {
    id: `tbl_${baseNameWithoutExt(fileName).replace(/[^a-zA-Z0-9]/g, '_').toLowerCase()}`,
    fileName,
    tableName: prettifyName(baseNameWithoutExt(fileName)),
    rowCount,
    columnCount: headers.length,
    headers,
    rows,
    numericCache,
    columns,
    raggedRowCount,
    duplicateRowCount,
    sourceArchive,
  };
}

function parseContextDocument(fileName: string, rawText: string, sourceArchive?: string): ContextDocument {
  const text = rawText.replace(/\r\n/g, '\n').trim();
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const words = text.split(/\s+/).filter(Boolean);

  // Title hint: first heading or short opening line
  let titleHint = prettifyName(baseNameWithoutExt(fileName));
  for (const line of lines.slice(0, 6)) {
    const clean = line.replace(/^#+\s*/, '').trim();
    if (clean.length >= 6 && clean.length <= 90) {
      titleHint = clean;
      break;
    }
  }

  // Methodology excerpt: find paragraphs mentioning methodology, sample, data, survey, design, scope
  const paragraphs = text.split(/\n{2,}/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const methodPara = paragraphs.find((p) =>
    /(methodolog|sample|survey|collected|dataset|research|cohort|period|scope|measure|weighting)/i.test(p)
  );
  const methodologyExcerpt = (methodPara || paragraphs.slice(0, 2).join(' ')).slice(0, 600);

  // Extract dated milestones mentioned in the context text
  const detectedDates: ContextDocument['detectedDates'] = [];
  const monthNames: Record<string, number> = {
    jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
    jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
  };
  const sentences = text.split(/(?<=[.!?])\s+|\n+/);
  const seenKeys = new Set<string>();
  for (const sentence of sentences) {
    const s = sentence.trim().replace(/^[-*•]\s*/, '');
    if (s.length < 18 || s.length > 260) continue;
    const mMatch = s.match(/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(19\d{2}|20\d{2})\b/i);
    const qMatch = s.match(/\b(Q[1-4])\s+(19\d{2}|20\d{2})\b/i);
    const yMatch = s.match(/\b(19\d{2}|20\d{2})\b/);

    if (mMatch) {
      const mon = mMatch[1].slice(0, 3).toLowerCase();
      const yr = parseInt(mMatch[2], 10);
      const pos = yr + (monthNames[mon] ?? 0) / 12;
      const dateStr = `${mMatch[1].slice(0, 3)} ${yr}`;
      const key = `${dateStr}:${s.slice(0, 24)}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        detectedDates.push({ date: dateStr, year: yr, pos, snippet: s });
      }
    } else if (qMatch) {
      const qNum = parseInt(qMatch[1][1], 10);
      const yr = parseInt(qMatch[2], 10);
      const pos = yr + ((qNum - 1) * 3 + 1) / 12;
      const dateStr = `${qMatch[1].toUpperCase()} ${yr}`;
      const key = `${dateStr}:${s.slice(0, 24)}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        detectedDates.push({ date: dateStr, year: yr, pos, snippet: s });
      }
    } else if (yMatch && /(launch|mandat|adopt|introduc|releas|effect|milestone|phase|survey|wave|baseline|report|study|policy|peak|shift)/i.test(s)) {
      const yr = parseInt(yMatch[1], 10);
      const key = `${yr}:${s.slice(0, 24)}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        detectedDates.push({ date: String(yr), year: yr, pos: yr + 0.35, snippet: s });
      }
    }
    if (detectedDates.length >= 12) break;
  }

  // Extract mentioned filenames (.csv, .tsv, .txt, .xlsx) from context document
  const fileMatches = text.match(/\b[A-Za-z0-9][A-Za-z0-9._-]{1,80}\.(?:csv|tsv|txt|md|xlsx?)\b/gi) || [];
  const mentionedFiles = Array.from(new Set(fileMatches.map((f) => f.trim())));

  // Extract explicit dataset relationship, join-key, and composite-key rules from context text
  const explicitJoinNotes: string[] = [];
  const seenJoin = new Set<string>();
  for (const sentence of sentences) {
    const s = sentence.trim().replace(/^[-*•]\s*/, '');
    if (s.length < 16 || s.length > 320) continue;
    if (
      /(join|merge|link|relate|relationship|composite|foreign key|primary key|primary dataset|primary analytical|do not join|never join|not unique|duplicate block|duplicate gp|reconcil|control total|district.*block|block.*gp|lgd)/i.test(
        s
      )
    ) {
      const k = s.toLowerCase().slice(0, 60);
      if (!seenJoin.has(k)) {
        seenJoin.add(k);
        explicitJoinNotes.push(s);
      }
    }
    if (explicitJoinNotes.length >= 24) break;
  }

  return {
    fileName,
    sourceArchive,
    charCount: text.length,
    wordCount: words.length,
    rawText: text,
    titleHint,
    methodologyExcerpt,
    detectedDates: detectedDates.sort((a, b) => a.pos - b.pos),
    mentionedFiles,
    explicitJoinNotes,
  };
}

function classifyTableRole(table: ParsedTable, contextText: string): TableRole {
  const leaf = (table.fileName.split('/').pop() || table.fileName).toLowerCase();
  const norm = leaf.replace(/[^a-z0-9]/g, '');
  const headerJoined = table.headers.join(' ').toLowerCase();

  if (/secc.*gp.*rank|gp.*ranking/.test(leaf) || norm.includes('seccgpranking')) {
    return 'primary-ranking';
  }
  if (/(readme|doc|meta|dict|codebook|glossary|notes|context|schema)/.test(leaf)) {
    return 'documentation';
  }
  if (/(calc|score|weight|index|intermediate|work|derived|formula|model|step|rank)/.test(leaf)) {
    return 'calculation';
  }
  if (
    /(village|vil_|_vil|habitation|census_village|secc_village)/.test(leaf) ||
    (/(village|vill_name|village_name|village_code)/.test(headerJoined) && table.rowCount >= 30000)
  ) {
    return 'village-records';
  }
  if (/(source|raw|census|secc|district|block|taluka|gp|panchayat|edu|deprivation|socio|household|hh)/.test(leaf)) {
    return 'source-data';
  }
  // Check if context document explicitly designates this file as primary
  if (contextText && new RegExp(`${leaf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\n.]{0,120}(primary|main|ranking|result)`, 'i').test(contextText)) {
    return 'primary-ranking';
  }
  return 'general';
}

function detectSeccAssessment(tables: ParsedTable[], contextDocs: ContextDocument[]): {
  isSecc: boolean;
  primaryFile?: string;
} {
  const primaryCandidate = tables.find((t) => {
    const leaf = (t.fileName.split('/').pop() || t.fileName).toLowerCase();
    return /secc.*gp.*rank|gp_ranking/i.test(leaf);
  });
  if (primaryCandidate) {
    return { isSecc: true, primaryFile: primaryCandidate.fileName };
  }

  const allText = [
    ...tables.map((t) => `${t.fileName} ${t.headers.join(' ')}`),
    ...contextDocs.map((d) => `${d.fileName} ${d.rawText.slice(0, 4000)}`),
  ]
    .join(' ')
    .toLowerCase();

  const hasSecc = /\bsecc\b|socio[\s-]*economic.*caste.*census/i.test(allText);
  const hasMaharashtra = /maharashtra|gram\s*panchayat|\bgp[_\s-]*rank/i.test(allText);
  const hasDropout = /dropout|vulnerability|children.*6[\s–-]*15|at[\s-]*risk/i.test(allText);

  if (hasSecc && (hasMaharashtra || hasDropout)) {
    const gpTable =
      tables.find((t) => t.role === 'primary-ranking') ||
      tables.find((t) => /gp|panchayat|rank/i.test(t.fileName) && t.rowCount >= 15000 && t.rowCount <= 35000) ||
      tables[0];
    return { isSecc: true, primaryFile: gpTable?.fileName };
  }
  return { isSecc: false };
}

function findAdminColumn(table: ParsedTable, kind: 'district' | 'block' | 'gp' | 'village' | 'lgd'): string | null {
  const headers = table.headers;
  const pick = (patterns: RegExp[]): string | null => {
    for (const rx of patterns) {
      const hit = headers.find((h) => rx.test(h.toLowerCase().trim()));
      if (hit) return hit;
    }
    return null;
  };
  if (kind === 'district') {
    return pick([/^dist(rict)?[_\s-]*(code|id)$/, /^dist(rict)?[_\s-]*(name)?$/, /district/]);
  }
  if (kind === 'block') {
    return pick([
      /^(block|taluka|tehsil|sub[_\s-]*dist(rict)?)[_\s-]*(code|id)$/,
      /^(block|taluka|tehsil|sub[_\s-]*dist(rict)?)[_\s-]*(name)?$/,
      /(block|taluka|tehsil)/,
    ]);
  }
  if (kind === 'gp') {
    return pick([
      /^(gp|gram[_\s-]*panchayat)[_\s-]*(code|id)$/,
      /^(gp|gram[_\s-]*panchayat)[_\s-]*(name)?$/,
      /panchayat/,
    ]);
  }
  if (kind === 'village') {
    return pick([
      /^(village|vill)[_\s-]*(code|id)$/,
      /^(village|vill)[_\s-]*(name)?$/,
      /village/,
    ]);
  }
  return pick([/lgd[_\s-]*(gp|village|code|id)/, /^lgd/, /census[_\s-]*code/]);
}

function isAmbiguousStandaloneAdminColumn(colName: string): boolean {
  const n = colName.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (/^(district|dist|state)/.test(n)) return false;
  if (/lgd|censuscode|unique|composite|uid/.test(n)) return false;
  return /^(block|taluka|tehsil|subdist|gp|grampanchayat|panchayat|village|vill)(name|code|id)?$/.test(n) ||
    /(blockname|blockcode|talukaname|gpcode|gpname|panchayatcode|panchayatname|villagecode|villagename)/.test(n);
}

function buildCompositeKeySet(table: ParsedTable, cols: string[], maxRows = 12000): Set<string> {
  const set = new Set<string>();
  const limit = Math.min(table.rowCount, maxRows);
  for (let i = 0; i < limit; i++) {
    const parts = cols.map((c) => (table.rows[i][c] || '').trim().toLowerCase().replace(/\s+/g, ' '));
    if (parts.every((p) => p.length > 0)) {
      set.add(parts.join('||'));
    }
  }
  return set;
}

function detectExplicitContextRelationships(
  tables: ParsedTable[],
  contextDocs: ContextDocument[]
): TableRelationship[] {
  if (tables.length < 2) return [];
  const fullContext = contextDocs.map((d) => d.rawText).join('\n');
  const hasContextGuidance = fullContext.length > 0;
  const relationships: TableRelationship[] = [];
  const seenPairs = new Set<string>();

  // Identify canonical composite administrative keys across tables:
  // (District + Block + GP) > (District + Block) > LGD unique code
  for (let i = 0; i < tables.length; i++) {
    for (let j = i + 1; j < tables.length; j++) {
      const tA = tables[i];
      const tB = tables[j];
      const pairKey = `${tA.id}::${tB.id}`;

      const dA = findAdminColumn(tA, 'district');
      const dB = findAdminColumn(tB, 'district');
      const bA = findAdminColumn(tA, 'block');
      const bB = findAdminColumn(tB, 'block');
      const gA = findAdminColumn(tA, 'gp');
      const gB = findAdminColumn(tB, 'gp');
      const vA = findAdminColumn(tA, 'village');
      const vB = findAdminColumn(tB, 'village');
      const lgdA = findAdminColumn(tA, 'lgd');
      const lgdB = findAdminColumn(tB, 'lgd');

      const candidates: Array<{ colsA: string[]; colsB: string[]; label: string; isComposite: boolean }> = [];
      if (dA && dB && bA && bB && gA && gB && vA && vB) {
        candidates.push({
          colsA: [dA, bA, gA, vA],
          colsB: [dB, bB, gB, vB],
          label: 'Composite village hierarchy (District + Block + GP + Village)',
          isComposite: true,
        });
      }
      if (dA && dB && bA && bB && gA && gB) {
        candidates.push({
          colsA: [dA, bA, gA],
          colsB: [dB, bB, gB],
          label: 'Composite GP hierarchy (District + Block + GP)',
          isComposite: true,
        });
      }
      if (lgdA && lgdB) {
        candidates.push({
          colsA: [lgdA],
          colsB: [lgdB],
          label: 'Unique LGD / Census identifier',
          isComposite: false,
        });
      }
      if (dA && dB && bA && bB) {
        candidates.push({
          colsA: [dA, bA],
          colsB: [dB, bB],
          label: 'Composite block hierarchy (District + Block)',
          isComposite: true,
        });
      }
      if (dA && dB) {
        candidates.push({
          colsA: [dA],
          colsB: [dB],
          label: 'District dimension key',
          isComposite: false,
        });
      }

      for (const cand of candidates) {
        if (seenPairs.has(pairKey)) break;
        const setA = buildCompositeKeySet(tA, cand.colsA);
        const setB = buildCompositeKeySet(tB, cand.colsB);
        if (setA.size < 2 || setB.size < 2) continue;
        const smaller = setA.size <= setB.size ? setA : setB;
        const larger = setA.size <= setB.size ? setB : setA;
        let matches = 0;
        for (const k of smaller) {
          if (larger.has(k)) matches++;
        }
        const overlap = matches / smaller.size;
        if (overlap >= 0.35 && matches >= 2) {
          const leafA = (tA.fileName.split('/').pop() || tA.fileName).toLowerCase();
          const leafB = (tB.fileName.split('/').pop() || tB.fileName).toLowerCase();
          const mentionedInContext =
            hasContextGuidance &&
            (fullContext.toLowerCase().includes(leafA) ||
              fullContext.toLowerCase().includes(leafB) ||
              /composite|district.*block|hierarchy|relationship/i.test(fullContext));

          relationships.push({
            fromTable: tA.tableName,
            fromColumn: cand.colsA.join(' + '),
            toTable: tB.tableName,
            toColumn: cand.colsB.join(' + '),
            overlapRatio: Math.round(overlap * 100) / 100,
            matchedValues: matches,
            type: cand.isComposite ? 'composite-key' : 'shared-dimension',
            source: mentionedInContext ? 'context-documented' : 'schema-inferred',
            note: cand.label,
          });
          seenPairs.add(pairKey);
          break;
        }
      }
    }
  }

  return relationships;
}

function detectRelationships(
  tables: ParsedTable[],
  contextDocs: ContextDocument[],
  isSecc: boolean
): TableRelationship[] {
  if (tables.length < 2) return [];

  // 1. Always establish safe hierarchical composite relationships first
  const explicitRels = detectExplicitContextRelationships(tables, contextDocs);
  if (isSecc && explicitRels.length > 0) {
    // For SECC datasets, strictly follow explicit/hierarchical composite keys and NEVER infer
    // standalone joins on ambiguous block names or GP codes.
    return explicitRels
      .sort((a, b) => {
        const typeRank = (r: TableRelationship) =>
          r.type === 'composite-key' ? 3 : r.type === 'exact-key' ? 2 : 1;
        return typeRank(b) - typeRank(a) || b.overlapRatio - a.overlapRatio || b.matchedValues - a.matchedValues;
      })
      .slice(0, 15);
  }

  const relationships: TableRelationship[] = [...explicitRels];
  const coveredPairs = new Set(explicitRels.map((r) => `${r.fromTable}::${r.toTable}`));

  // Build value sets per candidate join column (id, categorical, year)
  const colValueSets = new Map<string, Set<string>>();
  for (const tbl of tables) {
    const hasDistrictParent = findAdminColumn(tbl, 'district') !== null;
    for (const col of tbl.columns) {
      if (!['id', 'categorical', 'year'].includes(col.type)) continue;
      if (col.uniqueCount < 2 || col.uniqueCount > 20000) continue;
      // Suppress naive standalone joins on ambiguous sub-district admin columns when parent district exists
      if (hasDistrictParent && isAmbiguousStandaloneAdminColumn(col.name)) continue;
      const set = new Set<string>();
      const limit = Math.min(tbl.rowCount, 10000);
      for (let i = 0; i < limit; i++) {
        const v = (tbl.rows[i][col.name] || '').trim().toLowerCase();
        if (v) set.add(v);
      }
      colValueSets.set(`${tbl.tableName}::${col.name}`, set);
    }
  }

  for (let i = 0; i < tables.length; i++) {
    for (let j = i + 1; j < tables.length; j++) {
      const tA = tables[i];
      const tB = tables[j];
      if (coveredPairs.has(`${tA.tableName}::${tB.tableName}`)) continue;
      for (const cA of tA.columns) {
        const setA = colValueSets.get(`${tA.tableName}::${cA.name}`);
        if (!setA || setA.size < 2) continue;
        const normA = cA.name.toLowerCase().replace(/[^a-z0-9]/g, '');

        for (const cB of tB.columns) {
          const setB = colValueSets.get(`${tB.tableName}::${cB.name}`);
          if (!setB || setB.size < 2) continue;
          const normB = cB.name.toLowerCase().replace(/[^a-z0-9]/g, '');

          // Name affinity or strong value overlap
          const nameMatch = normA === normB || normA.includes(normB) || normB.includes(normA);
          const smaller = setA.size <= setB.size ? setA : setB;
          const larger = setA.size <= setB.size ? setB : setA;
          if (!nameMatch && smaller.size < 3) continue;

          let matches = 0;
          for (const val of smaller) {
            if (larger.has(val)) matches++;
          }
          const overlap = matches / smaller.size;
          if (overlap >= 0.5 && matches >= 2 && (nameMatch || overlap >= 0.75)) {
            relationships.push({
              fromTable: tA.tableName,
              fromColumn: cA.name,
              toTable: tB.tableName,
              toColumn: cB.name,
              overlapRatio: Math.round(overlap * 100) / 100,
              matchedValues: matches,
              type: cA.type === 'id' || cB.type === 'id' ? 'exact-key' : 'shared-dimension',
              source: 'schema-inferred',
            });
          }
        }
      }
    }
  }

  // Deduplicate and keep highest-overlap relationships
  return relationships
    .sort((a, b) => b.overlapRatio - a.overlapRatio || b.matchedValues - a.matchedValues)
    .slice(0, 15);
}

function unzipBufferSafe(buffer: Uint8Array): Promise<Record<string, Uint8Array>> {
  return new Promise((resolve, reject) => {
    let entryCount = 0;
    let totalSize = 0;
    unzip(
      buffer,
      {
        filter(file) {
          const clean = file.name.replace(/\\/g, '/');
          if (clean.endsWith('/') || clean.startsWith('__MACOSX/') || clean.includes('/__MACOSX/')) {
            return false;
          }
          const leaf = clean.split('/').pop() || '';
          if (leaf.startsWith('.')) return false;
          const lower = leaf.toLowerCase();
          if (!/\.(csv|tsv|txt|md)$/i.test(lower)) return false;
          entryCount++;
          totalSize += file.originalSize || 0;
          if (entryCount > MAX_ZIP_ENTRIES || totalSize > MAX_UNZIPPED_TOTAL_BYTES) {
            return false;
          }
          return true;
        },
      },
      (err, data) => {
        if (err) reject(err);
        else resolve(data);
      }
    );
  });
}

export async function ingestUploadedFiles(
  fileList: File[],
  onProgress?: (p: IngestionProgress) => void
): Promise<IngestionResult> {
  const issues: ValidationIssue[] = [];
  const extractedFiles: Array<{ name: string; ext: string; text: string; sourceArchive?: string }> = [];
  const uploadedFileNames = fileList.map((f) => f.name);
  const decoder = new TextDecoder('utf-8');

  if (fileList.length === 0) {
    throw new Error('No files were selected. Upload one or more CSV, TXT, or ZIP files.');
  }

  onProgress?.({ stage: 'reading', percent: 5, detail: `Reading ${fileList.length} uploaded file(s)…` });

  for (let i = 0; i < fileList.length; i++) {
    const file = fileList[i];
    const cleanName = sanitizeFileName(file.name);
    const ext = (cleanName.split('.').pop() || '').toLowerCase();

    if (ext === 'zip') {
      if (file.size > MAX_ZIP_BYTES) {
        issues.push({
          severity: 'error',
          file: cleanName,
          message: `ZIP archive exceeds the 50 MB limit (${(file.size / (1024 * 1024)).toFixed(1)} MB) and was skipped.`,
        });
        continue;
      }
      onProgress?.({
        stage: 'unzipping',
        percent: 10 + Math.round(((i + 0.5) / fileList.length) * 20),
        detail: `Extracting ZIP archive ${cleanName}…`,
      });
      try {
        const buf = new Uint8Array(await file.arrayBuffer());
        const entries = await unzipBufferSafe(buf);
        const entryNames = Object.keys(entries);
        if (entryNames.length === 0) {
          issues.push({
            severity: 'warning',
            file: cleanName,
            message: 'ZIP archive contained no supported CSV, TSV, TXT, or MD files.',
          });
        } else {
          issues.push({
            severity: 'info',
            file: cleanName,
            message: `Extracted ${entryNames.length} dataset/context file(s) from archive.`,
          });
          for (const rawEntry of entryNames) {
            const safeEntry = sanitizeFileName(rawEntry);
            const entryExt = (safeEntry.split('.').pop() || '').toLowerCase();
            const text = decoder.decode(entries[rawEntry]);
            extractedFiles.push({ name: safeEntry, ext: entryExt, text, sourceArchive: cleanName });
          }
        }
      } catch (err) {
        issues.push({
          severity: 'error',
          file: cleanName,
          message: `Could not decompress ZIP archive: ${err instanceof Error ? err.message : 'corrupt archive'}.`,
        });
      }
    } else if (['csv', 'tsv', 'txt', 'md'].includes(ext)) {
      if (file.size > MAX_UNZIPPED_TOTAL_BYTES) {
        issues.push({
          severity: 'error',
          file: cleanName,
          message: `File exceeds 100 MB browser processing limit and was skipped.`,
        });
        continue;
      }
      const text = await file.text();
      extractedFiles.push({ name: cleanName, ext, text });
    } else {
      issues.push({
        severity: 'warning',
        file: cleanName,
        message: `Unsupported file type ".${ext || 'unknown'}". Supported formats: CSV, TSV, TXT, MD, ZIP.`,
      });
    }
    await yieldFrame();
  }

  const tables: ParsedTable[] = [];
  const contextDocs: ContextDocument[] = [];

  for (let i = 0; i < extractedFiles.length; i++) {
    const item = extractedFiles[i];
    const basePct = 32 + Math.round((i / Math.max(1, extractedFiles.length)) * 38);

    if (item.ext === 'csv' || item.ext === 'tsv') {
      onProgress?.({
        stage: 'parsing',
        percent: basePct,
        detail: `Parsing ${item.name}…`,
      });
      const { headers, rows, raggedRowCount } = await parseCsvText(item.text, item.name, (rowsParsed) => {
        onProgress?.({
          stage: 'parsing',
          percent: Math.min(72, basePct + 2),
          detail: `Parsing ${item.name} (${rowsParsed.toLocaleString('en-GB')} rows)…`,
        });
      });

      if (headers.length === 0 || rows.length === 0) {
        issues.push({
          severity: 'warning',
          file: item.name,
          message: 'CSV file had no data rows and was skipped.',
        });
        continue;
      }

      onProgress?.({
        stage: 'profiling',
        percent: Math.min(76, basePct + 6),
        detail: `Profiling ${headers.length} columns across ${rows.length.toLocaleString('en-GB')} records in ${item.name}…`,
      });

      const table = await profileTable(item.name, headers, rows, raggedRowCount, item.sourceArchive);
      tables.push(table);

      if (raggedRowCount > 0) {
        issues.push({
          severity: 'warning',
          file: item.name,
          message: `${raggedRowCount.toLocaleString('en-GB')} row(s) had a different column count than the header and were normalized.`,
        });
      }
      const emptyCols = table.columns.filter((c) => c.nonNullCount === 0);
      if (emptyCols.length > 0) {
        issues.push({
          severity: 'warning',
          file: item.name,
          message: `${emptyCols.length} empty column(s) detected: ${emptyCols.slice(0, 3).map((c) => c.name).join(', ')}.`,
        });
      }
      const highNullCols = table.columns.filter((c) => c.nonNullCount > 0 && c.nullCount / table.rowCount > 0.35);
      if (highNullCols.length > 0) {
        issues.push({
          severity: 'info',
          file: item.name,
          message: `${highNullCols.length} column(s) have >35% missing values (${highNullCols.slice(0, 3).map((c) => c.name).join(', ')}).`,
        });
      }
    } else if (item.ext === 'txt' || item.ext === 'md') {
      if (!item.text.trim()) {
        issues.push({ severity: 'warning', file: item.name, message: 'Context document was empty.' });
        continue;
      }
      const doc = parseContextDocument(item.name, item.text, item.sourceArchive);
      contextDocs.push(doc);
      issues.push({
        severity: 'info',
        file: item.name,
        message: `Loaded methodology/context document (${doc.wordCount.toLocaleString('en-GB')} words, ${doc.detectedDates.length} dated reference(s)).`,
      });
    }
  }

  if (tables.length === 0) {
    throw new Error('No valid CSV datasets were found in the uploaded files. Include at least one CSV file (directly or inside a ZIP archive).');
  }

  onProgress?.({
    stage: 'relating',
    percent: 78,
    detail: `Analyzing schema structures and explicit relationships across ${tables.length} dataset table(s)…`,
  });

  const combinedContextText = contextDocs.map((d) => d.rawText).join('\n');
  for (const t of tables) {
    t.role = classifyTableRole(t, combinedContextText);
  }
  const seccCheck = detectSeccAssessment(tables, contextDocs);
  const relationships = detectRelationships(tables, contextDocs, seccCheck.isSecc);

  if (seccCheck.isSecc && seccCheck.primaryFile) {
    issues.push({
      severity: 'info',
      message: `SECC 2011 Maharashtra assessment recognized. Primary analytical table: ${seccCheck.primaryFile}. Companion tables are kept separate and never summed across overlapping files.`,
    });
  }

  if (relationships.length > 0) {
    const topRel = relationships[0];
    const relOrigin = topRel.source === 'context-documented' ? 'explicit composite key' : 'schema match';
    issues.push({
      severity: 'info',
      message: `Verified ${relationships.length} cross-table relationship(s) via ${relOrigin} (${topRel.fromTable} [${topRel.fromColumn}] ↔ ${topRel.toTable} [${topRel.toColumn}], ${Math.round(topRel.overlapRatio * 100)}% overlap).`,
    });
  }

  const totalRecords = tables.reduce((acc, t) => acc + t.rowCount, 0);
  const totalColumns = tables.reduce((acc, t) => acc + t.columnCount, 0);

  return {
    tables,
    contextDocs,
    relationships,
    issues,
    totalFilesProcessed: extractedFiles.length,
    totalRecords,
    totalColumns,
    uploadedFileNames,
    ingestedAt: new Date().toISOString(),
    isSeccAssessment: seccCheck.isSecc,
    primaryTableFile: seccCheck.primaryFile,
  };
}
