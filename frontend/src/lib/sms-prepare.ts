import {
  cooldownUntilFor,
  getAuthContext,
  getStore,
  listDebtors,
  localPhone,
  nextAllowedMoment,
  normalizeRwandaPhone,
  renderManualSms,
  type Locale,
} from "@/lib/mock-backend";

export function prepareReminder(
  shop: NonNullable<ReturnType<typeof getAuthContext>>["shop"],
  ownerPhone: string,
  body: Record<string, unknown>,
) {
  const saleIds = Array.isArray(body?.saleIds)
    ? body.saleIds.filter((id): id is string => typeof id === "string")
    : [];
  const customerId = typeof body?.customerId === "string" ? body.customerId : "";
  const locale: Locale | undefined =
    body?.locale === "en" || body?.locale === "rw" ? body.locale : undefined;

  const debtors = listDebtors(shop.id);
  let found = null;
  if (saleIds.length > 0) {
    const firstSale = getStore().sales.get(saleIds[0]);
    if (firstSale && firstSale.shopId === shop.id && firstSale.customerId) {
      found = debtors.find((d) => d.customer.id === firstSale.customerId) ?? null;
    }
    if (!found) {
      found = debtors.find((d) => d.sales.some((s) => saleIds.includes(s.id))) ?? null;
    }
  } else if (customerId) {
    found = debtors.find((d) => d.customer.id === customerId) ?? null;
  } else {
    return { error: "Choose a debtor or a sale to remind.", status: 400 as const };
  }

  if (!found) {
    return { error: "Customer not found.", status: 404 as const };
  }

  const chosenLocale: Locale = locale ?? found.customer.locale ?? "rw";
  const phone = normalizeRwandaPhone(found.customer.phone);
  const shopPhone = localPhone(normalizeRwandaPhone(ownerPhone) ?? ownerPhone);
  const rendered = renderManualSms(chosenLocale, {
    customer: found.customer.name || found.customer.phone,
    shop: shop.name,
    amount: found.amount,
    phone: shopPhone,
  });

  const cooldown = cooldownUntilFor(found.customer, shop.smsCooldownHours);
  let blockedReason: "disabled" | "opted_out" | "cooldown" | "invalid_phone" | "nothing_owed" | null = null;
  if (!shop.smsReminders) blockedReason = "disabled";
  else if (found.customer.smsOptOut) blockedReason = "opted_out";
  else if (!phone) blockedReason = "invalid_phone";
  else if (found.amount <= 0) blockedReason = "nothing_owed";
  else if (cooldown) blockedReason = "cooldown";

  return {
    prepared: {
      customer: found.customer,
      saleIds: found.sales.map((s) => s.id),
      amount: found.amount,
      locale: chosenLocale,
      phone: phone ?? found.customer.phone,
      blockedReason,
      cooldownUntil: cooldown,
      scheduledFor: nextAllowedMoment(new Date(), shop),
      ...rendered,
    },
  };
}
