import 'dotenv/config';
import { adsterraUpdate } from './ads/adsterra-preset';
import { defaultSystemSettings } from '../lib/server/system/domain/settings';

async function main() {
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 1 && args[0] === '--apply')) {
    throw new Error('Usage: npx tsx scripts/configure-adsterra.ts [--apply]');
  }
  if (!args.includes('--apply')) {
    console.log('Preview only. --apply uses the configured database and preserves other slots.');
    console.log(JSON.stringify(adsterraUpdate(defaultSystemSettings()), null, 2));
    return;
  }
  const { getSystemSettingsService } = await import('../lib/server/system');
  const { pool } = await import('../lib/db');
  try {
    const service = getSystemSettingsService();
    const current = await service.getSettings();
    await service.update(adsterraUpdate(current));
    console.log('Saved: first feed slot, watch banner, reader bottom. Restart the app to clear cached settings.');
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error('Adsterra configuration failed. Check arguments, database connectivity and application environment.');
  process.exitCode = 1;
});
