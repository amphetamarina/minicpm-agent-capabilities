import { expect, test } from "bun:test";
import { normalizeAssistantText } from "../src/runner";

test("normalizes leaked closing think tags from llama.cpp reasoning control", () => {
  expect(normalizeAssistantText('unfinished reasoning</think>\n\nTOTAL=42')).toBe("TOTAL=42");
  expect(normalizeAssistantText("PORT=4317")).toBe("PORT=4317");
});
