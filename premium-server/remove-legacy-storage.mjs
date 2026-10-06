import { lstatSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Deployment cleanup: remove only the explicitly named obsolete SQLite files. */
export function removeLegacyStorage(databasePath) {
  const target = resolve(databasePath);
  if (!/\.(sqlite|sqlite3|db)$/i.test(target)) throw new Error('Legacy storage must name a SQLite database file.');
  const files = [target, target + '-wal', target + '-shm', target + '-journal'];
  const existing = files.filter(file => {
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Refusing to remove a directory or symbolic link.');
      return true;
    } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  });
  // Validate every target before deleting any file. Never recurse into a directory.
  for (const file of existing) unlinkSync(file);
  return existing.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const count = removeLegacyStorage(process.env.DATABASE_PATH || './data/premium.sqlite');
  console.log(`Removed ${count} obsolete database files. Payment history stays in Paystack.`);
}
