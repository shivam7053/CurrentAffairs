import fs from 'node:fs';
import path from 'node:path';
import { Document, Packer, Paragraph, TextRun } from 'docx';

const OPTION_KEYS = ['A', 'B', 'C', 'D'];
const DEFAULT_FONT = 'Calibri';
const DEFAULT_FONT_SIZE = 22; // 11pt in half-points

/**
 * Formats a single MCQ object into the exact plain-text lines expected in the .docx output:
 * No: <n>
 * Question: <text>
 * a) <opt A>  (with '*' prefix on the correct option, e.g. *d) <opt D>)
 * b) <opt B>
 * c) <opt C>
 * d) <opt D>
 * Answer: <a|b|c|d>
 * Solution: <a|b|c|d>
 * <solution explanation line(s)>
 *
 * @param {object} q - Numbered MCQ object.
 * @returns {string[]} Ordered lines for this question.
 */
export function formatQuestionLines(q) {
  const correctLower = String(q.correctOption || '').trim().toLowerCase();
  const lines = [`No: ${q.number}`, `Question: ${q.question}`];

  for (const key of OPTION_KEYS) {
    const lowerKey = key.toLowerCase();
    const prefix = lowerKey === correctLower ? `*${lowerKey})` : `${lowerKey})`;
    lines.push(`${prefix} ${q.options[key]}`);
  }

  lines.push(`Answer: ${correctLower}`);
  lines.push(`Solution: ${correctLower}`);

  const solutionLines = String(q.solution || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  lines.push(...solutionLines);
  return lines;
}

/**
 * Builds plain Paragraph elements for a single MCQ item with no decorative styling.
 *
 * @param {object} q - Numbered MCQ object.
 * @param {boolean} addTrailingBlankLine - Whether to add a blank separator paragraph after the question.
 * @returns {Paragraph[]} Paragraphs representing the question block.
 */
function buildPlainQuestionParagraphs(q, addTrailingBlankLine) {
  const lines = formatQuestionLines(q);
  const paragraphs = lines.map(
    (line) =>
      new Paragraph({
        spacing: { before: 0, after: 80, line: 276 },
        children: [
          new TextRun({
            text: line,
            size: DEFAULT_FONT_SIZE,
            font: DEFAULT_FONT,
          }),
        ],
      })
  );

  if (addTrailingBlankLine) {
    paragraphs.push(new Paragraph({ text: '', spacing: { before: 0, after: 120 } }));
  }

  return paragraphs;
}

/**
 * Creates a plain DOCX Buffer containing all numbered MCQs in the exact target format.
 *
 * @param {object} params - Build parameters.
 * @param {object} params.config - Loaded application config.
 * @param {{ isoDate: string, displayDate: string }} params.dateInfo - Target date strings.
 * @param {Array<object>} params.questions - Numbered MCQs (1..N).
 * @returns {Promise<Buffer>} Compiled .docx binary buffer.
 */
export async function buildTestDocxBuffer({ dateInfo, questions }) {
  const children = [];

  for (let i = 0; i < questions.length; i++) {
    const isLast = i === questions.length - 1;
    children.push(...buildPlainQuestionParagraphs(questions[i], !isLast));
  }

  const doc = new Document({
    creator: 'Current Affairs Auto Test Maker',
    title: `Current Affairs Test ${dateInfo.isoDate}`,
    sections: [
      {
        properties: {
          page: {
            margin: {
              top: 1440,
              right: 1440,
              bottom: 1440,
              left: 1440,
            },
          },
        },
        children,
      },
    ],
  });

  return Packer.toBuffer(doc);
}

/**
 * Generates and writes a daily .docx test file to the configured output folder.
 *
 * @param {object} params - Parameters matching buildTestDocxBuffer plus config and optional language suffix.
 * @param {string} [params.language] - Optional language suffix for filename (e.g. 'English', 'Hindi').
 * @returns {Promise<{ docxPath: string, sizeBytes: number }>} Written file info.
 */
export async function writeTestDocxFile({ config, dateInfo, questions, language }) {
  fs.mkdirSync(config.outputDir, { recursive: true });

  const suffix = language ? `_${language.replace(/[^a-zA-Z0-9_-]/g, '')}` : '';
  const fileName = `Current_Affairs_Test_${dateInfo.isoDate}${suffix}.docx`;
  const docxPath = path.join(config.outputDir, fileName);
  const buffer = await buildTestDocxBuffer({ config, dateInfo, questions });

  fs.writeFileSync(docxPath, buffer);
  return {
    docxPath,
    sizeBytes: buffer.length,
  };
}
