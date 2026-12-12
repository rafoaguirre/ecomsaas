/** Resolve a local post-auth destination against the configured browser origin. */
export function authRedirect(site: string, path: string): URL {
  const home = new URL('/', site);
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return home;
  try {
    const destination = new URL(path, home);
    return destination.origin === home.origin && !destination.username && !destination.password
      ? destination
      : home;
  } catch {
    return home;
  }
}
