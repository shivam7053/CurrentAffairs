# Current Affairs Auto Test Maker (Node.js + Gemini API)

Automated daily Current Affairs test generator that searches today's verified news via **Google News RSS** (or optional Gemini Google Search Grounding), generates structured MCQs using **Gemini API** (`gemini-3.5-flash-lite`), and saves a plain **`.docx`** Word document in the exact `No: / Question: / a)-d) / Answer: / Solution:` format to a local output folder every day.

## Output `.docx` Structure

Each of the 100 questions is written directly in plain paragraphs with no decorative tables, banners, headers, or footers:

```text
No: 1
Question: <Question text>
a) <Option A>
b) <Option B>
c) <Option C>
*d) <Option D>
Answer: d
Solution: d
<Solution explanation>
```

(The correct option is prefixed with `*`, e.g., `*a)` or `*d)`.)

## Project Structure

- `config/test-structure.json` — Configurable 100-question topic distribution across current affairs categories
- `src/newsFetcher.js` — Fetches today's current affairs news per category via Gemini Google Search Grounding (`googleSearch`)
- `src/mcqGenerator.js` — Generates structured JSON MCQs in batches with strict schema validation, deduplication, and top-up guarantees
- `src/docxBuilder.js` — Writes the plain `.docx` document in the required format
- `src/pipeline.js` — End-to-end daily orchestration & JSON backup export
- `src/cli.js` — CLI runner (`npm run generate` / `npm run generate:dry-run`)
- `src/scheduler.js` — Built-in Node.js daily cron scheduler (`npm run schedule`)

## Prerequisites & Setup (Windows)

1. **Install Node.js LTS (v20 or newer)**:
   ```powershell
   winget install --id OpenJS.NodeJS.LTS -e --source winget
   ```
   Restart your terminal after installation and verify with `node -v` and `npm -v`.

2. **Install dependencies**:
   ```powershell
   npm install
   ```

3. **Configure environment variables**:
   Copy `.env.example` to `.env` and add your Gemini API key (from [Google AI Studio](https://aistudio.google.com/apikey)):
   ```powershell
   Copy-Item .env.example .env
   ```
   Edit `.env` and set `GEMINI_API_KEY=...`.

## Usage

### 1. Test Output Without Using API Quota (`--dry-run`)
Generates a 100-question sample `.docx` file in `output/`:
```powershell
npm run generate:dry-run
```

### 2. Generate Today's 100-Question Current Affairs Test (Live Gemini)
```powershell
npm run generate
```
Optional flags:
- Specific date: `node src/cli.js --date 2026-12-11`
- Custom structure file: `node src/cli.js --structure ./config/my-structure.json`

Output files are saved in `output/` (both languages for the exact same test):
- `Current_Affairs_Test_YYYY-MM-DD_English.docx`
- `Current_Affairs_Test_YYYY-MM-DD_Hindi.docx`
- `Current_Affairs_Test_YYYY-MM-DD_English.json`
- `Current_Affairs_Test_YYYY-MM-DD_Hindi.json`

### 3. Run Unit Tests
```powershell
npm test
```

## Daily Automation (Node.js Scheduler)

Run the built-in `node-cron` scheduler (uses `CRON_SCHEDULE` and `TIMEZONE` from `.env`, defaulting to `0 7 * * *` in `Asia/Kolkata`):
```powershell
npm run schedule
```
To run today's generation immediately on startup and then continue on the daily schedule:
```powershell
node src/scheduler.js --run-now
```

## Customizing Question Count & Distribution

Set `TOTAL_QUESTIONS` in `.env` (for example `TOTAL_QUESTIONS=50` or `TOTAL_QUESTIONS=100`) to control how many questions are generated per test. Section counts from `config/test-structure.json` are automatically scaled proportionally to match `TOTAL_QUESTIONS` (and you can also adjust `BATCH_SIZE` in `.env`).

You can also edit `config/test-structure.json` to change the category weights or search hints.
