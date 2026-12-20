import { NextResponse, type NextRequest } from "next/server";
import { CURRENCIES, getAuthContext, type ShopCurrency } from "@/lib/mock-backend";

function serialize(shop: {
  currency: ShopCurrency;
  smsReminders: boolean;
  cloudBackup: boolean;
  lastBackupAt: string | null;
}, locale: string) {
  return {
    locale,
    shop: {
      currency: shop.currency,
      smsReminders: shop.smsReminders,
      cloudBackup: shop.cloudBackup,
      lastBackupAt: shop.lastBackupAt,
    },
  };
}

export async function GET(req: NextRequest) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }
  return NextResponse.json(serialize(auth.shop, auth.user.locale));
}

export async function PATCH(req: NextRequest) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  if ("currency" in body) {
    if (!CURRENCIES.includes(body.currency)) {
      return NextResponse.json({ message: "Choose a supported currency." }, { status: 400 });
    }
    auth.shop.currency = body.currency;
  }
  if ("smsReminders" in body) {
    if (typeof body.smsReminders !== "boolean") {
      return NextResponse.json(
        { message: "SMS reminder setting must be true or false." },
        { status: 400 },
      );
    }
    auth.shop.smsReminders = body.smsReminders;
  }
  if ("cloudBackup" in body) {
    if (typeof body.cloudBackup !== "boolean") {
      return NextResponse.json(
        { message: "Cloud backup setting must be true or false." },
        { status: 400 },
      );
    }
    auth.shop.cloudBackup = body.cloudBackup;
    if (body.cloudBackup) {
      auth.shop.lastBackupAt = new Date().toISOString();
    }
  }
  if ("locale" in body) {
    if (body.locale !== "rw" && body.locale !== "en") {
      return NextResponse.json({ message: "Choose a supported language." }, { status: 400 });
    }
    auth.user.locale = body.locale;
  }

  return NextResponse.json(serialize(auth.shop, auth.user.locale));
}
