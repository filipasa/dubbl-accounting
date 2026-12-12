import { NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { Resend } from "resend";
import {
  processInboundPoEmail,
  type InboundAttachmentInput,
} from "@/lib/email/po-inbound";
import { MAX_PO_ATTACHMENT_BYTES } from "@/lib/purchases/po-attachments";

export const maxDuration = 60;

function verifySharedSecret(provided: string | null, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided.trim());
  const b = Buffer.from(expected.trim());
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Inbound Email Webhook for Purchase Order confirmations & attachments.
 *
 * Supports two inbound providers seamlessly:
 * 1. **Resend Inbound Receiving Webhook** (`type: "email.received"`):
 *    - Verified via `svix-id`, `svix-timestamp`, `svix-signature` headers using `RESEND_WEBHOOK_SECRET`
 *      (or `INBOUND_EMAIL_WEBHOOK_SECRET`).
 *    - Fetches full email body and attachment download URLs via `resend.emails.receiving`.
 * 2. **Cloudflare Email Routing Worker / Generic JSON Webhook**:
 *    - Authenticated via `Authorization: Bearer <INBOUND_EMAIL_WEBHOOK_SECRET>` or
 *      `x-inbound-secret: <INBOUND_EMAIL_WEBHOOK_SECRET>`.
 *    - Accepts `{ from, to, cc?, subject, text?, html?, emailId?, attachments: [{ filename, contentType, contentBase64 }] }`.
 */
export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    if (!rawBody) {
      return NextResponse.json({ error: "Empty request body" }, { status: 400 });
    }

    const svixId = request.headers.get("svix-id");
    const svixTimestamp = request.headers.get("svix-timestamp");
    const svixSignature = request.headers.get("svix-signature");
    const isSvixRequest = Boolean(svixId && svixTimestamp && svixSignature);

    const resendWebhookSecret = (
      process.env.RESEND_WEBHOOK_SECRET ||
      process.env.INBOUND_EMAIL_WEBHOOK_SECRET ||
      ""
    ).trim();
    const genericSecret = (
      process.env.INBOUND_EMAIL_WEBHOOK_SECRET ||
      process.env.RESEND_WEBHOOK_SECRET ||
      ""
    ).trim();

    let payload: Record<string, unknown>;

    if (isSvixRequest) {
      if (!resendWebhookSecret) {
        return NextResponse.json(
          { error: "Webhook secret is not configured" },
          { status: 500 }
        );
      }
      try {
        const resend = new Resend(process.env.RESEND_API_KEY || "re_verify_only");
        payload = resend.webhooks.verify({
          payload: rawBody,
          headers: {
            id: svixId!,
            timestamp: svixTimestamp!,
            signature: svixSignature!,
          },
          webhookSecret: resendWebhookSecret,
        }) as unknown as Record<string, unknown>;
      } catch (verifyErr) {
        console.warn("[Inbound Email Webhook] Invalid Resend signature:", verifyErr);
        return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
      }
    } else {
      const authHeader = request.headers.get("authorization") || "";
      const bearerToken = authHeader.toLowerCase().startsWith("bearer ")
        ? authHeader.slice(7).trim()
        : null;
      const headerSecret = request.headers.get("x-inbound-secret");
      const providedSecret = bearerToken || headerSecret;

      if (!genericSecret || !verifySharedSecret(providedSecret, genericSecret)) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }

      try {
        payload = JSON.parse(rawBody);
      } catch {
        return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
      }
    }

    // -------------------------------------------------------------------------
    // Path 1: Resend `email.received` event
    // -------------------------------------------------------------------------
    if (payload.type === "email.received" && payload.data && typeof payload.data === "object") {
      const data = payload.data as {
        email_id: string;
        from?: string;
        to?: string[];
        cc?: string[];
        subject?: string;
      };
      const emailId = data.email_id;
      if (!emailId) {
        return NextResponse.json({ error: "Missing email_id" }, { status: 400 });
      }

      const apiKey =
        process.env.RESEND_RECEIVING_API_KEY || process.env.RESEND_API_KEY;
      if (!apiKey) {
        return NextResponse.json(
          { error: "RESEND_API_KEY (with Full Access) is required to fetch received emails" },
          { status: 500 }
        );
      }

      const resend = new Resend(apiKey);
      const { data: fullEmail, error: emailError } =
        await resend.emails.receiving.get(emailId);

      if (emailError) {
        console.error("[Inbound Email Webhook] Failed to fetch Resend email:", emailError);
        return NextResponse.json(
          {
            error:
              "Failed to fetch received email from Resend. Ensure RESEND_API_KEY (or RESEND_RECEIVING_API_KEY) has Full Access permissions.",
            resendError: emailError,
          },
          { status: 502 }
        );
      }

      const downloadedAttachments: InboundAttachmentInput[] = [];
      const { data: attList, error: attError } =
        await resend.emails.receiving.attachments.list({ emailId });

      if (attError) {
        console.error("[Inbound Email Webhook] Failed to list Resend attachments:", attError);
        return NextResponse.json(
          {
            error:
              "Failed to list attachments from Resend. Ensure RESEND_API_KEY (or RESEND_RECEIVING_API_KEY) has Full Access permissions.",
            resendError: attError,
          },
          { status: 502 }
        );
      } else if (attList?.data && Array.isArray(attList.data)) {
        for (const att of attList.data) {
          if (!att.download_url) continue;
          if (att.size && att.size > MAX_PO_ATTACHMENT_BYTES) {
            console.warn(
              `[Inbound Email Webhook] Skipping oversized attachment "${att.filename}" (${att.size} bytes)`
            );
            continue;
          }
          try {
            const fileRes = await fetch(att.download_url);
            if (!fileRes.ok) continue;
            const buf = Buffer.from(await fileRes.arrayBuffer());
            downloadedAttachments.push({
              id: att.id,
              filename: att.filename || "supplier-order.pdf",
              contentType: att.content_type || "application/octet-stream",
              buffer: buf,
              contentDisposition: att.content_disposition,
              contentId: att.content_id,
            });
          } catch (dlErr) {
            console.error(
              `[Inbound Email Webhook] Failed to download attachment ${att.id}:`,
              dlErr
            );
          }
        }
      }

      const result = await processInboundPoEmail({
        emailId,
        from: fullEmail?.from || data.from || "",
        to: fullEmail?.to || data.to || [],
        cc: fullEmail?.cc || data.cc || [],
        subject: fullEmail?.subject || data.subject || "",
        text: fullEmail?.text || null,
        html: fullEmail?.html || null,
        attachments: downloadedAttachments,
      });

      return NextResponse.json({ ok: true, provider: "resend", ...result });
    }

    // Ignore non-received Resend webhook event types cleanly with 200
    if (typeof payload.type === "string" && payload.type.startsWith("email.")) {
      return NextResponse.json({ ok: true, ignored: payload.type });
    }

    // -------------------------------------------------------------------------
    // Path 2: Generic / Cloudflare Email Routing JSON payload
    // -------------------------------------------------------------------------
    const toList = Array.isArray(payload.to)
      ? payload.to.map(String)
      : typeof payload.to === "string"
      ? [payload.to]
      : [];
    const ccList = Array.isArray(payload.cc)
      ? payload.cc.map(String)
      : typeof payload.cc === "string"
      ? [payload.cc]
      : [];

    const rawAttachments = Array.isArray(payload.attachments)
      ? (payload.attachments as Array<{
          id?: string;
          filename?: string;
          name?: string;
          contentType?: string;
          content_type?: string;
          contentBase64?: string;
          content?: string;
          contentDisposition?: string | null;
          contentId?: string | null;
        }>)
      : [];

    const parsedAttachments: InboundAttachmentInput[] = [];
    for (const att of rawAttachments) {
      const b64 = att.contentBase64 || att.content;
      if (!b64) continue;
      const buf = Buffer.from(b64, "base64");
      if (buf.length === 0 || buf.length > MAX_PO_ATTACHMENT_BYTES) continue;
      parsedAttachments.push({
        id: att.id,
        filename: att.filename || att.name || "supplier-order.pdf",
        contentType: att.contentType || att.content_type || "application/octet-stream",
        buffer: buf,
        contentDisposition: att.contentDisposition,
        contentId: att.contentId,
      });
    }

    const result = await processInboundPoEmail({
      emailId: typeof payload.emailId === "string" ? payload.emailId : undefined,
      from: typeof payload.from === "string" ? payload.from : "",
      to: toList,
      cc: ccList,
      subject: typeof payload.subject === "string" ? payload.subject : "",
      text: typeof payload.text === "string" ? payload.text : null,
      html: typeof payload.html === "string" ? payload.html : null,
      attachments: parsedAttachments,
    });

    return NextResponse.json({ ok: true, provider: "generic", ...result });
  } catch (err) {
    console.error("[Inbound Email Webhook] Unhandled error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to process inbound email" },
      { status: 500 }
    );
  }
}
