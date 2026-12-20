import type { DocumentKind, DocumentScanDraft } from "@/lib/ai-schemas";

export class ScanApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "ScanApiError";
    this.status = status;
  }
}

export async function scanBusinessDocument(input: {
  imageDataUrl: string;
  documentHint?: DocumentKind;
}): Promise<DocumentScanDraft> {
  const response = await fetch("/api/ai/scan", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });

  const result: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    const message =
      typeof result === "object" &&
      result !== null &&
      "message" in result &&
      typeof (result as { message: unknown }).message === "string"
        ? (result as { message: string }).message
        : "Unable to scan this document right now. Please try again.";
    throw new ScanApiError(message, response.status);
  }

  if (
    typeof result !== "object" ||
    result === null ||
    !("draft" in result) ||
    typeof (result as { draft: unknown }).draft !== "object" ||
    (result as { draft: unknown }).draft === null
  ) {
    throw new ScanApiError("The server returned an invalid scan response.", 502);
  }

  return (result as { draft: DocumentScanDraft }).draft;
}
