import { NextResponse, type NextRequest } from "next/server";
import {
  cooldownUntilFor,
  gatewayInfo,
  getAuthContext,
  getStore,
  kigaliDateKey,
  kigaliHour,
  listDebtors,
  localPhone,
  newId,
  normalizeRwandaPhone,
  renderManualSms,
} from "@/lib/mock-backend";

export async function POST(req: NextRequest) {
  const auth = getAuthContext(req);
  if (!auth) {
    return NextResponse.json({ message: "You are not logged in." }, { status: 401 });
  }
  if (!auth.shop.smsReminders) {
    return NextResponse.json(
      { message: "Turn on SMS reminders in settings first." },
      { status: 409 },
    );
  }

  const debtors = listDebtors(auth.shop.id);
  const bucket = `${kigaliDateKey()}-${kigaliHour()}`;
  const reasons: Record<string, number> = {};
  let queued = 0;
  const store = getStore();
  const shopPhone = localPhone(normalizeRwandaPhone(auth.user.phone) ?? auth.user.phone);
  const now = new Date().toISOString();

  for (const debtor of debtors) {
    const skip = (reason: string) => {
      reasons[reason] = (reasons[reason] ?? 0) + 1;
    };
    if (debtor.customer.smsOptOut) {
      skip("opted_out");
      continue;
    }
    const phone = normalizeRwandaPhone(debtor.customer.phone);
    if (!phone) {
      skip("invalid_phone");
      continue;
    }
    if (debtor.amount <= 0) {
      skip("nothing_owed");
      continue;
    }
    if (cooldownUntilFor(debtor.customer, auth.shop.smsCooldownHours)) {
      skip("cooldown");
      continue;
    }
    if (queued >= 200) {
      skip("batch_limit");
      continue;
    }

    const locale = debtor.customer.locale ?? "rw";
    const key = `${auth.shop.id}:${debtor.customer.id}:manual:${bucket}:${locale}`;
    const duplicate = [...store.smsMessages.values()].some((m) => m.idempotencyKey === key);
    if (duplicate) {
      skip("duplicate");
      continue;
    }

    const rendered = renderManualSms(locale, {
      customer: debtor.customer.name || debtor.customer.phone,
      shop: auth.shop.name,
      amount: debtor.amount,
      phone: shopPhone,
    });
    const message = {
      id: newId(),
      shopId: auth.shop.id,
      customerId: debtor.customer.id,
      saleIds: debtor.sales.map((s) => s.id),
      to: phone,
      body: rendered.fullBody,
      status: "sent" as const,
      templateKey: "manual" as const,
      createdAt: now,
      sentAt: now,
      deliveredAt: null,
      lastError: null,
      cost: rendered.cost,
      idempotencyKey: key,
    };
    store.smsMessages.set(message.id, message);
    debtor.customer.reminderCount += 1;
    debtor.customer.lastReminderAt = now;
    queued += 1;
  }

  return NextResponse.json(
    {
      queued,
      skipped: Object.values(reasons).reduce((a, b) => a + b, 0),
      reasons,
      gateway: gatewayInfo(),
    },
    { status: 202 },
  );
}
