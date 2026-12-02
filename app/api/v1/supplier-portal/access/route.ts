import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { db } from "@/lib/db";
import {
  portalAccessToken,
  contact,
  organization,
  emailConfig,
} from "@/lib/db/schema";
import { eq, and, isNull, desc } from "drizzle-orm";
import { getAuthContext } from "@/lib/api/auth-context";
import { requireRole } from "@/lib/api/require-role";
import { handleError, notFound } from "@/lib/api/response";
import { notDeleted } from "@/lib/db/soft-delete";
import { resolvePublicBaseUrl } from "@/lib/public-url";
import { sendEmail } from "@/lib/email/smtp-client";
import { sendPlatformEmail } from "@/lib/email/resend-client";
import { logAudit } from "@/lib/api/audit";
import { z } from "zod";

const createSchema = z.object({
  contactId: z.string().uuid(),
  expiresInDays: z.number().int().min(1).max(365).optional().default(90),
  sendEmail: z.boolean().optional().default(false),
  recipientEmail: z.string().email().optional(),
});

export async function GET(request: Request) {
  try {
    const ctx = await getAuthContext(request);
    requireRole(ctx, "manage:contacts");

    const url = new URL(request.url);
    const contactId = url.searchParams.get("contactId");
    if (!contactId) {
      return NextResponse.json(
        { error: "contactId query parameter is required" },
        { status: 400 }
      );
    }

    const baseUrl = resolvePublicBaseUrl(request);
    const tokens = await db.query.portalAccessToken.findMany({
      where: and(
        eq(portalAccessToken.organizationId, ctx.organizationId),
        eq(portalAccessToken.contactId, contactId),
        isNull(portalAccessToken.revokedAt)
      ),
      orderBy: [desc(portalAccessToken.createdAt)],
    });

    const now = new Date();
    const active = tokens
      .filter((t) => !t.expiresAt || t.expiresAt > now)
      .map((t) => ({
        id: t.id,
        token: t.token,
        portalUrl: `${baseUrl}/supplier-portal/${t.token}`,
        portalPath: `/supplier-portal/${t.token}`,
        expiresAt: t.expiresAt,
        createdAt: t.createdAt,
      }));

    return NextResponse.json({ tokens: active });
  } catch (err) {
    return handleError(err);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await getAuthContext(request);
    requireRole(ctx, "manage:contacts");

    const body = await request.json();
    const parsed = createSchema.parse(body);

    const supplier = await db.query.contact.findFirst({
      where: and(
        eq(contact.id, parsed.contactId),
        eq(contact.organizationId, ctx.organizationId),
        notDeleted(contact.deletedAt)
      ),
    });

    if (!supplier) return notFound("Supplier");
    if (supplier.type !== "supplier" && supplier.type !== "both") {
      return NextResponse.json(
        { error: "Contact must be a supplier to generate a Supplier Portal link" },
        { status: 400 }
      );
    }

    const token = randomBytes(32).toString("hex");
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + parsed.expiresInDays);

    const [access] = await db
      .insert(portalAccessToken)
      .values({
        organizationId: ctx.organizationId,
        contactId: supplier.id,
        token,
        expiresAt,
      })
      .returning();

    const baseUrl = resolvePublicBaseUrl(request);
    const portalUrl = `${baseUrl}/supplier-portal/${token}`;

    let emailSent = false;
    let emailError: string | null = null;

    if (parsed.sendEmail) {
      const to = parsed.recipientEmail || supplier.email;
      if (!to) {
        emailError = "No email address provided for this supplier.";
      } else {
        try {
          const org = await db.query.organization.findFirst({
            where: eq(organization.id, ctx.organizationId),
            columns: { name: true, contactEmail: true },
          });
          const smtp = await db.query.emailConfig.findFirst({
            where: eq(emailConfig.organizationId, ctx.organizationId),
          });

          const orgName = org?.name || "Fixbooks";
          const esc = (s: string) =>
            s
              .replace(/&/g, "&amp;")
              .replace(/</g, "&lt;")
              .replace(/>/g, "&gt;")
              .replace(/"/g, "&quot;");

          const html = `
            <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#111827;">
              <p style="font-size:12px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;color:#059669;margin:0 0 6px;">Supplier Portal Access</p>
              <h1 style="font-size:20px;margin:0 0 12px;">Welcome to ${esc(orgName)}&apos;s Supplier Portal</h1>
              <p style="font-size:14px;color:#4b5563;line-height:1.5;margin:0 0 18px;">
                Hello ${esc(supplier.name)},
              </p>
              <p style="font-size:14px;color:#4b5563;line-height:1.5;margin:0 0 22px;">
                You can use your private Supplier Portal link below to view open Requests for Quotation (RFQs), submit pricing, download Purchase Orders, and check the status of your bills and payments.
              </p>
              <a href="${portalUrl}" style="display:inline-block;background:#059669;color:#ffffff;text-decoration:none;font-size:14px;font-weight:500;padding:12px 24px;border-radius:6px;">
                Open Supplier Portal
              </a>
              <p style="font-size:12px;color:#9ca3af;margin:20px 0 0;line-height:1.5;">
                This private link is valid for ${parsed.expiresInDays} days. Please do not share it outside your team.
              </p>
            </div>
          `;

          const subject = `${orgName} — Your Supplier Portal Link`;

          if (smtp && smtp.isVerified) {
            await sendEmail(smtp, { to, subject, html });
          } else {
            await sendPlatformEmail({
              to,
              subject,
              html,
              from: process.env.EMAIL_FROM || "Fixbooks <noreply@fixbooks.io>",
              replyTo: org?.contactEmail || undefined,
            });
          }
          emailSent = true;
        } catch (err) {
          console.error("[Supplier Portal Invite Email] Error:", err);
          emailError =
            err instanceof Error ? err.message : "Failed to send invite email";
        }
      }
    }

    logAudit({
      ctx,
      action: "create",
      entityType: "supplier_portal_token",
      entityId: access.id,
      changes: {
        contactId: supplier.id,
        expiresInDays: parsed.expiresInDays,
        emailSent,
      },
      request,
    });

    return NextResponse.json(
      {
        token: {
          id: access.id,
          token: access.token,
          portalUrl,
          portalPath: `/supplier-portal/${token}`,
          expiresAt: access.expiresAt,
          createdAt: access.createdAt,
        },
        emailSent,
        emailError,
      },
      { status: 201 }
    );
  } catch (err) {
    return handleError(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const ctx = await getAuthContext(request);
    requireRole(ctx, "manage:contacts");

    const url = new URL(request.url);
    const tokenId = url.searchParams.get("tokenId");
    if (!tokenId) {
      return NextResponse.json(
        { error: "tokenId query parameter is required" },
        { status: 400 }
      );
    }

    const existing = await db.query.portalAccessToken.findFirst({
      where: and(
        eq(portalAccessToken.id, tokenId),
        eq(portalAccessToken.organizationId, ctx.organizationId),
        isNull(portalAccessToken.revokedAt)
      ),
    });

    if (!existing) return notFound("Portal link");

    await db
      .update(portalAccessToken)
      .set({ revokedAt: new Date() })
      .where(eq(portalAccessToken.id, tokenId));

    logAudit({
      ctx,
      action: "revoke",
      entityType: "supplier_portal_token",
      entityId: tokenId,
      changes: { contactId: existing.contactId },
      request,
    });

    return NextResponse.json({ revoked: true });
  } catch (err) {
    return handleError(err);
  }
}
