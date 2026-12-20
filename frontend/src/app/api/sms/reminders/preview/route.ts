import { NextResponse, type NextRequest } from "next/server";
import { gatewayInfo, getAuthContext, localPhone } from "@/lib/mock-backend";
import { prepareReminder } from "@/lib/sms-prepare";

export async function POST(req: NextRequest) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const result = prepareReminder(auth.shop, auth.user.phone, body);
  if ("error" in result) {
    return NextResponse.json({ message: result.error }, { status: result.status });
  }
  const p = result.prepared;
  return NextResponse.json({
    preview: {
      customerId: p.customer.id,
      customerName: p.customer.name || localPhone(p.phone),
      phone: localPhone(p.phone),
      amount: p.amount,
      locale: p.locale,
      body: p.body,
      fullBody: p.fullBody,
      totalLength: p.totalLength,
      maxLength: p.maxLength,
      segments: p.segments,
      cost: p.cost,
      overBudget: p.overBudget,
      canSend: p.blockedReason === null,
      blockedReason: p.blockedReason,
      cooldownUntil: p.cooldownUntil ? p.cooldownUntil.toISOString() : null,
      scheduledFor: p.scheduledFor.toISOString(),
    },
    gateway: gatewayInfo(),
  });
}
