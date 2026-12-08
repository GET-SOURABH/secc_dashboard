export type ColumnType =
  | 'numeric'
  | 'year'
  | 'date'
  | 'categorical'
  | 'likert'
  | 'boolean'
  | 'id'
  | 'text';

export interface ColumnProfile {
  name: string;
  cleanName: string;
  type: ColumnType;
  nonNullCount: number;
  nullCount: number;
  uniqueCount: number;
  unitHint: string; // '%', '$', '€', '£', 'bps', 'bn', 'M', ''
  isPercent: boolean;
  isCurrency: boolean;
  // Numeric stats
  min?: number;
  max?: number;
  sum?: number;
  mean?: number;
  median?: number;
  stdDev?: number;
  p25?: number;
  p75?: number;
  // Categorical top values
  topValues: Array<{ value: string; count: number; share: number }>;
  sampleValues: string[];
  // Likert 5-point distribution [SD, D, N, A, SA] percentages if detected
  likertDist?: [number, number, number, number, number];
}

export type TableRole =
  | 'primary-ranking'
  | 'village-records'
  | 'source-data'
  | 'calculation'
  | 'documentation'
  | 'general';

export interface ParsedTable {
  id: string;
  fileName: string;
  tableName: string;
  rowCount: number;
  columnCount: number;
  headers: string[];
  rows: Record<string, string>[];
  numericCache: Record<string, (number | null)[]>;
  columns: ColumnProfile[];
  raggedRowCount: number;
  duplicateRowCount: number;
  sourceArchive?: string;
  role?: TableRole;
}

export interface TableRelationship {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  overlapRatio: number;
  matchedValues: number;
  type: 'exact-key' | 'shared-dimension' | 'composite-key';
  source?: 'context-documented' | 'schema-inferred';
  note?: string;
}

export interface ContextDocument {
  fileName: string;
  sourceArchive?: string;
  charCount: number;
  wordCount: number;
  rawText: string;
  titleHint: string;
  methodologyExcerpt: string;
  detectedDates: Array<{ date: string; year: number; pos: number; snippet: string }>;
  mentionedFiles?: string[];
  explicitJoinNotes?: string[];
}

export interface ValidationIssue {
  severity: 'info' | 'warning' | 'error';
  file?: string;
  message: string;
}

export interface IngestionProgress {
  stage: 'reading' | 'unzipping' | 'parsing' | 'profiling' | 'relating' | 'adapting' | 'synthesizing' | 'rendering';
  percent: number;
  detail: string;
}

export interface ReconciliationItem {
  label: string;
  value: number;
  formatted: string;
  source: string;
}

export interface IngestionResult {
  tables: ParsedTable[];
  contextDocs: ContextDocument[];
  relationships: TableRelationship[];
  issues: ValidationIssue[];
  totalFilesProcessed: number;
  totalRecords: number;
  totalColumns: number;
  uploadedFileNames: string[];
  ingestedAt: string;
  isSeccAssessment?: boolean;
  primaryTableFile?: string;
}

export interface KpiCardSpec {
  displayPrefix: string;
  countUpValue: number;
  decimals: number;
  displaySuffix: string;
  ariaLabel: string;
  caption: string;
  delta?: string;
}

export interface SectionCopySpec {
  kicker: string;
  headlineLines: [string, string, string];
  lede?: string;
  bodyCol1: string[];
  bodyCol2: string[];
}

export interface DashboardBundle {
  isCustom: boolean;
  sourceLabel: string;
  mastheadBrand: string;
  mastheadTitle: string;
  bandTitle?: string;
  mastheadYear: string;
  mastheadMeta: string;
  lockEditorialIdentity?: boolean;
  primaryRecordCount?: number;
  primaryUnitLabel?: string;
  reconciliation?: ReconciliationItem[];
  kpis: KpiCardSpec[];
  sections: Array<{ id: string; num: string; short: string; folioL: string; folioR: string }>;
  copy: {
    s01: SectionCopySpec;
    s02: SectionCopySpec;
    s03: SectionCopySpec;
    s04: SectionCopySpec;
    s05: SectionCopySpec;
    s06: SectionCopySpec & {
      steps: Array<{ micro: string; tabLabel: string; title: string; body: string }>;
    };
    s07: SectionCopySpec;
    s08: SectionCopySpec & {
      waffleSubCaption: string;
      summaryStats: Array<{ value: string; label: string }>;
    };
    s09: SectionCopySpec;
    s10: SectionCopySpec & {
      outlookTitle: string;
      tableHeading: string;
      searchPlaceholder: string;
    };
    colophon: {
      subtitle: string;
      aboutTitle: string;
      aboutBody: string;
      methodTitle: string;
      methodBody: string;
      noteTitle: string;
      noteBody: string;
    };
  };
  chartMeta: {
    s01Title: string;
    s01UnitNote: string;
    s01ModeLabels: { all: string; region: string; assetSize: string; role: string };
    s01Caption: string;
    s02aTitle: string;
    s02aCaption: string;
    s02bTitle: string;
    s02bCaption: string;
    s02bMetricColLabel: string;
    s02bDimColLabel: string;
    s03Title: string;
    s03Caption: string;
    s03PeriodALabel: string;
    s03PeriodBLabel: string;
    s03Unit: string;
    s03MaxVal: number;
    s04LeadPrefix: string;
    s04LeadTemplate: string;
    s04Caption: string;
    s05Title: string;
    s05Caption: string;
    s05Unit: string;
    s05NoteLabel: string;
    s06Caption: string;
    s06UnitPrefix: string;
    s06UnitSuffix: string;
    s06StepKeys: [string, string, string];
    s07Caption: string;
    s07RowHeader: string;
    s07Unit: string;
    s07MaxScale: number;
    s08aTitle: string;
    s08aCaption: string;
    s08aLabels: [string, string, string];
    s08bTitle: string;
    s08bCaption: string;
    s08bScaleLabels: [string, string, string, string, string];
    s09Title: string;
    s09Caption: string;
    s09XLabel: string;
    s09YLabel: string;
    s09YUnit: string;
    s09XMin: number;
    s09XMax: number;
    s09YMin: number;
    s09YMax: number;
    s10aCaption: string;
    s10bEntityLabel: string;
    s10bGroupLabel: string;
    s10bCols: Array<{
      key: string;
      label: string;
      num: boolean;
      nosort?: boolean;
      barMax?: number;
      decimals?: number;
      isDelta?: boolean;
      prefix?: string;
      suffix?: string;
    }>;
    s10bCsvFileName: string;
  };
  data: {
    palette: string[];
    heroMatrix: {
      total: number;
      renderSquares: number;
      recordsPerSquare: number;
      region: Array<{ name: string; count: number; squares: number }>;
      assetSize: Array<{ name: string; count: number; squares: number }>;
      role: Array<{ name: string; count: number; squares: number }>;
    };
    sampleFunction: Array<{ name: string; value: number; color: string; text: string }>;
    sampleRegion: Array<{ region: string; n: number; share: number; medianBook: number }>;
    priorities: Array<{ item: string; y2024: number; y2026: number }>;
    riskLimits: {
      maxAll: number;
      labels: [string, string, string];
      colors: [string, string, string];
      regions: Record<string, { n: number; values: [number, number, number] }>;
    };
    regulationLine: Array<{ year: number; label?: string; value: number }>;
    regulationEvents: Array<{
      id: string;
      pos: number;
      date: string;
      short: string;
      title: string;
      summary: string;
      why: string;
    }>;
    volume: {
      series: Array<{ key: string; label: string; color: string }>;
      years: Array<Record<string, any> & { year: string; total: number; est: boolean }>;
    };
    exposure: {
      cols: string[];
      rows: Array<{ sector: string; vals: number[] }>;
    };
    waffle: Record<string, { verified: number; estimated: number; none: number }>;
    likert: Array<{ id: number; text: string; vals: [number, number, number, number, number] }>;
    pricing: {
      sectors: Array<{ name: string; color: string; shape: 'circle' | 'square' | 'triangle' | 'diamond' | 'hollow' }>;
      deals: Array<{ id: number; label?: string; sector: string; score: number; bps: number }>;
    };
    outlookBars: {
      maxAll: number;
      labels: [string, string, string];
      colors: [string, string, string];
      values: [number, number, number];
    };
    markets: Array<Record<string, any>>;
    marketRegions: string[];
  };
}
