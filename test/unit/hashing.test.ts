import { describe, expect, it } from "vitest";
import { hashId, sha1Hex, shortHash } from "../../src/util/hashing.js";

describe("hashing", () => {
  it("hashId is deterministic and order-sensitive", () => {
    expect(hashId(["hn", 1, "u"])).toBe(hashId(["hn", 1, "u"]));
    expect(hashId(["hn", 1, "u"])).not.toBe(hashId(["u", 1, "hn"]));
    expect(hashId(["x"])).toMatch(/^[0-9a-f]{64}$/);
  });

  it("treats null and undefined parts as empty strings", () => {
    expect(hashId(["a", null, "b"])).toBe(hashId(["a", undefined, "b"]));
    expect(hashId(["a", null, "b"])).toBe(hashId(["a", "", "b"]));
  });

  it("shortHash is a prefix of hashId", () => {
    expect(shortHash(["t"])).toBe(hashId(["t"]).slice(0, 8));
    expect(shortHash(["t"], 12)).toHaveLength(12);
  });

  it("sha1Hex matches a known vector", () => {
    expect(sha1Hex("abc")).toBe("a9993e364706816aba3e25717850c26c9cd0d89d");
  });
});
