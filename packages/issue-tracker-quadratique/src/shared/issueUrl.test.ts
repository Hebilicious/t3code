import { describe, expect, it } from "vite-plus/test";

import { parseQuadratiqueIssueUrl } from "./issueUrl.ts";

const ORIGIN = "http://quadratique.localhost";

describe("parseQuadratiqueIssueUrl", () => {
  it("reads an issue page of the web app, in the key's own spelling", () => {
    expect(parseQuadratiqueIssueUrl(new URL(`${ORIGIN}/issues/acid-6/`), ORIGIN)).toEqual({
      host: "quadratique",
      scope: "ACID",
      key: "ACID-6",
    });
  });

  it.each([
    "http://other.localhost/issues/ACID-6",
    "http://quadratique.localhost:8080/issues/ACID-6",
    `${ORIGIN}/issues`,
    `${ORIGIN}/issues/ACID`,
    `${ORIGIN}/issues/ACID-0`,
    `${ORIGIN}/projects/ACID-6`,
  ])("leaves %s alone", (url) => {
    expect(parseQuadratiqueIssueUrl(new URL(url), ORIGIN)).toBeNull();
  });
});
