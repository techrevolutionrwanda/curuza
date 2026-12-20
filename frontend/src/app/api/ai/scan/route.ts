import { NextResponse, type NextRequest } from "next/server";
import { apiBaseUrl } from "@/lib/api-base";
import { SESSION_COOKIE } from "@/lib/session";
import { GEMINI_DOCUMENT_MODEL, getGeminiClient, mapGeminiError } from "@/lib/gemini";
import {
  ALLOWED_SCAN_MIME_TYPES,
  DOCUMENT_EXTRACTION_SCHEMA,
  MAX_SCAN_IMAGE_BYTES,
  MAX_SCAN_JSON_BYTES,
  classifyDocumentCurrency,
  estimateDataUrlDecodedBytes,
  matchCatalogProduct,
  normalizeScanText,
  requiresDocumentTypeConfirmation,
  type AllowedScanMimeType,
  type DetectedDocumentType,
  type DocumentKind,
  type DocumentScanDraft,
  type DuplicateSaleWarning,
  type FieldConfidence,
  type PaymentHint,
  type RawDocumentExtraction,
  type ScannedItemDraft,
  type SuggestedOperation,
} from "@/lib/ai-schemas";
import type { Category, Product } from "@/data/products";
import type { Sale } from "@/data/sales";

const UPSTREAM_TIMEOUT_MS = 10_000;
const MAX_RECENT_SALES_CHECK = 100;
const KIGALI_OFFSET_MS = 2 * 60 * 60 * 1000;

const DOCUMENT_HINTS = new Set<DocumentKind>([
  "supplier_invoice",
  "purchase_receipt",
  "sales_receipt",
  "handwritten_note",
]);

const DETECTED_TYPES = new Set<DetectedDocumentType>([
  "supplier_invoice",
  "purchase_receipt",
  "sales_receipt",
  "handwritten_note",
  "expense_receipt",
  "other",
]);

const CONFIDENCE_LEVELS = new Set<FieldConfidence>(["high", "medium", "low"]);
const PAYMENT_HINTS = new Set<PaymentHint>([
  "cash",
  "partial",
  "credit",
  "bank",
  "momo",
  "unknown",
]);

/**
 * Extract the exact raw `curuza_session=<value>` cookie segment so Express
 * signed session cookies (`s%3A...`) remain byte-for-byte intact when forwarded.
 */
function rawSessionCookieHeader(req: NextRequest): string | null {
  const cookieHeader = req.headers.get("cookie");
  if (!cookieHeader) return null;
  const segments = cookieHeader.split(";");
  for (const segment of segments) {
    const trimmed = segment.trim();
    if (trimmed.startsWith(`${SESSION_COOKIE}=`)) {
      const value = trimmed.slice(SESSION_COOKIE.length + 1);
      return value ? `${SESSION_COOKIE}=${value}` : null;
    }
  }
  return null;
}

async function fetchBackendJson(
  url: string,
  cookieHeader: string,
): Promise<{ ok: true; status: number; data: unknown } | { ok: false; status: number; message: string }> {
  try {
    const response = await fetch(url, {
      method: "GET",
      cache: "no-store",
      headers: { Cookie: cookieHeader },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        message:
          typeof data === "object" &&
          data !== null &&
          "message" in data &&
          typeof (data as { message: unknown }).message === "string"
            ? (data as { message: string }).message
            : "Upstream service request failed.",
      };
    }
    return { ok: true, status: response.status, data };
  } catch (error) {
    const isTimeout =
      error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      ok: false,
      status: isTimeout ? 504 : 503,
      message: isTimeout
        ? "Curuza backend timed out while verifying your session."
        : "Unable to reach Curuza backend right now.",
    };
  }
}

function parseDataUrl(input: string): { mimeType: AllowedScanMimeType; base64: string; bytes: number } | null {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(input.trim());
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  if (!ALLOWED_SCAN_MIME_TYPES.includes(mimeType as AllowedScanMimeType)) {
    return null;
  }
  const base64 = match[2].replace(/\s+/g, "");
  if (!base64) return null;
  const bytes = estimateDataUrlDecodedBytes(`data:${mimeType};base64,${base64}`);
  if (bytes <= 0) return null;
  return { mimeType: mimeType as AllowedScanMimeType, base64, bytes };
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asNumberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value.replace(/[,\s]/g, ""));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asConfidence(value: unknown): FieldConfidence {
  return typeof value === "string" && CONFIDENCE_LEVELS.has(value as FieldConfidence)
    ? (value as FieldConfidence)
    : "medium";
}

function toKigaliDateKey(isoDate: string): string | null {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return null;
  return new Date(parsed.getTime() + KIGALI_OFFSET_MS).toISOString().slice(0, 10);
}

function parseDocDateToKey(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(trimmed);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    let year = Number(dmy[3]);
    if (year < 100) year += 2000;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(trimmed);
  if (iso) {
    return `${iso[1]}-${String(Number(iso[2])).padStart(2, "0")}-${String(Number(iso[3])).padStart(2, "0")}`;
  }
  return null;
}

function detectPossibleDuplicateSale(
  docDateRaw: string,
  targetTotal: number | null,
  items: ScannedItemDraft[],
  recentSales: Sale[],
): DuplicateSaleWarning | null {
  if (!targetTotal || targetTotal <= 0 || recentSales.length === 0) return null;
  const docDateKey = parseDocDateToKey(docDateRaw);
  const matchedProductIds = new Set(
    items.map((item) => item.matchedProductId).filter((id): id is string => Boolean(id)),
  );
  const normalizedItemNames = items.map((item) => normalizeScanText(item.name)).filter(Boolean);

  for (const sale of recentSales.slice(0, MAX_RECENT_SALES_CHECK)) {
    if (Math.round(sale.total) !== Math.round(targetTotal)) continue;

    const saleDateKey = toKigaliDateKey(sale.createdAt);
    const sameDay = Boolean(docDateKey && saleDateKey && docDateKey === saleDateKey);

    const matchedItems = sale.items
      .filter((saleItem) => {
        if (matchedProductIds.has(saleItem.productId)) return true;
        const saleName = normalizeScanText(saleItem.name);
        return normalizedItemNames.some(
          (name) => name === saleName || name.includes(saleName) || saleName.includes(name),
        );
      })
      .map((saleItem) => saleItem.name);

    const sameItemCount = items.length > 0 && sale.items.length === items.length;
    if (sameDay && (matchedItems.length > 0 || sameItemCount)) {
      return {
        saleId: sale.id,
        createdAt: sale.createdAt,
        total: sale.total,
        itemCount: sale.items.length,
        matchedItems,
        reason: `Matches an existing sale from ${saleDateKey} with the same total (RWF ${sale.total.toLocaleString("en-US")}).`,
      };
    }

    if (!docDateKey && matchedItems.length > 0 && sameItemCount) {
      return {
        saleId: sale.id,
        createdAt: sale.createdAt,
        total: sale.total,
        itemCount: sale.items.length,
        matchedItems,
        reason: `Matches a recent sale with the same total (RWF ${sale.total.toLocaleString("en-US")}) and item count.`,
      };
    }
  }

  return null;
}

function normalizeExtraction(parsed: unknown): RawDocumentExtraction | null {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;
  const rawDocType = asString(obj.documentType);
  const documentType: DetectedDocumentType = DETECTED_TYPES.has(rawDocType as DetectedDocumentType)
    ? (rawDocType as DetectedDocumentType)
    : "other";

  const rawHint = asString(obj.paymentHint);
  const paymentHint: PaymentHint = PAYMENT_HINTS.has(rawHint as PaymentHint)
    ? (rawHint as PaymentHint)
    : "unknown";

  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items = rawItems
    .map((entry) => {
      if (typeof entry !== "object" || entry === null) return null;
      const item = entry as Record<string, unknown>;
      const name = asString(item.name);
      if (!name) return null;
      return {
        name,
        quantity: asNumberOrNull(item.quantity),
        unit: asString(item.unit),
        unitPrice: asNumberOrNull(item.unitPrice),
        lineTotal: asNumberOrNull(item.lineTotal),
        confidence: asConfidence(item.confidence),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const fc =
    typeof obj.fieldConfidence === "object" && obj.fieldConfidence !== null
      ? (obj.fieldConfidence as Record<string, unknown>)
      : {};

  const rawIntent = asString(obj.suggestedIntent);
  const suggestedIntent =
    rawIntent === "stock_in" ||
    rawIntent === "sale" ||
    rawIntent === "expense" ||
    rawIntent === "unclear"
      ? rawIntent
      : "unclear";

  const warnings = Array.isArray(obj.warnings)
    ? obj.warnings.filter((w): w is string => typeof w === "string" && w.trim().length > 0).slice(0, 8)
    : [];

  return {
    documentType,
    supplier: asString(obj.supplier),
    customerName: asString(obj.customerName),
    customerPhone: asString(obj.customerPhone),
    reference: asString(obj.reference),
    date: asString(obj.date),
    paymentInfo: asString(obj.paymentInfo),
    paymentHint,
    currency: asString(obj.currency),
    statedTotal: asNumberOrNull(obj.statedTotal),
    suggestedIntent,
    items,
    fieldConfidence: {
      documentType: asConfidence(fc.documentType),
      supplier: asConfidence(fc.supplier),
      reference: asConfidence(fc.reference),
      date: asConfidence(fc.date),
      paymentInfo: asConfidence(fc.paymentInfo),
      statedTotal: asConfidence(fc.statedTotal),
    },
    warnings,
  };
}

function decideDefaultOperation(
  documentHint: DocumentKind | null,
  extraction: RawDocumentExtraction,
): { defaultOperation: SuggestedOperation; canRecordAsSale: boolean; isExpenseLike: boolean } {
  const effectiveType = extraction.documentType;
  const isExpenseLike =
    effectiveType === "expense_receipt" || extraction.suggestedIntent === "expense";

  if (isExpenseLike) {
    return {
      defaultOperation: "summary_only",
      canRecordAsSale: false,
      isExpenseLike: true,
    };
  }

  // Sales receipts always default to read-only summary to avoid accidental duplicate sales
  // or double stock deductions. Users can explicitly opt to record as a new sale.
  if (effectiveType === "sales_receipt" || documentHint === "sales_receipt") {
    return {
      defaultOperation: "summary_only",
      canRecordAsSale: true,
      isExpenseLike: false,
    };
  }

  // Handwritten notes require the user to choose the operation explicitly before saving.
  if (effectiveType === "handwritten_note" || documentHint === "handwritten_note") {
    return {
      defaultOperation: "unassigned",
      canRecordAsSale: true,
      isExpenseLike: false,
    };
  }

  if (
    effectiveType === "supplier_invoice" ||
    effectiveType === "purchase_receipt" ||
    documentHint === "supplier_invoice" ||
    documentHint === "purchase_receipt"
  ) {
    return {
      defaultOperation: "stock_in",
      canRecordAsSale: false,
      isExpenseLike: false,
    };
  }

  return {
    defaultOperation: "summary_only",
    canRecordAsSale: true,
    isExpenseLike: false,
  };
}

export async function POST(req: NextRequest) {
  const cookieHeader = rawSessionCookieHeader(req);
  if (!cookieHeader) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }

  const baseUrl = apiBaseUrl();
  const meResult = await fetchBackendJson(`${baseUrl}/api/auth/me`, cookieHeader);
  if (!meResult.ok) {
    return NextResponse.json(
      { message: meResult.status === 401 ? "You are not logged in." : meResult.message },
      { status: meResult.status },
    );
  }

  const user =
    typeof meResult.data === "object" && meResult.data !== null && "user" in meResult.data
      ? ((meResult.data as { user?: { status?: string; shop?: string } }).user ?? null)
      : null;
  if (!user) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }
  if (user.status && user.status !== "active") {
    return NextResponse.json(
      { message: "Your account is not active." },
      { status: 403 },
    );
  }

  const contentLengthHeader = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(contentLengthHeader) && contentLengthHeader > MAX_SCAN_JSON_BYTES) {
    return NextResponse.json(
      { message: "Encoded upload payload is too large for scanning. Use a smaller or compressed photo (under 3 MB)." },
      { status: 413 },
    );
  }

  const rawBodyText = await req.text().catch(() => "");
  if (!rawBodyText) {
    return NextResponse.json({ message: "Invalid scan request." }, { status: 400 });
  }
  if (new TextEncoder().encode(rawBodyText).byteLength > MAX_SCAN_JSON_BYTES) {
    return NextResponse.json(
      { message: "Encoded upload payload is too large for scanning. Use a smaller or compressed photo (under 3 MB)." },
      { status: 413 },
    );
  }

  let body: unknown = null;
  try {
    body = JSON.parse(rawBodyText);
  } catch {
    return NextResponse.json({ message: "Invalid scan request." }, { status: 400 });
  }
  if (typeof body !== "object" || body === null) {
    return NextResponse.json({ message: "Invalid scan request." }, { status: 400 });
  }

  const imageDataUrl = asString((body as { imageDataUrl?: unknown }).imageDataUrl);
  if (!imageDataUrl) {
    return NextResponse.json({ message: "Provide a document photo to scan." }, { status: 400 });
  }

  const parsedImage = parseDataUrl(imageDataUrl);
  if (!parsedImage) {
    return NextResponse.json(
      { message: "Only JPG, PNG, and WebP image files are supported." },
      { status: 400 },
    );
  }
  if (parsedImage.bytes > MAX_SCAN_IMAGE_BYTES) {
    return NextResponse.json(
      { message: "Photo is too large. Keep decoded images under 3 MB." },
      { status: 413 },
    );
  }

  const rawHint = asString((body as { documentHint?: unknown }).documentHint);
  const documentHint: DocumentKind | null = DOCUMENT_HINTS.has(rawHint as DocumentKind)
    ? (rawHint as DocumentKind)
    : null;

  const [productsRes, categoriesRes, salesRes] = await Promise.all([
    fetchBackendJson(`${baseUrl}/api/stock/products`, cookieHeader),
    fetchBackendJson(`${baseUrl}/api/stock/categories`, cookieHeader),
    fetchBackendJson(`${baseUrl}/api/sales`, cookieHeader),
  ]);

  if (!productsRes.ok) {
    return NextResponse.json({ message: productsRes.message }, { status: productsRes.status });
  }
  if (!categoriesRes.ok) {
    return NextResponse.json({ message: categoriesRes.message }, { status: categoriesRes.status });
  }
  if (!salesRes.ok) {
    return NextResponse.json({ message: salesRes.message }, { status: salesRes.status });
  }

  const products: Product[] =
    typeof productsRes.data === "object" &&
    productsRes.data !== null &&
    Array.isArray((productsRes.data as { products?: unknown }).products)
      ? ((productsRes.data as { products: Product[] }).products)
      : [];

  const categories: Category[] =
    typeof categoriesRes.data === "object" &&
    categoriesRes.data !== null &&
    Array.isArray((categoriesRes.data as { categories?: unknown }).categories)
      ? ((categoriesRes.data as { categories: Category[] }).categories)
      : [];

  const recentSales: Sale[] =
    typeof salesRes.data === "object" &&
    salesRes.data !== null &&
    Array.isArray((salesRes.data as { sales?: unknown }).sales)
      ? ((salesRes.data as { sales: Sale[] }).sales)
      : [];

  let extraction: RawDocumentExtraction | null = null;
  try {
    const ai = getGeminiClient();
    const hintText = documentHint
      ? `The user selected "${documentHint.replaceAll("_", " ")}" as a hint; verify against what is actually visible on the page.`
      : "No document type hint was provided; classify from the image.";

    const interaction = await ai.interactions.create({
      model: GEMINI_DOCUMENT_MODEL,
      system_instruction:
        "You are a careful business document reader for Curuza, a shop management platform in Rwanda. Read receipts, supplier invoices, purchase receipts, and handwritten business notes strictly from what is visible. Never invent missing numbers or names; use null for unreadable/missing numbers and empty string for unreadable/missing text. Mark uncertain or blurry fields with low confidence and add a brief warning. Never treat this as a food or recipe task.",
      input: [
        {
          type: "image",
          mime_type: parsedImage.mimeType,
          data: parsedImage.base64,
        },
        {
          type: "text",
          text: `${hintText} Extract the document type, supplier/customer details, reference number, date, payment information, currency, stated grand total, and all line items.`,
        },
      ],
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: DOCUMENT_EXTRACTION_SCHEMA,
      },
      generation_config: {
        thinking_level: "low",
      },
      store: false,
    });

    const outputText = interaction.output_text?.trim();
    if (!outputText) {
      return NextResponse.json(
        { message: "The scanner returned an empty reading. Try taking a clearer photo." },
        { status: 502 },
      );
    }

    const rawParsed: unknown = JSON.parse(outputText);
    extraction = normalizeExtraction(rawParsed);
    if (!extraction) {
      return NextResponse.json(
        { message: "The scanner output could not be understood. Try taking a clearer photo." },
        { status: 502 },
      );
    }
  } catch (error) {
    const mapped = mapGeminiError(error);
    return NextResponse.json({ message: mapped.message }, { status: mapped.status });
  }

  const items: ScannedItemDraft[] = extraction.items.map((item, index) => {
    const { product, matchType } = matchCatalogProduct(item.name, products);
    return {
      ...item,
      id: `line-${index + 1}`,
      matchedProductId: product?.id ?? null,
      matchedProductName: product?.name ?? null,
      matchedProductPrice: product?.price ?? null,
      matchedCategoryId: product?.category ?? null,
      matchType,
    };
  });

  const { currency, currencyStatus } = classifyDocumentCurrency(extraction.currency);
  const currencyDisplay = currency || "amount";

  const computedTotalRaw = items.reduce<number | null>((sum, item) => {
    const line =
      item.lineTotal !== null
        ? item.lineTotal
        : item.quantity !== null && item.unitPrice !== null
          ? item.quantity * item.unitPrice
          : null;
    if (line === null) return sum;
    return (sum ?? 0) + line;
  }, null);
  const computedTotal =
    computedTotalRaw !== null ? Math.round(computedTotalRaw) : null;

  const totalMismatch =
    extraction.statedTotal !== null &&
    computedTotal !== null &&
    Math.abs(Math.round(extraction.statedTotal) - computedTotal) > 1;

  const warnings = [...extraction.warnings];
  if (totalMismatch) {
    warnings.push(
      `Document total (${currencyDisplay} ${Math.round(extraction.statedTotal!).toLocaleString("en-US")}) differs from calculated line total (${currencyDisplay} ${computedTotal!.toLocaleString("en-US")}).`,
    );
  }
  if (items.length === 0) {
    warnings.push("No line items were detected. Check the photo or enter items manually.");
  }
  if (currencyStatus === "non_rwf") {
    warnings.push(
      `Document currency is ${currency}, not RWF. Curuza does not auto-convert currencies; review carefully before saving anything.`,
    );
  } else if (currencyStatus === "unknown") {
    warnings.push("Currency was not clearly detected. Confirm that amounts are in RWF before saving.");
  }
  if (items.some((item) => item.quantity !== null && !Number.isInteger(item.quantity))) {
    warnings.push("One or more quantities have decimals. Curuza requires whole-number quantities.");
  }
  if (items.some((item) => item.matchType === "partial")) {
    warnings.push("One or more items are partial catalog matches and require explicit product confirmation.");
  }

  const { defaultOperation: baseOperation, canRecordAsSale, isExpenseLike } = decideDefaultOperation(
    documentHint,
    extraction,
  );
  const documentTypeNeedsConfirmation = requiresDocumentTypeConfirmation(
    documentHint,
    extraction.documentType,
    extraction.fieldConfidence.documentType,
  );

  // Force explicit review before enabling mutating operations on low-confidence
  // or hint-conflicting document classifications (unless locked as expense summary).
  const defaultOperation: SuggestedOperation = isExpenseLike
    ? "summary_only"
    : documentTypeNeedsConfirmation
      ? "unassigned"
      : baseOperation;

  if (documentTypeNeedsConfirmation && !isExpenseLike) {
    warnings.push(
      "Document classification needs confirmation. Confirm the document type before choosing an operation to save.",
    );
  }
  if (isExpenseLike) {
    warnings.push(
      "This looks like an expense document. Curuza does not support saving expense records yet, so it is shown as a read-only summary.",
    );
  }

  const possibleDuplicateSale =
    defaultOperation === "summary_only" ||
    defaultOperation === "unassigned" ||
    extraction.documentType === "sales_receipt" ||
    documentHint === "sales_receipt"
      ? detectPossibleDuplicateSale(
          extraction.date,
          extraction.statedTotal ?? computedTotal,
          items,
          recentSales,
        )
      : null;

  const draft: DocumentScanDraft = {
    model: GEMINI_DOCUMENT_MODEL,
    documentHint,
    detectedType: extraction.documentType,
    documentTypeNeedsConfirmation,
    defaultOperation,
    canRecordAsSale,
    isExpenseLike,
    supplier: extraction.supplier,
    customerName: extraction.customerName,
    customerPhone: extraction.customerPhone,
    reference: extraction.reference,
    date: extraction.date,
    paymentInfo: extraction.paymentInfo,
    paymentHint: extraction.paymentHint,
    currency,
    currencyStatus,
    statedTotal: extraction.statedTotal,
    computedTotal,
    totalMismatch,
    items,
    fieldConfidence: extraction.fieldConfidence,
    warnings,
    possibleDuplicateSale,
    catalog: {
      products,
      categories,
    },
  };

  return NextResponse.json({ draft });
}
