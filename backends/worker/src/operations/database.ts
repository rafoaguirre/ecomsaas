// Only the existing worker environment supplies the service credential.
// Refuse redirects, even within the same origin. No response body is logged.
export async function readDatabase(): Promise<unknown> {
  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: key } = process.env;
  if (!SUPABASE_URL || !key) throw new Error('Database unavailable');
  const origin = new URL(SUPABASE_URL);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if (
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    (origin.protocol !== 'https:' && !(local && origin.protocol === 'http:'))
  )
    throw new Error('Invalid database origin');
  const response = await fetch(new URL('/rest/v1/rpc/operator_health_v1', origin), {
    method: 'POST',
    headers: {
      apikey: key,
      ...(key.startsWith('sb_secret_') ? {} : { Authorization: 'Bearer ' + key }),
      'Content-Type': 'application/json',
    },
    body: '{}',
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
  });
  if (response.status !== 200) throw new Error('Counts unavailable');
  return response.json();
}
