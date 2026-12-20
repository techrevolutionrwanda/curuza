import { NextResponse, type NextRequest } from "next/server";
import { getAuthContext, serializeShop, serializeUser, stringField } from "@/lib/mock-backend";

export async function PATCH(req: NextRequest) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json(
      { ok: false, message: "You are not logged in." },
      { status: 401 },
    );
  }

  const body = await req.json().catch(() => null);
  const locale = stringField(body?.locale);
  if (locale !== "rw" && locale !== "en") {
    return NextResponse.json({ ok: false, message: "Invalid locale." }, { status: 400 });
  }

  auth.user.locale = locale;
  return NextResponse.json({
    ok: true,
    user: serializeUser(auth.user, auth.shop),
    shop: serializeShop(auth.shop),
  });
}
