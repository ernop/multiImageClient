"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fanout = require("../wwwroot/prompt-fanout.js");

test("plain prompts and braces without pipes pass through unchanged", () => {
  for (const prompt of [
    "A fox in snow",
    "A sign reading OPEN | 24 HRS",
    "JSON payload {name: fox}",
    "Unclosed brace {without pipe",
  ]) {
    const res = fanout.expand(prompt);
    assert.equal(res.active, false);
    assert.equal(res.error, "");
    assert.deepEqual(res.variants, [prompt]);
    assert.equal(res.count, 1);
  }
});

test("single and Cartesian pipe groups expand deterministically with whitespace trimmed per option", () => {
  const single = fanout.expand("A fox wearing a {red | blue | green} scarf.");
  assert.equal(single.active, true);
  assert.equal(single.error, "");
  assert.equal(single.groups, 1);
  assert.deepEqual(single.variants, [
    "A fox wearing a red scarf.",
    "A fox wearing a blue scarf.",
    "A fox wearing a green scarf.",
  ]);

  const cartesian = fanout.expand("{watercolor|oil} of a fox in {snow|rain}");
  assert.equal(cartesian.active, true);
  assert.equal(cartesian.groups, 2);
  assert.equal(cartesian.count, 4);
  assert.deepEqual(cartesian.variants, [
    "watercolor of a fox in snow",
    "watercolor of a fox in rain",
    "oil of a fox in snow",
    "oil of a fox in rain",
  ]);
});

test("optional empty branches avoid double spaces and nested groups expand recursively", () => {
  const optional = fanout.expand("A {small |}fox in the woods");
  assert.equal(optional.error, "");
  assert.deepEqual(optional.variants, ["A small fox in the woods", "A fox in the woods"]);

  const optionalSpaceBoth = fanout.expand("A {small|} fox in the woods");
  assert.deepEqual(optionalSpaceBoth.variants, ["A small fox in the woods", "A fox in the woods"]);

  const optionalLeadingSpace = fanout.expand("A fox{ wearing a hat|}");
  assert.deepEqual(optionalLeadingSpace.variants, ["A fox wearing a hat", "A fox"]);

  const optionalComma = fanout.expand("A fox{, wearing a hat|}");
  assert.deepEqual(optionalComma.variants, ["A fox, wearing a hat", "A fox"]);

  const nested = fanout.expand("A {red {hat|scarf}|blue coat}");
  assert.equal(nested.error, "");
  assert.deepEqual(nested.variants, ["A red hat", "A red scarf", "A blue coat"]);
});

test("escaped braces and pipes stay literal", () => {
  const escaped = fanout.expand("Sign reading \\{A\\|B\\} in {daylight|sunset}");
  assert.equal(escaped.error, "");
  assert.deepEqual(escaped.variants, [
    "Sign reading {A|B} in daylight",
    "Sign reading {A|B} in sunset",
  ]);
});

test("syntax errors and excessive combinations fail closed", () => {
  const unclosed = fanout.expand("A fox in {snow|rain");
  assert.equal(unclosed.active, true);
  assert.match(unclosed.error, /Unclosed '\{'/);
  assert.deepEqual(unclosed.variants, []);

  const allEmpty = fanout.expand("A fox {| | }");
  assert.match(allEmpty.error, /non-empty option/);

  const twenty = fanout.expand("{1|2|3|4|5} {a|b|c|d}");
  assert.equal(twenty.active, true);
  assert.equal(twenty.error, "");
  assert.equal(twenty.count, 20);
  assert.equal(twenty.variants.length, 20);

  const runaway = fanout.expand("{1|2|3|4|5|6|7|8|9|10} {a|b|c|d|e|f|g|h|i|j} {x|y|z|w|v|u|t|s|r|q|p}");
  assert.equal(runaway.active, true);
  assert.equal(runaway.count, 1100);
  assert.match(runaway.error, /expands to 1100 variants \(maximum 1000\)/);
  assert.deepEqual(runaway.variants, []);
});

test("insertTemplate wraps selected text or inserts a starter group", () => {
  const wrapped = fanout.insertTemplate("A red scarf in snow", 2, 11);
  assert.equal(wrapped.text, "A {red scarf|} in snow");
  assert.equal(wrapped.selectionStart, 13);
  assert.equal(wrapped.selectionEnd, 13);

  const inserted = fanout.insertTemplate("A fox in ", 9, 9);
  assert.equal(inserted.text, "A fox in {option A|option B}");
  assert.equal(inserted.text.slice(inserted.selectionStart, inserted.selectionEnd), "option A");
});
