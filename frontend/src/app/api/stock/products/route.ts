import { NextResponse, type NextRequest } from "next/server";
import {
  getAuthContext,
  getStore,
  initialsFor,
  newId,
  numberField,
  serializeProduct,
  stringField,
} from "@/lib/mock-backend";

const MAX_NAME_LENGTH = 120;

export async function GET(req: NextRequest) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }
  const products = [...getStore().products.values()]
    .filter((p) => p.shopId === auth.shop.id)
    .sort((a, b) => b.createdAt - a.createdAt);
  return NextResponse.json({ products: products.map(serializeProduct) });
}

export async function POST(req: NextRequest) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const name = stringField(body?.name);
  const categoryId = stringField(body?.category);
  const price = numberField(body?.price);
  const qty = numberField(body?.qty);

  if (!name) {
    return NextResponse.json({ message: "Product name is required." }, { status: 400 });
  }
  if (name.length > MAX_NAME_LENGTH) {
    return NextResponse.json({ message: "Product name is too long." }, { status: 400 });
  }
  if (price === null || price < 0 || !Number.isSafeInteger(Math.trunc(price))) {
    return NextResponse.json(
      { message: "Price must be a valid non-negative number." },
      { status: 400 },
    );
  }
  if (qty === null || qty < 0 || !Number.isSafeInteger(qty)) {
    return NextResponse.json(
      { message: "Quantity must be a non-negative whole number." },
      { status: 400 },
    );
  }

  const store = getStore();
  const category = store.categories.get(categoryId);
  if (!category || category.shopId !== auth.shop.id) {
    return NextResponse.json(
      { message: "Choose a category that belongs to your shop." },
      { status: 400 },
    );
  }

  const product = {
    id: newId(),
    shopId: auth.shop.id,
    name,
    initials: initialsFor(name),
    categoryId: category.id,
    price: Math.trunc(price),
    qty,
    createdAt: Date.now(),
  };
  store.products.set(product.id, product);
  return NextResponse.json({ product: serializeProduct(product) }, { status: 201 });
}
