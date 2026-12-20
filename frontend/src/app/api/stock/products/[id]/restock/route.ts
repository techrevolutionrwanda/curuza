import { NextResponse, type NextRequest } from "next/server";
import { getAuthContext, getStore, numberField, serializeProduct } from "@/lib/mock-backend";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }
  const { id } = await context.params;
  const body = await req.json().catch(() => null);
  const amount = numberField(body?.amount);
  if (amount === null || amount <= 0 || !Number.isSafeInteger(amount)) {
    return NextResponse.json(
      { message: "Restock amount must be a positive whole number." },
      { status: 400 },
    );
  }

  const product = getStore().products.get(id);
  if (!product || product.shopId !== auth.shop.id) {
    return NextResponse.json({ message: "Product not found." }, { status: 404 });
  }

  product.qty += amount;
  return NextResponse.json({ product: serializeProduct(product) });
}
