/** Match the public community surface handled by App, including recoverable invalid links. */
export function isPublicCommunityPathname(pathname: string): boolean {
  return (
    pathname === '/community' ||
    pathname === '/community/' ||
    pathname.startsWith('/community/models/')
  );
}
