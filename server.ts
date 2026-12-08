import express from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\b(503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|temporar|deadline|timeout)\b/i.test(msg);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '512kb' }));

  // Server-side Gemini synthesis endpoint operating strictly on compact schemas & aggregates
  app.post('/api/analyze-dataset', async (req, res) => {
    try {
      const payload = req.body;
      if (
        !payload ||
        typeof payload !== 'object' ||
        !payload.datasetSummary ||
        !payload.computedCharts
      ) {
        res.status(400).json({ error: 'Invalid dataset summary payload.' });
        return;
      }

      const ai = createGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'GEMINI_API_KEY is not configured on the server. Using programmatic editorial summaries.',
          code: 'MISSING_API_KEY',
        });
        return;
      }

      const serialized = JSON.stringify(payload);
      if (serialized.length > 180000) {
        res.status(413).json({
          error: 'Summary payload exceeded size limit. Only compact aggregates should be sent.',
        });
        return;
      }

      const sectionSchema = {
        type: Type.OBJECT,
        properties: {
          headline: {
            type: Type.STRING,
            description: 'Concise editorial headline (4 to 7 words max) reflecting the real computed findings.',
          },
          col1: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: '1 to 2 short factual paragraphs citing exact reconciled numbers from the computed aggregates.',
          },
          col2: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: '1 to 2 short factual paragraphs highlighting methodology, distinctions, or interactive cues.',
          },
          lede: {
            type: Type.STRING,
            description: 'Optional concise 1-sentence intro (used for s06).',
          },
        },
        required: ['headline', 'col1', 'col2'],
      };

      const responseSchema = {
        type: Type.OBJECT,
        properties: {
          mastheadTitle: {
            type: Type.STRING,
            description: 'Short report title for the masthead.',
          },
          heroHeadline: {
            type: Type.STRING,
            description: 'Editorial display headline (5 to 8 words max).',
          },
          heroLede: {
            type: Type.STRING,
            description: '2-sentence executive summary grounded in the computed figures and methodology.',
          },
          kpiCaptions: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Exactly 4 concise captions (8-14 words each) matching KPI 1 through KPI 4.',
          },
          sections: {
            type: Type.OBJECT,
            properties: {
              s02: sectionSchema,
              s03: sectionSchema,
              s04: sectionSchema,
              s05: sectionSchema,
              s06: sectionSchema,
              s07: sectionSchema,
              s08: sectionSchema,
              s09: sectionSchema,
              s10: sectionSchema,
            },
            required: ['s02', 's03', 's04', 's05', 's06', 's07', 's08', 's09', 's10'],
          },
          scrollySteps: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                body: { type: Type.STRING },
              },
              required: ['title', 'body'],
            },
            description: 'Exactly 3 scrollytelling step titles and short bodies for Section 06.',
          },
          methodologySummary: {
            type: Type.STRING,
            description: 'Concise 2-sentence methodology & dataset provenance summary synthesized in original prose.',
          },
        },
        required: [
          'mastheadTitle',
          'heroHeadline',
          'heroLede',
          'kpiCaptions',
          'sections',
          'scrollySteps',
          'methodologySummary',
        ],
      };

      const prompt = [
        'You are a senior socioeconomic data researcher writing crisp, publication-grade copy for a 10-spread interactive analytics report.',
        'STRICT RULES:',
        '1. Use ONLY exact numbers, reconciled control totals, entities, and units present in the JSON summary below. NEVER invent statistics or sum overlapping table row counts.',
        '2. Follow every item in datasetSummary.analyticalConstraints if provided.',
        '3. Use contextDocuments ONLY to understand research methodology and domain definitions — NEVER copy or paste sentences verbatim from the context documents.',
        '4. Clearly distinguish historical vulnerability estimates from actual observed dropout rates whenever discussing risk estimates.',
        '5. NEVER imply causation from correlations, scatter plots, or OLS slopes; describe them strictly as cross-sectional associations.',
        '6. Keep headlines crisp (4-7 words) and paragraphs concise (24-44 words each), analytical, and direct.',
        '',
        'AGGREGATED DATASET & METHODOLOGY SUMMARY:',
        serialized,
      ].join('\n');

      const systemInstruction =
        'You synthesize accurate, non-causal, publication-grade research narratives from pre-aggregated statistics and methodology documents. Never fabricate figures, never copy context prose verbatim, and never equate historical vulnerability estimates with observed dropout rates.';

      // Try gemini-4-hydrogen (low thinking for fast JSON synthesis) with retry on transient 503/429,
      // and fall back to gemini-3.1-flash-lite if gemini-4-hydrogen is experiencing temporary high demand.
      const attempts: Array<{ model: string; thinkingLow: boolean; delayMs: number }> = [
        { model: 'gemini-4-hydrogen', thinkingLow: true, delayMs: 0 },
        { model: 'gemini-4-hydrogen', thinkingLow: true, delayMs: 1200 },
        { model: 'gemini-3.1-flash-lite', thinkingLow: false, delayMs: 400 },
        { model: 'gemini-3.1-flash-lite', thinkingLow: false, delayMs: 1500 },
      ];

      let rawText = '';
      let usedModel = '';
      let lastError: unknown = null;

      for (const attempt of attempts) {
        if (attempt.delayMs > 0) await sleep(attempt.delayMs);
        try {
          const config: Record<string, unknown> = {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema,
          };
          if (attempt.thinkingLow) {
            config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
          }
          const response = await ai.models.generateContent({
            model: attempt.model,
            contents: prompt,
            config,
          });
          const candidate = (response.text ?? '').trim();
          if (candidate) {
            rawText = candidate;
            usedModel = attempt.model;
            break;
          }
          lastError = new Error(`${attempt.model} returned an empty response.`);
        } catch (err) {
          lastError = err;
          if (!isTransientError(err)) {
            throw err;
          }
        }
      }

      if (!rawText) {
        throw lastError instanceof Error ? lastError : new Error('All Gemini synthesis attempts failed.');
      }

      const parsed = JSON.parse(rawText);
      res.json({ synthesis: parsed, model: usedModel });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unexpected server error during synthesis.';
      const status =
        /API_KEY_INVALID|400/i.test(message) ? 400 :
        /PERMISSION_DENIED|403/i.test(message) ? 403 :
        /RESOURCE_EXHAUSTED|429/i.test(message) ? 429 :
        /UNAVAILABLE|503/i.test(message) ? 503 : 502;
      res.status(status).json({ error: message });
    }
  });

  if (isProduction) {
    const distDir = resolve(rootDir, 'dist');
    if (existsSync(distDir)) {
      app.use(express.static(distDir));
    }
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'mpa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Folio dashboard server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
