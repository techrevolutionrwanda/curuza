import { NextResponse, type NextRequest } from "next/server";
import {
  getAuthContext,
  getStore,
  initialsFor,
  numberField,
  serializeProduct,
  stringField,
} from "@/lib/mock-backend";

const MAX_NAME_LENGTH = 120;

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }
  const { id } = await context.params;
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

  const product = store.products.get(id);
  if (!product || product.shopId !== auth.shop.id) {
    return NextResponse.json({ message: "Product not found." }, { status: 404 });
  }

  product.name = name;
  product.initials = initialsFor(name);
  product.categoryId = category.id;
  product.price = Math.trunc(price);
  product.qty = qty;

  return NextResponse.json({ product: serializeProduct(product) });
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }
  const { id } = await context.params;
  const store = getStore();
  const product = store.products.get(id);
  if (!product || product.shopId !== auth.shop.id) {
    return NextResponse.json({ message: "Product not found." }, { status: 404 });
  }
  store.products.delete(id);
  return NextResponse.json({ product: serializeProduct(product) });
}
