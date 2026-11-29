import { describe, expect, it } from "vitest";
import {
  compareTestTreeOrder,
  isBuiltInTestType,
  testOffersSection,
} from "./testItem";

describe("a Test's sections follow what the API reports about its shape", () => {
  it("offers steps and expected outcome only to a leaf", () => {
    expect(testOffersSection("steps", false)).toBe(true);
    expect(testOffersSection("expectedOutcome", false)).toBe(true);
    expect(testOffersSection("purpose", false)).toBe(false);
  });

  it("offers purpose and scope only to a suite", () => {
    expect(testOffersSection("purpose", true)).toBe(true);
    expect(testOffersSection("scope", true)).toBe(true);
    expect(testOffersSection("steps", true)).toBe(false);
  });

  it("treats an unreported shape as unknown rather than as a leaf", () => {
    for (const key of ["steps", "expectedOutcome", "purpose", "scope"]) {
      expect(testOffersSection(key, undefined)).toBe(false);
    }
    expect(testOffersSection("requirements", undefined)).toBe(true);
  });
});

describe("sibling Tests are in tree order", () => {
  it("follows creation time, then id, whatever the names are", () => {
    const siblings = [
      { id: "b-2", name: "Alpha", createdAt: "2026-11-24T10:03:00.000Z" },
      { id: "a-1", name: "Zulu", createdAt: "2026-11-24T10:03:00.000Z" },
      { id: "c-0", name: "Mike", createdAt: "2026-11-24T10:01:00.000Z" },
    ];

    expect(
      [...siblings].sort(compareTestTreeOrder).map((node) => node.id),
    ).toEqual(["c-0", "a-1", "b-2"]);
  });
});

describe("the built-in Test type is told apart by its effective identity", () => {
  it("is the canonical key from the canonical definition or an override of it", () => {
    expect(isBuiltInTestType("TEST", "CANONICAL")).toBe(true);
    expect(isBuiltInTestType("TEST", "CANONICAL_OVERRIDE")).toBe(true);
  });

  it("is not another type, or the key without a canonical definition behind it", () => {
    expect(isBuiltInTestType("STANDARD", "CANONICAL")).toBe(false);
    expect(isBuiltInTestType("TEST", "PROJECT_CUSTOM")).toBe(false);
    expect(isBuiltInTestType("TEST", undefined)).toBe(false);
  });
});
