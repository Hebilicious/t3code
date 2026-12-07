import { File, PatchDiff } from "@pierre/diffs/react";
import { describe, expect, it, vi } from "vite-plus/test";
import "~/index.css";

import { render } from "../../test/render";
import { DiffWorkerPoolProvider } from "./DiffWorkerPoolProvider";

function distinctTokenColors(root: ShadowRoot | null | undefined): Set<string> {
  if (!root) return new Set();
  const colors = new Set<string>();
  for (const el of root.querySelectorAll<HTMLElement>("span[style]")) {
    const color = el.style.getPropertyValue("--diffs-token-dark") || el.style.color;
    if (color) colors.add(color);
  }
  return colors;
}

describe("DiffWorkerPoolProvider Dalari highlighting", () => {
  it("highlights a .dal file preview and .dal diff through the real worker pool", async () => {
    const sample = 'term lexicon.dawn { en: "Dawn" }\npage p.intro { en: """{Opening}[h2]""" }\n';
    const patch = [
      "diff --git a/canon/dawn.dal b/canon/dawn.dal",
      "--- a/canon/dawn.dal",
      "+++ b/canon/dawn.dal",
      "@@ -1,2 +1,2 @@",
      '-term lexicon.dawn { en: "Dawn" }',
      '+term lexicon.dusk { en: "Dusk" }',
      ' page p.intro { en: """{Opening}[h2]""" }',
      "",
    ].join("\n");

    await using screen = await render(
      <DiffWorkerPoolProvider>
        <div data-testid="file-preview">
          <File file={{ name: "canon/dawn.dal", contents: sample }} />
        </div>
        <div data-testid="diff-preview">
          <PatchDiff patch={patch} />
        </div>
      </DiffWorkerPoolProvider>,
    );

    const fileShadow = () =>
      screen.container.querySelector('[data-testid="file-preview"] diffs-container')?.shadowRoot;
    const diffShadow = () =>
      screen.container.querySelector('[data-testid="diff-preview"] diffs-container')?.shadowRoot;

    await vi.waitFor(
      () => {
        expect(fileShadow()?.textContent).toContain("lexicon.dawn");
        expect(distinctTokenColors(fileShadow()).size).toBeGreaterThanOrEqual(4);
      },
      { timeout: 10_000 },
    );

    await vi.waitFor(
      () => {
        expect(diffShadow()?.textContent).toContain("lexicon.dusk");
        expect(distinctTokenColors(diffShadow()).size).toBeGreaterThanOrEqual(4);
      },
      { timeout: 10_000 },
    );
  });
});
