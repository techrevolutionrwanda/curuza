import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getStore, hashToken, stringField } from "@/lib/mock-backend";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const identifier = stringField(body?.identifier);
  if (!identifier) {
    return NextResponse.json(
      { ok: false, message: "Enter your phone or email." },
      { status: 400 },
    );
  }

  const identifierNorm = identifier.replace(/[\s()-]/g, "");
  const emailNorm = stringField(body?.email).toLowerCase();
  const store = getStore();
  let matched = null;
  for (const user of store.users.values()) {
    if (
      user.phone === identifierNorm ||
      (emailNorm && user.email === emailNorm) ||
      (user.email && user.email === identifier.toLowerCase())
    ) {
      matched = user;
      break;
    }
  }

  if (matched) {
    const token = crypto.randomBytes(48).toString("base64url");
    const tokenHash = hashToken(token);
    store.resetTokens.set(tokenHash, {
      userId: matched.id,
      tokenHash,
      expiresAt: Date.now() + 60 * 60 * 1000,
      usedAt: null,
    });
    console.log(`[dev] Reset link for ${matched.email || matched.phone}: /reset-password?token=${token}`);
  }

  return new NextResponse(null, { status: 204 });
}
