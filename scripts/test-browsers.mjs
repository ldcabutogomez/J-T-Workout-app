// Run each suite in a fresh process. Some suites own the same preview port.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

const webkit = process.argv.includes('--webkit');
const suites = readdirSync('tests')
  .filter(file => /^browser(?:-[\w-]+)?\.mjs$/.test(file))
  .sort()
  .map(file => 'tests/' + file)
  .filter(file => !webkit || readFileSync(file, 'utf8').includes('process.env.JNT2_WEBKIT'));
if (!suites.length) throw new Error('No browser suites found');
const engine = webkit ? 'WebKit' : 'Chromium';
for (const [index, file] of suites.entries()) {
  console.log(`\n[${engine} ${index + 1}/${suites.length}] ${file}`);
  const result = spawnSync(process.execPath, [file], {
    stdio: 'inherit', env: { ...process.env, JNT2_WEBKIT: webkit ? '1' : '0' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    console.error(`${file} failed (${result.signal ?? result.status})`);
    process.exit(result.status ?? 1);
  }
}
console.log(`Completed ${suites.length} ${engine} suites.`);
