import { IssueTrackerKind } from "@t3tools/contracts";

export const QUADRATIQUE_KIND = IssueTrackerKind.make("quadratique");
/** Quadratique has no host of its own; this names it wherever a host is shown or keyed. */
export const QUADRATIQUE_HOST = "quadratique";

/** `<origin>/issues/<PROJECT>-<n>`, a page of the web app that answers at `origin`. */
export function parseQuadratiqueIssueUrl(url: URL, origin: string) {
  if (url.origin !== new URL(origin).origin) return null;
  const match = /^\/issues\/([A-Za-z][A-Za-z0-9]*)-([1-9][0-9]*)\/?$/.exec(url.pathname);
  if (match === null) return null;
  const scope = match[1]!.toUpperCase();
  return { host: QUADRATIQUE_HOST, scope, key: `${scope}-${match[2]}` };
}
