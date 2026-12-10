import { db } from "@/lib/db";
import { purchaseOrder, requestForQuotation } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { notDeleted } from "@/lib/db/soft-delete";
import { getObjectBuffer } from "@/lib/s3";

export interface SpecDiscrepancy {
  item: string;
  field: string;
  requested: string;
  foundInPdf: string;
  severity: "high" | "medium";
}

export interface SpecMissingItem {
  item: string;
  field: string;
  requested: string;
}

export interface SpecCheckResult {
  status: "passed" | "warning" | "error";
  checkedAt: string;
  checkedFiles: string[];
  summary: string;
  discrepancies: SpecDiscrepancy[];
  missingFromPdf: SpecMissingItem[];
  matchedHighlights: string[];
  acknowledgedBySupplier?: boolean;
}

export interface SpecRequestedLine {
  lineNumber: number;
  description: string;
  shortDescription?: string | null;
  quantity: number; // major units (e.g. 2, not 200)
}

export interface SpecDocumentInput {
  name: string;
  contentType: string;
  buffer: Buffer;
}

const CHECKABLE_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
]);

const CHECKABLE_EXTENSIONS = new Set([".pdf", ".png", ".jpg", ".jpeg", ".webp"]);

export const MAX_SPEC_CHECK_FILE_BYTES = 10 * 1024 * 1024; // 10 MB per file

export function isSpecCheckableFile(name: string, contentType?: string | null): boolean {
  const mime = (contentType || "").split(";")[0].trim().toLowerCase();
  if (CHECKABLE_MIME_TYPES.has(mime)) return true;
  const lower = (name || "").toLowerCase();
  for (const ext of CHECKABLE_EXTENSIONS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

function resolveInlineMimeType(name: string, contentType?: string | null): string {
  const mime = (contentType || "").split(";")[0].trim().toLowerCase();
  if (CHECKABLE_MIME_TYPES.has(mime)) return mime;
  const lower = (name || "").toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  return "image/jpeg";
}

export async function loadAttachmentBuffer(
  key: string
): Promise<{ buffer: Buffer; contentType?: string } | null> {
  if (!key) return null;
  if (key.startsWith("data:")) {
    const match = key.match(/^data:([^;]+);base64,(.*)$/);
    if (!match) return null;
    return {
      contentType: match[1],
      buffer: Buffer.from(match[2], "base64"),
    };
  }
  try {
    const { buffer, contentType } = await getObjectBuffer(key);
    return { buffer: Buffer.from(buffer), contentType };
  } catch (err) {
    console.error("[Spec Verifier] Failed to load S3 attachment:", err);
    return null;
  }
}

export function buildSpecVerificationPrompt(params: {
  documentType: "rfq" | "purchase_order";
  documentNumber: string;
  notes?: string | null;
  lines: SpecRequestedLine[];
  fileNames: string[];
}): string {
  const docLabel =
    params.documentType === "rfq"
      ? `Request for Quotation (${params.documentNumber})`
      : `Purchase Order (${params.documentNumber})`;

  const linesText = params.lines
    .map((l) => {
      const spec = l.shortDescription?.trim()
        ? `\n    Specifications: ${l.shortDescription.trim()}`
        : "";
      return `  ${l.lineNumber}. ${l.description.trim()} — Qty: ${l.quantity}${spec}`;
    })
    .join("\n");

  const notesBlock = params.notes?.trim()
    ? `\nAdditional Buyer Notes:\n${params.notes.trim()}\n`
    : "";

  return `You are a meticulous architectural door & joinery procurement quality-control inspector.
Compare the attached supplier PDF/image document(s) (${params.fileNames.join(", ")}) against the buyer's requested specification for ${docLabel}.

BUYER'S REQUESTED SPECIFICATION:
${linesText}
${notesBlock}
WHAT TO CHECK VERY CAREFULLY:
1. Door leaf sizes (height x width x thickness) — check every dimension accurately.
2. Door structural opening sizes (height x width) — NEVER confuse structural opening size with door leaf size! If the buyer requested a specific structural opening and the supplier PDF specifies a different structural opening (or used the structural opening as the door leaf size), flag it as a high-severity discrepancy.
3. Single vs Double door (single leaf vs double leaf / pair, unequal pair, single/double pocket) and opening/handing direction if requested.
4. Frame colour / finish / material (e.g. RAL codes, primed, matte black, white, brushed aluminium, oak, concealed/frameless frame).
5. Latch / lock finish & type (e.g. magnetic latch, matte black, brushed brass, satin chrome, WC privacy, key lock).
6. Hinges finish & type (e.g. concealed/hidden hinges, matte black, satin chrome, brushed brass, stainless/inox).
7. Quantities for every line item and total door count.
8. Any other explicitly requested attribute (fire rating FD30/FD60, glazing, acoustic, architrave, undercut, etc.).

CRITICAL ACCURACY RULES (PREVENT FALSE ALARMS):
- Supplier PDFs may be in English OR another language (e.g. Ukrainian, Polish, Russian, Italian, Romanian). Translate technical terms accurately before comparing (e.g. "чорний матовий" = "Matte Black", "приховані петлі" = "Concealed hinges", "магнітний замок" = "Magnetic latch", "двостулкові" = "Double door", "одностулкові" = "Single door").
- Treat equivalent units and formatting as MATCHING (e.g. "1981 x 762 mm" = "762x1981mm" = "198.1 x 76.2 cm"; "Matt Black" = "Matte Black" = "Black matt"; "Hidden hinges" = "Concealed hinges").
- Only add an entry to "discrepancies" when there is a GENUINE contradiction between what the buyer requested and what the supplier's PDF specifies (e.g. different dimension, different finish/colour, single instead of double, wrong quantity, or an entire requested door/product line completely missing from the PDF).
- If a secondary attribute was requested by the buyer (e.g. latch finish) and simply isn't written on the PDF at all, put it in "missingFromPdf" — NOT in "discrepancies".
- Ignore pure delivery/shipping lines when comparing door counts.
- Be concise, clear, and factual.

Return ONLY valid JSON matching this exact structure (no markdown fences):
{
  "summary": "One short plain-English sentence summarizing the check result.",
  "discrepancies": [
    {
      "item": "Line 1 — Product name",
      "field": "Door Size | Structural Opening | Single / Double Door | Frame Finish | Latch Finish | Hinges Finish | Quantity | Missing Line Item | Other",
      "requested": "Exact value requested by buyer",
      "foundInPdf": "Exact value shown in supplier PDF",
      "severity": "high" | "medium"
    }
  ],
  "missingFromPdf": [
    {
      "item": "Line 1 — Product name",
      "field": "Attribute name",
      "requested": "Exact value requested by buyer"
    }
  ],
  "matchedHighlights": [
    "Short bullet of confirmed matching specs (max 6 items, e.g. 'Line 1: Single door, 1981 x 762 mm leaf, Matte Black concealed hinges')"
  ]
}`;
}

export function parseSpecCheckJson(
  rawText: string,
  checkedFiles: string[]
): SpecCheckResult {
  const cleaned = (rawText || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const parsed = JSON.parse(cleaned) as Record<string, unknown>;

  const rawDiscrepancies = Array.isArray(parsed.discrepancies)
    ? parsed.discrepancies
    : [];
  const discrepancies: SpecDiscrepancy[] = rawDiscrepancies
    .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === "object"))
    .map((d) => ({
      item: String(d.item || "Order Item").trim(),
      field: String(d.field || "Specification").trim(),
      requested: String(d.requested || "").trim(),
      foundInPdf: String(d.foundInPdf || "").trim(),
      severity: d.severity === "medium" ? ("medium" as const) : ("high" as const),
    }))
    .filter((d) => d.requested || d.foundInPdf);

  const rawMissing = Array.isArray(parsed.missingFromPdf)
    ? parsed.missingFromPdf
    : [];
  const missingFromPdf: SpecMissingItem[] = rawMissing
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"))
    .map((m) => ({
      item: String(m.item || "Order Item").trim(),
      field: String(m.field || "Specification").trim(),
      requested: String(m.requested || "").trim(),
    }))
    .filter((m) => m.requested);

  const matchedHighlights: string[] = Array.isArray(parsed.matchedHighlights)
    ? parsed.matchedHighlights
        .map((s) => String(s || "").trim())
        .filter(Boolean)
        .slice(0, 8)
    : [];

  const status: "passed" | "warning" =
    discrepancies.length > 0 ? "warning" : "passed";

  const defaultSummary =
    discrepancies.length > 0
      ? `Found ${discrepancies.length} specification ${
          discrepancies.length === 1 ? "discrepancy" : "discrepancies"
        } between the request and the attached PDF.`
      : "All checked specifications in the attached PDF match the request.";

  return {
    status,
    checkedAt: new Date().toISOString(),
    checkedFiles,
    summary:
      typeof parsed.summary === "string" && parsed.summary.trim()
        ? parsed.summary.trim()
        : defaultSummary,
    discrepancies,
    missingFromPdf,
    matchedHighlights,
  };
}

export async function verifySpecAgainstDocuments(params: {
  documentType: "rfq" | "purchase_order";
  documentNumber: string;
  notes?: string | null;
  lines: SpecRequestedLine[];
  documents: SpecDocumentInput[];
}): Promise<SpecCheckResult> {
  const checkableDocs = params.documents.filter((d) =>
    isSpecCheckableFile(d.name, d.contentType)
  );
  const checkedFiles = checkableDocs.map((d) => d.name);

  if (checkableDocs.length === 0) {
    return {
      status: "error",
      checkedAt: new Date().toISOString(),
      checkedFiles: [],
      summary: "No PDF or image files available for specification check.",
      discrepancies: [],
      missingFromPdf: [],
      matchedHighlights: [],
    };
  }

  const apiKey =
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.GOOGLE_GENAI_API_KEY ||
    process.env.GOOGLE_AI_API_KEY ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY ||
    "";

  if (!apiKey) {
    return {
      status: "error",
      checkedAt: new Date().toISOString(),
      checkedFiles,
      summary: "Automatic PDF specification check is not configured.",
      discrepancies: [],
      missingFromPdf: [],
      matchedHighlights: [],
    };
  }

  const prompt = buildSpecVerificationPrompt({
    documentType: params.documentType,
    documentNumber: params.documentNumber,
    notes: params.notes,
    lines: params.lines,
    fileNames: checkedFiles,
  });

  const parts: Array<Record<string, unknown>> = [{ text: prompt }];
  for (const doc of checkableDocs) {
    parts.push({
      inline_data: {
        mime_type: resolveInlineMimeType(doc.name, doc.contentType),
        data: doc.buffer.toString("base64"),
      },
    });
  }

  const candidateModels = [
    "gemini-3.5-flash",
    "gemini-2.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-flash-latest",
  ];
  let lastError: unknown = null;

  for (const model of candidateModels) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts }],
            generationConfig: {
              temperature: 0.1,
              responseMimeType: "application/json",
            },
          }),
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          const isTransient = res.status === 429 || res.status === 503 || res.status === 500;
          if (isTransient && attempt === 0) {
            await new Promise((r) => setTimeout(r, 800));
            continue;
          }
          throw new Error(`Gemini ${res.status}: ${errText.slice(0, 300)}`);
        }

        const data = await res.json();
        const rawParts: Array<{ text?: string; thought?: boolean }> =
          data?.candidates?.[0]?.content?.parts || [];
        const answerParts = rawParts.filter((p) => !p.thought && typeof p.text === "string");
        const text = (answerParts.length > 0 ? answerParts : rawParts)
          .map((p) => p.text || "")
          .join("\n");

        if (!text.trim()) {
          throw new Error("Empty response from Gemini");
        }

        return parseSpecCheckJson(text, checkedFiles);
      } catch (err) {
        console.warn(`[Spec Verifier] Model ${model} (attempt ${attempt + 1}) failed:`, err);
        lastError = err;
        break;
      }
    }
  }

  console.error("[Spec Verifier] All Gemini models failed:", lastError);
  return {
    status: "error",
    checkedAt: new Date().toISOString(),
    checkedFiles,
    summary:
      "Automatic specification check was temporarily unavailable. Please review your PDF manually.",
    discrepancies: [],
    missingFromPdf: [],
    matchedHighlights: [],
  };
}

export async function runAndSavePoSpecCheck(
  poId: string,
  organizationId: string
): Promise<SpecCheckResult | null> {
  const po = await db.query.purchaseOrder.findFirst({
    where: and(
      eq(purchaseOrder.id, poId),
      eq(purchaseOrder.organizationId, organizationId),
      notDeleted(purchaseOrder.deletedAt)
    ),
    with: {
      lines: { orderBy: (l, { asc }) => [asc(l.sortOrder)] },
    },
  });

  if (!po) return null;

  const attachments = Array.isArray(po.attachments) ? po.attachments : [];
  const checkable = attachments.filter((a) =>
    isSpecCheckableFile(a.name, a.contentType)
  );

  if (checkable.length === 0) {
    await db
      .update(purchaseOrder)
      .set({ specCheck: null, updatedAt: new Date() })
      .where(eq(purchaseOrder.id, po.id));
    return null;
  }

  const docs: SpecDocumentInput[] = [];
  for (const att of checkable.slice(0, 6)) {
    const loaded = await loadAttachmentBuffer(att.key);
    if (!loaded || loaded.buffer.length === 0) continue;
    if (loaded.buffer.length > MAX_SPEC_CHECK_FILE_BYTES) continue;
    docs.push({
      name: att.name,
      contentType: loaded.contentType || att.contentType || "application/pdf",
      buffer: loaded.buffer,
    });
  }

  if (docs.length === 0) return null;

  const result = await verifySpecAgainstDocuments({
    documentType: "purchase_order",
    documentNumber: po.poNumber,
    notes: po.notes,
    lines: po.lines.map((l, i) => ({
      lineNumber: i + 1,
      description: l.description,
      quantity: l.quantity / 100,
    })),
    documents: docs,
  });

  await db
    .update(purchaseOrder)
    .set({ specCheck: result, updatedAt: new Date() })
    .where(eq(purchaseOrder.id, po.id));

  return result;
}

export async function runAndSaveRfqSpecCheck(
  rfqId: string,
  organizationId: string
): Promise<SpecCheckResult | null> {
  const rfq = await db.query.requestForQuotation.findFirst({
    where: and(
      eq(requestForQuotation.id, rfqId),
      eq(requestForQuotation.organizationId, organizationId),
      notDeleted(requestForQuotation.deletedAt)
    ),
    with: {
      lines: { orderBy: (l, { asc }) => [asc(l.sortOrder)] },
    },
  });

  if (!rfq) return null;

  const rawAttachments =
    Array.isArray(rfq.attachments) && rfq.attachments.length > 0
      ? rfq.attachments
      : rfq.attachmentKey && rfq.attachmentName
      ? [
          {
            id: "legacy-0",
            name: rfq.attachmentName,
            key: rfq.attachmentKey,
            contentType: rfq.attachmentContentType || "application/octet-stream",
          },
        ]
      : [];

  const checkable = rawAttachments.filter((a) =>
    isSpecCheckableFile(a.name, a.contentType)
  );

  if (checkable.length === 0) {
    await db
      .update(requestForQuotation)
      .set({ specCheck: null, updatedAt: new Date() })
      .where(eq(requestForQuotation.id, rfq.id));
    return null;
  }

  const docs: SpecDocumentInput[] = [];
  for (const att of checkable.slice(0, 6)) {
    const loaded = await loadAttachmentBuffer(att.key);
    if (!loaded || loaded.buffer.length === 0) continue;
    if (loaded.buffer.length > MAX_SPEC_CHECK_FILE_BYTES) continue;
    docs.push({
      name: att.name,
      contentType: loaded.contentType || att.contentType || "application/pdf",
      buffer: loaded.buffer,
    });
  }

  if (docs.length === 0) return null;

  const result = await verifySpecAgainstDocuments({
    documentType: "rfq",
    documentNumber: rfq.rfqNumber,
    notes: rfq.notes,
    lines: rfq.lines.map((l, i) => ({
      lineNumber: i + 1,
      description: l.description,
      shortDescription: l.shortDescription,
      quantity: l.quantity / 100,
    })),
    documents: docs,
  });

  await db
    .update(requestForQuotation)
    .set({ specCheck: result, updatedAt: new Date() })
    .where(eq(requestForQuotation.id, rfq.id));

  return result;
}
