import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { catalog } from '../../test/db/fixtures/demo-catalog.mjs';
import { install } from '../../test/db/fixtures/install.mjs';

const app = fileURLToPath(new URL('../../clients/portfolio/', import.meta.url));
const covers = ['atlantic-roasters', 'northline-living', 'harbour-and-field'];

async function sampleStores() {
  // This database lives only in memory. There is no connection string or remote export path.
  const db = new PGlite();
  try {
    await install(db);
    const owners = covers.map(() => randomUUID());
    for (const id of owners) {
      await db.query(
        `insert into auth.users(id, email, email_confirmed_at, raw_user_meta_data)
         values ($1, $2, now(), '{"role":"Vendor"}')`,
        [id, id + '@example.test']
      );
    }
    await db.exec(catalog(owners, 'apply-test-catalog'));
    const { rows } = await db.query(`
      select s.slug, s.name, s.description, s.address->>'city' as city,
        s.address->>'province' as province,
        json_agg(json_build_object('slug', p.slug, 'name', p.name, 'description', p.description,
          'cents', p.price_amount::int, 'tag', p.tags[1]) order by p.slug) as products
      from public.stores s join public.products p on p.store_id = s.id
      where s.metadata->>'catalog' = 'portfolio-v1' and p.metadata->>'catalog' = 'portfolio-v1'
        and p.price_currency = 'CAD'
      group by s.id
    `);
    const stores = covers.map((slug) => rows.find((row) => row.slug === slug));
    if (rows.length !== covers.length || stores.some((store) => store?.products.length !== 6)) {
      throw new Error('Expected the complete sample catalog');
    }
    return stores;
  } finally {
    await db.close();
  }
}

async function regularFile(path) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Expected a regular portfolio asset');
  return readFile(path);
}

// Wrangler uploads the entire directory. Reject unexpected files and links on repeat builds.
async function checkDirectory(path, files, subdirectory) {
  await mkdir(path, { recursive: true });
  if (!(await lstat(path)).isDirectory()) throw new Error('Unsafe output directory');
  for (const file of await readdir(path, { withFileTypes: true })) {
    if (file.name === subdirectory && file.isDirectory()) continue;
    if (
      !files.has(file.name) ||
      !file.isFile() ||
      (await lstat(join(path, file.name))).nlink !== 1
    ) {
      throw new Error('Unexpected file in portfolio output');
    }
  }
}

export async function buildPortfolio(output = join(app, 'dist')) {
  const stores = await sampleStores();
  const products = stores.flatMap((store) => store.products);
  const slugs = [...covers, ...products.map((product) => product.slug)];
  if (
    new Set(slugs).size !== slugs.length ||
    slugs.some((slug) => !/^[a-z]+(-[a-z]+)*$/.test(slug)) ||
    products.some(({ cents }) => !Number.isSafeInteger(cents) || cents <= 0)
  ) {
    throw new Error('Invalid portfolio item');
  }

  const files = new Map([['catalog.json', JSON.stringify(stores)]]);
  for (const name of ['index.html', 'app.js', 'cart.js', 'style.css']) {
    files.set(name, await regularFile(join(app, 'public', name)));
  }
  const images = new Map();
  for (const slug of slugs) {
    const name = slug + '.webp';
    images.set(name, await regularFile(join(app, '../storefront/public/catalog', name)));
  }
  const gallery = join(output, 'catalog');
  await checkDirectory(output, files, 'catalog');
  await checkDirectory(gallery, images);
  for (const [folder, assets] of [
    [output, files],
    [gallery, images],
  ]) {
    for (const [name, content] of assets) await writeFile(join(folder, name), content);
  }
}

if (import.meta.main) await buildPortfolio();
