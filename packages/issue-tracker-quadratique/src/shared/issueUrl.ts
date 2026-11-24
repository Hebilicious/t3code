import { IssueTrackerKind } from "@t3tools/contracts";

export const QUADRATIQUE_KIND = IssueTrackerKind.make("quadratique");
/** Quadratique has no host of its own; this names it wherever a host is shown or keyed. */
export const QUADRATIQUE_HOST = "quadratique";

/** `<origin>/issues/<PROJECT>-<n>`, a page of the web app on one of the `origins` it answers at. */
export function parseQuadratiqueIssueUrl(url: URL, origins: ReadonlyArray<string>) {
  if (!origins.some((origin) => new URL(origin).origin === url.origin)) return null;
  const match = /^\/issues\/([A-Za-z][A-Za-z0-9]*)-([1-9][0-9]*)\/?$/.exec(url.pathname);
  if (match === null) return null;
  const scope = match[1]!.toUpperCase();
  return { host: QUADRATIQUE_HOST, scope, key: `${scope}-${match[2]}` };
}
