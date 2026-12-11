import { Type } from '@google/genai';
import { normalizeQuestionText, splitIntoBatches, withRetry } from './utils.js';

const MCQ_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    questions: {
      type: Type.ARRAY,
      description: 'List of multiple-choice questions.',
      items: {
        type: Type.OBJECT,
        properties: {
          question: {
            type: Type.STRING,
            description: 'Clear, exam-grade MCQ question text without leading number.',
          },
          options: {
            type: Type.OBJECT,
            properties: {
              A: { type: Type.STRING, description: 'Option A text without "A)" prefix.' },
              B: { type: Type.STRING, description: 'Option B text without "B)" prefix.' },
              C: { type: Type.STRING, description: 'Option C text without "C)" prefix.' },
              D: { type: Type.STRING, description: 'Option D text without "D)" prefix.' },
            },
            required: ['A', 'B', 'C', 'D'],
          },
          correctOption: {
            type: Type.STRING,
            enum: ['A', 'B', 'C', 'D'],
            description: 'Single letter of the correct option: A, B, C, or D.',
          },
          solution: {
            type: Type.STRING,
            description: 'Detailed, factual solution explaining why the answer is correct.',
          },
        },
        required: ['question', 'options', 'correctOption', 'solution'],
      },
    },
  },
  required: ['questions'],
};

const VALID_OPTION_KEYS = ['A', 'B', 'C', 'D'];

/**
 * Strips accidental leading numbering or option prefixes (e.g. "1. ", "A) ") from generated text.
 *
 * @param {string} text - Raw text string.
 * @param {RegExp} prefixPattern - Leading prefix pattern to strip.
 * @returns {string} Cleaned text.
 */
function stripPrefix(text, prefixPattern) {
  return String(text || '').replace(prefixPattern, '').trim();
}

/**
 * Validates and deduplicates generated MCQ objects against previously accepted question stems.
 *
 * @param {Array<object>} rawQuestions - Candidate MCQ objects from Gemini JSON output.
 * @param {Set<string>} seenStems - Mutable set of normalized question texts already accepted.
 * @param {string} sectionId - Section identifier.
 * @param {string} sectionName - Section display name.
 * @returns {Array<object>} Validated, unique MCQ items.
 */
export function validateAndDeduplicateQuestions(rawQuestions, seenStems, sectionId, sectionName) {
  if (!Array.isArray(rawQuestions)) return [];

  const accepted = [];
  for (const item of rawQuestions) {
    if (!item || typeof item !== 'object') continue;

    const question = stripPrefix(item.question, /^\d+[\.\)]\s*/);
    const opts = item.options;
    const correctOption = String(item.correctOption || '').trim().toUpperCase();
    const solution = String(item.solution || '').trim();

    if (!question || !opts || typeof opts !== 'object') continue;
    if (!VALID_OPTION_KEYS.includes(correctOption) || !solution) continue;

    const cleanedOptions = {
      A: stripPrefix(opts.A, /^A[\)\.\:]\s*/i),
      B: stripPrefix(opts.B, /^B[\)\.\:]\s*/i),
      C: stripPrefix(opts.C, /^C[\)\.\:]\s*/i),
      D: stripPrefix(opts.D, /^D[\)\.\:]\s*/i),
    };

    if (Object.values(cleanedOptions).some((val) => !val)) continue;

    const normalizedStem = normalizeQuestionText(question);
    if (!normalizedStem || seenStems.has(normalizedStem)) continue;

    seenStems.add(normalizedStem);
    accepted.push({
      sectionId,
      sectionName,
      question,
      options: cleanedOptions,
      correctOption,
      solution,
    });
  }

  return accepted;
}

/**
 * Requests a single structured JSON batch of MCQs from Gemini.
 *
 * @param {object} params - Batch generation parameters.
 * @returns {Promise<Array<object>>} Raw parsed questions array.
 */
async function requestMcqBatch({
  ai,
  model,
  section,
  newsBrief,
  count,
  dateInfo,
  examLevel,
  language,
  existingQuestions,
}) {
  const avoidList =
    existingQuestions.length > 0
      ? `\nDo NOT repeat or paraphrase any of these already generated questions:\n- ${existingQuestions
          .slice(-40)
          .map((q) => q.question)
          .join('\n- ')}`
      : '';

  const prompt = [
    `Create exactly ${count} high-quality Multiple Choice Questions (MCQs) in ${language} for ${examLevel}.`,
    `Test Date: ${dateInfo.displayDate} (${dateInfo.isoDate})`,
    `Section: ${section.name}`,
    '',
    'Rules:',
    `1. Generate EXACTLY ${count} unique questions.`,
    '2. Ground every question in the Current Affairs News Brief below (and accurate factual context).',
    '3. Each question must have 4 plausible, distinct options (A, B, C, D) with exactly one unambiguous correct answer.',
    '4. Balance the distribution of correctOption across A, B, C, and D (avoid making every answer the same letter).',
    '5. The "solution" must be crisp, informative (2-4 sentences), and cite the key facts, date, organization, or context.',
    '6. Do NOT include question numbers ("1.") inside "question" or option prefixes ("A)") inside options.',
    avoidList,
    '',
    '--- CURRENT AFFAIRS NEWS BRIEF ---',
    newsBrief,
  ].join('\n');

  const response = await withRetry(
    () =>
      ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: MCQ_RESPONSE_SCHEMA,
          temperature: 0.4,
        },
      }),
    { label: `mcq-gen:${section.id}:${count}` }
  );

  const parsed = JSON.parse(response.text || '{}');
  return Array.isArray(parsed.questions) ? parsed.questions : [];
}

/**
 * Generates the complete set of numbered MCQs across all sections matching config.structure.
 *
 * @param {object} params - Generation parameters.
 * @param {import('@google/genai').GoogleGenAI} params.ai - Initialized Gemini client.
 * @param {object} params.config - Loaded application configuration.
 * @param {{ isoDate: string, displayDate: string }} params.dateInfo - Target date strings.
 * @param {{ sectionBriefs: Record<string, string> }} params.newsData - Grounded news briefs per section.
 * @returns {Promise<Array<object>>} Ordered, numbered list of MCQs (1..totalQuestions).
 */
export async function generateAllMcqs({ ai, config, dateInfo, newsData }) {
  const seenStems = new Set();
  const allQuestions = [];

  for (const section of config.structure.sections) {
    const targetCount = section.questionCount;
    const newsBrief = newsData.sectionBriefs[section.id];
    const batches = splitIntoBatches(targetCount, config.structure.batchSize);
    const sectionQuestions = [];

    console.log(
      `[mcq] Generating ${targetCount} MCQs for "${section.name}" in ${batches.length} batch(es)...`
    );

    for (const batchCount of batches) {
      const rawBatch = await requestMcqBatch({
        ai,
        model: config.model,
        section,
        newsBrief,
        count: batchCount,
        dateInfo,
        examLevel: config.examLevel,
        language: config.language,
        existingQuestions: [...allQuestions, ...sectionQuestions],
      });

      const valid = validateAndDeduplicateQuestions(
        rawBatch,
        seenStems,
        section.id,
        section.name
      );
      sectionQuestions.push(...valid.slice(0, targetCount - sectionQuestions.length));
    }

    // Top-up loop if any duplicates or invalid items left the section short
    let topUpAttempt = 0;
    while (sectionQuestions.length < targetCount && topUpAttempt < 3) {
      topUpAttempt += 1;
      const deficit = targetCount - sectionQuestions.length;
      console.log(
        `[mcq] Top-up attempt ${topUpAttempt} for "${section.name}": requesting ${deficit} more question(s).`
      );
      const rawTopUp = await requestMcqBatch({
        ai,
        model: config.model,
        section,
        newsBrief,
        count: deficit,
        dateInfo,
        examLevel: config.examLevel,
        language: config.language,
        existingQuestions: [...allQuestions, ...sectionQuestions],
      });
      const validTopUp = validateAndDeduplicateQuestions(
        rawTopUp,
        seenStems,
        section.id,
        section.name
      );
      sectionQuestions.push(...validTopUp.slice(0, deficit));
    }

    if (sectionQuestions.length < targetCount) {
      throw new Error(
        `Could only generate ${sectionQuestions.length}/${targetCount} valid unique questions for "${section.name}".`
      );
    }

    allQuestions.push(...sectionQuestions);
    console.log(`[mcq] Completed "${section.name}" (${sectionQuestions.length}/${targetCount}).`);
  }

  return allQuestions.map((q, index) => ({
    number: index + 1,
    ...q,
  }));
}

/**
 * Generates deterministic sample MCQs for --dry-run testing without calling Gemini API.
 *
 * @param {object} params - Parameters.
 * @param {object} params.config - Loaded configuration.
 * @param {{ isoDate: string, displayDate: string }} params.dateInfo - Target date strings.
 * @returns {Array<object>} Numbered sample MCQs matching config.structure.
 */
export function generateDryRunMcqs({ config, dateInfo }) {
  const questions = [];
  let counter = 1;

  for (const section of config.structure.sections) {
    for (let i = 1; i <= section.questionCount; i++) {
      const correctOption = VALID_OPTION_KEYS[(counter - 1) % 4];
      questions.push({
        number: counter,
        sectionId: section.id,
        sectionName: section.name,
        question: `[Sample ${dateInfo.isoDate}] ${section.name} — Practice Question ${i} covering current affairs updates?`,
        options: {
          A: `Sample Policy / Event Option A for Q${counter}`,
          B: `Sample Policy / Event Option B for Q${counter}`,
          C: `Sample Policy / Event Option C for Q${counter}`,
          D: `Sample Policy / Event Option D for Q${counter}`,
        },
        correctOption,
        solution: `Dry-run sample solution for Question ${counter} (${dateInfo.displayDate}). Option ${correctOption} is marked correct to verify the 100-question DOCX layout.`,
      });
      counter += 1;
    }
  }

  return questions;
}
