import { Type } from '@google/genai';
import { withRetry } from './utils.js';

const TRANSLATION_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    translations: {
      type: Type.ARRAY,
      description: 'Translated MCQ items matching the input question numbers.',
      items: {
        type: Type.OBJECT,
        properties: {
          number: {
            type: Type.INTEGER,
            description: 'Exact question number from input.',
          },
          question: {
            type: Type.STRING,
            description: 'Translated question text without leading number.',
          },
          options: {
            type: Type.OBJECT,
            properties: {
              A: { type: Type.STRING, description: 'Translated option A without prefix.' },
              B: { type: Type.STRING, description: 'Translated option B without prefix.' },
              C: { type: Type.STRING, description: 'Translated option C without prefix.' },
              D: { type: Type.STRING, description: 'Translated option D without prefix.' },
            },
            required: ['A', 'B', 'C', 'D'],
          },
          solution: {
            type: Type.STRING,
            description: 'Translated detailed solution text.',
          },
        },
        required: ['number', 'question', 'options', 'solution'],
      },
    },
  },
  required: ['translations'],
};

/**
 * Strips accidental leading prefixes (e.g., "1. " or "a) ") from translated text.
 *
 * @param {string} text - Raw text string.
 * @param {RegExp} prefixPattern - Regex pattern to strip.
 * @returns {string} Cleaned text.
 */
function stripPrefix(text, prefixPattern) {
  return String(text || '').replace(prefixPattern, '').trim();
}

/**
 * Translates a single batch of MCQs into the target language while preserving question numbers and option order.
 *
 * @param {object} params - Translation batch parameters.
 * @returns {Promise<Map<number, object>>} Map of question number -> translated fields.
 */
async function translateBatch({ ai, model, batch, targetLanguage, examLevel }) {
  const payload = batch.map((q) => ({
    number: q.number,
    question: q.question,
    options: q.options,
    solution: q.solution,
  }));

  const prompt = [
    `Translate the following ${batch.length} Current Affairs MCQs from English into natural, standard ${targetLanguage} (Devanagari script for Hindi) suitable for ${examLevel}.`,
    '',
    'Strict Rules:',
    '1. Translate "question", all four "options" (A, B, C, D), and "solution" accurately.',
    '2. Keep the exact same "number" and keep options A, B, C, D in the EXACT same meaning order so the correct option letter does not change.',
    '3. Keep standard acronyms (e.g., RBI, ISRO, DRDO, G20, BRICS, GDP, AI) and numbers accurate.',
    '4. Do NOT add question numbers ("1.") or option letters ("a)") inside the translated strings.',
    '',
    JSON.stringify(payload, null, 2),
  ].join('\n');

  const response = await withRetry(
    () =>
      ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: TRANSLATION_RESPONSE_SCHEMA,
          temperature: 0.2,
        },
      }),
    { label: `translate:${targetLanguage}:${batch[0].number}-${batch[batch.length - 1].number}` }
  );

  const parsed = JSON.parse(response.text || '{}');
  const translatedByNum = new Map();

  for (const item of parsed.translations || []) {
    if (!item || !Number.isInteger(item.number) || !item.options) continue;
    const question = stripPrefix(item.question, /^\d+[\.\)]\s*/);
    const solution = String(item.solution || '').trim();
    const options = {
      A: stripPrefix(item.options.A, /^A[\)\.\:]\s*/i),
      B: stripPrefix(item.options.B, /^B[\)\.\:]\s*/i),
      C: stripPrefix(item.options.C, /^C[\)\.\:]\s*/i),
      D: stripPrefix(item.options.D, /^D[\)\.\:]\s*/i),
    };

    if (!question || !solution || Object.values(options).some((v) => !v)) {
      continue;
    }

    translatedByNum.set(item.number, { question, options, solution });
  }

  return translatedByNum;
}

/**
 * Translates an array of English MCQs into the target language, preserving exact test structure,
 * question numbers, and correctOption letters.
 *
 * @param {object} params - Parameters.
 * @param {import('@google/genai').GoogleGenAI} params.ai - Initialized Gemini client.
 * @param {string} params.model - Gemini model ID.
 * @param {Array<object>} params.questions - Source English MCQs.
 * @param {string} [params.targetLanguage='Hindi'] - Target language name.
 * @param {number} [params.batchSize=20] - Batch size per translation call.
 * @param {string} params.examLevel - Target exam style.
 * @returns {Promise<Array<object>>} Translated MCQs with identical numbers and correctOption letters.
 */
export async function translateMcqs({
  ai,
  model,
  questions,
  targetLanguage = 'Hindi',
  batchSize = 20,
  examLevel,
}) {
  const translatedMap = new Map();

  for (let i = 0; i < questions.length; i += batchSize) {
    const batch = questions.slice(i, i + batchSize);
    console.log(
      `[translate] Translating questions ${batch[0].number}-${batch[batch.length - 1].number} into ${targetLanguage}...`
    );
    const batchMap = await translateBatch({
      ai,
      model,
      batch,
      targetLanguage,
      examLevel,
    });
    for (const [num, val] of batchMap.entries()) {
      translatedMap.set(num, val);
    }
  }

  // Top-up any single items missed by translation batch
  const missing = questions.filter((q) => !translatedMap.has(q.number));
  if (missing.length > 0) {
    console.log(`[translate] Retrying ${missing.length} missing ${targetLanguage} translation(s)...`);
    const retryMap = await translateBatch({
      ai,
      model,
      batch: missing,
      targetLanguage,
      examLevel,
    });
    for (const [num, val] of retryMap.entries()) {
      translatedMap.set(num, val);
    }
  }

  return questions.map((q) => {
    const tr = translatedMap.get(q.number);
    if (!tr) {
      throw new Error(`Missing ${targetLanguage} translation for question #${q.number}.`);
    }
    return {
      ...q,
      question: tr.question,
      options: tr.options,
      solution: tr.solution,
    };
  });
}

/**
 * Produces deterministic sample translated MCQs for --dry-run testing.
 *
 * @param {Array<object>} questions - Source English sample MCQs.
 * @param {string} [targetLanguage='Hindi'] - Target language name.
 * @returns {Array<object>} Sample translated MCQs with identical numbers and answers.
 */
export function translateDryRunMcqs(questions, targetLanguage = 'Hindi') {
  return questions.map((q) => ({
    ...q,
    question: `[${targetLanguage} नमूना] प्रश्न ${q.number}: ${q.sectionName} से संबंधित समसामयिक घटनाक्रम पर आधारित अभ्यास प्रश्न?`,
    options: {
      A: `विकल्प A (Q${q.number})`,
      B: `विकल्प B (Q${q.number})`,
      C: `विकल्प C (Q${q.number})`,
      D: `विकल्प D (Q${q.number})`,
    },
    solution: `प्रश्न ${q.number} का ${targetLanguage} ड्राई-रन व्याख्यात्मक हल। सही विकल्प ${q.correctOption.toLowerCase()} है।`,
  }));
}
