import { NextResponse, type NextRequest } from "next/server";
import {
  gatewayInfo,
  getAuthContext,
  getStore,
  kigaliDateKey,
  kigaliHour,
  localPhone,
  newId,
} from "@/lib/mock-backend";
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
  if (p.blockedReason) {
    const messages = {
      disabled: "Turn on SMS reminders in settings first.",
      opted_out: "This customer asked not to receive SMS.",
      cooldown: "A reminder was already sent recently. Try again later.",
      invalid_phone: "The customer's phone is not a valid Rwandan mobile number.",
      nothing_owed: "This customer has no outstanding balance.",
    };
    return NextResponse.json(
      {
        message: messages[p.blockedReason],
        reason: p.blockedReason,
        cooldownUntil: p.cooldownUntil ? p.cooldownUntil.toISOString() : null,
      },
      { status: 409 },
    );
  }

  const bucket = `${kigaliDateKey()}-${kigaliHour()}`;
  const key = `${auth.shop.id}:${p.customer.id}:manual:${bucket}:${p.locale}`;
  const store = getStore();
  for (const existing of store.smsMessages.values()) {
    if (existing.idempotencyKey === key) {
      return NextResponse.json(
        { message: "A reminder for this customer is already queued.", reason: "duplicate" },
        { status: 409 },
      );
    }
  }

  const now = new Date().toISOString();
  const message = {
    id: newId(),
    shopId: auth.shop.id,
    customerId: p.customer.id,
    saleIds: p.saleIds,
    to: p.phone,
    body: p.fullBody,
    status: "sent" as const,
    templateKey: "manual" as const,
    createdAt: now,
    sentAt: now,
    deliveredAt: null,
    lastError: null,
    cost: p.cost,
    idempotencyKey: key,
  };
  store.smsMessages.set(message.id, message);
  p.customer.reminderCount += 1;
  p.customer.lastReminderAt = now;

  return NextResponse.json(
    {
      message: {
        id: message.id,
        status: message.status,
        scheduledFor: p.scheduledFor.toISOString(),
        to: localPhone(message.to),
        amount: p.amount,
      },
      gateway: gatewayInfo(),
    },
    { status: 202 },
  );
}
