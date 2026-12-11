import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { loadConfig } from './config.js';
import { fetchDailyCurrentAffairs } from './newsFetcher.js';
import { generateAllMcqs, generateDryRunMcqs } from './mcqGenerator.js';
import { translateMcqs, translateDryRunMcqs } from './translator.js';
import { writeTestDocxFile } from './docxBuilder.js';
import { formatDateForTimezone } from './utils.js';

/**
 * Parses a YYYY-MM-DD override string or returns today's formatted date in the configured timezone.
 *
 * @param {string | undefined} dateArg - Optional YYYY-MM-DD string.
 * @param {string} timeZone - IANA timezone name.
 * @returns {{ isoDate: string, displayDate: string }}
 */
export function resolveTargetDate(dateArg, timeZone) {
  if (!dateArg) {
    return formatDateForTimezone(new Date(), timeZone);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateArg)) {
    throw new Error(`Invalid --date format "${dateArg}". Expected YYYY-MM-DD.`);
  }
  const [year, month, day] = dateArg.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  return {
    isoDate: dateArg,
    displayDate: new Intl.DateTimeFormat('en-IN', {
      timeZone: 'UTC',
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(parsed),
  };
}

/**
 * Runs the full daily Current Affairs test generation pipeline, creating one .docx per configured language
 * for the exact same set of questions.
 *
 * @param {object} [options] - Execution options.
 * @param {string} [options.date] - Target date override (YYYY-MM-DD).
 * @param {boolean} [options.dryRun=false] - When true, skips Gemini API and generates sample DOCX files.
 * @param {string} [options.structurePath] - Optional custom test-structure JSON path.
 * @returns {Promise<{ files: Array<{ language: string, docxPath: string, jsonPath: string, sizeBytes: number }>, totalQuestions: number, sourcesCount: number, elapsedSeconds: string }>}
 */
export async function runDailyTestPipeline({ date, dryRun = false, structurePath } = {}) {
  const startedAt = Date.now();
  const config = loadConfig({ structurePath, requireApiKey: !dryRun });
  const dateInfo = resolveTargetDate(date, config.timeZone);

  console.log('============================================================');
  console.log(`Current Affairs Auto Test Maker (${dryRun ? 'DRY RUN' : 'LIVE GEMINI'})`);
  console.log(`Date: ${dateInfo.displayDate} (${dateInfo.isoDate})`);
  console.log(`Target Questions: ${config.structure.totalQuestions}`);
  console.log(`Languages: ${config.languages.join(', ')}`);
  console.log(`Output Folder: ${config.outputDir}`);
  console.log('============================================================');

  let ai = null;
  let newsData;
  let baseQuestions;

  if (dryRun) {
    newsData = {
      date: dateInfo.isoDate,
      displayDate: dateInfo.displayDate,
      sectionBriefs: {},
      sources: [
        {
          title: 'Dry Run Sample Source',
          url: 'https://example.com/dry-run-current-affairs',
        },
      ],
    };
    baseQuestions = generateDryRunMcqs({ config, dateInfo });
  } else {
    ai = new GoogleGenAI({ apiKey: config.apiKey });
    newsData = await fetchDailyCurrentAffairs({ ai, config, dateInfo });
    baseQuestions = await generateAllMcqs({ ai, config, dateInfo, newsData });
  }

  const generatedFiles = [];

  for (const lang of config.languages) {
    let langQuestions;
    if (lang.toLowerCase() === 'english') {
      langQuestions = baseQuestions;
    } else if (dryRun) {
      langQuestions = translateDryRunMcqs(baseQuestions, lang);
    } else {
      langQuestions = await translateMcqs({
        ai,
        model: config.model,
        questions: baseQuestions,
        targetLanguage: lang,
        batchSize: config.structure.batchSize,
        examLevel: config.examLevel,
      });
    }

    const { docxPath, sizeBytes } = await writeTestDocxFile({
      config,
      dateInfo,
      questions: langQuestions,
      language: lang,
    });

    const jsonPath = path.join(
      config.outputDir,
      `Current_Affairs_Test_${dateInfo.isoDate}_${lang}.json`
    );
    fs.writeFileSync(
      jsonPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          date: dateInfo.isoDate,
          displayDate: dateInfo.displayDate,
          language: lang,
          totalQuestions: langQuestions.length,
          sources: newsData.sources,
          questions: langQuestions,
        },
        null,
        2
      ),
      'utf8'
    );

    generatedFiles.push({ language: lang, docxPath, jsonPath, sizeBytes });
  }

  const elapsedSeconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log('------------------------------------------------------------');
  console.log(`SUCCESS: Generated ${baseQuestions.length} MCQs in ${elapsedSeconds}s`);
  for (const file of generatedFiles) {
    console.log(
      `[${file.language}] DOCX: ${file.docxPath} (${(file.sizeBytes / 1024).toFixed(1)} KB)`
    );
    console.log(`[${file.language}] JSON: ${file.jsonPath}`);
  }
  console.log('------------------------------------------------------------');

  return {
    files: generatedFiles,
    totalQuestions: baseQuestions.length,
    sourcesCount: newsData.sources.length,
    elapsedSeconds,
  };
}
