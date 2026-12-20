import { NextResponse, type NextRequest } from "next/server";
import { getStore, hashPassword, hashToken, stringField } from "@/lib/mock-backend";

const MAX_PASSWORD_BYTES = 72;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const token = stringField(body?.token);
  const newPassword = typeof body?.newPassword === "string" ? body.newPassword : "";
  const confirmPassword = typeof body?.confirmPassword === "string" ? body.confirmPassword : "";

  if (!token || !newPassword || !confirmPassword) {
    return NextResponse.json(
      { ok: false, message: "Missing required fields." },
      { status: 400 },
    );
  }
  if (newPassword.length < 8 || Buffer.byteLength(newPassword, "utf8") > MAX_PASSWORD_BYTES) {
    return NextResponse.json(
      {
        ok: false,
        message: "New password must be at least 8 characters and no more than 72 bytes.",
      },
      { status: 400 },
    );
  }
  if (newPassword !== confirmPassword) {
    return NextResponse.json(
      { ok: false, message: "New passwords do not match." },
      { status: 400 },
    );
  }

  const store = getStore();
  const tokenDoc = store.resetTokens.get(hashToken(token));
  if (!tokenDoc || tokenDoc.expiresAt < Date.now()) {
    return NextResponse.json(
      { ok: false, message: "Invalid or expired token." },
      { status: 400 },
    );
  }
  if (tokenDoc.usedAt) {
    return NextResponse.json(
      { ok: false, message: "Token already used." },
      { status: 400 },
    );
  }

  const user = store.users.get(tokenDoc.userId);
  if (!user) {
    return NextResponse.json({ ok: false, message: "User not found." }, { status: 400 });
  }
  if (user.status !== "active" && user.status !== "invited") {
    return NextResponse.json(
      { ok: false, message: "Account is not active." },
      { status: 400 },
    );
  }

  user.passwordHash = hashPassword(newPassword);
  user.authVersion += 1;
  user.status = "active";
  tokenDoc.usedAt = Date.now();

  return NextResponse.json({ ok: true, message: "Password reset successfully." });
}
