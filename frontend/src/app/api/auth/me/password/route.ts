import { NextResponse, type NextRequest } from "next/server";
import { getAuthContext, hashPassword, verifyPassword } from "@/lib/mock-backend";

const MAX_PASSWORD_BYTES = 72;

export async function PATCH(req: NextRequest) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json(
      { ok: false, message: "You are not logged in." },
      { status: 401 },
    );
  }

  const body = await req.json().catch(() => null);
  const currentPassword = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  const newPassword = typeof body?.newPassword === "string" ? body.newPassword : "";
  const confirmPassword = typeof body?.confirmPassword === "string" ? body.confirmPassword : "";

  if (!currentPassword || !newPassword || !confirmPassword) {
    return NextResponse.json(
      { ok: false, message: "Enter current and new password." },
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
  if (!verifyPassword(currentPassword, auth.user.passwordHash)) {
    return NextResponse.json(
      { ok: false, message: "Current password is incorrect." },
      { status: 400 },
    );
  }

  auth.user.passwordHash = hashPassword(newPassword);
  auth.user.authVersion += 1;

  return NextResponse.json({
    ok: true,
    message: "Password updated successfully.",
  });
}
