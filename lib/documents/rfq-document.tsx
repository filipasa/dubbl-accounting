import React from "react";
import fs from "fs";
import path from "path";
import {
  Document,
  Page,
  Text,
  View,
  StyleSheet,
  renderToBuffer,
  Image,
  Link,
  Svg,
  Path,
} from "@react-pdf/renderer";
import { formatDate } from "@/lib/date";
import type { OrgInfo, ContactInfo } from "./pdf-renderer";

export interface RfqPdfLine {
  description: string;
  shortDescription?: string | null;
  quantity: number; // x100
}

export interface RfqPdfData {
  rfqNumber: string;
  issueDate: string;
  responseDeadline?: string | null;
  dateFormat?: string | null;
  reference?: string | null;
  notes?: string | null;
  lines: RfqPdfLine[];
}

async function resolveLogoDataUri(url: string | null | undefined): Promise<string | null> {
  if (!url) return null;
  if (url.startsWith("data:")) return url;

  let localPath: string | null = null;
  if (fs.existsSync(url)) {
    localPath = url;
  } else if (url.startsWith("/")) {
    const p = path.join(process.cwd(), "public", url);
    if (fs.existsSync(p)) localPath = p;
  }

  if (localPath) {
    try {
      const ext = path.extname(localPath).toLowerCase();
      const mime =
        ext === ".jpg" || ext === ".jpeg"
          ? "image/jpeg"
          : ext === ".svg"
          ? "image/svg+xml"
          : "image/png";
      const buf = fs.readFileSync(localPath);
      return `data:${mime};base64,${buf.toString("base64")}`;
    } catch {
      return null;
    }
  }

  const targetUrl = url.startsWith("/")
    ? `${(process.env.NEXTAUTH_URL || process.env.NEXT_PUBLIC_APP_URL || "https://www.fixbooks.io").replace(/\/$/, "")}${url}`
    : url;

  if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
    return null;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(targetUrl, { signal: controller.signal });
    clearTimeout(timeout);
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") || "image/png";
    const ab = await res.arrayBuffer();
    return `data:${contentType};base64,${Buffer.from(ab).toString("base64")}`;
  } catch {
    return null;
  }
}

const s = StyleSheet.create({
  page: {
    fontFamily: "Helvetica",
    fontSize: 9.5,
    color: "#111827",
    paddingTop: 32,
    paddingBottom: 56,
    paddingHorizontal: 40,
  },
  accentBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 4,
    backgroundColor: "#10b981",
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 22,
  },
  headerLeft: {
    flex: 1,
    paddingRight: 16,
  },
  title: {
    fontSize: 20,
    fontFamily: "Helvetica-Bold",
    color: "#111827",
    marginBottom: 10,
  },
  metaRow: {
    flexDirection: "row",
    marginBottom: 3,
  },
  metaLabel: {
    width: 105,
    fontSize: 9,
    color: "#6b7280",
  },
  metaValue: {
    fontSize: 9,
    fontFamily: "Helvetica-Bold",
    color: "#111827",
  },
  logoBox: {
    maxWidth: 140,
    maxHeight: 54,
    alignItems: "flex-end",
  },
  logoImg: {
    maxWidth: 140,
    maxHeight: 54,
    objectFit: "contain",
  },
  partiesRow: {
    flexDirection: "row",
    gap: 24,
    marginBottom: 22,
    padding: 12,
    borderRadius: 6,
    backgroundColor: "#f9fafb",
    borderWidth: 0.5,
    borderColor: "#e5e7eb",
  },
  partyCol: {
    flex: 1,
  },
  partyHeading: {
    fontSize: 8,
    fontFamily: "Helvetica-Bold",
    color: "#6b7280",
    textTransform: "uppercase",
    letterSpacing: 0.6,
    marginBottom: 4,
  },
  partyName: {
    fontSize: 10,
    fontFamily: "Helvetica-Bold",
    color: "#111827",
    marginBottom: 2,
  },
  partyLine: {
    fontSize: 8.5,
    color: "#4b5563",
    lineHeight: 1.4,
  },
  introText: {
    fontSize: 9.5,
    color: "#374151",
    marginBottom: 14,
    lineHeight: 1.45,
  },
  tableHeader: {
    flexDirection: "row",
    backgroundColor: "#f3f4f6",
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: "#d1d5db",
    paddingVertical: 7,
    paddingHorizontal: 8,
  },
  tableHeaderText: {
    fontSize: 8.5,
    fontFamily: "Helvetica-Bold",
    color: "#374151",
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  tableRow: {
    flexDirection: "row",
    borderBottomWidth: 0.5,
    borderColor: "#e5e7eb",
    paddingVertical: 8,
    paddingHorizontal: 8,
  },
  colNum: {
    width: 28,
    fontSize: 9,
    color: "#6b7280",
  },
  colDesc: {
    flex: 1,
    paddingRight: 12,
  },
  colQty: {
    width: 64,
    textAlign: "right",
    fontSize: 9.5,
    fontFamily: "Helvetica-Bold",
    color: "#111827",
  },
  itemTitle: {
    fontSize: 9.5,
    fontFamily: "Helvetica-Bold",
    color: "#111827",
  },
  itemSub: {
    fontSize: 8.5,
    color: "#4b5563",
    marginTop: 2.5,
    lineHeight: 1.4,
  },
  notesBox: {
    marginTop: 18,
    padding: 12,
    borderRadius: 6,
    backgroundColor: "#f9fafb",
    borderWidth: 0.5,
    borderColor: "#e5e7eb",
  },
  notesHeading: {
    fontSize: 8.5,
    fontFamily: "Helvetica-Bold",
    color: "#374151",
    textTransform: "uppercase",
    letterSpacing: 0.5,
    marginBottom: 4,
  },
  notesBody: {
    fontSize: 9,
    color: "#4b5563",
    lineHeight: 1.45,
  },
  footer: {
    position: "absolute",
    bottom: 20,
    left: 40,
    right: 40,
    borderTopWidth: 0.5,
    borderColor: "#e5e7eb",
    paddingTop: 8,
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  footerLeft: {
    fontSize: 8,
    color: "#9ca3af",
  },
  footerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  footerBrand: {
    fontSize: 8,
    color: "#9ca3af",
  },
});

function formatQty(qtyX100: number): string {
  const val = qtyX100 / 100;
  return Number.isInteger(val) ? String(val) : val.toFixed(2);
}

const HOMOGLYPH_MAP: Record<string, string> = {
  "\u0410": "A", "\u0412": "B", "\u0421": "C", "\u0415": "E", "\u041D": "H",
  "\u0406": "I", "\u041A": "K", "\u041C": "M", "\u041E": "O", "\u0420": "P",
  "\u0422": "T", "\u0425": "X", "\u0423": "Y",
  "\u0430": "a", "\u0435": "e", "\u0456": "i", "\u043E": "o", "\u0440": "p",
  "\u0441": "c", "\u0443": "y", "\u0445": "x", "\u043A": "k", "\u043C": "m",
};

/**
 * Normalizes Cyrillic homoglyphs (e.g. Cyrillic С -> Latin C) and non-WinAnsi
 * characters so React-PDF's built-in Helvetica font never renders garbled glyphs.
 */
export function sanitizePdfText(text: string | null | undefined): string {
  if (!text) return "";
  return text.replace(/[\u0400-\u04FF]/g, (ch) => HOMOGLYPH_MAP[ch] ?? ch);
}

function RfqPdfDocument({
  rfq,
  org,
  contact,
  logoUri,
  accentColor,
}: {
  rfq: RfqPdfData;
  org: OrgInfo;
  contact: ContactInfo;
  logoUri: string | null;
  accentColor?: string;
}) {
  const activeDateFormat = rfq.dateFormat || org.dateFormat || null;
  const formattedIssueDate = formatDate(rfq.issueDate, activeDateFormat);
  const formattedDeadline = rfq.responseDeadline
    ? formatDate(rfq.responseDeadline, activeDateFormat)
    : null;

  return (
    <Document>
      <Page size="A4" style={s.page}>
        <View
          style={[
            s.accentBar,
            accentColor ? { backgroundColor: accentColor } : {},
          ]}
        />

        <View style={s.headerRow}>
          <View style={s.headerLeft}>
            <Text style={s.title}>Request for Quotation</Text>
            <View style={s.metaRow}>
              <Text style={s.metaLabel}>RFQ Number</Text>
              <Text style={s.metaValue}>{rfq.rfqNumber}</Text>
            </View>
            <View style={s.metaRow}>
              <Text style={s.metaLabel}>Issue Date</Text>
              <Text style={s.metaValue}>{formattedIssueDate}</Text>
            </View>
            {formattedDeadline && (
              <View style={s.metaRow}>
                <Text style={s.metaLabel}>Response Deadline</Text>
                <Text style={s.metaValue}>{formattedDeadline}</Text>
              </View>
            )}
            {rfq.reference && (
              <View style={s.metaRow}>
                <Text style={s.metaLabel}>Reference</Text>
                <Text style={s.metaValue}>{rfq.reference}</Text>
              </View>
            )}
          </View>
          {logoUri && (
            <View style={s.logoBox}>
              <Image src={logoUri} style={s.logoImg} />
            </View>
          )}
        </View>

        <View style={s.partiesRow}>
          <View style={s.partyCol}>
            <Text style={s.partyHeading}>From</Text>
            <Text style={s.partyName}>{sanitizePdfText(org.name)}</Text>
            {org.address && <Text style={s.partyLine}>{sanitizePdfText(org.address)}</Text>}
            {org.email && <Text style={s.partyLine}>{sanitizePdfText(org.email)}</Text>}
            {org.phone && <Text style={s.partyLine}>{sanitizePdfText(org.phone)}</Text>}
            {org.taxId && <Text style={s.partyLine}>VAT / Tax ID: {sanitizePdfText(org.taxId)}</Text>}
            {org.registrationNumber && (
              <Text style={s.partyLine}>Reg: {sanitizePdfText(org.registrationNumber)}</Text>
            )}
          </View>
          <View style={s.partyCol}>
            <Text style={s.partyHeading}>Supplier</Text>
            <Text style={s.partyName}>{sanitizePdfText(contact.name)}</Text>
            {contact.address && <Text style={s.partyLine}>{sanitizePdfText(contact.address)}</Text>}
            {contact.email && <Text style={s.partyLine}>{sanitizePdfText(contact.email)}</Text>}
            {contact.taxNumber && (
              <Text style={s.partyLine}>Tax ID: {sanitizePdfText(contact.taxNumber)}</Text>
            )}
          </View>
        </View>

        <Text style={s.introText}>
          Please provide your quotation including unit prices, applicable taxes,
          delivery charges, and estimated lead time for the items listed below.
        </Text>

        <View style={s.tableHeader} fixed>
          <Text style={[s.tableHeaderText, s.colNum]}>#</Text>
          <Text style={[s.tableHeaderText, s.colDesc]}>
            Product / Service &amp; Description
          </Text>
          <Text style={[s.tableHeaderText, s.colQty]}>Qty</Text>
        </View>

        {rfq.lines.map((line, idx) => (
          <View key={idx} style={s.tableRow} wrap={false}>
            <Text style={s.colNum}>{idx + 1}</Text>
            <View style={s.colDesc}>
              <Text style={s.itemTitle}>{sanitizePdfText(line.description)}</Text>
              {line.shortDescription && (
                <Text style={s.itemSub}>{sanitizePdfText(line.shortDescription)}</Text>
              )}
            </View>
            <Text style={s.colQty}>{formatQty(line.quantity)}</Text>
          </View>
        ))}

        {rfq.notes && (
          <View style={s.notesBox} wrap={false}>
            <Text style={s.notesHeading}>Notes &amp; Requirements</Text>
            <Text style={s.notesBody}>{sanitizePdfText(rfq.notes)}</Text>
          </View>
        )}

        <View style={s.footer} fixed>
          <Text style={s.footerLeft}>{rfq.rfqNumber}</Text>
          <Link src="https://www.fixbooks.io" style={{ textDecoration: "none" }}>
            <View style={s.footerRight}>
              <Svg width={10} height={8} viewBox="0 0 40 32">
                <Path
                  d="M18 4h8a10 10 0 0 1 10 10v4a10 10 0 0 1-10 10h-8V4z"
                  fill="#d1d5db"
                />
                <Path
                  d="M4 4h8a10 10 0 0 1 10 10v4a10 10 0 0 1-10 10H4V4z"
                  fill="#9ca3af"
                />
              </Svg>
              <Text style={s.footerBrand}>fixbooks</Text>
            </View>
          </Link>
        </View>
      </Page>
    </Document>
  );
}

export async function renderRfqPdf(
  rfq: RfqPdfData,
  org: OrgInfo,
  contact: ContactInfo,
  options?: { logoUrl?: string | null; accentColor?: string | null }
): Promise<ArrayBuffer> {
  const logoUri = await resolveLogoDataUri(
    options?.logoUrl || org.logoUrl || null
  );
  const buffer = await renderToBuffer(
    <RfqPdfDocument
      rfq={rfq}
      org={org}
      contact={contact}
      logoUri={logoUri}
      accentColor={options?.accentColor || undefined}
    />
  );
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength
  ) as ArrayBuffer;
}
