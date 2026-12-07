import { describe, expect, it } from "vite-plus/test";

import { highlightLanguageId, resolveHighlightLanguage } from "./highlightLanguage";

describe("resolveHighlightLanguage", () => {
  it.each([
    ["src/init.luau", "lua"],
    ["styles/page.xsl", "xml"],
    ["styles/page.xslt", "xml"],
    ["canon/main.dal", "dalari"],
    ["canon/MAIN.DAL", "dalari"],
  ])("%s highlights as %s", (path, language) => {
    expect(resolveHighlightLanguage({ path })).toBe(language);
  });

  it("resolves dal and dalari code fences to the same native lexer ID", () => {
    expect(resolveHighlightLanguage({ language: "dal" })).toBe("dal");
    expect(resolveHighlightLanguage({ language: "dalari" })).toBe("dalari");
    expect(highlightLanguageId("dal")).toBeGreaterThan(0);
    expect(highlightLanguageId("dal")).toBe(highlightLanguageId("dalari"));
  });
});
