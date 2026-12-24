import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openQuestions, type MatchKind, type MatchOption } from "./import-matching";

function option(kind: MatchKind, id: string, distance: number): MatchOption {
  return {
    id: `${kind}:${id}`, kind, distance, date: "2026-06-09", amount: 10, type: "expense", payee: null, category: null, notes: null,
    accountName: "Bank", otherAccountId: null, otherAccountName: null, blocked: null, note: null,
  };
}
const asked = (open: Map<number, MatchOption>) => Object.fromEntries([...open].map(([line, { id }]) => [line, id]));

describe("questions about imported rows", () => {
  it("offers each record to the nearest row, and to nobody else at the same time", () => {
    const questions = [
      { lineNumber: 2, options: [option("side", "a", 1), option("side", "b", 0)] },
      { lineNumber: 3, options: [option("side", "a", 0), option("side", "b", 1)] },
      { lineNumber: 4, options: [option("side", "a", 2)] },
    ];
    assert.deepEqual(asked(openQuestions(questions, {})), { 2: "side:b", 3: "side:a" });
    assert.deepEqual(asked(openQuestions(questions, { 2: { match: "side:b" }, 3: { match: "side:a" } })), {});
  });

  it("offers the next possibility after a no, including to another row", () => {
    const questions = [
      { lineNumber: 2, options: [option("side", "a", 0), option("payment", "b", 3)] },
      { lineNumber: 3, options: [option("payment", "b", 4)] },
    ];
    assert.deepEqual(asked(openQuestions(questions, {})), { 2: "payment:b" });
    assert.deepEqual(asked(openQuestions(questions, { 2: { declined: ["payment:b"] } })), { 2: "side:a", 3: "payment:b" });
  });

  it("offers a payment in the account before one with no account, and that before a transfer", () => {
    const questions = [{ lineNumber: 2, options: [option("side", "a", 0), option("unassigned", "b", 0), option("payment", "c", 5)] }];
    assert.deepEqual(asked(openQuestions(questions, {})), { 2: "payment:c" });
    assert.deepEqual(asked(openQuestions(questions, { 2: { declined: ["payment:c"] } })), { 2: "unassigned:b" });
    assert.deepEqual(asked(openQuestions(questions, { 2: { declined: ["payment:c", "unassigned:b"] } })), { 2: "side:a" });
  });

  it("still asks when a row was marked as a new transfer", () => {
    const questions = [{ lineNumber: 2, options: [option("transfer", "a", 0)] }];
    assert.deepEqual(asked(openQuestions(questions, { 2: { transferAccountId: "wise" } })), { 2: "transfer:a" });
  });
});
