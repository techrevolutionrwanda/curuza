import { NextResponse, type NextRequest } from "next/server";
import {
  addDaysToKey,
  ensureCustomer,
  getAuthContext,
  getStore,
  integerField,
  kigaliDateAt,
  kigaliDateKey,
  newId,
  normalizeRwandaPhone,
  serializeSale,
  stringField,
  type MockSale,
  type SalePaymentMethod,
} from "@/lib/mock-backend";

export async function GET(req: NextRequest) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }
  const sales = [...getStore().sales.values()]
    .filter((s) => s.shopId === auth.shop.id)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return NextResponse.json({ sales: sales.map(serializeSale) });
}

export async function POST(req: NextRequest) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const paymentMethod = stringField(body?.paymentMethod) as SalePaymentMethod;
  if (!["cash", "partial", "credit"].includes(paymentMethod)) {
    return NextResponse.json({ message: "Choose a valid payment method." }, { status: 400 });
  }
  if (!Array.isArray(body?.items) || body.items.length === 0) {
    return NextResponse.json({ message: "Add at least one product to the sale." }, { status: 400 });
  }

  const store = getStore();
  const quantities = new Map<string, number>();
  for (const item of body.items as Array<{ productId?: unknown; quantity?: unknown }>) {
    const productId = stringField(item?.productId);
    if (!productId) {
      return NextResponse.json({ message: "Choose a valid product." }, { status: 400 });
    }
    const quantity = integerField(item?.quantity);
    if (quantity === null || quantity <= 0) {
      return NextResponse.json(
        { message: "Product quantities must be positive whole numbers." },
        { status: 400 },
      );
    }
    quantities.set(productId, (quantities.get(productId) ?? 0) + quantity);
  }

  const resolvedProducts = [];
  for (const [productId, quantity] of quantities.entries()) {
    const product = store.products.get(productId);
    if (!product || product.shopId !== auth.shop.id) {
      return NextResponse.json(
        { message: "One or more products are not available in this shop." },
        { status: 400 },
      );
    }
    if (product.qty < quantity) {
      return NextResponse.json(
        { message: `Not enough stock for ${product.name}.` },
        { status: 409 },
      );
    }
    resolvedProducts.push({ product, quantity });
  }

  const items = resolvedProducts.map(({ product, quantity }) => ({
    productId: product.id,
    name: product.name,
    categoryId: product.categoryId,
    price: product.price,
    quantity,
  }));
  const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  if (!Number.isSafeInteger(total) || total <= 0) {
    return NextResponse.json({ message: "The sale total is invalid." }, { status: 400 });
  }

  const paidInput = integerField(body?.paid);
  const paid = paymentMethod === "cash" ? total : paymentMethod === "credit" ? 0 : paidInput;
  if (
    paid === null ||
    paid < 0 ||
    paid > total ||
    (paymentMethod === "partial" && (paid === 0 || paid === total))
  ) {
    return NextResponse.json(
      { message: "Enter a valid amount received for this sale." },
      { status: 400 },
    );
  }

  const owed = total - paid;
  const customerName = stringField(body?.customerName);
  const customerPhoneInput = stringField(body?.customerPhone);
  const customerPhone = customerPhoneInput ? normalizeRwandaPhone(customerPhoneInput) : null;

  if (owed > 0 && (!customerName || !customerPhone)) {
    return NextResponse.json(
      {
        message:
          "Enter the customer's name and a valid Rwandan mobile number for an unpaid balance.",
      },
      { status: 400 },
    );
  }
  if (customerPhoneInput && !customerPhone) {
    return NextResponse.json(
      { message: "Enter a valid Rwandan mobile number, for example 0788123456." },
      { status: 400 },
    );
  }
  if (customerName.length > 120) {
    return NextResponse.json({ message: "Enter a shorter customer name." }, { status: 400 });
  }

  let dueDate: string | null = null;
  if (owed > 0) {
    if (typeof body?.dueDate === "string" && body.dueDate.trim() !== "") {
      const parsed = new Date(body.dueDate);
      if (Number.isNaN(parsed.getTime())) {
        return NextResponse.json({ message: "Enter a valid due date." }, { status: 400 });
      }
      dueDate = parsed.toISOString();
    } else {
      dueDate = kigaliDateAt(addDaysToKey(kigaliDateKey(), 14), 12).toISOString();
    }
  }

  let customerId: string | null = null;
  if (customerPhone) {
    customerId = ensureCustomer(auth.shop.id, customerPhone, customerName, auth.user.locale).id;
  }

  for (const { product, quantity } of resolvedProducts) {
    product.qty -= quantity;
  }

  const sale: MockSale = {
    id: newId(),
    shopId: auth.shop.id,
    items,
    customerId,
    customerName,
    customerPhone: customerPhone ?? "",
    paymentMethod,
    total,
    paid,
    owed,
    dueDate,
    createdAt: new Date().toISOString(),
  };
  store.sales.set(sale.id, sale);

  return NextResponse.json({ sale: serializeSale(sale) }, { status: 201 });
}
