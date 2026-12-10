import { test } from "node:test";
import assert from "node:assert/strict";
import {
  getPoInboundReplyTo,
  extractEmailAddress,
  extractPoIdFromRecipients,
  extractPoNumbersFromText,
  shouldKeepInboundAttachment,
} from "../lib/email/po-inbound";
import {
  validatePoAttachment,
  sanitizePoAttachments,
} from "../lib/purchases/po-attachments";
import { POST as inboundWebhookPost } from "../app/api/webhooks/inbound-email/route";

test("getPoInboundReplyTo uses INBOUND_EMAIL_DOMAIN when set and falls back otherwise", () => {
  const orig = process.env.INBOUND_EMAIL_DOMAIN;
  const poId = "123e4567-e89b-12d3-a456-426614174000";
  try {
    delete process.env.INBOUND_EMAIL_DOMAIN;
    assert.equal(
      getPoInboundReplyTo(poId, "orders@doorsdelivered.co.uk"),
      "orders@doorsdelivered.co.uk"
    );
    assert.equal(getPoInboundReplyTo(poId, null), undefined);

    process.env.INBOUND_EMAIL_DOMAIN = "inbound.fixbooks.io";
    assert.equal(
      getPoInboundReplyTo(poId, "orders@doorsdelivered.co.uk"),
      `po+${poId}@inbound.fixbooks.io`
    );
  } finally {
    if (orig === undefined) delete process.env.INBOUND_EMAIL_DOMAIN;
    else process.env.INBOUND_EMAIL_DOMAIN = orig;
  }
});

test("extractEmailAddress parses display names and plain addresses", () => {
  assert.equal(
    extractEmailAddress("VIP MASTER LLC <Sales@VipMaster.com>"),
    "sales@vipmaster.com"
  );
  assert.equal(
    extractEmailAddress("  orders@inbound.fixbooks.io "),
    "orders@inbound.fixbooks.io"
  );
});

test("extractPoIdFromRecipients extracts PO UUID from Reply-To address", () => {
  const poId = "123e4567-e89b-12d3-a456-426614174000";
  assert.equal(
    extractPoIdFromRecipients([`Doors Delivered <po+${poId}@inbound.fixbooks.io>`]),
    poId
  );
  assert.equal(
    extractPoIdFromRecipients([
      "orders@inbound.fixbooks.io",
      `PO+${poId.toUpperCase()}@inbound.fixbooks.io`,
    ]),
    poId
  );
  assert.equal(
    extractPoIdFromRecipients(["orders@inbound.fixbooks.io", "sales@example.com"]),
    null
  );
});

test("extractPoNumbersFromText finds normalized PO numbers in subjects and filenames", () => {
  const nums = extractPoNumbersFromText(
    "Re: Order confirmation for PO-00007 and attachment Order_PO#12.pdf"
  );
  assert.ok(nums.includes("PO-00007"));
  assert.ok(nums.includes("PO-00012"));
  assert.deepEqual(extractPoNumbersFromText("No order number here"), []);
});

test("shouldKeepInboundAttachment keeps PDFs and skips tiny inline signature icons", () => {
  assert.equal(
    shouldKeepInboundAttachment({
      filename: "OrderConfirmation.pdf",
      contentType: "application/pdf",
      size: 12000,
      contentDisposition: "attachment",
    }),
    true
  );
  assert.equal(
    shouldKeepInboundAttachment({
      filename: "image001.png",
      contentType: "image/png",
      size: 4200,
      contentDisposition: "inline",
      contentId: "<sig-logo@mail>",
    }),
    false
  );
  assert.equal(
    shouldKeepInboundAttachment({
      filename: "signed-order-scan.jpg",
      contentType: "image/jpeg",
      size: 250000,
      contentDisposition: "attachment",
    }),
    true
  );
});

test("validatePoAttachment and sanitizePoAttachments enforce limits and strip storage keys", () => {
  assert.equal(validatePoAttachment("order.pdf", "application/pdf", 1024), null);
  assert.ok(validatePoAttachment("order.pdf", "application/pdf", 0));
  assert.ok(validatePoAttachment("huge.pdf", "application/pdf", 11 * 1024 * 1024));
  assert.ok(validatePoAttachment("malware.exe", "application/x-msdownload", 1024));

  const sanitized = sanitizePoAttachments([
    {
      id: "att-1",
      name: "confirmation.pdf",
      key: "data:application/pdf;base64,JVBERi0xLjQ=",
      contentType: "application/pdf",
      size: 1024,
      source: "email",
    },
  ]);
  assert.equal(sanitized.length, 1);
  assert.equal("key" in sanitized[0], false);
  assert.equal(sanitized[0].source, "email");
});

test("Inbound email webhook rejects unauthorized requests", async () => {
  const origSecret = process.env.INBOUND_EMAIL_WEBHOOK_SECRET;
  const origResend = process.env.RESEND_WEBHOOK_SECRET;
  try {
    process.env.INBOUND_EMAIL_WEBHOOK_SECRET = "super_secret_inbound_123";
    delete process.env.RESEND_WEBHOOK_SECRET;

    const req = new Request("http://localhost:3000/api/webhooks/inbound-email", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer wrong_secret",
      },
      body: JSON.stringify({
        from: "sales@vipmaster.com",
        to: ["orders@inbound.fixbooks.io"],
        subject: "PO-00007 confirmation",
        attachments: [],
      }),
    });

    const res = await inboundWebhookPost(req);
    assert.equal(res.status, 401);
  } finally {
    if (origSecret === undefined) delete process.env.INBOUND_EMAIL_WEBHOOK_SECRET;
    else process.env.INBOUND_EMAIL_WEBHOOK_SECRET = origSecret;
    if (origResend === undefined) delete process.env.RESEND_WEBHOOK_SECRET;
    else process.env.RESEND_WEBHOOK_SECRET = origResend;
  }
});
