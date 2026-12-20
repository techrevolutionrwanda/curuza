"use client";

import { useEffect, useRef, useState } from "react";
import {
  DOCUMENT_KIND_OPTIONS,
  MAX_SCAN_IMAGE_BYTES,
  MAX_SCAN_JSON_BYTES,
  estimateDataUrlDecodedBytes,
  estimateScanJsonPayloadBytes,
  type DocumentKind,
} from "@/lib/ai-schemas";
import {
  CameraIcon,
  CheckIcon,
  CloseIcon,
  GalleryIcon,
  KeyboardIcon,
} from "./icons";

type CameraStatus = "starting" | "ready" | "unavailable";

const ALLOWED_UPLOAD_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const COMPRESSION_LADDER: ReadonlyArray<{ edge: number; quality: number }> = [
  { edge: 1600, quality: 0.85 },
  { edge: 1400, quality: 0.78 },
  { edge: 1200, quality: 0.7 },
  { edge: 1000, quality: 0.6 },
  { edge: 850, quality: 0.52 },
];

export type CameraCaptureResult = {
  photo: string;
  documentKind: DocumentKind;
  fileName: string;
};

function describeCameraError(error: unknown) {
  const name =
    typeof error === "object" && error !== null && "name" in error
      ? String((error as { name: unknown }).name)
      : "";

  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Camera access was blocked. Allow it in your browser, or use Gallery.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No camera found. Use Gallery to pick a photo instead.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "The camera is busy in another app. Close it, or use Gallery.";
  }
  return "Camera unavailable. Use Gallery to pick a photo instead.";
}

function fitsScanLimits(dataUrl: string, documentKind?: DocumentKind): boolean {
  const decoded = estimateDataUrlDecodedBytes(dataUrl);
  const encodedJson = estimateScanJsonPayloadBytes(dataUrl, documentKind);
  return decoded > 0 && decoded <= MAX_SCAN_IMAGE_BYTES && encodedJson <= MAX_SCAN_JSON_BYTES;
}

function renderToDataUrl(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  maxEdge: number,
  outputMime: "image/jpeg" | "image/png" | "image/webp",
  quality: number,
): string | null {
  if (!width || !height) return null;
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const targetW = Math.max(1, Math.round(width * scale));
  const targetH = Math.max(1, Math.round(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  draw(ctx, targetW, targetH);
  return canvas.toDataURL(outputMime, outputMime === "image/png" ? undefined : quality);
}

function compressWithinLimits(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  documentKind?: DocumentKind,
  initialMime: "image/jpeg" | "image/png" | "image/webp" = "image/jpeg",
): string {
  // Try preferred MIME at the first step only; fall back to JPEG across the ladder
  // so photos stay crisp and safely under both decoded (3 MB) and Vercel JSON (4.2 MB) limits.
  const firstStep = COMPRESSION_LADDER[0];
  const firstTry = renderToDataUrl(
    width,
    height,
    draw,
    firstStep.edge,
    initialMime,
    firstStep.quality,
  );
  if (firstTry && fitsScanLimits(firstTry, documentKind)) {
    return firstTry;
  }

  for (const step of COMPRESSION_LADDER) {
    const candidate = renderToDataUrl(
      width,
      height,
      draw,
      step.edge,
      "image/jpeg",
      step.quality,
    );
    if (candidate && fitsScanLimits(candidate, documentKind)) {
      return candidate;
    }
  }

  throw new Error(
    "This photo is still too large after compression (limit: 3 MB image / 4.2 MB request). Take a closer or lower-resolution photo.",
  );
}

export async function prepareScanImageFile(
  file: File,
  documentKind?: DocumentKind,
): Promise<string> {
  const reader = new FileReader();
  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not read this image file."));
    };
    reader.onerror = () => reject(new Error("Could not read this image file."));
    reader.readAsDataURL(file);
  });

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("That file could not be opened as an image."));
    el.src = rawDataUrl;
  });

  const hasSupportedMime = ALLOWED_UPLOAD_TYPES.has(file.type);
  const preferredMime = hasSupportedMime
    ? (file.type as "image/jpeg" | "image/png" | "image/webp")
    : "image/jpeg";

  if (
    hasSupportedMime &&
    Math.max(img.naturalWidth, img.naturalHeight) <= COMPRESSION_LADDER[0].edge &&
    fitsScanLimits(rawDataUrl, documentKind)
  ) {
    return rawDataUrl;
  }

  return compressWithinLimits(
    img.naturalWidth,
    img.naturalHeight,
    (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
    documentKind,
    preferredMime,
  );
}

/**
 * Full-screen capture modal using getUserMedia or gallery file selection.
 * Validates actual encoded JSON payload size before returning to ScanPanel.
 */
export function CameraFlow({
  initialKind = "supplier_invoice",
  onClose,
  onComplete,
}: {
  initialKind?: DocumentKind;
  onClose: () => void;
  onComplete: (capture?: CameraCaptureResult) => void;
}) {
  const [kind, setKind] = useState<DocumentKind>(initialKind);
  const [status, setStatus] = useState<CameraStatus>("starting");
  const [statusText, setStatusText] = useState("Starting camera…");
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [fileError, setFileError] = useState<string | null>(null);
  const [processingFile, setProcessingFile] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    let stream: MediaStream | null = null;
    const video = videoRef.current;

    async function start() {
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices?.getUserMedia
      ) {
        setStatus("unavailable");
        setStatusText("This browser can't use the camera. Use Gallery instead.");
        return;
      }

      setStatus("starting");
      setStatusText("Starting camera…");

      try {
        const next = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: facing },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
        });

        if (cancelled) {
          next.getTracks().forEach((track) => track.stop());
          return;
        }

        stream = next;
        if (video) {
          video.srcObject = next;
          await video.play().catch(() => undefined);
        }
        if (!cancelled) {
          setStatus("ready");
          setStatusText("Page found — hold still");
        }
      } catch (error) {
        if (cancelled) return;
        setStatus("unavailable");
        setStatusText(describeCameraError(error));
      }
    }

    start();

    return () => {
      cancelled = true;
      stream?.getTracks().forEach((track) => track.stop());
      if (video) video.srcObject = null;
    };
  }, [facing]);

  function takePhoto() {
    const video = videoRef.current;
    if (status !== "ready" || !video || !video.videoWidth) return;

    setFileError(null);
    try {
      const dataUrl = compressWithinLimits(
        video.videoWidth,
        video.videoHeight,
        (ctx, w, h) => ctx.drawImage(video, 0, 0, w, h),
        kind,
        "image/jpeg",
      );
      onComplete({
        photo: dataUrl,
        documentKind: kind,
        fileName: `scan-${kind.replaceAll("_", "-")}.jpg`,
      });
    } catch (error) {
      setFileError(
        error instanceof Error
          ? error.message
          : "Unable to capture the camera frame. Please try again.",
      );
    }
  }

  async function pickFromGallery(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setFileError(null);
    setProcessingFile(true);
    try {
      const dataUrl = await prepareScanImageFile(file, kind);
      onComplete({
        photo: dataUrl,
        documentKind: kind,
        fileName: file.name || `scan-${kind.replaceAll("_", "-")}.jpg`,
      });
    } catch (error) {
      setFileError(
        error instanceof Error
          ? error.message
          : "Unable to read that file. Choose a JPG, PNG, or WebP photo.",
      );
    } finally {
      setProcessingFile(false);
    }
  }

  return (
    <div
      className="phone-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="phone"
        role="dialog"
        aria-modal="true"
        aria-label="Scan a business document"
      >
        <div className="capture">
          <div className="capture-head">
            <button
              type="button"
              className="capture-icon"
              aria-label="Close scanner"
              onClick={onClose}
              autoFocus
            >
              <CloseIcon size={20} />
            </button>
            <span className="capture-title">Scan a record</span>
            <button
              type="button"
              className="capture-auto"
              aria-label="Switch camera"
              title="Switch camera"
              onClick={() =>
                setFacing((current) =>
                  current === "environment" ? "user" : "environment",
                )
              }
            >
              <CameraIcon size={18} />
              Flip
            </button>
          </div>

          <div className="capture-chips" role="group" aria-label="Document type">
            {DOCUMENT_KIND_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                className="capture-chip"
                aria-pressed={kind === option.id}
                onClick={() => setKind(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>

          <div
            className={`capture-stage${status === "ready" ? " is-live" : ""}`}
          >
            <video
              ref={videoRef}
              className="capture-video"
              autoPlay
              playsInline
              muted
              aria-label="Camera preview"
            />

            {status !== "ready" ? (
              <div className="capture-fallback">
                <div className="capture-paper" aria-hidden="true">
                  <div className="p-title" />
                  <div className="p-sub" />
                  <div className="p-rule" />
                  <div className="p-row">
                    <div className="p-cell" style={{ width: "55%" }} />
                    <div className="p-cell" style={{ width: "20%" }} />
                  </div>
                  <div className="p-row">
                    <div className="p-cell" style={{ width: "45%" }} />
                    <div className="p-cell" style={{ width: "18%" }} />
                  </div>
                  <div className="p-row">
                    <div className="p-cell" style={{ width: "50%" }} />
                    <div className="p-cell" style={{ width: "22%" }} />
                  </div>
                  <div className="p-rule" />
                  <div className="p-row">
                    <div className="p-total" style={{ width: "30%" }} />
                    <div className="p-total" style={{ width: "28%" }} />
                  </div>
                </div>

                <p className="capture-status" role="status">
                  {statusText}
                </p>
              </div>
            ) : null}

            <div className="capture-corner tl" aria-hidden="true" />
            <div className="capture-corner tr" aria-hidden="true" />
            <div className="capture-corner bl" aria-hidden="true" />
            <div className="capture-corner br" aria-hidden="true" />

            {status === "ready" ? (
              <div className="capture-found">
                <CheckIcon size={16} strokeWidth={2.4} />
                Ready — hold still
              </div>
            ) : null}
          </div>

          <p className="capture-caption">
            {fileError ? (
              <span role="alert" style={{ color: "#ffd28a" }}>
                {fileError}
              </span>
            ) : (
              "Lay the page flat in good light. One page per photo."
            )}
          </p>

          <div className="capture-foot">
            <button
              type="button"
              className="capture-side"
              disabled={processingFile}
              onClick={() => fileRef.current?.click()}
            >
              <span>
                <GalleryIcon size={22} />
              </span>
              {processingFile ? "Loading…" : "Gallery"}
            </button>

            <input
              ref={fileRef}
              className="sr-only"
              type="file"
              accept="image/jpeg,image/png,image/webp,image/*"
              onChange={pickFromGallery}
              aria-label="Choose a photo from the gallery"
            />

            <button
              type="button"
              className="capture-shutter"
              aria-label="Take photo"
              disabled={status !== "ready" || processingFile}
              onClick={takePhoto}
            >
              <span />
            </button>

            <button
              type="button"
              className="capture-side"
              onClick={() => onComplete()}
            >
              <span>
                <KeyboardIcon size={22} />
              </span>
              Type it
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
