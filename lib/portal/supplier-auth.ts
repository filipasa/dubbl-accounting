import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { portalAccessToken, portalActivityLog } from "@/lib/db/schema";
import { eq, and, isNull } from "drizzle-orm";

export interface SupplierPortalContext {
  accessId: string;
  token: string;
  organizationId: string;
  contactId: string;
  contact: {
    id: string;
    name: string;
    email: string | null;
    type: string;
    currencyCode: string | null;
    taxNumber: string | null;
    addresses: unknown;
  };
  organization: {
    id: string;
    name: string;
    logo: string | null;
    contactEmail: string | null;
    contactPhone: string | null;
    defaultCurrency: string | null;
    dateFormat: string | null;
    countryCode: string | null;
    taxId: string | null;
    businessRegistrationNumber: string | null;
    addressStreet: string | null;
    addressCity: string | null;
    addressState: string | null;
    addressPostalCode: string | null;
    addressCountry: string | null;
  };
}

export async function resolveSupplierPortalToken(
  token: string
): Promise<
  | { ok: true; ctx: SupplierPortalContext }
  | { ok: false; response: NextResponse }
> {
  if (!token || token.length < 16) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Invalid portal link" }, { status: 404 }),
    };
  }

  const access = await db.query.portalAccessToken.findFirst({
    where: and(
      eq(portalAccessToken.token, token),
      isNull(portalAccessToken.revokedAt)
    ),
    with: {
      contact: true,
      organization: true,
    },
  });

  if (!access || !access.contact || access.contact.deletedAt || !access.organization) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Supplier portal link is invalid or has been revoked." },
        { status: 404 }
      ),
    };
  }

  if (access.expiresAt && access.expiresAt < new Date()) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "This supplier portal link has expired. Please request a new link from the buyer." },
        { status: 410 }
      ),
    };
  }

  if (access.contact.type !== "supplier" && access.contact.type !== "both") {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "This portal link is not authorized for supplier access." },
        { status: 403 }
      ),
    };
  }

  return {
    ok: true,
    ctx: {
      accessId: access.id,
      token: access.token,
      organizationId: access.organizationId,
      contactId: access.contactId,
      contact: {
        id: access.contact.id,
        name: access.contact.name,
        email: access.contact.email,
        type: access.contact.type,
        currencyCode: access.contact.currencyCode,
        taxNumber: access.contact.taxNumber,
        addresses: access.contact.addresses,
      },
      organization: {
        id: access.organization.id,
        name: access.organization.name,
        logo: access.organization.logo,
        contactEmail: access.organization.contactEmail,
        contactPhone: access.organization.contactPhone,
        defaultCurrency: access.organization.defaultCurrency,
        dateFormat: access.organization.dateFormat,
        countryCode: access.organization.countryCode,
        taxId: access.organization.taxId,
        businessRegistrationNumber: access.organization.businessRegistrationNumber,
        addressStreet: access.organization.addressStreet,
        addressCity: access.organization.addressCity,
        addressState: access.organization.addressState,
        addressPostalCode: access.organization.addressPostalCode,
        addressCountry: access.organization.addressCountry,
      },
    },
  };
}

export function logSupplierPortalActivity(
  tokenId: string,
  action: string,
  entityType?: string,
  entityId?: string,
  request?: Request
) {
  const ipAddress =
    request?.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request?.headers.get("x-real-ip") ||
    null;
  void db
    .insert(portalActivityLog)
    .values({
      tokenId,
      action,
      entityType: entityType ?? null,
      entityId: entityId ?? null,
      ipAddress,
    })
    .catch(() => {});
}
