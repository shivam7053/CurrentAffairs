import cron from 'node-cron';
import { loadConfig } from './config.js';
import { runDailyTestPipeline } from './pipeline.js';

const runImmediately = process.argv.includes('--run-now');

async function executeScheduledRun() {
  try {
    await runDailyTestPipeline();
  } catch (error) {
    console.error(`[scheduler] Run failed at ${new Date().toISOString()}:`, error.message);
  }
}

async function main() {
  const config = loadConfig({ requireApiKey: true });

  if (!cron.validate(config.cronSchedule)) {
    throw new Error(`Invalid CRON_SCHEDULE expression: "${config.cronSchedule}"`);
  }

  console.log('============================================================');
  console.log('Current Affairs Daily Scheduler Started');
  console.log(`Cron Schedule : ${config.cronSchedule}`);
  console.log(`Timezone      : ${config.timeZone}`);
  console.log(`Output Folder : ${config.outputDir}`);
  console.log('============================================================');

  if (runImmediately) {
    console.log('[scheduler] --run-now specified. Running today’s generation immediately...');
    await executeScheduledRun();
  }

  cron.schedule(
    config.cronSchedule,
    () => {
      console.log(`\n[scheduler] Triggered daily run at ${new Date().toISOString()}`);
      executeScheduledRun();
    },
    {
      timezone: config.timeZone,
    }
  );
}

main().catch((err) => {
  console.error(`[scheduler] Startup failed: ${err.message}`);
  process.exitCode = 1;
});
