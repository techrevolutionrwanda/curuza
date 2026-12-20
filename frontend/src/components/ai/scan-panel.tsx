"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { scanBusinessDocument } from "@/lib/ai-api";
import {
  DOCUMENT_KIND_OPTIONS,
  computeActiveConfirmationTotal,
  hasPartialSaveWarningState,
  inspectQuantityValue,
  validateSalePaymentFields,
  type DetectedDocumentType,
  type DocumentKind,
  type DocumentScanDraft,
  type FieldConfidence,
  type SalePaymentMethod,
  type SuggestedOperation,
} from "@/lib/ai-schemas";
import type { Category, Product } from "@/data/products";
import { apiBaseUrl } from "@/lib/api-base";
import {
  CameraFlow,
  prepareScanImageFile,
  type CameraCaptureResult,
} from "./camera-flow";
import {
  CameraIcon,
  CheckIcon,
  GalleryIcon,
  ShieldIcon,
  WarningIcon,
} from "./icons";

type PanelStage = "idle" | "scanning" | "error" | "review" | "saved";

type ItemAction = "restock" | "create" | "sale" | "skip";

type EditableLine = {
  id: string;
  aiReadName: string;
  aiReadQuantity: string;
  name: string;
  quantity: string;
  unit: string;
  unitPrice: string; // extracted document unit cost/price (reference & total check only)
  sellingPrice: string; // explicitly entered selling price for new products (NEVER copied from supplier cost)
  lineTotal: string;
  confidence: FieldConfidence;
  matchType: "exact" | "partial" | "none";
  matchConfirmed: boolean;
  action: ItemAction;
  productId: string;
  categoryId: string;
  saved: boolean;
  savedLabel: string | null;
};

type SaveOutcome = {
  operation: SuggestedOperation;
  lines: Array<{ label: string; detail: string }>;
  totalLabel: string;
};

type PendingLeaveAction = "discard" | "retake" | null;

const DETECTED_LABELS: Record<DetectedDocumentType, string> = {
  supplier_invoice: "Supplier invoice",
  purchase_receipt: "Purchase receipt",
  sales_receipt: "Sales receipt",
  handwritten_note: "Handwritten note",
  expense_receipt: "Expense receipt",
  other: "Other document",
};

const OPERATION_LABELS: Record<SuggestedOperation, string> = {
  stock_in: "Stock in",
  sale: "New sale",
  summary_only: "Summary only (read-only)",
  unassigned: "Choose operation",
};

function parseNonNegativeWhole(value: string): number | null {
  const cleaned = value.replace(/[,\s]/g, "").trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isSafeInteger(num) && num >= 0 ? num : null;
}

function parseAmount(value: string): number | null {
  const cleaned = value.replace(/[,\s]/g, "").trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function formatMoney(currency: string, value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const prefix = currency || "RWF";
  return `${prefix} ${Math.round(value).toLocaleString("en-US")}`;
}

function buildEditableLines(
  draft: DocumentScanDraft,
  operation: SuggestedOperation,
): EditableLine[] {
  return draft.items.map((item) => {
    const hasMatch = Boolean(item.matchedProductId);
    const isExactMatch = item.matchType === "exact" && hasMatch;
    let action: ItemAction = "skip";
    if (operation === "stock_in") {
      action = hasMatch ? "restock" : "create";
    } else if (operation === "sale") {
      action = hasMatch ? "sale" : "skip";
    }

    // Preserve exact extracted quantity string (never silently round decimals).
    const rawQty = item.quantity !== null ? String(item.quantity) : "";

    return {
      id: item.id,
      aiReadName: item.name,
      aiReadQuantity: rawQty,
      name: item.name,
      quantity: rawQty,
      unit: item.unit,
      unitPrice: item.unitPrice !== null ? String(item.unitPrice) : "",
      sellingPrice: "", // NEVER pre-filled from supplier purchase cost
      lineTotal: item.lineTotal !== null ? String(item.lineTotal) : "",
      confidence: item.confidence,
      matchType: item.matchType,
      matchConfirmed: item.matchType === "partial" ? false : isExactMatch,
      action,
      productId: item.matchedProductId ?? "",
      // NEVER auto-assign the first category; only keep category from an exact product match.
      categoryId: isExactMatch ? (item.matchedCategoryId ?? "") : "",
      saved: false,
      savedLabel: null,
    };
  });
}

function applyOperationToLines(
  lines: EditableLine[],
  operation: SuggestedOperation,
  products: Product[],
): EditableLine[] {
  return lines.map((line) => {
    if (line.saved) return line;
    const validProduct = products.find((p) => p.id === line.productId);
    if (operation === "stock_in") {
      return {
        ...line,
        action: validProduct ? "restock" : "create",
      };
    }
    if (operation === "sale") {
      return {
        ...line,
        action: validProduct ? "sale" : "skip",
      };
    }
    return { ...line, action: "skip" };
  });
}

async function fetchJsonMessage(response: Response, fallback: string): Promise<string> {
  const data: unknown = await response.json().catch(() => null);
  if (
    typeof data === "object" &&
    data !== null &&
    "message" in data &&
    typeof (data as { message: unknown }).message === "string"
  ) {
    return (data as { message: string }).message;
  }
  return fallback;
}

export function ScanPanel() {
  const [stage, setStage] = useState<PanelStage>("idle");
  const [cameraOpen, setCameraOpen] = useState(false);
  const [selectedKind, setSelectedKind] = useState<DocumentKind>("supplier_invoice");
  const [capturedPhoto, setCapturedPhoto] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string>("");
  const [zoom, setZoom] = useState(1);

  const [draft, setDraft] = useState<DocumentScanDraft | null>(null);
  const [confirmedDocType, setConfirmedDocType] = useState<DetectedDocumentType>("other");
  const [docTypeConfirmed, setDocTypeConfirmed] = useState(true);
  const [expenseLocked, setExpenseLocked] = useState(false);
  const [nonRwfAcknowledged, setNonRwfAcknowledged] = useState(false);

  const [operation, setOperation] = useState<SuggestedOperation>("summary_only");
  const [lines, setLines] = useState<EditableLine[]>([]);
  const [supplier, setSupplier] = useState("");
  const [reference, setReference] = useState("");
  const [date, setDate] = useState("");
  const [paymentInfo, setPaymentInfo] = useState("");

  // Sale payment controls (only used when user explicitly selects "sale" mode)
  const [paymentMethod, setPaymentMethod] = useState<SalePaymentMethod>("cash");
  const [paidInput, setPaidInput] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [dueDate, setDueDate] = useState("");

  const [scanError, setScanError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveOutcome, setSaveOutcome] = useState<SaveOutcome | null>(null);
  const [pendingLeaveAction, setPendingLeaveAction] = useState<PendingLeaveAction>(null);

  const uploadRef = useRef<HTMLInputElement | null>(null);
  const savingRef = useRef(false);
  const scanRequestIdRef = useRef(0);

  const products: Product[] = useMemo(() => draft?.catalog.products ?? [], [draft]);
  const categories: Category[] = useMemo(() => draft?.catalog.categories ?? [], [draft]);
  const currency = draft?.currency || "";
  const isNonRwf = draft?.currencyStatus === "non_rwf";
  const isExpenseReadOnly = Boolean(draft?.isExpenseLike || expenseLocked);
  const savedCount = useMemo(() => lines.filter((line) => line.saved).length, [lines]);
  const hasPartialSaves = useMemo(
    () => hasPartialSaveWarningState(savedCount, lines, stage),
    [savedCount, lines, stage],
  );

  // Warn before closing/refreshing the tab if some stock lines have already been committed.
  useEffect(() => {
    if (!hasPartialSaves) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasPartialSaves]);

  // Sum of ALL extracted lines (for checking against the document's stated total).
  const extractedLinesTotal = useMemo(() => {
    let total = 0;
    let hasValue = false;
    for (const line of lines) {
      const qty = parseAmount(line.quantity);
      const unitPrice = parseAmount(line.unitPrice);
      const explicitLine = parseAmount(line.lineTotal);
      if (qty !== null && unitPrice !== null) {
        total += qty * unitPrice;
        hasValue = true;
      } else if (explicitLine !== null) {
        total += explicitLine;
        hasValue = true;
      }
    }
    return hasValue ? Math.round(total) : null;
  }, [lines]);

  // Confirmation total strictly EXCLUDES skipped (and already-saved) lines.
  const activeConfirmationTotal = useMemo(
    () => computeActiveConfirmationTotal(lines),
    [lines],
  );

  const saleAuthoritativeTotal = useMemo(() => {
    if (operation !== "sale") return null;
    let total = 0;
    let hasActive = false;
    for (const line of lines) {
      if (line.action !== "sale" || line.saved) continue;
      const product = products.find((p) => p.id === line.productId);
      const qtyInfo = inspectQuantityValue(line.quantity);
      if (!product || !qtyInfo.validPositiveWhole) continue;
      total += product.price * qtyInfo.validPositiveWhole;
      hasActive = true;
    }
    return hasActive ? total : null;
  }, [lines, operation, products]);

  const salePaymentValidation = useMemo(
    () =>
      validateSalePaymentFields({
        paymentMethod,
        authoritativeTotal: saleAuthoritativeTotal,
        paidInput,
        customerName,
        customerPhone,
      }),
    [paymentMethod, saleAuthoritativeTotal, paidInput, customerName, customerPhone],
  );

  const totalMismatch = useMemo(() => {
    if (!draft || draft.statedTotal === null || extractedLinesTotal === null) return false;
    return Math.abs(Math.round(draft.statedTotal) - extractedLinesTotal) > 1;
  }, [draft, extractedLinesTotal]);

  const blockingIssues = useMemo(() => {
    const issues: string[] = [];
    if (!draft || isExpenseReadOnly) return issues;
    if (!docTypeConfirmed) {
      issues.push("Confirm the document type before choosing or saving an operation.");
    }
    if (isNonRwf && !nonRwfAcknowledged && (operation === "stock_in" || operation === "sale")) {
      issues.push(
        `Document currency is ${draft.currency}, not RWF. Acknowledge manual RWF verification or switch to Summary only.`,
      );
    }
    if (operation !== "stock_in" && operation !== "sale") return issues;

    const activeLines = lines.filter((line) => !line.saved && line.action !== "skip");
    if (activeLines.length === 0) {
      issues.push("Select at least one active line item to save (skipped items are excluded).");
      return issues;
    }

    for (const line of activeLines) {
      const label = line.name.trim() || line.aiReadName || "line item";
      const qtyInfo = inspectQuantityValue(line.quantity);
      if (qtyInfo.isFractional) {
        issues.push(
          `"${label}" has a fractional quantity (${line.quantity}). Enter a whole number or skip it.`,
        );
      } else if (!qtyInfo.validPositiveWhole) {
        issues.push(`Enter a positive whole quantity for "${label}".`);
      }

      if (operation === "stock_in" && line.action === "restock") {
        if (!line.productId) {
          issues.push(`Choose an existing product to restock for "${label}".`);
        } else if (line.matchType === "partial" && !line.matchConfirmed) {
          issues.push(`Confirm the partial product match for "${label}" before restocking.`);
        }
      }

      if (operation === "stock_in" && line.action === "create") {
        if (!line.name.trim()) {
          issues.push("Enter a product name for each new item.");
        }
        if (!line.categoryId) {
          issues.push(`Explicitly choose a category for new product "${label}".`);
        }
        const sellingPrice = parseNonNegativeWhole(line.sellingPrice);
        if (sellingPrice === null) {
          issues.push(
            `Enter a whole-number selling price (RWF) for new product "${label}".`,
          );
        }
      }

      if (operation === "sale" && line.action === "sale") {
        if (!line.productId) {
          issues.push(`Match "${label}" to an existing shop product or skip it.`);
        } else if (line.matchType === "partial" && !line.matchConfirmed) {
          issues.push(`Confirm the partial product match for "${label}" before recording a sale.`);
        }
      }
    }

    if (operation === "sale" && salePaymentValidation.issues.length > 0) {
      issues.push(...salePaymentValidation.issues);
    }

    return issues;
  }, [draft, isExpenseReadOnly, docTypeConfirmed, isNonRwf, nonRwfAcknowledged, operation, lines, salePaymentValidation]);

  const needsAttentionCount = useMemo(() => {
    if (!draft) return 0;
    let count = 0;
    if (draft.fieldConfidence.documentType !== "high" || !docTypeConfirmed) count += 1;
    if (draft.fieldConfidence.supplier !== "high" && supplier) count += 1;
    if (draft.fieldConfidence.reference !== "high" && reference) count += 1;
    if (draft.fieldConfidence.date !== "high" && date) count += 1;
    if (draft.fieldConfidence.statedTotal !== "high" && draft.statedTotal !== null) count += 1;
    if (totalMismatch) count += 1;
    if (isNonRwf) count += 1;
    for (const line of lines) {
      if (line.saved || line.action === "skip") continue;
      const qtyInfo = inspectQuantityValue(line.quantity);
      if (
        line.confidence !== "high" ||
        (line.matchType === "partial" && !line.matchConfirmed) ||
        qtyInfo.isFractional ||
        (operation === "stock_in" &&
          line.action === "create" &&
          (!line.categoryId || parseNonNegativeWhole(line.sellingPrice) === null))
      ) {
        count += 1;
      }
    }
    return count;
  }, [draft, docTypeConfirmed, lines, supplier, reference, date, totalMismatch, isNonRwf, operation]);

  const resetAll = useCallback(() => {
    scanRequestIdRef.current += 1;
    setStage("idle");
    setCapturedPhoto(null);
    setFileName("");
    setZoom(1);
    setDraft(null);
    setConfirmedDocType("other");
    setDocTypeConfirmed(true);
    setExpenseLocked(false);
    setNonRwfAcknowledged(false);
    setOperation("summary_only");
    setLines([]);
    setSupplier("");
    setReference("");
    setDate("");
    setPaymentInfo("");
    setPaymentMethod("cash");
    setPaidInput("");
    setCustomerName("");
    setCustomerPhone("");
    setDueDate("");
    setScanError(null);
    setSaveError(null);
    setSaveOutcome(null);
    setPendingLeaveAction(null);
    savingRef.current = false;
    setIsSaving(false);
  }, []);

  const requestDiscard = useCallback(() => {
    if (isSaving || savingRef.current) return;
    if (hasPartialSaves) {
      setPendingLeaveAction("discard");
      return;
    }
    resetAll();
  }, [hasPartialSaves, isSaving, resetAll]);

  const requestRetake = useCallback(() => {
    if (isSaving || savingRef.current) return;
    if (hasPartialSaves) {
      setPendingLeaveAction("retake");
      return;
    }
    setSaveError(null);
    setCameraOpen(true);
  }, [hasPartialSaves, isSaving]);

  const runExtraction = useCallback(async (capture: CameraCaptureResult) => {
    const requestId = scanRequestIdRef.current + 1;
    scanRequestIdRef.current = requestId;

    setCameraOpen(false);
    setPendingLeaveAction(null);
    setCapturedPhoto(capture.photo);
    setFileName(capture.fileName);
    setSelectedKind(capture.documentKind);
    setZoom(1);
    setDraft(null);
    setLines([]);
    setScanError(null);
    setSaveError(null);
    setSaveOutcome(null);
    setStage("scanning");

    try {
      const result = await scanBusinessDocument({
        imageDataUrl: capture.photo,
        documentHint: capture.documentKind,
      });
      if (scanRequestIdRef.current !== requestId) return;

      setDraft(result);
      setConfirmedDocType(result.detectedType);
      setDocTypeConfirmed(!result.documentTypeNeedsConfirmation);
      setExpenseLocked(result.isExpenseLike);
      setNonRwfAcknowledged(false);
      setOperation(result.defaultOperation);
      setLines(buildEditableLines(result, result.defaultOperation));
      setSupplier(result.supplier);
      setReference(result.reference);
      setDate(result.date);
      setPaymentInfo(result.paymentInfo);
      setCustomerName(result.customerName);
      setCustomerPhone(result.customerPhone);
      setPaymentMethod(
        result.paymentHint === "credit"
          ? "credit"
          : result.paymentHint === "partial"
            ? "partial"
            : "cash",
      );
      setPaidInput("");
      setDueDate("");
      setStage("review");
    } catch (error) {
      if (scanRequestIdRef.current !== requestId) return;
      setScanError(
        error instanceof Error
          ? error.message
          : "Unable to scan this document right now. Please try again.",
      );
      setStage("error");
    }
  }, []);

  const openCamera = useCallback(() => {
    if (isSaving || savingRef.current) return;
    setSaveError(null);
    setCameraOpen(true);
  }, [isSaving]);

  const closeCamera = useCallback(() => setCameraOpen(false), []);

  const handleCameraComplete = useCallback(
    (capture?: CameraCaptureResult) => {
      setCameraOpen(false);
      if (!capture) return;
      void runExtraction(capture);
    },
    [runExtraction],
  );

  async function handleDirectUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setScanError(null);
    try {
      const dataUrl = await prepareScanImageFile(file, selectedKind);
      await runExtraction({
        photo: dataUrl,
        documentKind: selectedKind,
        fileName: file.name || "document.jpg",
      });
    } catch (error) {
      setScanError(
        error instanceof Error
          ? error.message
          : "Could not read that image. Choose a JPG, PNG, or WebP file.",
      );
      setStage("error");
    }
  }

  function handleConfirmDocType() {
    if (!draft || isSaving || savingRef.current) return;
    setDocTypeConfirmed(true);
    setSaveError(null);
    if (confirmedDocType === "expense_receipt") {
      setExpenseLocked(true);
      setOperation("summary_only");
      setLines((current) =>
        applyOperationToLines(current, "summary_only", draft.catalog.products),
      );
      return;
    }
    if (confirmedDocType === "sales_receipt") {
      setOperation("summary_only");
      return;
    }
    if (
      confirmedDocType === "supplier_invoice" ||
      confirmedDocType === "purchase_receipt"
    ) {
      const nextOp: SuggestedOperation = "stock_in";
      setOperation(nextOp);
      setLines((current) => applyOperationToLines(current, nextOp, draft.catalog.products));
      return;
    }
    // For "handwritten_note" or "other", leave operation unassigned so the user chooses explicitly.
    setOperation("unassigned");
  }

  function handleChangeOperation(nextOp: SuggestedOperation) {
    if (!draft || isExpenseReadOnly || isSaving || savingRef.current) return;
    if (nextOp !== "summary_only" && !docTypeConfirmed) return;
    setSaveError(null);
    setOperation(nextOp);
    setLines((current) =>
      applyOperationToLines(current, nextOp, draft.catalog.products),
    );
  }

  function updateLine(id: string, patch: Partial<EditableLine>) {
    setSaveError(null);
    setLines((current) =>
      current.map((line) => (line.id === id ? { ...line, ...patch } : line)),
    );
  }

  function addLine() {
    setSaveError(null);
    const newAction: ItemAction =
      operation === "stock_in" ? "create" : "skip";
    setLines((current) => [
      ...current,
      {
        id: `manual-${Date.now()}-${current.length + 1}`,
        aiReadName: "(Added manually)",
        aiReadQuantity: "",
        name: "",
        quantity: "1",
        unit: "",
        unitPrice: "",
        sellingPrice: "",
        lineTotal: "",
        confidence: "high",
        matchType: "none",
        matchConfirmed: true,
        action: newAction,
        productId: "",
        categoryId: "", // explicit selection always required
        saved: false,
        savedLabel: null,
      },
    ]);
  }

  function removeLine(id: string) {
    setSaveError(null);
    setLines((current) => current.filter((line) => line.id !== id));
  }

  const canConfirmSave =
    stage === "review" &&
    !isSaving &&
    !isExpenseReadOnly &&
    docTypeConfirmed &&
    (operation === "stock_in" || operation === "sale") &&
    blockingIssues.length === 0;

  async function handleConfirmAndSave() {
    if (!draft || savingRef.current || !canConfirmSave) return;
    setSaveError(null);

    const activeLines = lines.filter((line) => !line.saved && line.action !== "skip");
    if (activeLines.length === 0) {
      setSaveError("Select at least one line item to save, or choose Summary only.");
      return;
    }

    if (operation === "sale") {
      const saleItems: Array<{ lineId: string; productId: string; quantity: number; label: string }> = [];
      for (const line of activeLines) {
        if (line.action !== "sale") continue;
        const qty = inspectQuantityValue(line.quantity).validPositiveWhole;
        if (!line.productId || !qty) {
          setSaveError(`Verify product and whole quantity for "${line.name || "line item"}".`);
          return;
        }
        const product = products.find((p) => p.id === line.productId);
        saleItems.push({
          lineId: line.id,
          productId: line.productId,
          quantity: qty,
          label: product?.name || line.name,
        });
      }

      if (saleItems.length === 0) {
        setSaveError("Match at least one line item to an existing shop product before recording a sale.");
        return;
      }

      const authTotal = saleItems.reduce((sum, item) => {
        const p = products.find((prod) => prod.id === item.productId);
        return sum + (p ? p.price * item.quantity : 0);
      }, 0);

      const paymentCheck = validateSalePaymentFields({
        paymentMethod,
        authoritativeTotal: authTotal,
        paidInput,
        customerName,
        customerPhone,
      });

      if (!paymentCheck.valid || paymentCheck.paidValue === null || paymentCheck.owed === null) {
        setSaveError(
          paymentCheck.issues[0] ||
            "Enter valid payment and customer details before recording this sale.",
        );
        return;
      }

      const paidValue = paymentCheck.paidValue;
      const owed = paymentCheck.owed;

      savingRef.current = true;
      setIsSaving(true);
      try {
        const response = await fetch(`${apiBaseUrl()}/api/sales`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            items: saleItems.map(({ productId, quantity }) => ({ productId, quantity })),
            paymentMethod,
            paid: paidValue,
            customerName: customerName.trim() || undefined,
            customerPhone: paymentCheck.customerPhoneToSend,
            dueDate: owed > 0 && dueDate.trim() ? dueDate.trim() : undefined,
          }),
        });

        if (!response.ok) {
          const message = await fetchJsonMessage(response, "Unable to save this sale.");
          setSaveError(message);
          return;
        }

        const result = (await response.json().catch(() => null)) as {
          sale?: { id: string; total: number; paid: number; owed: number };
        } | null;

        const savedIds = new Set(saleItems.map((i) => i.lineId));
        setLines((current) =>
          current.map((line) =>
            savedIds.has(line.id)
              ? { ...line, saved: true, savedLabel: "Recorded in sale" }
              : line,
          ),
        );

        const confirmedTotal = result?.sale?.total ?? authTotal;
        setSaveOutcome({
          operation: "sale",
          lines: saleItems.map((i) => ({
            label: i.label,
            detail: `${i.quantity} sold`,
          })),
          totalLabel: formatMoney("RWF", confirmedTotal),
        });
        setStage("saved");
      } catch (error) {
        setSaveError(
          error instanceof Error ? error.message : "Unable to save this sale.",
        );
      } finally {
        savingRef.current = false;
        setIsSaving(false);
      }
      return;
    }

    // operation === "stock_in"
    savingRef.current = true;
    setIsSaving(true);
    const succeeded: Array<{ lineId: string; label: string; detail: string; savedLabel: string }> = [];
    const failed: Array<{ label: string; error: string }> = [];

    try {
      for (const line of activeLines) {
        const qty = inspectQuantityValue(line.quantity).validPositiveWhole;
        if (!qty) continue;
        if (line.action === "restock") {
          const product = products.find((p) => p.id === line.productId);
          const label = product?.name || line.name.trim();
          const res = await fetch(
            `${apiBaseUrl()}/api/stock/products/${encodeURIComponent(line.productId)}/restock`,
            {
              method: "POST",
              credentials: "include",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ amount: qty }),
            },
          );
          if (!res.ok) {
            failed.push({
              label,
              error: await fetchJsonMessage(res, "Unable to restock product."),
            });
          } else {
            succeeded.push({
              lineId: line.id,
              label,
              detail: `+${qty} restocked`,
              savedLabel: "Restocked",
            });
          }
        } else if (line.action === "create") {
          const name = line.name.trim();
          const sellingPrice = parseNonNegativeWhole(line.sellingPrice);
          if (sellingPrice === null || !line.categoryId) continue;
          const res = await fetch(`${apiBaseUrl()}/api/stock/products`, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name,
              category: line.categoryId,
              price: sellingPrice,
              qty,
            }),
          });
          if (!res.ok) {
            failed.push({
              label: name,
              error: await fetchJsonMessage(res, "Unable to create product."),
            });
          } else {
            succeeded.push({
              lineId: line.id,
              label: name,
              detail: `Created (${qty} in stock @ ${formatMoney("RWF", sellingPrice)})`,
              savedLabel: "Created",
            });
          }
        }
      }

      if (succeeded.length > 0) {
        const successMap = new Map(succeeded.map((s) => [s.lineId, s.savedLabel]));
        setLines((current) =>
          current.map((line) =>
            successMap.has(line.id)
              ? { ...line, saved: true, savedLabel: successMap.get(line.id) ?? "Saved" }
              : line,
          ),
        );
      }

      if (failed.length > 0) {
        setSaveError(
          succeeded.length > 0
            ? `Saved ${succeeded.length} item(s), but ${failed.length} failed: ${failed.map((f) => `${f.label} (${f.error})`).join("; ")}. Saved items are locked and cannot be automatically rolled back.`
            : `Could not save: ${failed.map((f) => `${f.label} (${f.error})`).join("; ")}.`,
        );
        return;
      }

      setSaveOutcome({
        operation: "stock_in",
        lines: succeeded.map(({ label, detail }) => ({ label, detail })),
        totalLabel: formatMoney(currency || "RWF", activeConfirmationTotal),
      });
      setStage("saved");
    } catch (error) {
      setSaveError(
        error instanceof Error ? error.message : "Unable to save stock changes.",
      );
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  }

  return (
    <div className="ai-panel">
      {stage === "idle" ? (
        <section className="summary-card" style={{ gap: 18, padding: 28 }}>
          <div>
            <div className="crumb">Scan a record</div>
            <h2 className="screen-title">Scan a business document</h2>
            <p className="saved-sub" style={{ marginTop: 8 }}>
              Capture or upload a supplier invoice, purchase receipt, sales receipt,
              or handwritten business note. Curuza reads the fields into an editable
              draft and waits for your confirmation before saving anything.
            </p>
          </div>

          <div
            role="group"
            aria-label="Document type"
            style={{ display: "flex", flexWrap: "wrap", gap: 8 }}
          >
            {DOCUMENT_KIND_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                className="chip"
                aria-pressed={selectedKind === option.id}
                style={
                  selectedKind === option.id
                    ? {
                        borderColor: "var(--ai-primary)",
                        background: "var(--ai-soft)",
                        color: "var(--ai-primary)",
                        fontWeight: 700,
                      }
                    : undefined
                }
                onClick={() => setSelectedKind(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>

          <div className="scan-actions">
            <button type="button" className="btn btn-primary" onClick={openCamera}>
              <CameraIcon size={18} />
              Open camera scanner
            </button>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => uploadRef.current?.click()}
            >
              <GalleryIcon size={18} />
              Upload photo
            </button>
            <input
              ref={uploadRef}
              className="sr-only"
              type="file"
              accept="image/jpeg,image/png,image/webp,image/*"
              onChange={handleDirectUpload}
              aria-label="Upload a business document image"
            />
          </div>

          <div className="note">
            <ShieldIcon size={20} className="note-icon" />
            <span>
              <b>Nothing is saved automatically.</b> Sales receipts open as read-only
              summaries by default so you never record duplicate sales or deduct stock
              twice.
            </span>
          </div>
        </section>
      ) : null}

      {stage === "scanning" ? (
        <section className="scan-cols" aria-live="polite">
          <section className="photo-panel" aria-label="Document being scanned">
            <div className="photo-head">
              <span className="photo-file">{fileName || "document.jpg"}</span>
            </div>
            <div className="photo-canvas has-photo">
              {capturedPhoto ? (
                // Local data URL captured from camera/file; next/image cannot optimize it.
                // eslint-disable-next-line @next/next/no-img-element
                <img className="receipt-photo" src={capturedPhoto} alt="Document being read" />
              ) : null}
            </div>
          </section>

          <section
            className="fields-panel"
            style={{ padding: 28, display: "flex", flexDirection: "column", gap: 16 }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <span className="step-spin" aria-hidden="true" />
              <div>
                <h2 className="screen-title" style={{ fontSize: 22, margin: 0 }}>
                  Reading your document…
                </h2>
                <p className="saved-sub" style={{ fontSize: 14, marginTop: 4 }}>
                  Extracting items, quantities, prices, dates, and totals with Curuza AI.
                </p>
              </div>
            </div>

            <div className="note">
              <ShieldIcon size={20} className="note-icon" />
              <span>
                <b>Nothing is saved yet.</b> You will review and edit every extracted
                field before confirming.
              </span>
            </div>

            <div className="scan-actions">
              <button type="button" className="btn btn-outline" onClick={resetAll}>
                Cancel scan
              </button>
            </div>
          </section>
        </section>
      ) : null}

      {stage === "error" ? (
        <section className="summary-card" style={{ gap: 16, padding: 28 }}>
          <div className="notice notice-amber" role="alert">
            <WarningIcon size={20} className="notice-icon" />
            <span>
              <b>Could not read this document.</b> {scanError}
            </span>
          </div>

          <div className="scan-actions">
            {capturedPhoto ? (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  void runExtraction({
                    photo: capturedPhoto,
                    documentKind: selectedKind,
                    fileName: fileName || "document.jpg",
                  })
                }
              >
                Retry scan
              </button>
            ) : null}
            <button type="button" className="btn btn-outline" onClick={openCamera}>
              <CameraIcon size={18} />
              Scan another photo
            </button>
            <button type="button" className="btn btn-outline" onClick={resetAll}>
              Start over
            </button>
          </div>
        </section>
      ) : null}

      {stage === "review" && draft ? (
        <>
          <div className="scan-head">
            <div>
              <div className="crumb">
                Scan a record › {DETECTED_LABELS[confirmedDocType]} › Review
              </div>
              <h2 className="screen-title">Check before saving</h2>
            </div>
            <div className="scan-actions">
              <button
                type="button"
                className="btn btn-outline"
                disabled={isSaving}
                onClick={requestDiscard}
              >
                Discard
              </button>
              {operation === "summary_only" &&
              docTypeConfirmed &&
              draft.canRecordAsSale &&
              !isExpenseReadOnly ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={isSaving}
                  onClick={() => handleChangeOperation("sale")}
                >
                  Record as new sale
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!canConfirmSave}
                  onClick={() => void handleConfirmAndSave()}
                >
                  <CheckIcon size={18} />
                  {isSaving
                    ? "Saving…"
                    : !docTypeConfirmed
                      ? "Confirm document type first"
                      : operation === "sale"
                        ? "Confirm & record sale"
                        : operation === "stock_in"
                          ? "Confirm & save stock"
                          : "Choose operation first"}
                </button>
              )}
            </div>
          </div>

          {pendingLeaveAction ? (
            <div className="notice notice-amber" role="alertdialog" aria-label="Unsaved changes warning">
              <WarningIcon size={20} className="notice-icon" />
              <div style={{ display: "flex", flexDirection: "column", gap: 10, width: "100%" }}>
                <span>
                  <b>{savedCount} stock item{savedCount === 1 ? " has" : "s have"} already been saved.</b>{" "}
                  Previously saved items cannot be automatically rolled back. Leaving or
                  retaking now only discards the remaining unsaved lines.
                </span>
                <div className="scan-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setPendingLeaveAction(null)}
                  >
                    Keep reviewing
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline"
                    onClick={() => {
                      const action = pendingLeaveAction;
                      setPendingLeaveAction(null);
                      if (action === "retake") {
                        resetAll();
                        setCameraOpen(true);
                      } else {
                        resetAll();
                      }
                    }}
                  >
                    {pendingLeaveAction === "retake"
                      ? "Retake & discard unsaved lines"
                      : "Discard unsaved lines"}
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {expenseLocked && !draft.isExpenseLike ? (
            <div className="notice notice-amber" role="status">
              <WarningIcon size={20} className="notice-icon" />
              <span>
                <b>Locked to Summary only (read-only).</b> You confirmed this as an
                expense receipt. Curuza does not support saving expense records yet, so
                stock-in and sale operations are disabled for this scan.
              </span>
            </div>
          ) : null}

          {!docTypeConfirmed && !isExpenseReadOnly ? (
            <div className="notice notice-amber" role="alert">
              <WarningIcon size={20} className="notice-icon" />
              <div style={{ display: "flex", flexDirection: "column", gap: 10, width: "100%" }}>
                <span>
                  <b>Confirm document type before saving.</b>{" "}
                  AI classification confidence is {draft.fieldConfidence.documentType}
                  {draft.documentHint && draft.documentHint !== draft.detectedType
                    ? ` (you selected ${DETECTED_LABELS[draft.documentHint]}, AI detected ${DETECTED_LABELS[draft.detectedType]})`
                    : ""}
                  . Confirm the actual document type to unlock saving operations.
                </span>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <select
                    className="field-select"
                    style={{ maxWidth: 260 }}
                    aria-label="Confirm actual document type"
                    value={confirmedDocType}
                    disabled={isSaving}
                    onChange={(event) =>
                      setConfirmedDocType(event.target.value as DetectedDocumentType)
                    }
                  >
                    <option value="supplier_invoice">Supplier invoice</option>
                    <option value="purchase_receipt">Purchase receipt</option>
                    <option value="sales_receipt">Sales receipt</option>
                    <option value="handwritten_note">Handwritten note</option>
                    <option value="expense_receipt">Expense receipt (read-only)</option>
                    <option value="other">Other document</option>
                  </select>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ height: 40 }}
                    disabled={isSaving}
                    onClick={handleConfirmDocType}
                  >
                    Confirm document type
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {isNonRwf ? (
            <div className="notice notice-amber" role="alert">
              <WarningIcon size={20} className="notice-icon" />
              <div style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%" }}>
                <span>
                  <b>Non-RWF currency detected ({draft.currency}).</b> Curuza does not
                  invent exchange rates or auto-convert currencies. Do not record
                  foreign-currency amounts directly as RWF.
                </span>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center" }}>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      checked={nonRwfAcknowledged}
                      disabled={isSaving}
                      onChange={(event) => setNonRwfAcknowledged(event.target.checked)}
                    />
                    I have manually verified/entered all saved values in RWF (no auto-conversion).
                  </label>
                  <button
                    type="button"
                    className="btn-small"
                    disabled={isSaving}
                    onClick={() => handleChangeOperation("summary_only")}
                  >
                    Keep summary only
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {draft.possibleDuplicateSale ? (
            <div className="notice notice-amber" role="alert">
              <WarningIcon size={20} className="notice-icon" />
              <span>
                <b>Possible duplicate sale (warning only).</b>{" "}
                {draft.possibleDuplicateSale.reason}
                {draft.possibleDuplicateSale.matchedItems.length > 0
                  ? ` Matching items: ${draft.possibleDuplicateSale.matchedItems.join(", ")}.`
                  : ""}{" "}
                Check your Sales list before recording. Duplicate detection is a
                soft warning and cannot guarantee prevention without receipt IDs.
              </span>
            </div>
          ) : null}

          {needsAttentionCount > 0 || draft.warnings.length > 0 ? (
            <div className="notice notice-amber">
              <WarningIcon size={20} className="notice-icon" />
              <span>
                <b>
                  {needsAttentionCount > 0
                    ? `${needsAttentionCount} item${needsAttentionCount === 1 ? "" : "s"} need review.`
                    : "Please review these notes."}
                </b>
                {draft.warnings.length > 0 ? ` ${draft.warnings.join(" ")}` : ""}
              </span>
            </div>
          ) : null}

          {blockingIssues.length > 0 && (operation === "stock_in" || operation === "sale") ? (
            <div className="notice notice-amber" role="status">
              <WarningIcon size={20} className="notice-icon" />
              <span>
                <b>Complete before saving:</b> {blockingIssues[0]}
                {blockingIssues.length > 1 ? ` (+${blockingIssues.length - 1} more)` : ""}
              </span>
            </div>
          ) : null}

          {saveError ? (
            <div className="notice notice-amber" role="alert">
              <WarningIcon size={20} className="notice-icon" />
              <span>
                <b>Save incomplete.</b> {saveError}
              </span>
            </div>
          ) : null}

          <div className="scan-cols">
            <section className="photo-panel" aria-label="Scanned photo">
              <div className="photo-head">
                <span className="photo-file">{fileName || "scanned-document.jpg"}</span>
                <span className="photo-tools">
                  <button
                    type="button"
                    className="photo-tool"
                    aria-label="Zoom out"
                    onClick={() =>
                      setZoom((current) => Math.max(0.8, Number((current - 0.1).toFixed(2))))
                    }
                  >
                    −
                  </button>
                  <button
                    type="button"
                    className="photo-tool"
                    aria-label="Zoom in"
                    onClick={() =>
                      setZoom((current) => Math.min(1.6, Number((current + 0.1).toFixed(2))))
                    }
                  >
                    +
                  </button>
                  <button
                    type="button"
                    className="photo-tool photo-tool-retake"
                    disabled={isSaving}
                    onClick={requestRetake}
                  >
                    Retake
                  </button>
                </span>
              </div>

              <div className="photo-canvas has-photo">
                {capturedPhoto ? (
                  // Local data URL from camera/upload; next/image cannot optimize it.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    className="receipt-photo"
                    src={capturedPhoto}
                    alt="Scanned business document"
                    style={{ transform: `scale(${zoom})` }}
                  />
                ) : null}
              </div>

              <span className="photo-legend">
                Detected: {DETECTED_LABELS[draft.detectedType]} ({draft.fieldConfidence.documentType}) · Currency: {currency || "Unknown"}
              </span>
            </section>

            <section className="fields-panel" aria-label="Extracted fields">
              <table className="fields-table">
                <thead>
                  <tr>
                    <th scope="col">Field</th>
                    <th scope="col">AI read</th>
                    <th scope="col">Value to save</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="field-name">Operation</td>
                    <td className="ai-read">{DETECTED_LABELS[draft.detectedType]}</td>
                    <td>
                      <select
                        className="field-select"
                        aria-label="Business operation"
                        value={operation}
                        disabled={isExpenseReadOnly || !docTypeConfirmed || isSaving}
                        onChange={(event) =>
                          handleChangeOperation(event.target.value as SuggestedOperation)
                        }
                      >
                        {isExpenseReadOnly ? (
                          <option value="summary_only">Summary only (read-only)</option>
                        ) : (
                          <>
                            {operation === "unassigned" ? (
                              <option value="unassigned">Choose operation…</option>
                            ) : null}
                            <option value="summary_only">{OPERATION_LABELS.summary_only}</option>
                            <option value="stock_in">{OPERATION_LABELS.stock_in}</option>
                            <option value="sale">{OPERATION_LABELS.sale}</option>
                          </>
                        )}
                      </select>
                    </td>
                    <td>
                      {!docTypeConfirmed ? (
                        <span className="status-badge">Confirm type</span>
                      ) : operation === "unassigned" ? (
                        <span className="status-badge">Required</span>
                      ) : operation === "summary_only" ? (
                        <span className="status">Read-only</span>
                      ) : (
                        <span className="status">Ready</span>
                      )}
                    </td>
                  </tr>

                  <tr
                    className={
                      draft.fieldConfidence.supplier !== "high" && draft.supplier
                        ? "is-amber"
                        : undefined
                    }
                  >
                    <td className="field-name">Supplier</td>
                    <td className="ai-read">{draft.supplier || "—"}</td>
                    <td>
                      <input
                        className={`field-input${draft.fieldConfidence.supplier !== "high" && draft.supplier ? " is-amber" : ""}`}
                        aria-label="Supplier (reference only)"
                        value={supplier}
                        disabled={isSaving}
                        onChange={(event) => setSupplier(event.target.value)}
                      />
                    </td>
                    <td>
                      {draft.fieldConfidence.supplier !== "high" && draft.supplier ? (
                        <span className="status-badge">Check</span>
                      ) : (
                        <span className="status">Ref only</span>
                      )}
                    </td>
                  </tr>

                  <tr
                    className={
                      draft.fieldConfidence.reference !== "high" && draft.reference
                        ? "is-amber"
                        : undefined
                    }
                  >
                    <td className="field-name">Reference</td>
                    <td className="ai-read">{draft.reference || "—"}</td>
                    <td>
                      <input
                        className={`field-input${draft.fieldConfidence.reference !== "high" && draft.reference ? " is-amber" : ""}`}
                        aria-label="Reference number (reference only)"
                        value={reference}
                        disabled={isSaving}
                        onChange={(event) => setReference(event.target.value)}
                      />
                    </td>
                    <td>
                      {draft.fieldConfidence.reference !== "high" && draft.reference ? (
                        <span className="status-badge">Check</span>
                      ) : (
                        <span className="status">Ref only</span>
                      )}
                    </td>
                  </tr>

                  <tr
                    className={
                      draft.fieldConfidence.date !== "high" && draft.date
                        ? "is-amber"
                        : undefined
                    }
                  >
                    <td className="field-name">Date</td>
                    <td className="ai-read">{draft.date || "—"}</td>
                    <td>
                      <input
                        className={`field-input${draft.fieldConfidence.date !== "high" && draft.date ? " is-amber" : ""}`}
                        aria-label="Document date"
                        value={date}
                        disabled={isSaving}
                        onChange={(event) => setDate(event.target.value)}
                      />
                    </td>
                    <td>
                      {draft.fieldConfidence.date !== "high" && draft.date ? (
                        <span className="status-badge">Check</span>
                      ) : (
                        <span className="status">Ref only</span>
                      )}
                    </td>
                  </tr>

                  <tr>
                    <td className="field-name">Payment info</td>
                    <td className="ai-read">{draft.paymentInfo || "—"}</td>
                    <td>
                      <input
                        className="field-input"
                        aria-label="Payment info"
                        value={paymentInfo}
                        disabled={isSaving}
                        onChange={(event) => setPaymentInfo(event.target.value)}
                      />
                    </td>
                    <td>
                      <span className="status">Ref only</span>
                    </td>
                  </tr>

                  <tr className={`is-total${totalMismatch ? " is-amber" : ""}`}>
                    <td className="field-name">Document total</td>
                    <td className={totalMismatch ? "ai-read ai-read-amber" : "ai-read"}>
                      {formatMoney(currency || "RWF", draft.statedTotal)}
                      {isNonRwf && draft.statedTotal !== null ? (
                        <div style={{ fontSize: 11, color: "var(--ai-muted)", marginTop: 2 }}>
                          Doc currency (not converted)
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <div className="total-box" style={{ flexDirection: "column", alignItems: "flex-start", gap: 2 }}>
                        {operation === "sale" ? (
                          <>
                            <span className="total-value">
                              {saleAuthoritativeTotal !== null
                                ? formatMoney("RWF", saleAuthoritativeTotal)
                                : "RWF —"}
                              <span className="total-calc">
                                {saleAuthoritativeTotal !== null
                                  ? "sale total (shop RWF prices)"
                                  : "match shop products for RWF total"}
                              </span>
                            </span>
                            {isNonRwf && activeConfirmationTotal !== null ? (
                              <span style={{ fontSize: 11, color: "var(--ai-muted)" }}>
                                Doc ref (selected lines): {formatMoney(currency, activeConfirmationTotal)} — not converted
                              </span>
                            ) : null}
                          </>
                        ) : (
                          <span className="total-value">
                            {formatMoney(currency || "RWF", activeConfirmationTotal)}
                            <span className="total-calc">
                              {isNonRwf
                                ? "selected lines (doc currency)"
                                : "selected lines only"}
                            </span>
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      {totalMismatch ? (
                        <span className="status-badge">Doc mismatch</span>
                      ) : (
                        <span className="status">
                          {draft.statedTotal !== null && extractedLinesTotal !== null
                            ? "Doc matches"
                            : "Review"}
                        </span>
                      )}
                    </td>
                  </tr>
                </tbody>
              </table>

              <div style={{ padding: "16px", borderTop: "1px solid var(--ai-line-soft)" }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    marginBottom: 10,
                    gap: 12,
                  }}
                >
                  <strong style={{ fontSize: 14 }}>
                    Line items ({lines.length})
                  </strong>
                  {operation === "stock_in" || operation === "sale" ? (
                    <button
                      type="button"
                      className="btn-small"
                      disabled={isSaving}
                      onClick={addLine}
                    >
                      + Add line
                    </button>
                  ) : null}
                </div>

                {lines.length === 0 ? (
                  <p className="saved-sub" style={{ fontSize: 14 }}>
                    No line items found on this page.
                  </p>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    {lines.map((line) => {
                      const qtyInfo = inspectQuantityValue(line.quantity);
                      const needsPartialConfirm =
                        !line.saved &&
                        line.matchType === "partial" &&
                        !line.matchConfirmed &&
                        (line.action === "restock" || line.action === "sale");
                      const needsSellingPrice =
                        !line.saved &&
                        operation === "stock_in" &&
                        line.action === "create" &&
                        parseNonNegativeWhole(line.sellingPrice) === null;
                      const needsCategory =
                        !line.saved &&
                        operation === "stock_in" &&
                        line.action === "create" &&
                        !line.categoryId;
                      const needsAttention =
                        !line.saved &&
                        line.action !== "skip" &&
                        (line.confidence !== "high" ||
                          qtyInfo.isFractional ||
                          needsPartialConfirm ||
                          needsSellingPrice ||
                          needsCategory);

                      return (
                        <div
                          key={line.id}
                          style={{
                            border: `1px solid ${
                              needsAttention ? "var(--ai-amber)" : "var(--ai-line)"
                            }`,
                            background: line.saved
                              ? "var(--ai-soft)"
                              : line.action === "skip"
                                ? "var(--ai-soft-2)"
                                : needsAttention
                                  ? "var(--ai-amber-surface)"
                                  : "#ffffff",
                            opacity: line.action === "skip" && !line.saved ? 0.72 : 1,
                            borderRadius: 10,
                            padding: 12,
                            display: "flex",
                            flexDirection: "column",
                            gap: 8,
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              flexWrap: "wrap",
                              gap: 8,
                              alignItems: "center",
                            }}
                          >
                            <input
                              className="field-input"
                              style={{ flex: "2 1 180px" }}
                              aria-label="Item name"
                              value={line.name}
                              disabled={line.saved || operation === "summary_only" || isSaving}
                              placeholder="Item name"
                              onChange={(event) =>
                                updateLine(line.id, { name: event.target.value })
                              }
                            />
                            <input
                              className={`field-input${qtyInfo.isFractional && line.action !== "skip" ? " is-amber" : ""}`}
                              style={{ flex: "0 1 92px" }}
                              aria-label="Quantity (whole number)"
                              value={line.quantity}
                              disabled={line.saved || operation === "summary_only" || isSaving}
                              placeholder="Qty"
                              onChange={(event) =>
                                updateLine(line.id, { quantity: event.target.value })
                              }
                            />
                            <input
                              className="field-input"
                              style={{ flex: "0 1 120px" }}
                              aria-label="Document unit price (reference)"
                              value={line.unitPrice}
                              disabled={line.saved || operation === "summary_only" || isSaving}
                              placeholder="Doc price"
                              onChange={(event) =>
                                updateLine(line.id, { unitPrice: event.target.value })
                              }
                            />
                            {line.saved ? (
                              <span className="status">{line.savedLabel}</span>
                            ) : line.action === "skip" ? (
                              <span className="status" style={{ color: "var(--ai-muted)" }}>
                                Skipped
                              </span>
                            ) : qtyInfo.isFractional ? (
                              <span className="status-badge">Whole qty req.</span>
                            ) : needsPartialConfirm ? (
                              <span className="status-badge">Partial match</span>
                            ) : line.confidence !== "high" ? (
                              <span className="status-badge">Check</span>
                            ) : null}
                            {!line.saved && (operation === "stock_in" || operation === "sale") ? (
                              <button
                                type="button"
                                className="btn-small"
                                disabled={isSaving}
                                onClick={() => removeLine(line.id)}
                                aria-label={`Remove ${line.name || "line"}`}
                              >
                                Remove
                              </button>
                            ) : null}
                          </div>

                          <div style={{ fontSize: 12, color: "var(--ai-muted)" }}>
                            AI read: {line.aiReadName}
                            {line.aiReadQuantity ? ` · Qty read: ${line.aiReadQuantity}` : ""}
                            {line.unit ? ` · Unit: ${line.unit}` : ""}
                            {line.unitPrice ? ` · Doc cost/price: ${formatMoney(currency || "RWF", parseAmount(line.unitPrice))}` : ""}
                            {line.lineTotal ? ` · Line total: ${line.lineTotal}` : ""}
                          </div>

                          {qtyInfo.isFractional && !line.saved && line.action !== "skip" ? (
                            <div style={{ fontSize: 12, color: "var(--ai-amber-ink)", fontWeight: 600 }}>
                              Fractional quantity ({line.quantity}) detected. Curuza stock and
                              sales require positive whole numbers — enter the exact whole
                              quantity above or skip this line.
                            </div>
                          ) : null}

                          {operation === "stock_in" && !line.saved ? (
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                              <select
                                className="field-select"
                                style={{ flex: "0 1 190px" }}
                                aria-label="Stock action"
                                value={line.action}
                                disabled={isSaving}
                                onChange={(event) =>
                                  updateLine(line.id, {
                                    action: event.target.value as ItemAction,
                                  })
                                }
                              >
                                <option value="restock">Restock existing product</option>
                                <option value="create">Create new product</option>
                                <option value="skip">Skip this line</option>
                              </select>

                              {line.action === "restock" ? (
                                <select
                                  className={`field-select${needsPartialConfirm ? " is-amber" : ""}`}
                                  style={{ flex: "1 1 220px" }}
                                  aria-label="Product to restock"
                                  value={line.productId}
                                  disabled={isSaving}
                                  onChange={(event) => {
                                    const nextId = event.target.value;
                                    updateLine(line.id, {
                                      productId: nextId,
                                      matchConfirmed: Boolean(nextId),
                                    });
                                  }}
                                >
                                  <option value="">Choose product…</option>
                                  {products.map((product) => (
                                    <option key={product.id} value={product.id}>
                                      {product.name} ({product.qty} in stock · {formatMoney("RWF", product.price)})
                                    </option>
                                  ))}
                                </select>
                              ) : null}

                              {needsPartialConfirm && line.action === "restock" ? (
                                <button
                                  type="button"
                                  className="btn-small"
                                  disabled={isSaving}
                                  style={{ borderColor: "var(--ai-amber)", color: "var(--ai-amber-ink)" }}
                                  onClick={() => updateLine(line.id, { matchConfirmed: true })}
                                >
                                  Confirm match
                                </button>
                              ) : null}

                              {line.action === "create" ? (
                                <>
                                  <select
                                    className={`field-select${needsCategory ? " is-amber" : ""}`}
                                    style={{ flex: "1 1 200px" }}
                                    aria-label="Category for new product"
                                    value={line.categoryId}
                                    disabled={isSaving}
                                    onChange={(event) =>
                                      updateLine(line.id, { categoryId: event.target.value })
                                    }
                                  >
                                    <option value="">Choose category… (required)</option>
                                    {categories.map((cat) => (
                                      <option key={cat.id} value={cat.id}>
                                        {cat.label.en || cat.label.rw}
                                      </option>
                                    ))}
                                  </select>
                                  <input
                                    className={`field-input${needsSellingPrice ? " is-amber" : ""}`}
                                    style={{ flex: "0 1 170px" }}
                                    aria-label="Selling price in RWF (required)"
                                    value={line.sellingPrice}
                                    disabled={isSaving}
                                    placeholder="Selling price (RWF)*"
                                    onChange={(event) =>
                                      updateLine(line.id, { sellingPrice: event.target.value })
                                    }
                                  />
                                </>
                              ) : null}
                            </div>
                          ) : null}

                          {operation === "stock_in" && line.action === "create" && !line.saved ? (
                            <div style={{ fontSize: 12, color: "var(--ai-muted)" }}>
                              Selling price (RWF) is required and never copied from supplier purchase cost.
                            </div>
                          ) : null}

                          {operation === "stock_in" && line.action === "restock" && !line.saved ? (
                            <div style={{ fontSize: 12, color: "var(--ai-muted)" }}>
                              Restock adds quantity only — existing product selling price is never overwritten.
                            </div>
                          ) : null}

                          {operation === "sale" && !line.saved ? (
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                              <select
                                className="field-select"
                                style={{ flex: "0 1 150px" }}
                                aria-label="Sale line action"
                                value={line.action}
                                disabled={isSaving}
                                onChange={(event) =>
                                  updateLine(line.id, {
                                    action: event.target.value as ItemAction,
                                  })
                                }
                              >
                                <option value="sale">Include in sale</option>
                                <option value="skip">Skip this line</option>
                              </select>

                              {line.action === "sale" ? (
                                <select
                                  className={`field-select${needsPartialConfirm ? " is-amber" : ""}`}
                                  style={{ flex: "1 1 240px" }}
                                  aria-label="Shop product to sell"
                                  value={line.productId}
                                  disabled={isSaving}
                                  onChange={(event) => {
                                    const nextId = event.target.value;
                                    updateLine(line.id, {
                                      productId: nextId,
                                      matchConfirmed: Boolean(nextId),
                                    });
                                  }}
                                >
                                  <option value="">Match to shop product…</option>
                                  {products.map((product) => (
                                    <option key={product.id} value={product.id}>
                                      {product.name} ({product.qty} avail · {formatMoney("RWF", product.price)})
                                    </option>
                                  ))}
                                </select>
                              ) : null}

                              {needsPartialConfirm && line.action === "sale" ? (
                                <button
                                  type="button"
                                  className="btn-small"
                                  disabled={isSaving}
                                  style={{ borderColor: "var(--ai-amber)", color: "var(--ai-amber-ink)" }}
                                  onClick={() => updateLine(line.id, { matchConfirmed: true })}
                                >
                                  Confirm match
                                </button>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {operation === "sale" ? (
                <div
                  style={{
                    padding: "16px",
                    borderTop: "1px solid var(--ai-line-soft)",
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))",
                    gap: 10,
                  }}
                >
                  <div>
                    <label
                      htmlFor="scan-payment-method"
                      style={{ display: "block", fontSize: 12, fontWeight: 700, marginBottom: 4 }}
                    >
                      Payment method
                    </label>
                    <select
                      id="scan-payment-method"
                      className="field-select"
                      value={paymentMethod}
                      disabled={isSaving}
                      onChange={(event) =>
                        setPaymentMethod(event.target.value as SalePaymentMethod)
                      }
                    >
                      <option value="cash">Cash (paid in full)</option>
                      <option value="partial">Partial payment</option>
                      <option value="credit">Credit (unpaid)</option>
                    </select>
                  </div>

                  {paymentMethod === "partial" ? (
                    <div>
                      <label
                        htmlFor="scan-paid"
                        style={{ display: "block", fontSize: 12, fontWeight: 700, marginBottom: 4 }}
                      >
                        Amount received (RWF) (required)
                      </label>
                      <input
                        id="scan-paid"
                        className={`field-input${
                          salePaymentValidation.paidValue === null ? " is-amber" : ""
                        }`}
                        value={paidInput}
                        disabled={isSaving}
                        placeholder="e.g. 10000"
                        onChange={(event) => setPaidInput(event.target.value)}
                      />
                    </div>
                  ) : null}

                  <div>
                    <label
                      htmlFor="scan-customer-name"
                      style={{ display: "block", fontSize: 12, fontWeight: 700, marginBottom: 4 }}
                    >
                      Customer name {paymentMethod !== "cash" ? "(required)" : "(optional)"}
                    </label>
                    <input
                      id="scan-customer-name"
                      className={`field-input${
                        paymentMethod !== "cash" && !customerName.trim() ? " is-amber" : ""
                      }`}
                      value={customerName}
                      disabled={isSaving}
                      onChange={(event) => setCustomerName(event.target.value)}
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="scan-customer-phone"
                      style={{ display: "block", fontSize: 12, fontWeight: 700, marginBottom: 4 }}
                    >
                      Phone (07XXXXXXXX) {paymentMethod !== "cash" ? "(required)" : "(optional)"}
                    </label>
                    <input
                      id="scan-customer-phone"
                      className={`field-input${
                        paymentMethod !== "cash" && !salePaymentValidation.customerPhoneToSend
                          ? " is-amber"
                          : ""
                      }`}
                      value={customerPhone}
                      disabled={isSaving}
                      onChange={(event) => setCustomerPhone(event.target.value)}
                    />
                  </div>

                  {paymentMethod !== "cash" ? (
                    <div>
                      <label
                        htmlFor="scan-due-date"
                        style={{ display: "block", fontSize: 12, fontWeight: 700, marginBottom: 4 }}
                      >
                        Due date (optional)
                      </label>
                      <input
                        id="scan-due-date"
                        type="date"
                        className="field-input"
                        value={dueDate}
                        disabled={isSaving}
                        onChange={(event) => setDueDate(event.target.value)}
                      />
                    </div>
                  ) : null}

                  {paymentMethod === "cash" && salePaymentValidation.ignoredInvalidCashPhone ? (
                    <div
                      role="status"
                      style={{
                        gridColumn: "1 / -1",
                        fontSize: 12,
                        color: "var(--ai-amber-ink)",
                        fontWeight: 600,
                      }}
                    >
                      Extracted phone (&ldquo;{customerPhone.trim()}&rdquo;) is not a valid
                      Rwandan mobile number (072/073/078/079 + 7 digits), so it will not be
                      sent with this cash sale. Edit it above to attach a valid number.
                    </div>
                  ) : null}
                </div>
              ) : null}

              <p className="fields-foot">
                Saving calls Curuza&apos;s existing validated Stock or Sales APIs.
                Skipped items are excluded from totals and saves. Supplier, reference,
                and unit are shown for review only and are not stored in current Curuza
                records.
                {operation === "sale"
                  ? " Sales always use your shop's saved product selling prices in RWF."
                  : ""}
              </p>
            </section>
          </div>
        </>
      ) : null}

      {stage === "saved" && saveOutcome ? (
        <div className="saved">
          <div className="saved-head">
            <span className="saved-icon">
              <CheckIcon size={36} />
            </span>
            <h2 className="saved-title">
              {saveOutcome.operation === "sale" ? "Sale recorded" : "Stock updated"}
            </h2>
            <p className="saved-sub">
              Curuza validated and saved your confirmed entries.
            </p>
          </div>

          <div className="summary-card">
            <div className="summary-top">
              <span className="summary-name">
                {saveOutcome.lines.length} item{saveOutcome.lines.length === 1 ? "" : "s"} saved
              </span>
              <span className="summary-badge">
                {OPERATION_LABELS[saveOutcome.operation]}
              </span>
            </div>
            <dl className="summary-grid">
              {saveOutcome.lines.map((entry, idx) => (
                <div
                  key={`${entry.label}-${idx}`}
                  style={{ display: "contents" }}
                >
                  <dt>{entry.label}</dt>
                  <dd>{entry.detail}</dd>
                </div>
              ))}
              <dt>Total</dt>
              <dd>{saveOutcome.totalLabel}</dd>
              {supplier ? (
                <>
                  <dt>Supplier (ref)</dt>
                  <dd>{supplier}</dd>
                </>
              ) : null}
              {reference ? (
                <>
                  <dt>Reference (ref)</dt>
                  <dd>{reference}</dd>
                </>
              ) : null}
            </dl>
          </div>

          <div className="saved-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                resetAll();
                setCameraOpen(true);
              }}
            >
              <CameraIcon size={20} />
              Scan another
            </button>
            <button
              type="button"
              className="btn btn-outline"
              onClick={() => setStage("review")}
            >
              Back to summary
            </button>
          </div>
        </div>
      ) : null}

      {cameraOpen ? (
        <CameraFlow
          initialKind={selectedKind}
          onClose={closeCamera}
          onComplete={handleCameraComplete}
        />
      ) : null}
    </div>
  );
}
