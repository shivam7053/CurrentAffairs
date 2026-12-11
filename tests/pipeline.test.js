import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validateTestStructure,
  scaleSectionsToTotal,
  loadConfig,
  parseLanguagesList,
} from '../src/config.js';
import { splitIntoBatches, normalizeQuestionText, formatDateForTimezone } from '../src/utils.js';
import { validateAndDeduplicateQuestions, generateDryRunMcqs } from '../src/mcqGenerator.js';
import { translateDryRunMcqs } from '../src/translator.js';
import { buildTestDocxBuffer, formatQuestionLines } from '../src/docxBuilder.js';
import { parseRssItems } from '../src/newsFetcher.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const structurePath = path.resolve(__dirname, '../config/test-structure.json');
const defaultStructure = JSON.parse(fs.readFileSync(structurePath, 'utf8'));

test('default test-structure.json sums to 100 questions and validates cleanly', () => {
  const validated = validateTestStructure(defaultStructure);
  assert.equal(validated.totalQuestions, 100);
  const sum = validated.sections.reduce((acc, s) => acc + s.questionCount, 0);
  assert.equal(sum, 100);
});

test('validateTestStructure rejects mismatched section totals', () => {
  assert.throws(() => {
    validateTestStructure({
      totalQuestions: 100,
      sections: [{ id: 'a', name: 'Section A', questionCount: 10 }],
    });
  }, /does not match totalQuestions/);
});

test('scaleSectionsToTotal scales sections proportionally for any env TOTAL_QUESTIONS', () => {
  const scaled25 = scaleSectionsToTotal(defaultStructure.sections, 25);
  assert.equal(
    scaled25.reduce((sum, s) => sum + s.questionCount, 0),
    25
  );

  const scaled3 = scaleSectionsToTotal(defaultStructure.sections, 3);
  assert.equal(
    scaled3.reduce((sum, s) => sum + s.questionCount, 0),
    3
  );
  assert.ok(scaled3.every((s) => s.questionCount > 0));
});

test('loadConfig uses TOTAL_QUESTIONS from environment', () => {
  const previous = process.env.TOTAL_QUESTIONS;
  process.env.TOTAL_QUESTIONS = '30';
  try {
    const cfg = loadConfig({ requireApiKey: false });
    assert.equal(cfg.structure.totalQuestions, 30);
    assert.equal(
      cfg.structure.sections.reduce((sum, s) => sum + s.questionCount, 0),
      30
    );
  } finally {
    if (previous === undefined) {
      delete process.env.TOTAL_QUESTIONS;
    } else {
      process.env.TOTAL_QUESTIONS = previous;
    }
  }
});

test('splitIntoBatches divides counts without exceeding batch size', () => {
  assert.deepEqual(splitIntoBatches(45, 20), [20, 20, 5]);
  assert.deepEqual(splitIntoBatches(20, 20), [20]);
});

test('validateAndDeduplicateQuestions strips prefixes and removes duplicates', () => {
  const seen = new Set();
  const candidates = [
    {
      question: '1. Which organization launched the new satellite?',
      options: { A: 'A) ISRO', B: 'NASA', C: 'ESA', D: 'JAXA' },
      correctOption: 'a',
      solution: 'ISRO launched it from Sriharikota.',
    },
    {
      question: 'Which organization launched the new satellite?!',
      options: { A: 'ISRO', B: 'NASA', C: 'ESA', D: 'JAXA' },
      correctOption: 'A',
      solution: 'Duplicate question should be dropped.',
    },
  ];

  const result = validateAndDeduplicateQuestions(candidates, seen, 'science', 'Science');
  assert.equal(result.length, 1);
  assert.equal(result[0].question, 'Which organization launched the new satellite?');
  assert.equal(result[0].options.A, 'ISRO');
  assert.equal(result[0].correctOption, 'A');
});

test('formatQuestionLines matches exact No/Question/a-d with asterisk/Answer/Solution structure', () => {
  const lines = formatQuestionLines({
    number: 1,
    question: 'Who won the championship?',
    options: {
      A: 'Player 1',
      B: 'Player 2',
      C: 'Player 3',
      D: 'Player 4',
    },
    correctOption: 'D',
    solution: 'Player 4 won the final match.\nThe event was held in New Delhi.',
  });

  assert.deepEqual(lines, [
    'No: 1',
    'Question: Who won the championship?',
    'a) Player 1',
    'b) Player 2',
    'c) Player 3',
    '*d) Player 4',
    'Answer: d',
    'Solution: d',
    'Player 4 won the final match.',
    'The event was held in New Delhi.',
  ]);
});

test('parseRssItems extracts and cleans RSS news entries', () => {
  const xml = `
    <rss><channel>
      <item>
        <title>RBI holds repo rate steady &amp; updates forecast</title>
        <link>https://example.com/rbi</link>
        <pubDate>Fri, 11 Dec 2026 08:00:00 GMT</pubDate>
        <source>Economic Times</source>
        <description>&lt;a href="https://example.com"&gt;Details here&lt;/a&gt;</description>
      </item>
    </channel></rss>
  `;
  const items = parseRssItems(xml, 10);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'RBI holds repo rate steady & updates forecast');
  assert.equal(items[0].source, 'Economic Times');
  assert.equal(items[0].description, 'Details here');
});

test('parseLanguagesList defaults to English and Hindi and normalizes list', () => {
  assert.deepEqual(parseLanguagesList(undefined), ['English', 'Hindi']);
  assert.deepEqual(parseLanguagesList('english, hindi, ENGLISH'), ['English', 'Hindi']);
});

test('translateDryRunMcqs keeps identical question numbers and correctOption letters', () => {
  const structure = validateTestStructure(defaultStructure);
  const config = {
    model: 'gemini-3.5-flash-lite',
    outputDir: path.resolve(__dirname, '../output'),
    timeZone: 'Asia/Kolkata',
    examLevel: 'UPSC / SSC / Banking',
    language: 'English',
    structure,
  };
  const dateInfo = formatDateForTimezone(new Date('2026-12-11T05:00:00Z'), 'Asia/Kolkata');
  const en = generateDryRunMcqs({ config, dateInfo });
  const hi = translateDryRunMcqs(en, 'Hindi');

  assert.equal(hi.length, en.length);
  for (let i = 0; i < en.length; i++) {
    assert.equal(hi[i].number, en[i].number);
    assert.equal(hi[i].correctOption, en[i].correctOption);
  }
  const hiLines = formatQuestionLines(hi[0]);
  assert.equal(hiLines[0], 'No: 1');
  assert.ok(hiLines[1].startsWith('Question: [Hindi'));
  assert.equal(hiLines[6], `Answer: ${hi[0].correctOption.toLowerCase()}`);
  assert.equal(hiLines[7], `Solution: ${hi[0].correctOption.toLowerCase()}`);
});

test('generateDryRunMcqs produces 100 numbered questions and valid DOCX buffer', async () => {
  const structure = validateTestStructure(defaultStructure);
  const config = {
    model: 'gemini-3.5-flash-lite',
    outputDir: path.resolve(__dirname, '../output'),
    timeZone: 'Asia/Kolkata',
    examLevel: 'UPSC / SSC / Banking',
    language: 'English',
    structure,
  };
  const dateInfo = formatDateForTimezone(new Date('2026-12-11T05:00:00Z'), 'Asia/Kolkata');
  const questions = generateDryRunMcqs({ config, dateInfo });

  assert.equal(questions.length, 100);
  assert.equal(questions[0].number, 1);
  assert.equal(questions[99].number, 100);

  const buffer = await buildTestDocxBuffer({
    config,
    dateInfo,
    questions,
  });

  // DOCX files are ZIP archives starting with 'PK' (0x50 0x4B)
  assert.ok(Buffer.isBuffer(buffer));
  assert.ok(buffer.length > 5000);
  assert.equal(buffer[0], 0x50);
  assert.equal(buffer[1], 0x4b);
  assert.equal(normalizeQuestionText('Hello, World!'), 'hello world');
});
