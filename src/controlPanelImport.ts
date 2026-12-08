import { ingestUploadedFiles } from './ingestion';
import {
  buildDashboardFromIngestion,
  mergeEditorialSynthesis,
  type GeminiEditorialSynthesis,
} from './dashboardAdapter';
import type { DashboardBundle, IngestionProgress, IngestionResult, ValidationIssue } from './types';

declare global {
  interface Window {
    __FOLIO__?: {
      applyBundle: (bundle: DashboardBundle) => void;
      restoreDefault: () => void;
      isCustomActive: () => boolean;
      announceStatus: (msg: string) => void;
    };
  }
}

function fmt(n: number): string {
  return new Intl.NumberFormat('en-GB').format(n);
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | null | undefined> = {},
  children: Array<Node | string | null | undefined> = []
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined) continue;
    if (k === 'text') node.textContent = v;
    else if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
  for (const ch of children) {
    if (ch !== null && ch !== undefined) {
      node.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
    }
  }
  return node;
}

function initDataImportPanel() {
  const tabThemeBtn = document.getElementById('cpTabTheme') as HTMLButtonElement | null;
  const tabImportBtn = document.getElementById('cpTabImport') as HTMLButtonElement | null;
  const themeView = document.getElementById('cpViewTheme');
  const importView = document.getElementById('cpViewImport');

  const dropzone = document.getElementById('diDropzone');
  const fileInput = document.getElementById('diFileInput') as HTMLInputElement | null;
  const browseBtn = document.getElementById('diBrowseBtn') as HTMLButtonElement | null;
  const stagedWrap = document.getElementById('diStagedWrap');
  const stagedList = document.getElementById('diStagedList');
  const processBtn = document.getElementById('diProcessBtn') as HTMLButtonElement | null;
  const clearStagedBtn = document.getElementById('diClearStagedBtn') as HTMLButtonElement | null;

  const progressWrap = document.getElementById('diProgressWrap');
  const progressBar = document.getElementById('diProgressFill');
  const progressPct = document.getElementById('diProgressPct');
  const progressLabel = document.getElementById('diProgressLabel');

  const errorBox = document.getElementById('diErrorBox');
  const summaryWrap = document.getElementById('diSummaryWrap');
  const metricsGrid = document.getElementById('diMetricsGrid');
  const reconcileWrap = document.getElementById('diReconcileWrap');
  const reconcileList = document.getElementById('diReconcileList');
  const tablesList = document.getElementById('diTablesList');
  const relsWrap = document.getElementById('diRelsWrap');
  const relsList = document.getElementById('diRelsList');
  const issuesList = document.getElementById('diIssuesList');
  const restoreBtn = document.getElementById('diRestoreBtn') as HTMLButtonElement | null;
  const importTabBadge = document.getElementById('cpImportBadge');
  const footerNote = document.getElementById('themeStorageNote');

  if (
    !tabThemeBtn ||
    !tabImportBtn ||
    !themeView ||
    !importView ||
    !dropzone ||
    !fileInput ||
    !browseBtn ||
    !stagedWrap ||
    !stagedList ||
    !processBtn ||
    !clearStagedBtn ||
    !progressWrap ||
    !progressBar ||
    !progressPct ||
    !progressLabel ||
    !errorBox ||
    !summaryWrap ||
    !metricsGrid ||
    !tablesList ||
    !relsWrap ||
    !relsList ||
    !issuesList ||
    !restoreBtn
  ) {
    return;
  }

  let stagedFiles: File[] = [];
  let isProcessing = false;
  let lastIngestion: IngestionResult | null = null;

  function switchTab(tab: 'theme' | 'import') {
    const isTheme = tab === 'theme';
    tabThemeBtn!.setAttribute('aria-pressed', String(isTheme));
    tabImportBtn!.setAttribute('aria-pressed', String(!isTheme));
    themeView!.hidden = !isTheme;
    importView!.hidden = isTheme;
  }

  tabThemeBtn.addEventListener('click', () => switchTab('theme'));
  tabImportBtn.addEventListener('click', () => switchTab('import'));

  function showError(message: string | null) {
    if (!message) {
      errorBox!.hidden = true;
      errorBox!.textContent = '';
      return;
    }
    errorBox!.hidden = false;
    errorBox!.textContent = message;
  }

  function setProgress(p: IngestionProgress | null) {
    if (!p) {
      progressWrap!.hidden = true;
      return;
    }
    progressWrap!.hidden = false;
    const clamped = Math.max(0, Math.min(100, Math.round(p.percent)));
    progressBar!.style.transform = `scaleX(${(clamped / 100).toFixed(3)})`;
    progressPct!.textContent = `${clamped}%`;
    progressLabel!.textContent = p.detail;
  }

  function formatBytes(bytes: number): string {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${bytes} B`;
  }

  function renderStagedFiles() {
    stagedList!.textContent = '';
    if (stagedFiles.length === 0) {
      stagedWrap!.hidden = true;
      return;
    }
    stagedWrap!.hidden = false;
    stagedFiles.forEach((f, idx) => {
      const ext = (f.name.split('.').pop() || '').toUpperCase();
      const rmBtn = createEl('button', {
        type: 'button',
        class: 'di-file-remove',
        'aria-label': `Remove ${f.name}`,
        text: '×',
      });
      rmBtn.addEventListener('click', () => {
        if (isProcessing) return;
        stagedFiles.splice(idx, 1);
        renderStagedFiles();
      });
      const li = createEl('li', { class: 'di-file-item' }, [
        createEl('span', { class: 'di-file-badge mono-meta', text: ext || 'FILE' }),
        createEl('span', { class: 'di-file-name', text: f.name }),
        createEl('span', { class: 'mono-meta', text: formatBytes(f.size) }),
        rmBtn,
      ]);
      stagedList!.appendChild(li);
    });
    processBtn!.disabled = isProcessing || stagedFiles.length === 0;
    processBtn!.textContent = lastIngestion ? 'Replace active dataset →' : 'Process & load dataset →';
  }

  function addFiles(incoming: FileList | File[]) {
    if (isProcessing) return;
    showError(null);
    const arr = Array.from(incoming);
    for (const f of arr) {
      const exists = stagedFiles.some((sf) => sf.name === f.name && sf.size === f.size);
      if (!exists) stagedFiles.push(f);
    }
    renderStagedFiles();
  }

  browseBtn.addEventListener('click', () => {
    if (!isProcessing) fileInput.click();
  });

  dropzone.addEventListener('click', (e) => {
    if (e.target === browseBtn || isProcessing) return;
    fileInput.click();
  });

  dropzone.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && !isProcessing) {
      e.preventDefault();
      fileInput.click();
    }
  });

  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files.length > 0) {
      addFiles(fileInput.files);
      fileInput.value = '';
    }
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (!isProcessing) dropzone.classList.add('is-dragover');
  });
  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('is-dragover');
  });
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('is-dragover');
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      addFiles(e.dataTransfer.files);
    }
  });

  clearStagedBtn.addEventListener('click', () => {
    if (isProcessing) return;
    stagedFiles = [];
    showError(null);
    renderStagedFiles();
  });

  function renderValidationSummary(result: IngestionResult, bundle: DashboardBundle, extraIssues: ValidationIssue[]) {
    summaryWrap!.hidden = false;
    restoreBtn!.hidden = false;
    const primaryCount = bundle.primaryRecordCount ?? result.totalRecords;
    const primaryUnit = bundle.primaryUnitLabel || 'Records';

    if (importTabBadge) {
      importTabBadge.textContent = ` · ${fmt(primaryCount)}`;
    }
    if (footerNote) {
      footerNote.textContent = `Active: ${fmt(primaryCount)} ${primaryUnit.toLowerCase()}`;
    }

    // 4 compact metric tiles — never present overlapping raw table row sums as a research metric
    metricsGrid!.textContent = '';
    const metrics = [
      { label: primaryUnit, val: fmt(primaryCount) },
      { label: 'CSV tables', val: fmt(result.tables.length) },
      { label: 'Columns', val: fmt(result.totalColumns) },
      { label: 'Context docs', val: fmt(result.contextDocs.length) },
    ];
    for (const m of metrics) {
      metricsGrid!.appendChild(
        createEl('div', { class: 'di-stat-cell' }, [
          createEl('span', { class: 'di-stat-num num', text: m.val }),
          createEl('span', { class: 'mono-meta', text: m.label }),
        ])
      );
    }

    // Reconciled control totals when available (e.g. SECC 2011 Maharashtra assessment)
    if (reconcileWrap && reconcileList) {
      reconcileList.textContent = '';
      if (bundle.reconciliation && bundle.reconciliation.length > 0) {
        reconcileWrap.hidden = false;
        for (const item of bundle.reconciliation) {
          reconcileList.appendChild(
            createEl('li', { class: 'di-struct-item' }, [
              createEl('span', { class: 'di-struct-name', text: item.label }),
              createEl('span', { class: 'mono-meta num', text: item.formatted }),
            ])
          );
        }
      } else {
        reconcileWrap.hidden = true;
      }
    }

    // Detected table structures (with role tags so overlapping tables are clearly separated)
    tablesList!.textContent = '';
    for (const t of result.tables) {
      const numCount = t.columns.filter((c) => c.type === 'numeric').length;
      const catCount = t.columns.filter((c) => c.type === 'categorical' || c.type === 'boolean').length;
      const timeCount = t.columns.filter((c) => c.type === 'year' || c.type === 'date').length;
      const roleTag = t.role && t.role !== 'general' ? ` [${t.role}]` : '';
      const meta = `${fmt(t.rowCount)} rows · ${t.columnCount} cols (${numCount} num, ${catCount} cat${timeCount ? `, ${timeCount} time` : ''})`;
      tablesList!.appendChild(
        createEl('li', { class: 'di-struct-item' }, [
          createEl('span', { class: 'di-struct-name', text: `${t.fileName}${roleTag}` }),
          createEl('span', { class: 'mono-meta', text: meta }),
        ])
      );
    }
    for (const doc of result.contextDocs) {
      tablesList!.appendChild(
        createEl('li', { class: 'di-struct-item' }, [
          createEl('span', { class: 'di-struct-name', text: `${doc.fileName} (context)` }),
          createEl('span', {
            class: 'mono-meta',
            text: `${fmt(doc.wordCount)} words · ${doc.explicitJoinNotes?.length || 0} relationship rule(s)`,
          }),
        ])
      );
    }

    // Relationships
    relsList!.textContent = '';
    if (result.relationships.length > 0) {
      relsWrap!.hidden = false;
      for (const rel of result.relationships.slice(0, 6)) {
        const badge = rel.type === 'composite-key' ? 'Composite' : rel.source === 'context-documented' ? 'Context' : 'Inferred';
        relsList!.appendChild(
          createEl('li', { class: 'di-rel-item mono-meta' }, [
            `[${badge}] ${rel.fromTable} (${rel.fromColumn}) ↔ ${rel.toTable} (${rel.toColumn}) · ${Math.round(rel.overlapRatio * 100)}%`,
          ])
        );
      }
    } else {
      relsWrap!.hidden = true;
    }

    // Validation log
    issuesList!.textContent = '';
    const allIssues = [...result.issues, ...extraIssues];
    if (allIssues.length === 0) {
      issuesList!.appendChild(
        createEl('li', { class: 'di-issue di-issue--info' }, [
          createEl('span', { class: 'di-issue-tag mono-meta', text: 'OK' }),
          createEl('span', { text: 'All files parsed cleanly with zero structural warnings.' }),
        ])
      );
    } else {
      for (const iss of allIssues.slice(0, 12)) {
        const tag = iss.severity === 'error' ? 'ERR' : iss.severity === 'warning' ? 'WARN' : 'OK';
        const prefix = iss.file ? `${iss.file}: ` : '';
        issuesList!.appendChild(
          createEl('li', { class: `di-issue di-issue--${iss.severity}` }, [
            createEl('span', { class: 'di-issue-tag mono-meta', text: tag }),
            createEl('span', { text: `${prefix}${iss.message}` }),
          ])
        );
      }
    }
  }

  async function processFiles() {
    if (isProcessing || stagedFiles.length === 0) return;
    isProcessing = true;
    processBtn!.disabled = true;
    clearStagedBtn!.disabled = true;
    restoreBtn!.disabled = true;
    showError(null);

    const extraIssues: ValidationIssue[] = [];

    try {
      const ingestion = await ingestUploadedFiles(stagedFiles, (p) => setProgress(p));

      setProgress({
        stage: 'adapting',
        percent: 84,
        detail: `Computing reconciled aggregates across ${ingestion.tables.length} table(s) for all 10 charts…`,
      });
      await new Promise((r) => requestAnimationFrame(r));

      const { bundle: baseBundle, geminiPayload } = buildDashboardFromIngestion(ingestion);
      let finalBundle = baseBundle;

      // Send ONLY compact schema + aggregates + context excerpt (never raw rows) to /api/analyze-dataset
      const payloadKb = (JSON.stringify(geminiPayload).length / 1024).toFixed(1);
      setProgress({
        stage: 'synthesizing',
        percent: 90,
        detail: `Synthesizing methodology-aware research narrative (${payloadKb} KB summary payload)…`,
      });

      try {
        const resp = await fetch('/api/analyze-dataset', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(geminiPayload),
        });
        const json = await resp.json().catch(() => ({}));
        if (resp.ok && json && json.synthesis) {
          finalBundle = mergeEditorialSynthesis(baseBundle, json.synthesis as GeminiEditorialSynthesis);
          extraIssues.push({
            severity: 'info',
            message: `Research narrative refined via ${json.model || 'Gemini'} from compact ${payloadKb} KB summary (0 raw rows sent).`,
          });
        } else {
          extraIssues.push({
            severity: 'info',
            message: `Using deterministic programmatic research narratives (AI refinement unavailable: ${json?.error || `HTTP ${resp.status}`}).`,
          });
        }
      } catch (netErr) {
        extraIssues.push({
          severity: 'info',
          message: `Using deterministic programmatic research narratives (${netErr instanceof Error ? netErr.message : 'network unavailable'}).`,
        });
      }

      setProgress({
        stage: 'rendering',
        percent: 97,
        detail: 'Updating all 10 interactive charts, KPIs, and data tables…',
      });
      await new Promise((r) => requestAnimationFrame(r));

      if (!window.__FOLIO__) {
        throw new Error('Dashboard rendering engine is not initialized.');
      }

      window.__FOLIO__.applyBundle(finalBundle);
      lastIngestion = ingestion;
      renderValidationSummary(ingestion, finalBundle, extraIssues);

      const activeCount = finalBundle.primaryRecordCount ?? ingestion.totalRecords;
      const activeUnit = (finalBundle.primaryUnitLabel || 'records').toLowerCase();
      setProgress({
        stage: 'rendering',
        percent: 100,
        detail: `Loaded ${fmt(activeCount)} ${activeUnit} across ${ingestion.tables.length} CSV table(s).`,
      });

      // Clear staging queue so user can easily drop replacement files next time
      stagedFiles = [];
      renderStagedFiles();
      window.__FOLIO__.announceStatus(
        `Dataset imported: ${fmt(activeCount)} ${activeUnit} across ${ingestion.tables.length} tables.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to process uploaded files.';
      showError(msg);
      setProgress(null);
    } finally {
      isProcessing = false;
      processBtn!.disabled = stagedFiles.length === 0;
      clearStagedBtn!.disabled = false;
      restoreBtn!.disabled = false;
    }
  }

  processBtn.addEventListener('click', processFiles);

  restoreBtn.addEventListener('click', () => {
    if (isProcessing || !window.__FOLIO__) return;
    window.__FOLIO__.restoreDefault();
    lastIngestion = null;
    summaryWrap.hidden = true;
    restoreBtn.hidden = true;
    setProgress(null);
    showError(null);
    if (importTabBadge) importTabBadge.textContent = '';
    if (footerNote) footerNote.textContent = 'Saved on this device';
    renderStagedFiles();
    window.__FOLIO__.announceStatus('Restored original 412-record sample dataset.');
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initDataImportPanel);
} else {
  initDataImportPanel();
}
