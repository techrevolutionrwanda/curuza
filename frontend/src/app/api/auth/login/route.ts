import { NextResponse, type NextRequest } from "next/server";
import {
  createSession,
  getStore,
  serializeShop,
  serializeUser,
  setSessionCookie,
  stringField,
  verifyPassword,
} from "@/lib/mock-backend";

const MAX_PASSWORD_BYTES = 72;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const identifier = stringField(body?.identifier);
  const password = typeof body?.password === "string" ? body.password : "";

  if (!identifier || !password || Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
    return NextResponse.json(
      { ok: false, message: "Enter your phone or email and password." },
      { status: 400 },
    );
  }

  const normalizedPhone = identifier.replace(/[\s()-]/g, "");
  const normalizedEmail = identifier.toLowerCase();
  const store = getStore();
  let matched = null;
  for (const user of store.users.values()) {
    if (user.phone === normalizedPhone || (user.email && user.email === normalizedEmail)) {
      matched = user;
      break;
    }
  }

  if (!matched) {
    return NextResponse.json(
      { ok: false, message: "Phone/email or password is incorrect." },
      { status: 401 },
    );
  }
  if (matched.status !== "active") {
    return NextResponse.json(
      { ok: false, message: "Your account has been disabled. Please contact support." },
      { status: 401 },
    );
  }
  if (!verifyPassword(password, matched.passwordHash)) {
    return NextResponse.json(
      { ok: false, message: "Phone/email or password is incorrect." },
      { status: 401 },
    );
  }

  const shop = store.shops.get(matched.shopId);
  if (!shop) {
    return NextResponse.json({ ok: false, message: "Shop not found." }, { status: 404 });
  }

  const token = createSession(matched);
  const res = NextResponse.json({
    ok: true,
    user: serializeUser(matched, shop),
    shop: serializeShop(shop),
  });
  setSessionCookie(req, res, token);
  return res;
}
