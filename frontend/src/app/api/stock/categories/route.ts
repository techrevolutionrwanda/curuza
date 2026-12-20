import { NextResponse, type NextRequest } from "next/server";
import {
  getAuthContext,
  getStore,
  newId,
  serializeCategory,
  stringField,
} from "@/lib/mock-backend";

const MAX_NAME_LENGTH = 120;

export async function GET(req: NextRequest) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }
  const categories = [...getStore().categories.values()]
    .filter((c) => c.shopId === auth.shop.id)
    .sort((a, b) => a.createdAt - b.createdAt);
  return NextResponse.json({ categories: categories.map(serializeCategory) });
}

export async function POST(req: NextRequest) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const rw = stringField(body?.nameRw);
  const en = stringField(body?.nameEn);

  if (!rw) {
    return NextResponse.json(
      { message: "The Kinyarwanda category name is required." },
      { status: 400 },
    );
  }
  if (!en) {
    return NextResponse.json(
      { message: "The English category name is required." },
      { status: 400 },
    );
  }
  if (rw.length > MAX_NAME_LENGTH || en.length > MAX_NAME_LENGTH) {
    return NextResponse.json(
      { message: "One or more category names are too long." },
      { status: 400 },
    );
  }

  const store = getStore();
  for (const existing of store.categories.values()) {
    if (existing.shopId === auth.shop.id && existing.rw === rw) {
      return NextResponse.json(
        { message: "A category with that name already exists." },
        { status: 409 },
      );
    }
  }

  const category = {
    id: newId(),
    shopId: auth.shop.id,
    rw,
    en,
    createdAt: Date.now(),
  };
  store.categories.set(category.id, category);
  return NextResponse.json({ category: serializeCategory(category) }, { status: 201 });
}
