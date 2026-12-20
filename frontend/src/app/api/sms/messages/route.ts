import { NextResponse, type NextRequest } from "next/server";
import { getAuthContext, getStore, localPhone } from "@/lib/mock-backend";

export async function GET(req: NextRequest) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }

  const customerId = req.nextUrl.searchParams.get("customerId") ?? "";
  const saleId = req.nextUrl.searchParams.get("saleId") ?? "";

  const messages = [...getStore().smsMessages.values()]
    .filter((m) => {
      if (m.shopId !== auth.shop.id) return false;
      if (customerId && m.customerId !== customerId) return false;
      if (saleId && !m.saleIds.includes(saleId)) return false;
      return true;
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, 50);

  return NextResponse.json({
    messages: messages.map((m) => ({
      id: m.id,
      to: localPhone(m.to),
      body: m.body,
      status: m.status,
      templateKey: m.templateKey,
      createdAt: m.createdAt,
      sentAt: m.sentAt,
      deliveredAt: m.deliveredAt,
      lastError: m.lastError,
      cost: m.cost,
    })),
  });
}
