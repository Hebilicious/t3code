import "./highlightingExtensions.ts";

import { getFiletypeFromFileName } from "@pierre/diffs/utils/getFiletypeFromFileName";
import { describe, expect, it } from "vite-plus/test";

describe("highlighting extensions", () => {
  it.each([
    ["canon/time/calendar.dal", "dalari"],
    ["CALENDAR.DAL", "dalari"],
  ])("%s highlights as %s", (path, language) => {
    expect(getFiletypeFromFileName(path)).toBe(language);
  });
});
