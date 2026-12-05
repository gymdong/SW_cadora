import { chmod, lstat, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/* global process */

// npm archives lose the executable bit on node-pty's Unix spawn helper.
// Only the pinned package's regular helper files are changed; no shell is run.
export async function preparePtyHelper(packageDir, platform = process.platform, arch = process.arch) {
  if (platform === 'win32') return;
  const manifest = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'));
  if (manifest.name !== 'node-pty' || manifest.version !== '1.1.0') throw new Error('Unexpected node-pty package');
  let found = false;
  for (const helper of [join(packageDir, 'prebuilds', `${platform}-${arch}`, 'spawn-helper'), join(packageDir, 'build', 'Release', 'spawn-helper')]) {
    let stat;
    try { stat = await lstat(helper); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Invalid node-pty helper');
    await chmod(helper, stat.mode | 0o111);
    found = true;
  }
  if (!found) throw new Error('node-pty spawn helper missing');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const require = createRequire(import.meta.url);
  await preparePtyHelper(dirname(require.resolve('node-pty/package.json')));
}
