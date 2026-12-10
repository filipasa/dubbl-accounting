import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isSpecCheckableFile,
  buildSpecVerificationPrompt,
  parseSpecCheckJson,
  verifySpecAgainstDocuments,
} from "../lib/purchases/spec-verifier";

test("isSpecCheckableFile accepts PDFs and images and rejects spreadsheets/docs", () => {
  assert.equal(isSpecCheckableFile("quote.pdf", "application/pdf"), true);
  assert.equal(isSpecCheckableFile("drawing.PDF", "application/octet-stream"), true);
  assert.equal(isSpecCheckableFile("spec.png", "image/png"), true);
  assert.equal(isSpecCheckableFile("photo.jpg", "image/jpeg"), true);
  assert.equal(
    isSpecCheckableFile(
      "prices.xlsx",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    ),
    false
  );
  assert.equal(isSpecCheckableFile("notes.csv", "text/csv"), false);
});

test("buildSpecVerificationPrompt includes door specs, structural openings, and hardware finishes", () => {
  const prompt = buildSpecVerificationPrompt({
    documentType: "rfq",
    documentNumber: "RFQ-00008",
    notes: "All hinges must match matte black frame",
    fileNames: ["factory-quote.pdf"],
    lines: [
      {
        lineNumber: 1,
        description: "Concealed Single Door Set",
        shortDescription:
          "Structural opening: 2080 x 900 mm, Frame: Matte Black RAL 9005, Hinges: Matte Black, Magnetic Latch: Matte Black",
        quantity: 2,
      },
    ],
  });

  assert.ok(prompt.includes("RFQ-00008"));
  assert.ok(prompt.includes("structural opening"));
  assert.ok(prompt.includes("Single vs Double"));
  assert.ok(prompt.includes("Frame colour"));
  assert.ok(prompt.includes("Latch / lock finish"));
  assert.ok(prompt.includes("Hinges finish"));
  assert.ok(prompt.includes("2080 x 900 mm"));
  assert.ok(prompt.includes("Qty: 2"));
});

test("parseSpecCheckJson parses discrepancies (with markdown fences) as warning", () => {
  const raw = `\`\`\`json
  {
    "summary": "Hinges finish and door type differ from RFQ.",
    "discrepancies": [
      {
        "item": "Line 1 — Concealed Door",
        "field": "Hinges Finish",
        "requested": "Matte Black",
        "foundInPdf": "Satin Chrome",
        "severity": "high"
      },
      {
        "item": "Line 1 — Concealed Door",
        "field": "Single / Double Door",
        "requested": "Double door",
        "foundInPdf": "Single door",
        "severity": "high"
      }
    ],
    "missingFromPdf": [],
    "matchedHighlights": ["Structural opening 2080 x 900 mm matches"]
  }
  \`\`\``;

  const result = parseSpecCheckJson(raw, ["quote.pdf"]);
  assert.equal(result.status, "warning");
  assert.equal(result.discrepancies.length, 2);
  assert.equal(result.discrepancies[0].field, "Hinges Finish");
  assert.equal(result.discrepancies[0].foundInPdf, "Satin Chrome");
  assert.deepEqual(result.checkedFiles, ["quote.pdf"]);
});

test("parseSpecCheckJson marks clean match as passed even with unmentioned info notes", () => {
  const raw = JSON.stringify({
    summary: "All door sizes, frame finishes, and hardware match.",
    discrepancies: [],
    missingFromPdf: [
      {
        item: "Line 1",
        field: "Latch Finish",
        requested: "Brushed Brass",
      },
    ],
    matchedHighlights: ["Line 1: Single door, 1981 x 762 mm, Matte Black frame"],
  });

  const result = parseSpecCheckJson(raw, ["order.pdf"]);
  assert.equal(result.status, "passed");
  assert.equal(result.discrepancies.length, 0);
  assert.equal(result.missingFromPdf.length, 1);
  assert.equal(result.matchedHighlights.length, 1);
});

test("verifySpecAgainstDocuments degrades gracefully without documents or API key", async () => {
  const origGemini = process.env.GEMINI_API_KEY;
  const origGoogle = process.env.GOOGLE_AI_API_KEY;
  const origGen = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  try {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_AI_API_KEY;
    delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;

    const noDocs = await verifySpecAgainstDocuments({
      documentType: "rfq",
      documentNumber: "RFQ-00001",
      lines: [{ lineNumber: 1, description: "Oak Door", quantity: 1 }],
      documents: [],
    });
    assert.equal(noDocs.status, "error");

    const noKey = await verifySpecAgainstDocuments({
      documentType: "purchase_order",
      documentNumber: "PO-00001",
      lines: [{ lineNumber: 1, description: "Oak Door", quantity: 1 }],
      documents: [
        {
          name: "order.pdf",
          contentType: "application/pdf",
          buffer: Buffer.from("%PDF-1.4 test"),
        },
      ],
    });
    assert.equal(noKey.status, "error");
    assert.deepEqual(noKey.checkedFiles, ["order.pdf"]);
  } finally {
    if (origGemini !== undefined) process.env.GEMINI_API_KEY = origGemini;
    if (origGoogle !== undefined) process.env.GOOGLE_AI_API_KEY = origGoogle;
    if (origGen !== undefined) process.env.GOOGLE_GENERATIVE_AI_API_KEY = origGen;
  }
});
