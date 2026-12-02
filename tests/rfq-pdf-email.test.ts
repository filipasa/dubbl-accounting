import { test } from "node:test";
import assert from "node:assert/strict";
import { renderRfqPdf, sanitizePdfText } from "../lib/documents/rfq-document";
import { renderDocumentEmailHtml } from "../lib/email/render-document-email";

test("sanitizePdfText normalizes Cyrillic homoglyphs like VIP MASTER LLС to VIP MASTER LLC", () => {
  assert.equal(sanitizePdfText("VIP MASTER LL\u0421"), "VIP MASTER LLC");
  assert.equal(sanitizePdfText("VIP MASTER LLC"), "VIP MASTER LLC");
});

test("renderRfqPdf renders a valid PDF buffer for an RFQ", async () => {
  const buf = await renderRfqPdf(
    {
      rfqNumber: "RFQ-00001",
      issueDate: "2026-12-02",
      responseDeadline: "2026-12-10",
      reference: "PRJ-104",
      notes: "Please include delivery lead time to Mildenhall.",
      lines: [
        {
          description: "Frameless Hidden Door Set",
          shortDescription: "Size: 1981 x 838mm, Matt Black concealed hinges",
          quantity: 400,
        },
      ],
    },
    {
      name: "Doors Delivered",
      address: "Unit A, 82 James Carter Road, Mildenhall, IP28 7DE",
      email: "sales@doorsdelivered.com",
    },
    {
      name: "Supplier Co Ltd",
      email: "quotes@supplier.example",
    }
  );

  assert.ok(buf instanceof ArrayBuffer, "Should return an ArrayBuffer");
  assert.ok(buf.byteLength > 1000, "PDF buffer should contain valid bytes");
});

test("renderDocumentEmailHtml omits Amount due and £0.00 for RFQ emails", async () => {
  const html = await renderDocumentEmailHtml({
    organizationName: "Doors Delivered",
    contactName: "Supplier Co Ltd",
    documentType: "rfq",
    documentNumber: "RFQ-00001",
    amountFormatted: "£0.00",
    issueDateFormatted: "02/12/2026",
    dueDateFormatted: "10/12/2026",
    viewUrl: "https://www.fixbooks.io/rfq/testtoken1234567890",
    buttonLabel: "Submit Quotation",
  });

  assert.ok(
    html.includes("Submit Quotation"),
    "Should include Submit Quotation button in RFQ email"
  );
  assert.ok(
    html.includes("https://www.fixbooks.io/rfq/testtoken1234567890"),
    "Should include public RFQ submission link"
  );

  assert.ok(
    html.includes("request for quotation"),
    "Should refer to the document as a request for quotation"
  );
  assert.ok(
    html.includes("Response deadline"),
    "Should label the deadline as Response deadline"
  );
  assert.ok(
    !html.includes("Amount due"),
    "Should not display Amount due on an RFQ email"
  );
  assert.ok(
    !html.includes("£0.00"),
    "Should not display £0.00 on an RFQ email"
  );
});
