import { describe, it } from "node:test";
import assert from "node:assert";

// Import the pure helper from the plugin entrypoint (no bun:sqlite needed).
import { buildMatchQuery } from "./main.ts";

describe("memory-store helpers", () => {
  describe("buildMatchQuery", () => {
    it("returns empty string for empty input", () => {
      assert.strictEqual(buildMatchQuery(""), "");
      assert.strictEqual(buildMatchQuery("   "), "");
    });

    it("quotes single term and adds prefix wildcard", () => {
      assert.strictEqual(buildMatchQuery("hello"), '"hello"*');
    });

    it("joins multiple terms with AND, only last has wildcard", () => {
      assert.strictEqual(
        buildMatchQuery("hello world"),
        '"hello" AND "world"*'
      );
    });

    it("handles colons and hyphens as literal text", () => {
      // The key format domain:subject:detail should be searchable as text
      assert.strictEqual(
        buildMatchQuery("opencode:agents:contextscout"),
        '"opencode:agents:contextscout"*'
      );
    });

    it("escapes internal quotes", () => {
      // Internal quotes are doubled: "world" -> ""world"" inside the quoted term
      assert.strictEqual(
        buildMatchQuery('hello "world"'),
        '"hello" AND """world"""*'
      );
    });

    it("filters empty terms from extra whitespace", () => {
      assert.strictEqual(
        buildMatchQuery("  a  b  c  "),
        '"a" AND "b" AND "c"*'
      );
    });
  });
});
