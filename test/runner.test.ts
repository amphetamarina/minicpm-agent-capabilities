import { expect, test } from "bun:test";
import { loadRunConfig } from "../src/config";
import { checkServer, normalizeAssistantText } from "../src/runner";

test("normalizes leaked closing think tags from llama.cpp reasoning control", () => {
  expect(normalizeAssistantText('unfinished reasoning</think>\n\nTOTAL=42')).toBe("TOTAL=42");
  expect(normalizeAssistantText("PORT=4317")).toBe("PORT=4317");
});

test("requires Q8 server metadata for the Q8-only model alias", async () => {
  const originalFetch = globalThis.fetch;
  let ftype = "Q8_0";
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ data: [{ id: "MiniCPM5-1B-Q8_0", meta: { ftype } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;

  try {
    const config = loadRunConfig({ MINICPM_MODEL: "MiniCPM5-1B-Q8_0" });
    await expect(checkServer(config)).resolves.toBeUndefined();
    ftype = "Q4_K_M";
    await expect(checkServer(config)).rejects.toThrow("ftype=Q8_0");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
