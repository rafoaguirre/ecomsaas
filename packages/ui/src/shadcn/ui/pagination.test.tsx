import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Pagination } from './pagination';

it('preserves and encodes marketplace filters in both directions', () => {
  const html = renderToStaticMarkup(
    <Pagination
      Link={(props) => <a {...props} />}
      basePath="/stores"
      filters={{ q: 'tea & toast', storeType: 'GENERAL' }}
      offset={40}
      pageSize={20}
      hasMore
    />
  );
  expect(html).toContain('href="/stores?q=tea+%26+toast&amp;storeType=GENERAL&amp;offset=20"');
  expect(html).toContain('href="/stores?q=tea+%26+toast&amp;storeType=GENERAL&amp;offset=60"');
});
