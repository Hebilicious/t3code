import { getFiletypeFromFileName } from "@pierre/diffs/utils/getFiletypeFromFileName";
import { describe, expect, it } from "vite-plus/test";

import { getSyntaxHighlighterPromise } from "./syntaxHighlighting";

describe("Dalari syntax highlighting (VEL-165)", () => {
  it("maps .dal and .DAL filenames to the dalari grammar", () => {
    expect(getFiletypeFromFileName("canon/time/calendar.dal")).toBe("dalari");
    expect(getFiletypeFromFileName("CALENDAR.DAL")).toBe("dalari");
  });

  it("highlights dal and dalari code fences with distinct Dalari token colors", async () => {
    const sample = 'term lexicon.dawn { en: "Dawn" }\npage p.intro { en: """{Opening}[h2]""" }\n';
    for (const lang of ["dal", "dalari"] as const) {
      const highlighter = await getSyntaxHighlighterPromise(lang);
      const html = highlighter.codeToHtml(sample, { lang, theme: "pierre-dark" });
      const colors = new Set(Array.from(html.matchAll(/color:#[0-9a-fA-F]{3,8}/g), (m) => m[0]));
      expect(colors.size).toBeGreaterThanOrEqual(4);
      expect(html).toContain("term");
      expect(html).toContain("[h2]");
    }
  });
});
