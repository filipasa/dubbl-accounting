import test from "node:test";
import assert from "node:assert/strict";
import { computeDueDateFromLeadTime } from "../lib/purchases/lead-time";

test("computeDueDateFromLeadTime handles weeks and ranges (uses upper bound)", () => {
  assert.equal(computeDueDateFromLeadTime("2026-12-02", "2-3 weeks"), "2026-12-23");
  assert.equal(computeDueDateFromLeadTime("2026-12-02", "3–4 weeks from PO"), "2026-12-30");
  assert.equal(computeDueDateFromLeadTime("2026-12-02", "1 week"), "2026-12-09");
});

test("computeDueDateFromLeadTime handles working/business days skipping weekends", () => {
  // 2026-12-02 is Wednesday; +5 working days = Wed 2026-12-09
  assert.equal(computeDueDateFromLeadTime("2026-12-02", "5 working days"), "2026-12-09");
  // +15 working days = 3 full weeks = Wed 2026-12-23
  assert.equal(computeDueDateFromLeadTime("2026-12-02", "10-15 business days"), "2026-12-23");
});

test("computeDueDateFromLeadTime handles calendar days, months, hours, and explicit dates", () => {
  assert.equal(computeDueDateFromLeadTime("2026-12-02", "14 days"), "2026-12-16");
  assert.equal(computeDueDateFromLeadTime("2026-12-03", "10 calendar days without delivery"), "2026-12-13");
  assert.equal(computeDueDateFromLeadTime("2026-12-03", "7-10 cal days"), "2026-12-13");
  assert.equal(computeDueDateFromLeadTime("2026-12-02", "1 month"), "2027-01-02");
  assert.equal(computeDueDateFromLeadTime("2026-12-02", "48 hours"), "2026-12-04");
  assert.equal(computeDueDateFromLeadTime("2026-12-02", "20/12/2026"), "2026-12-20");
  assert.equal(computeDueDateFromLeadTime("2026-12-02", "2026-12-25"), "2026-12-25");
  assert.equal(computeDueDateFromLeadTime("2026-12-02", "14"), "2026-12-16");
});

test("computeDueDateFromLeadTime returns null for empty or unparseable text", () => {
  assert.equal(computeDueDateFromLeadTime("2026-12-02", null), null);
  assert.equal(computeDueDateFromLeadTime("2026-12-02", ""), null);
  assert.equal(computeDueDateFromLeadTime("2026-12-02", "TBC"), null);
});
