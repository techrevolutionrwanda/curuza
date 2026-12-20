import { NextResponse, type NextRequest } from "next/server";
import {
  EMAIL_PATTERN,
  createSession,
  getStore,
  hashPassword,
  newId,
  serializeShop,
  serializeUser,
  setSessionCookie,
  stringField,
  type MockShop,
  type MockUser,
} from "@/lib/mock-backend";

const MAX_PASSWORD_BYTES = 72;

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const username = stringField(body?.username);
  const businessName = stringField(body?.businessName) || username;
  const email = stringField(body?.email).toLowerCase();
  const phone = stringField(body?.phone).replace(/[\s()-]/g, "");
  const password = typeof body?.password === "string" ? body.password : "";

  if (!username || !phone || !password) {
    return NextResponse.json(
      { ok: false, message: "Please complete all required fields." },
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
  if (password.length < 8 || Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
    return NextResponse.json(
      {
        ok: false,
        message: "Password must be at least 8 characters and no more than 72 bytes.",
      },
      { status: 400 },
    );
  }

  const store = getStore();
  for (const existing of store.users.values()) {
    if (existing.username === username || existing.phone === phone) {
      return NextResponse.json(
        { ok: false, message: "An account with that name or phone already exists." },
        { status: 409 },
      );
    }
    if (email && existing.email === email) {
      return NextResponse.json(
        { ok: false, message: "An account with that email already exists." },
        { status: 409 },
      );
    }
  }

  const shopId = newId();
  const userId = newId();
  const now = new Date().toISOString();

  const shop: MockShop = {
    id: shopId,
    ownerId: userId,
    name: businessName,
    currency: "RWF",
    smsReminders: false,
    smsSendHour: 9,
    smsQuietStart: 7,
    smsQuietEnd: 21,
    smsCooldownHours: 24,
    cloudBackup: true,
    lastBackupAt: null,
    createdAt: now,
  };

  const user: MockUser = {
    id: userId,
    shopId,
    username,
    email: email || undefined,
    passwordHash: hashPassword(password),
    phone,
    role: "owner",
    locale: "rw",
    status: "active",
    authVersion: 0,
    createdAt: now,
  };

  store.shops.set(shopId, shop);
  store.users.set(userId, user);

  const token = createSession(user);
  const res = NextResponse.json(
    { ok: true, user: serializeUser(user, shop), shop: serializeShop(shop) },
    { status: 201 },
  );
  setSessionCookie(req, res, token);
  return res;
}
