import { readdirSync, readFileSync } from 'node:fs';

export async function install(db) {
  // Only the managed Supabase roles and auth surface are external.
  await db.exec(readFileSync(new URL('./auth.sql', import.meta.url), 'utf8'));
  const directory = new URL('../../../supabase/migrations/', import.meta.url);
  const migrations = readdirSync(directory)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  for (const name of migrations) {
    const source = readFileSync(new URL(name, directory), 'utf8');
    await db.transaction((tx) => tx.exec(source));
  }
}
