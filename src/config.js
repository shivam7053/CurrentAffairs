import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, '..');

/**
 * Parses comma-separated output languages (defaults to ['English', 'Hindi']).
 *
 * @param {string | undefined} rawValue - Raw LANGUAGES env value.
 * @returns {string[]} Deduplicated non-empty language list.
 */
export function parseLanguagesList(rawValue) {
  const text = String(rawValue || '').trim();
  if (!text) return ['English', 'Hindi'];

  const seen = new Set();
  const list = [];
  for (const part of text.split(',')) {
    const cleaned = part.trim();
    if (!cleaned) continue;
    const normalized = cleaned[0].toUpperCase() + cleaned.slice(1).toLowerCase();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      list.push(normalized);
    }
  }
  return list.length > 0 ? list : ['English', 'Hindi'];
}

/**
 * Parses a positive integer environment variable if set.
 *
 * @param {string | undefined} rawValue - Raw env string.
 * @param {string} name - Env variable name for error messages.
 * @returns {number | undefined} Parsed integer or undefined if unset/blank.
 */
function parseOptionalPositiveInt(rawValue, name) {
  if (rawValue === undefined || String(rawValue).trim() === '') {
    return undefined;
  }
  const num = Number(String(rawValue).trim());
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error(`${name} in .env must be a positive integer (got "${rawValue}").`);
  }
  return num;
}

/**
 * Proportionally scales section question counts to match targetTotal using largest-remainder allocation.
 *
 * @param {Array<object>} sections - Validated base sections.
 * @param {number} targetTotal - Desired total number of questions (> 0).
 * @returns {Array<object>} New sections list whose questionCounts sum exactly to targetTotal.
 */
export function scaleSectionsToTotal(sections, targetTotal) {
  const baseTotal = sections.reduce((sum, s) => sum + s.questionCount, 0);
  if (targetTotal === baseTotal) {
    return sections.map((s) => ({ ...s }));
  }

  const allocations = sections.map((section, index) => {
    const exact = (section.questionCount / baseTotal) * targetTotal;
    const count = Math.floor(exact);
    return {
      index,
      section,
      count,
      remainder: exact - count,
    };
  });

  let remaining = targetTotal - allocations.reduce((sum, item) => sum + item.count, 0);
  const byRemainder = [...allocations].sort(
    (a, b) => b.remainder - a.remainder || a.index - b.index
  );

  for (let i = 0; i < remaining; i++) {
    byRemainder[i % byRemainder.length].count += 1;
  }

  return allocations
    .filter((item) => item.count > 0)
    .map((item) => ({
      ...item.section,
      questionCount: item.count,
    }));
}

/**
 * Validates the parsed test structure configuration object.
 *
 * @param {object} structure - Parsed JSON from config/test-structure.json.
 * @param {object} [overrides] - Optional overrides from environment variables.
 * @param {number} [overrides.totalQuestions] - Optional override for totalQuestions.
 * @param {number} [overrides.batchSize] - Optional override for batchSize.
 * @returns {object} Validated structure object.
 */
export function validateTestStructure(structure, overrides = {}) {
  if (!structure || typeof structure !== 'object') {
    throw new Error('Test structure config must be a JSON object.');
  }
  if (!Array.isArray(structure.sections) || structure.sections.length === 0) {
    throw new Error('Test structure must define a non-empty "sections" array.');
  }

  let sectionSum = 0;
  for (const section of structure.sections) {
    if (!section.id || !section.name) {
      throw new Error('Each section must have an "id" and "name".');
    }
    if (!Number.isInteger(section.questionCount) || section.questionCount <= 0) {
      throw new Error(`Section "${section.name}" must have a positive integer questionCount.`);
    }
    sectionSum += section.questionCount;
  }

  const configTotal = Number(structure.totalQuestions ?? sectionSum);
  if (sectionSum !== configTotal) {
    throw new Error(
      `Section questionCounts sum to ${sectionSum}, which does not match totalQuestions (${configTotal}).`
    );
  }

  const targetTotal = overrides.totalQuestions ?? configTotal;
  const scaledSections = scaleSectionsToTotal(structure.sections, targetTotal);

  const batchSize = Number(overrides.batchSize ?? structure.batchSize ?? 20);
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 50) {
    throw new Error(`batchSize must be an integer between 1 and 50 (got ${batchSize}).`);
  }

  return {
    totalQuestions: targetTotal,
    batchSize,
    regionFocus: structure.regionFocus || 'India and World',
    sections: scaledSections,
  };
}

/**
 * Loads environment variables and test structure configuration.
 *
 * @param {object} [options] - Optional overrides.
 * @param {string} [options.structurePath] - Path to test-structure JSON file.
 * @param {boolean} [options.requireApiKey=true] - Whether GEMINI_API_KEY must be set.
 * @returns {object} Resolved runtime configuration.
 */
export function loadConfig({ structurePath, requireApiKey = true } = {}) {
  dotenv.config({ path: path.join(PROJECT_ROOT, '.env') });

  const resolvedStructurePath =
    structurePath || path.join(PROJECT_ROOT, 'config', 'test-structure.json');
  if (!fs.existsSync(resolvedStructurePath)) {
    throw new Error(`Test structure file not found: ${resolvedStructurePath}`);
  }

  const envTotalQuestions = parseOptionalPositiveInt(
    process.env.TOTAL_QUESTIONS,
    'TOTAL_QUESTIONS'
  );
  const envBatchSize = parseOptionalPositiveInt(process.env.BATCH_SIZE, 'BATCH_SIZE');

  const rawStructure = JSON.parse(fs.readFileSync(resolvedStructurePath, 'utf8'));
  const structure = validateTestStructure(rawStructure, {
    totalQuestions: envTotalQuestions,
    batchSize: envBatchSize,
  });

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (requireApiKey && (!apiKey || apiKey === 'your_gemini_api_key_here')) {
    throw new Error(
      'GEMINI_API_KEY is missing. Copy .env.example to .env and set your Gemini API key.'
    );
  }

  const outputDirRaw = process.env.OUTPUT_DIR || './output';
  const outputDir = path.isAbsolute(outputDirRaw)
    ? outputDirRaw
    : path.resolve(PROJECT_ROOT, outputDirRaw);

  const languages = parseLanguagesList(process.env.LANGUAGES);

  return {
    apiKey,
    model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    useGeminiSearch: String(process.env.USE_GEMINI_SEARCH || '').toLowerCase() === 'true',
    outputDir,
    cronSchedule: process.env.CRON_SCHEDULE || '0 7 * * *',
    timeZone: process.env.TIMEZONE || 'Asia/Kolkata',
    examLevel: process.env.EXAM_LEVEL || 'UPSC, SSC, Banking, and State PSC Competitive Exams',
    language: 'English',
    languages,
    structure,
  };
}
