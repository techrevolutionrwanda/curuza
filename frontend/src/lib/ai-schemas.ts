import type { Category, Product } from "@/data/products";

export type DocumentKind =
  | "supplier_invoice"
  | "purchase_receipt"
  | "sales_receipt"
  | "handwritten_note";

export type DetectedDocumentType =
  | DocumentKind
  | "expense_receipt"
  | "other";

export type FieldConfidence = "high" | "medium" | "low";

export type SuggestedOperation =
  | "stock_in"
  | "sale"
  | "summary_only"
  | "unassigned";

export type PaymentHint = "cash" | "partial" | "credit" | "bank" | "momo" | "unknown";

export const DOCUMENT_KIND_OPTIONS: ReadonlyArray<{
  id: DocumentKind;
  label: string;
}> = [
  { id: "supplier_invoice", label: "Supplier invoice" },
  { id: "purchase_receipt", label: "Purchase receipt" },
  { id: "sales_receipt", label: "Sales receipt" },
  { id: "handwritten_note", label: "Handwritten note" },
];

export const ALLOWED_SCAN_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export type AllowedScanMimeType = (typeof ALLOWED_SCAN_MIME_TYPES)[number];

export const MAX_SCAN_IMAGE_BYTES = 3 * 1024 * 1024; // 3 MB decoded (~4.0 MB base64)
export const MAX_SCAN_JSON_BYTES = 4_200_000; // 4.2 MB max encoded JSON body (under Vercel 4.5 MB cap)

export type CurrencyStatus = "rwf" | "non_rwf" | "unknown";

export type ExtractedLineItem = {
  name: string;
  quantity: number | null;
  unit: string;
  unitPrice: number | null;
  lineTotal: number | null;
  confidence: FieldConfidence;
};

export type RawDocumentExtraction = {
  documentType: DetectedDocumentType;
  supplier: string;
  customerName: string;
  customerPhone: string;
  reference: string;
  date: string;
  paymentInfo: string;
  paymentHint: PaymentHint;
  currency: string;
  statedTotal: number | null;
  suggestedIntent: "stock_in" | "sale" | "expense" | "unclear";
  items: ExtractedLineItem[];
  fieldConfidence: {
    documentType: FieldConfidence;
    supplier: FieldConfidence;
    reference: FieldConfidence;
    date: FieldConfidence;
    paymentInfo: FieldConfidence;
    statedTotal: FieldConfidence;
  };
  warnings: string[];
};

export type ScannedItemDraft = ExtractedLineItem & {
  id: string;
  matchedProductId: string | null;
  matchedProductName: string | null;
  matchedProductPrice: number | null;
  matchedCategoryId: string | null;
  matchType: "exact" | "partial" | "none";
};

export type DuplicateSaleWarning = {
  saleId: string;
  createdAt: string;
  total: number;
  itemCount: number;
  matchedItems: string[];
  reason: string;
};

export type DocumentScanDraft = {
  model: string;
  documentHint: DocumentKind | null;
  detectedType: DetectedDocumentType;
  documentTypeNeedsConfirmation: boolean;
  defaultOperation: SuggestedOperation;
  canRecordAsSale: boolean;
  isExpenseLike: boolean;
  supplier: string;
  customerName: string;
  customerPhone: string;
  reference: string;
  date: string;
  paymentInfo: string;
  paymentHint: PaymentHint;
  currency: string;
  currencyStatus: CurrencyStatus;
  statedTotal: number | null;
  computedTotal: number | null;
  totalMismatch: boolean;
  items: ScannedItemDraft[];
  fieldConfidence: RawDocumentExtraction["fieldConfidence"];
  warnings: string[];
  possibleDuplicateSale: DuplicateSaleWarning | null;
  catalog: {
    products: Product[];
    categories: Category[];
  };
};

/**
 * Lowercase JSON Schema for @google/genai `response_format` on Interactions API.
 */
export const DOCUMENT_EXTRACTION_SCHEMA = {
  type: "object",
  properties: {
    documentType: {
      type: "string",
      enum: [
        "supplier_invoice",
        "purchase_receipt",
        "sales_receipt",
        "handwritten_note",
        "expense_receipt",
        "other",
      ],
      description:
        "Classify the business document. Use supplier_invoice for wholesale/supplier invoices to the shop, purchase_receipt for receipts of goods bought for stock, sales_receipt for receipts issued to a customer buying from the shop, handwritten_note for handwritten business notes/lists, expense_receipt for utility/rent/fuel/service expenses, or other.",
    },
    supplier: {
      type: "string",
      description: "Supplier or seller business name, or empty string if absent.",
    },
    customerName: {
      type: "string",
      description: "Customer name if shown on a sales receipt or note, otherwise empty string.",
    },
    customerPhone: {
      type: "string",
      description: "Customer phone number if shown, otherwise empty string.",
    },
    reference: {
      type: "string",
      description: "Invoice or receipt number/reference, or empty string if absent.",
    },
    date: {
      type: "string",
      description: "Printed or handwritten document date normalized to DD/MM/YYYY when clear, otherwise exact text or empty string.",
    },
    paymentInfo: {
      type: "string",
      description: "Payment terms or status text as written on the document, or empty string.",
    },
    paymentHint: {
      type: "string",
      enum: ["cash", "partial", "credit", "bank", "momo", "unknown"],
      description: "Best-effort payment method hint.",
    },
    currency: {
      type: "string",
      description: "Currency code such as RWF, USD, EUR, KES, or empty string if unclear.",
    },
    statedTotal: {
      type: ["number", "null"],
      description: "Grand total printed/written on the document as a plain number, or null if absent/unreadable.",
    },
    suggestedIntent: {
      type: "string",
      enum: ["stock_in", "sale", "expense", "unclear"],
      description: "Suggested business operation implied by the document content.",
    },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Item/product name as read from the document.",
          },
          quantity: {
            type: ["number", "null"],
            description: "Numeric quantity, or null if missing/unreadable.",
          },
          unit: {
            type: "string",
            description: "Unit such as bags, pcs, kg, boxes, bottles, or empty string.",
          },
          unitPrice: {
            type: ["number", "null"],
            description: "Unit price as a plain number, or null if missing/unreadable.",
          },
          lineTotal: {
            type: ["number", "null"],
            description: "Line total as a plain number, or null if missing/unreadable.",
          },
          confidence: {
            type: "string",
            enum: ["high", "medium", "low"],
          },
        },
        required: ["name", "quantity", "unit", "unitPrice", "lineTotal", "confidence"],
      },
    },
    fieldConfidence: {
      type: "object",
      properties: {
        documentType: { type: "string", enum: ["high", "medium", "low"] },
        supplier: { type: "string", enum: ["high", "medium", "low"] },
        reference: { type: "string", enum: ["high", "medium", "low"] },
        date: { type: "string", enum: ["high", "medium", "low"] },
        paymentInfo: { type: "string", enum: ["high", "medium", "low"] },
        statedTotal: { type: "string", enum: ["high", "medium", "low"] },
      },
      required: [
        "documentType",
        "supplier",
        "reference",
        "date",
        "paymentInfo",
        "statedTotal",
      ],
    },
    warnings: {
      type: "array",
      items: { type: "string" },
      description: "Short plain-language notes about blurry, ambiguous, missing, or conflicting values.",
    },
  },
  required: [
    "documentType",
    "supplier",
    "customerName",
    "customerPhone",
    "reference",
    "date",
    "paymentInfo",
    "paymentHint",
    "currency",
    "statedTotal",
    "suggestedIntent",
    "items",
    "fieldConfidence",
    "warnings",
  ],
} as const;

export function normalizeScanText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function matchCatalogProduct(
  itemName: string,
  products: Product[],
): { product: Product | null; matchType: "exact" | "partial" | "none" } {
  const needle = normalizeScanText(itemName);
  if (!needle) return { product: null, matchType: "none" };

  for (const product of products) {
    if (normalizeScanText(product.name) === needle) {
      return { product, matchType: "exact" };
    }
  }

  const needleTokens = new Set(needle.split(" ").filter((t) => t.length >= 2));
  let bestProduct: Product | null = null;
  let bestScore = 0;

  for (const product of products) {
    const hay = normalizeScanText(product.name);
    if (!hay) continue;
    if (hay.includes(needle) || needle.includes(hay)) {
      const score = Math.min(hay.length, needle.length) / Math.max(hay.length, needle.length);
      if (score > bestScore && score >= 0.45) {
        bestScore = score;
        bestProduct = product;
      }
      continue;
    }
    const hayTokens = hay.split(" ").filter((t) => t.length >= 2);
    if (hayTokens.length === 0 || needleTokens.size === 0) continue;
    const overlap = hayTokens.filter((t) => needleTokens.has(t)).length;
    const score = overlap / Math.max(hayTokens.length, needleTokens.size);
    if (score > bestScore && score >= 0.5) {
      bestScore = score;
      bestProduct = product;
    }
  }

  return bestProduct
    ? { product: bestProduct, matchType: "partial" }
    : { product: null, matchType: "none" };
}

/**
 * Classifies extracted document currency without inventing exchange rates.
 * Empty/missing currency is marked "unknown" so reviewers still verify it is RWF.
 */
export function classifyDocumentCurrency(rawCurrency: string): {
  currency: string;
  currencyStatus: CurrencyStatus;
} {
  const cleaned = rawCurrency.trim().toUpperCase();
  if (!cleaned) {
    return { currency: "", currencyStatus: "unknown" };
  }
  if (
    cleaned === "RWF" ||
    cleaned === "FRW" ||
    cleaned === "RF" ||
    cleaned === "RWANDAN FRANC" ||
    cleaned === "RWANDAN FRANCS"
  ) {
    return { currency: "RWF", currencyStatus: "rwf" };
  }
  return { currency: cleaned, currencyStatus: "non_rwf" };
}

/**
 * Checks whether a quantity string/number represents a fractional value.
 * Never silently rounds.
 */
export function inspectQuantityValue(raw: string): {
  validPositiveWhole: number | null;
  isFractional: boolean;
  numericValue: number | null;
} {
  const cleaned = raw.replace(/[,\s]/g, "").trim();
  if (!cleaned) {
    return { validPositiveWhole: null, isFractional: false, numericValue: null };
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num)) {
    return { validPositiveWhole: null, isFractional: false, numericValue: null };
  }
  if (!Number.isInteger(num)) {
    return { validPositiveWhole: null, isFractional: true, numericValue: num };
  }
  if (num > 0 && Number.isSafeInteger(num)) {
    return { validPositiveWhole: num, isFractional: false, numericValue: num };
  }
  return { validPositiveWhole: null, isFractional: false, numericValue: num };
}

/**
 * Determines whether the user must explicitly confirm the document type before
 * enabling a mutating business operation.
 */
export function requiresDocumentTypeConfirmation(
  documentHint: DocumentKind | null,
  detectedType: DetectedDocumentType,
  documentTypeConfidence: FieldConfidence,
): boolean {
  if (detectedType === "expense_receipt") return false;
  if (documentTypeConfidence === "low") return true;
  if (detectedType === "other" || detectedType === "handwritten_note") return true;
  if (!documentHint) return false;

  const hintIsStockIn =
    documentHint === "supplier_invoice" || documentHint === "purchase_receipt";
  const detectedIsSale = detectedType === "sales_receipt";
  const detectedIsStockIn =
    detectedType === "supplier_invoice" || detectedType === "purchase_receipt";
  const hintIsSale = documentHint === "sales_receipt";

  if ((hintIsStockIn && detectedIsSale) || (hintIsSale && detectedIsStockIn)) {
    return true;
  }
  return false;
}

export function estimateDataUrlDecodedBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx === -1) return 0;
  const base64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, "");
  if (!base64) return 0;
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

export function estimateScanJsonPayloadBytes(
  imageDataUrl: string,
  documentHint?: DocumentKind,
): number {
  const payload = JSON.stringify({
    imageDataUrl,
    ...(documentHint ? { documentHint } : {}),
  });
  return new TextEncoder().encode(payload).byteLength;
}

export function computeActiveConfirmationTotal(
  lines: ReadonlyArray<{
    action: "restock" | "create" | "sale" | "skip";
    quantity: string;
    unitPrice: string;
    lineTotal: string;
    saved?: boolean;
  }>,
): number | null {
  let total = 0;
  let hasValue = false;
  for (const line of lines) {
    if (line.action === "skip" || line.saved) continue;
    const qtyClean = line.quantity.replace(/[,\s]/g, "").trim();
    const priceClean = line.unitPrice.replace(/[,\s]/g, "").trim();
    const lineClean = line.lineTotal.replace(/[,\s]/g, "").trim();
    const qty = qtyClean ? Number(qtyClean) : Number.NaN;
    const unitPrice = priceClean ? Number(priceClean) : Number.NaN;
    const explicitLine = lineClean ? Number(lineClean) : Number.NaN;

    if (Number.isFinite(qty) && Number.isFinite(unitPrice) && qty >= 0 && unitPrice >= 0) {
      total += qty * unitPrice;
      hasValue = true;
    } else if (Number.isFinite(explicitLine) && explicitLine >= 0) {
      total += explicitLine;
      hasValue = true;
    }
  }
  return hasValue ? Math.round(total) : null;
}

const RWANDA_MOBILE_REGEX = /^2507[2389]\d{7}$/;

/**
 * Matches Curuza's existing backend Rwandan mobile validation rules without
 * altering server-side validation.
 */
export function normalizeRwandaMobilePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  let digits = input.trim().replace(/[\s().-]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (/^0\d{9}$/.test(digits)) {
    digits = `250${digits.slice(1)}`;
  } else if (/^7[2389]\d{7}$/.test(digits)) {
    digits = `250${digits}`;
  }
  return RWANDA_MOBILE_REGEX.test(digits) ? digits : null;
}

/**
 * Partial-save warning and beforeunload protection apply only when at least one
 * item has already been saved AND at least one active (non-skipped) item remains unsaved.
 */
export function hasPartialSaveWarningState(
  savedCount: number,
  lines: ReadonlyArray<{
    saved?: boolean;
    action: "restock" | "create" | "sale" | "skip";
  }>,
  stage: string,
): boolean {
  if (stage !== "review" || savedCount <= 0) return false;
  return lines.some((line) => !line.saved && line.action !== "skip");
}

export type SalePaymentMethod = "cash" | "partial" | "credit";

export type SalePaymentValidation = {
  paidValue: number | null;
  owed: number | null;
  valid: boolean;
  issues: string[];
  customerPhoneToSend: string | undefined;
  ignoredInvalidCashPhone: boolean;
};

/**
 * Validates sale payment and customer fields client-side before submission,
 * and omits invalid extracted phone numbers on cash sales only.
 */
export function validateSalePaymentFields(params: {
  paymentMethod: SalePaymentMethod;
  authoritativeTotal: number | null;
  paidInput: string;
  customerName: string;
  customerPhone: string;
}): SalePaymentValidation {
  const { paymentMethod, authoritativeTotal, paidInput, customerName, customerPhone } = params;
  const trimmedName = customerName.trim();
  const trimmedPhone = customerPhone.trim();
  const normalizedPhone = normalizeRwandaMobilePhone(trimmedPhone);
  const issues: string[] = [];

  if (paymentMethod === "cash") {
    const ignoredInvalidCashPhone = Boolean(trimmedPhone && !normalizedPhone);
    return {
      paidValue: authoritativeTotal,
      owed: authoritativeTotal !== null ? 0 : null,
      valid: authoritativeTotal !== null && authoritativeTotal > 0,
      issues: [],
      customerPhoneToSend: normalizedPhone ? trimmedPhone : undefined,
      ignoredInvalidCashPhone,
    };
  }

  let paidValue: number | null = null;
  if (paymentMethod === "credit") {
    paidValue = 0;
  } else {
    const cleanedPaid = paidInput.replace(/[,\s]/g, "").trim();
    if (!cleanedPaid) {
      issues.push("Enter the whole-number amount received for this partial payment sale.");
    } else {
      const parsed = Number(cleanedPaid);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        issues.push("Amount received must be a positive whole number in RWF.");
      } else if (authoritativeTotal !== null && parsed >= authoritativeTotal) {
        issues.push(
          "Partial payment must be less than the RWF sale total (use Cash if paid in full).",
        );
      } else {
        paidValue = parsed;
      }
    }
  }

  if (!trimmedName) {
    issues.push(
      `Enter the customer's name for this ${paymentMethod === "credit" ? "credit" : "partial payment"} sale.`,
    );
  }
  if (!trimmedPhone) {
    issues.push(
      `Enter the customer's Rwandan mobile number (07XXXXXXXX) for this ${paymentMethod === "credit" ? "credit" : "partial payment"} sale.`,
    );
  } else if (!normalizedPhone) {
    issues.push("Enter a valid Rwandan mobile number (072/073/078/079 followed by 7 digits).");
  }

  const owed =
    authoritativeTotal !== null && paidValue !== null
      ? Math.max(0, authoritativeTotal - paidValue)
      : null;

  return {
    paidValue,
    owed,
    valid: issues.length === 0 && authoritativeTotal !== null && authoritativeTotal > 0 && paidValue !== null,
    issues,
    customerPhoneToSend: normalizedPhone ? trimmedPhone : undefined,
    ignoredInvalidCashPhone: false,
  };
}
