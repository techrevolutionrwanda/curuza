import "server-only";

import { GoogleGenAI } from "@google/genai";

export const GEMINI_DOCUMENT_MODEL = "gemini-helium";

let cachedClient: GoogleGenAI | null = null;
let cachedKey: string | null = null;

/**
 * Returns a module-scoped GoogleGenAI client configured for server-side calls.
 * Re-creates only if GEMINI_API_KEY changed across env reloads.
 */
export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiConfigError(
      "Document scanning is unavailable because GEMINI_API_KEY is not configured on the server.",
    );
  }
  if (!cachedClient || cachedKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
    cachedKey = apiKey;
  }
  return cachedClient;
}

export class GeminiConfigError extends Error {
  readonly status = 503;
  constructor(message: string) {
    super(message);
    this.name = "GeminiConfigError";
  }
}

export type MappedGeminiError = {
  status: number;
  message: string;
};

/**
 * Converts upstream @google/genai errors into safe HTTP responses without
 * exposing secrets, headers, or raw stack traces.
 */
export function mapGeminiError(error: unknown): MappedGeminiError {
  if (error instanceof GeminiConfigError) {
    return { status: error.status, message: error.message };
  }

  const rawStatus =
    typeof error === "object" && error !== null && "status" in error
      ? Number((error as { status: unknown }).status)
      : Number.NaN;
  const rawMessage =
    error instanceof Error ? error.message : typeof error === "string" ? error : "";

  if (rawStatus === 400 && /API_KEY_INVALID|api key/i.test(rawMessage)) {
    return {
      status: 502,
      message: "The server's Gemini API key was rejected. Check GEMINI_API_KEY in Settings > Secrets.",
    };
  }
  if (rawStatus === 403 || /PERMISSION_DENIED/i.test(rawMessage)) {
    return {
      status: 502,
      message: "The server's Gemini API key does not have permission for this model.",
    };
  }
  if (rawStatus === 404 || /NOT_FOUND/i.test(rawMessage)) {
    return {
      status: 502,
      message: `The configured Gemini model (${GEMINI_DOCUMENT_MODEL}) was not found.`,
    };
  }
  if (rawStatus === 429 || /RESOURCE_EXHAUSTED|quota|rate/i.test(rawMessage)) {
    return {
      status: 429,
      message: "The document scanner is temporarily rate-limited. Please try again in a moment.",
    };
  }
  if (rawStatus === 400) {
    return {
      status: 400,
      message: "The image could not be processed. Try a clearer JPG, PNG, or WebP photo.",
    };
  }

  return {
    status: 502,
    message: "Unable to read the document right now. Please try again.",
  };
}
