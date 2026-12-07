// oxlint-disable effecttsgo/node-builtin-import -- Loads the highlights WebAssembly binary synchronously in unit tests.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import { init } from "@pierre/highlights/core";

// The highlighter's line-record API, which `Highlighter` does not declare.
interface LineRecordHighlighter {
  writeInput(input: string): number;
  tokenizeLineRecords(language: number, byteLength: number): Uint32Array;
}

const require = NodeModule.createRequire(import.meta.url);
let cachedHighlighter: LineRecordHighlighter | undefined;

function getWasmHighlighter(): LineRecordHighlighter {
  if (!cachedHighlighter) {
    const wasmPath = require.resolve("@pierre/highlights/highlights.wasm");
    const module = new WebAssembly.Module(NodeFS.readFileSync(wasmPath));
    cachedHighlighter = init(module) as unknown as LineRecordHighlighter;
  }
  return cachedHighlighter;
}

/**
 * Stands in for the T3Highlights hybrid object with the WebAssembly build it is
 * compiled from. Return it from a mocked `NitroModules.createHybridObject`.
 */
export function createWasmHighlightsModule() {
  const highlighter = getWasmHighlighter();
  return {
    tokenize(source: string, language: number): ArrayBuffer {
      const records = highlighter.tokenizeLineRecords(language, highlighter.writeInput(source));
      // The view points into WebAssembly memory that the next call reuses.
      return records.slice().buffer;
    },
  };
}
