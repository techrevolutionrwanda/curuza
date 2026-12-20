import { NextResponse, type NextRequest } from "next/server";
import {
  getAuthContext,
  getStore,
  integerField,
  serializeSale,
} from "@/lib/mock-backend";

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
  const amount = integerField(body?.amount);
  if (amount === null || amount <= 0) {
    return NextResponse.json(
      { message: "Payment must be a positive whole number." },
      { status: 400 },
    );
  }

  const store = getStore();
  const sale = store.sales.get(id);
  if (!sale || sale.shopId !== auth.shop.id) {
    return NextResponse.json({ message: "Sale not found." }, { status: 404 });
  }
  if (amount > sale.owed) {
    return NextResponse.json(
      { message: "Payment exceeds the outstanding balance." },
      { status: 400 },
    );
  }

  sale.paid += amount;
  sale.owed -= amount;

  if (sale.owed === 0 && sale.customerId) {
    const customer = store.customers.get(sale.customerId);
    if (customer) {
      customer.reminderCount = 0;
      customer.lastReminderAt = null;
    }
    for (const msg of store.smsMessages.values()) {
      if (msg.shopId === auth.shop.id && msg.customerId === sale.customerId && msg.status === "queued") {
        msg.status = "cancelled";
        msg.lastError = "Balance settled.";
      }
    }
  }

  return NextResponse.json({ sale: serializeSale(sale) });
}
