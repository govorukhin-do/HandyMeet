import { test } from "node:test";
import assert from "node:assert/strict";
import { selectedTerm } from "./termSelection.ts";

test("expand partial selections at their original positions", () => {
  for (const [term, part] of [
    ["DevOps", "vOp"],
    ["A/B", "B"],
    ["A/B-тест", "тес"],
    ["риск-менеджмент", "менед"],
    ["CI/CD", "CI"],
    ["C++", "C"],
    ["C#", "#"],
    [".NET", "ET"],
    ["Node.js", "js"],
    ["Unit Testing", "it Tes"],
    ["тест гипотезы", "ст гипо"],
  ]) {
    const text = "🔍 " + part + " или «" + term + "», верно?";
    const start = text.lastIndexOf(part);
    assert.equal(selectedTerm(text, start, start + part.length), term);
  }
});

test("ignore surrounding punctuation, whitespace and empty ranges", () => {
  const text = "Да, «.NET»! Следующее";
  assert.equal(selectedTerm(text, 2, 12), ".NET");
  assert.equal(selectedTerm(text, 2, 5), "");
  assert.equal(selectedTerm(text, 6, 6), "");
  assert.equal(selectedTerm("Что такое C++?", 10, 14), "C++");
  assert.equal(selectedTerm("Про A/B и C#", 4, 7), "A/B");
});
