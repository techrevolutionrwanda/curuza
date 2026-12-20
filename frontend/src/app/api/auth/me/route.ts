import { NextResponse, type NextRequest } from "next/server";
import {
  EMAIL_PATTERN,
  clearSessionCookie,
  getAuthContext,
  getStore,
  serializeShop,
  serializeUser,
  stringField,
} from "@/lib/mock-backend";

export async function GET(req: NextRequest) {
  const auth = getAuthContext(req);
  if (!auth) {
    const res = NextResponse.json(
      { ok: false, message: "You are not logged in." },
      { status: 401 },
    );
    clearSessionCookie(req, res);
    return res;
  }
  return NextResponse.json({
    ok: true,
    user: serializeUser(auth.user, auth.shop),
    shop: serializeShop(auth.shop),
  });
}

export async function PATCH(req: NextRequest) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json(
      { ok: false, message: "You are not logged in." },
      { status: 401 },
    );
  }

  const body = await req.json().catch(() => null);
  const username = stringField(body?.username);
  const businessName = stringField(body?.businessName);
  const email = stringField(body?.email).toLowerCase();
  const phone = stringField(body?.phone).replace(/[\s()-]/g, "");

  if (!username || !phone) {
    return NextResponse.json(
      { ok: false, message: "Complete the required profile fields." },
      { status: 400 },
    );
  }
  if (username.length > 120 || businessName.length > 120 || phone.length > 30) {
    return NextResponse.json(
      { ok: false, message: "One or more fields are too long." },
      { status: 400 },
    );
  }
  if (email && (email.length > 254 || !EMAIL_PATTERN.test(email))) {
    return NextResponse.json(
      { ok: false, message: "Please enter a valid email address." },
      { status: 400 },
    );
  }

  const store = getStore();
  for (const other of store.users.values()) {
    if (other.id === auth.user.id) continue;
    if (other.username === username || other.phone === phone || (email && other.email === email)) {
      return NextResponse.json(
        { ok: false, message: "That name, email, or phone is already used by another account." },
        { status: 409 },
      );
    }
  }

  auth.user.username = username;
  auth.user.email = email || undefined;
  auth.user.phone = phone;
  if (businessName) auth.shop.name = businessName;

  return NextResponse.json({
    ok: true,
    user: serializeUser(auth.user, auth.shop),
    shop: serializeShop(auth.shop),
  });
}
