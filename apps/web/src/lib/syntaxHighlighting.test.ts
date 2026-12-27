import { getFiletypeFromFileName } from "@pierre/diffs";
import { expect, it, vi } from "vite-plus/test";

import { subscribeToThemeSyntax } from "../themePalette";
import { getSyntaxHighlighterPromise } from "./syntaxHighlighting";
import { DIFF_THEME_NAMES, resolveDiffThemeName } from "./diffRendering";

vi.mock(import("../themePalette"), async (original) => ({
  ...(await original()),
  getAppliedThemeSyntax: (appearance) =>
    appearance === "dark"
      ? { keyword: { color: "#ff00ff" }, foreground: { color: "#aabbcc" } }
      : undefined,
}));

it("highlights with the applied theme's syntax colors once they load", async () => {
  const highlighter = await getSyntaxHighlighterPromise("typescript");
  const loaded = new Promise<void>((resolve) => {
    const unsubscribe = subscribeToThemeSyntax(() => {
      unsubscribe();
      resolve();
    });
  });
  expect(resolveDiffThemeName("dark")).toBe(DIFF_THEME_NAMES.dark);
  await loaded;
  const theme = resolveDiffThemeName("dark");
  const { tokens } = highlighter.codeToTokens("if (x) {}", { lang: "typescript", theme });
  expect(tokens[0]?.[0]).toMatchObject({ content: "if ", color: "#ff00ff" });
  expect(tokens[0]?.find((token) => token.content.includes("x"))?.color).toBe("#aabbcc");
  expect(resolveDiffThemeName("light")).toBe(DIFF_THEME_NAMES.light);
});

const SAMPLES = [
  {
    name: "assembly",
    code: "mov eax, 42 ; answer\nret",
    hints: [
      "asm",
      "assembly",
      "s",
      ...["asm", "ASM", "s", "S", "nasm", "NASM"].map((ext) => `src/start.${ext}`),
    ],
  },
  {
    name: "verilog",
    code: "module top(input wire clk);\n  reg [7:0] q; // count\nendmodule",
    hints: ["verilog", "src/top.v", "src/defs.vh"],
  },
  {
    name: "systemverilog",
    code: "module top(input logic clk);\n  always_ff @(posedge clk) q <= 8'd1; // count\nendmodule",
    hints: ["systemverilog", "system-verilog", "src/top.sv", "src/defs.svh"],
  },
  {
    name: "vhdl",
    code: "entity top is\n  port (clk : in std_logic); -- clock\nend entity;",
    hints: ["vhdl", "src/top.vhd", "src/top.vhdl"],
  },
  {
    name: "dalari",
    code: 'term lexicon.dawn { en: "Dawn" }\npage p.intro { en: """{Opening}[h2]""" }',
    hints: ["dal", "dalari", "canon/time/calendar.dal", "canon/time/CALENDAR.DAL"],
  },
].flatMap(({ name, code, hints }) => hints.map((hint) => ({ name, code, hint })));

it.each(SAMPLES)("highlights $name in $hint", async ({ code, hint }) => {
  const language = hint.includes("/") ? getFiletypeFromFileName(hint) : hint;
  const highlighter = await getSyntaxHighlighterPromise(language);
  for (const theme of Object.values(DIFF_THEME_NAMES)) {
    const { tokens } = highlighter.codeToTokens(code, { lang: language, theme });
    expect(tokens.map((line) => line.map((token) => token.content).join("")).join("\n")).toBe(code);
    expect(new Set(tokens.flat().map((token) => token.color)).size).toBeGreaterThan(1);
  }
});

it("highlights Spec 0.3 Dalari keywords and raw literals", async () => {
  const code = [
    "axis region { north }",
    'external demo.feed { from: "data/feed.json" }',
    'export demo.out { template: r"""rate={demo.rate}""" }',
    "machine demo.counter { on tick(s: State) when s.count < 10 { set: { count: 1 } } }",
    "property demo.bounded on demo.counter { always: s.active implies eventually s.count == 10 }",
    "couple demo.pair(a: State, b: State) { where: a.count == b.count }",
  ].join("\n");
  const highlighter = await getSyntaxHighlighterPromise("dalari");
  const { tokens } = highlighter.codeToTokens(code, {
    lang: "dalari",
    theme: resolveDiffThemeName("dark"),
  });
  const byLine = tokens.map((line) =>
    line.map((token) => ({ text: token.content.trim(), color: token.color })),
  );
  for (const [lineIndex, keyword] of [
    [0, "axis"],
    [1, "external"],
    [2, "export"],
    [3, "machine"],
    [4, "property"],
    [5, "couple"],
  ] as const) {
    expect(byLine[lineIndex]?.[0]).toEqual({ text: keyword, color: "#ff00ff" });
  }
  const { tokens: lightTokens } = highlighter.codeToTokens(code, {
    lang: "dalari",
    theme: resolveDiffThemeName("light"),
  });
  const stringToken = lightTokens[1]?.find((token) => token.content.trim() === '"data/feed.json"');
  const rawToken = lightTokens[2]?.find(
    (token) => token.content.trim() === 'r"""rate={demo.rate}"""',
  );
  expect(stringToken?.color).toBeDefined();
  expect(rawToken).toMatchObject({ color: stringToken?.color });
});
