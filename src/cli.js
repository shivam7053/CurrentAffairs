import { runDailyTestPipeline } from './pipeline.js';

/**
 * Parses CLI flags for the daily test generator.
 *
 * @param {string[]} argv - Process arguments (excluding node and script path).
 * @returns {{ date?: string, dryRun: boolean, structurePath?: string, help: boolean }}
 */
function parseArgs(argv) {
  const options = { dryRun: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--date' && argv[i + 1]) {
      options.date = argv[++i];
    } else if (arg.startsWith('--date=')) {
      options.date = arg.slice('--date='.length);
    } else if (arg === '--structure' && argv[i + 1]) {
      options.structurePath = argv[++i];
    } else if (arg.startsWith('--structure=')) {
      options.structurePath = arg.slice('--structure='.length);
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  return options;
}

function printHelp() {
  console.log(`
Current Affairs Auto Test Maker CLI

Usage:
  node src/cli.js [options]

Options:
  --date YYYY-MM-DD       Generate test for a specific date (defaults to today)
  --structure <path>      Path to a custom test-structure.json file
  --dry-run               Generate a 100-question sample .docx without calling Gemini API
  -h, --help              Show this help message
`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  await runDailyTestPipeline({
    date: opts.date,
    dryRun: opts.dryRun,
    structurePath: opts.structurePath,
  });
}

main().catch((err) => {
  console.error(`\n[ERROR] ${err.message}`);
  process.exitCode = 1;
});
