import { readFileSync } from 'node:fs';

export const sql = readFileSync(
  new URL('../../../scripts/ops/demo-catalog.sql', import.meta.url),
  'utf8'
);

// Only generated fixture IDs and modes are substituted into the local copy.
export function catalog(users, mode = 'preview') {
  if (!users.every((id) => /^[0-9a-f-]{36}$/.test(id)) || !/^[a-z-]+$/.test(mode)) {
    throw new Error('Invalid catalog fixture');
  }
  return sql
    .replace('array[null, null, null]', "array['" + users.join("','") + "']")
    .replace("'preview';", "'" + mode + "';");
}
