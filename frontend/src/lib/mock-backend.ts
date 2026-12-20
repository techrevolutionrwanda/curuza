import crypto from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/session";

export type ShopCurrency = "RWF" | "USD" | "EUR" | "KES";
export type Locale = "rw" | "en";
export type SalePaymentMethod = "cash" | "partial" | "credit";

export interface MockShop {
  id: string;
  name: string;
  ownerId: string;
  currency: ShopCurrency;
  smsReminders: boolean;
  smsSendHour: number;
  smsQuietStart: number;
  smsQuietEnd: number;
  smsCooldownHours: number;
  cloudBackup: boolean;
  lastBackupAt: string | null;
  createdAt: string;
}

export interface MockUser {
  id: string;
  shopId: string;
  username: string;
  email?: string;
  passwordHash: string;
  phone: string;
  role: "owner" | "manager" | "staff";
  locale: Locale;
  status: "active" | "invited" | "disabled";
  authVersion: number;
  createdAt: string;
}

export interface MockSession {
  token: string;
  userId: string;
  authVersion: number;
  expiresAt: number;
}

export interface MockCategory {
  id: string;
  shopId: string;
  rw: string;
  en: string;
  createdAt: number;
}

export interface MockProduct {
  id: string;
  shopId: string;
  name: string;
  initials: string;
  categoryId: string;
  price: number;
  qty: number;
  createdAt: number;
}

export interface MockCustomer {
  id: string;
  shopId: string;
  phone: string;
  name: string;
  locale: Locale;
  smsOptOut: boolean;
  reminderCount: number;
  lastReminderAt: string | null;
}

export interface MockSaleItem {
  productId: string;
  name: string;
  categoryId: string;
  price: number;
  quantity: number;
}

export interface MockSale {
  id: string;
  shopId: string;
  items: MockSaleItem[];
  customerId: string | null;
  customerName: string;
  customerPhone: string;
  paymentMethod: SalePaymentMethod;
  total: number;
  paid: number;
  owed: number;
  dueDate: string | null;
  createdAt: string;
}

export interface MockSmsMessage {
  id: string;
  shopId: string;
  customerId: string;
  saleIds: string[];
  to: string;
  body: string;
  status: "queued" | "sent" | "delivered" | "failed" | "cancelled";
  templateKey: "manual" | "due_soon" | "due_today" | "overdue" | "payment_received";
  createdAt: string;
  sentAt: string | null;
  deliveredAt: string | null;
  lastError: string | null;
  cost: number | null;
  idempotencyKey: string;
}

export interface MockResetToken {
  userId: string;
  tokenHash: string;
  expiresAt: number;
  usedAt: number | null;
}

interface MockStore {
  shops: Map<string, MockShop>;
  users: Map<string, MockUser>;
  sessions: Map<string, MockSession>;
  categories: Map<string, MockCategory>;
  products: Map<string, MockProduct>;
  customers: Map<string, MockCustomer>;
  sales: Map<string, MockSale>;
  smsMessages: Map<string, MockSmsMessage>;
  resetTokens: Map<string, MockResetToken>;
}

const globalForStore = globalThis as typeof globalThis & {
  __curuzaMockStore?: MockStore;
};

export function getStore(): MockStore {
  if (!globalForStore.__curuzaMockStore) {
    globalForStore.__curuzaMockStore = {
      shops: new Map(),
      users: new Map(),
      sessions: new Map(),
      categories: new Map(),
      products: new Map(),
      customers: new Map(),
      sales: new Map(),
      smsMessages: new Map(),
      resetTokens: new Map(),
    };
  }
  return globalForStore.__curuzaMockStore;
}

export const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const CURRENCIES: ShopCurrency[] = ["RWF", "USD", "EUR", "KES"];
export const BRAND_SUFFIX = "\n\nPowered by SMSConnect: https://smsconnect.tech";
export const MAX_SMS_LENGTH = 160;
const KIGALI_OFFSET_MS = 2 * 60 * 60 * 1000;
const RW_MOBILE = /^2507[2389]\d{7}$/;

export function newId(): string {
  return crypto.randomBytes(12).toString("hex");
}

export function stringField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function integerField(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) ? value : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

export function numberField(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, key] = stored.split(":");
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const keyBuf = Buffer.from(key, "hex");
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase();
}

export function normalizeRwandaPhone(input: string | null | undefined): string | null {
  if (!input) return null;
  let digits = input.trim().replace(/[\s().-]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (/^0\d{9}$/.test(digits)) {
    digits = `250${digits.slice(1)}`;
  } else if (/^7[2389]\d{7}$/.test(digits)) {
    digits = `250${digits}`;
  }
  return RW_MOBILE.test(digits) ? digits : null;
}

export function localPhone(msisdn: string): string {
  return msisdn.startsWith("250") ? `0${msisdn.slice(3)}` : msisdn;
}

export function kigaliDateKey(date: Date = new Date()): string {
  return new Date(date.getTime() + KIGALI_OFFSET_MS).toISOString().slice(0, 10);
}

export function kigaliHour(date: Date = new Date()): number {
  return new Date(date.getTime() + KIGALI_OFFSET_MS).getUTCHours();
}

export function addDaysToKey(key: string, days: number): string {
  const [year, month, day] = key.split("-").map(Number);
  const base = new Date(Date.UTC(year, month - 1, day));
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().slice(0, 10);
}

export function kigaliDateAt(dateKey: string, hour: number): Date {
  const [year, month, day] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, hour) - KIGALI_OFFSET_MS);
}

export function nextAllowedMoment(from: Date, shop: MockShop): Date {
  const key = kigaliDateKey(from);
  const hour = kigaliHour(from);
  if (hour < shop.smsQuietStart) return kigaliDateAt(key, shop.smsQuietStart);
  if (hour >= shop.smsQuietEnd) return kigaliDateAt(addDaysToKey(key, 1), shop.smsQuietStart);
  return from;
}

export function isHttpsRequest(req: NextRequest): boolean {
  const proto = req.headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0].trim() === "https";
  return req.url.startsWith("https://");
}

export function setSessionCookie(req: NextRequest, res: NextResponse, token: string): void {
  const secure = isHttpsRequest(req);
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: secure ? "none" : "lax",
    secure,
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

export function clearSessionCookie(req: NextRequest, res: NextResponse): void {
  const secure = isHttpsRequest(req);
  res.cookies.set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: secure ? "none" : "lax",
    secure,
    path: "/",
    maxAge: 0,
  });
}

export function createSession(user: MockUser): string {
  const store = getStore();
  const token = crypto.randomBytes(32).toString("base64url");
  store.sessions.set(token, {
    token,
    userId: user.id,
    authVersion: user.authVersion,
    expiresAt: Date.now() + SESSION_MAX_AGE_SECONDS * 1000,
  });
  return token;
}

export function getAuthContext(req: NextRequest): { user: MockUser; shop: MockShop; sessionToken: string } | null {
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const store = getStore();
  const session = store.sessions.get(token);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    store.sessions.delete(token);
    return null;
  }
  const user = store.users.get(session.userId);
  if (!user || user.status !== "active") {
    store.sessions.delete(token);
    return null;
  }
  const shop = store.shops.get(user.shopId);
  if (!shop) return null;
  return { user, shop, sessionToken: token };
}

export function serializeUser(user: MockUser, shop: MockShop) {
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    phone: user.phone,
    businessName: shop.name,
    role: user.role,
    locale: user.locale,
    status: user.status,
  };
}

export function serializeShop(shop: MockShop) {
  return {
    id: shop.id,
    name: shop.name,
    currency: shop.currency,
    smsReminders: shop.smsReminders,
    cloudBackup: shop.cloudBackup,
    lastBackupAt: shop.lastBackupAt,
  };
}

export function serializeProduct(product: MockProduct) {
  return {
    id: product.id,
    name: product.name,
    initials: product.initials,
    category: product.categoryId,
    price: product.price,
    qty: product.qty,
  };
}

export function serializeCategory(category: MockCategory) {
  return {
    id: category.id,
    label: {
      rw: category.rw,
      en: category.en,
    },
  };
}

export function serializeSale(sale: MockSale) {
  return {
    id: sale.id,
    items: sale.items.map((item) => ({
      productId: item.productId,
      name: item.name,
      category: item.categoryId,
      price: item.price,
      quantity: item.quantity,
    })),
    customerId: sale.customerId,
    customerName: sale.customerName,
    customerPhone: sale.customerPhone,
    paymentMethod: sale.paymentMethod,
    total: sale.total,
    paid: sale.paid,
    owed: sale.owed,
    dueDate: sale.dueDate,
    createdAt: sale.createdAt,
  };
}

export function ensureCustomer(shopId: string, phone: string, name: string, locale: Locale): MockCustomer {
  const store = getStore();
  for (const existing of store.customers.values()) {
    if (existing.shopId === shopId && existing.phone === phone) {
      if (name && !existing.name) existing.name = name;
      return existing;
    }
  }
  const customer: MockCustomer = {
    id: newId(),
    shopId,
    phone,
    name,
    locale,
    smsOptOut: false,
    reminderCount: 0,
    lastReminderAt: null,
  };
  store.customers.set(customer.id, customer);
  return customer;
}

export function listDebtors(shopId: string) {
  const store = getStore();
  const byCustomer = new Map<string, { customer: MockCustomer; sales: MockSale[]; amount: number }>();
  for (const sale of store.sales.values()) {
    if (sale.shopId !== shopId || sale.owed <= 0) continue;
    let customer = sale.customerId ? store.customers.get(sale.customerId) : undefined;
    if (!customer) {
      const normalized = normalizeRwandaPhone(sale.customerPhone);
      if (!normalized) continue;
      customer = ensureCustomer(shopId, normalized, sale.customerName, "rw");
      sale.customerId = customer.id;
    }
    const existing = byCustomer.get(customer.id) ?? { customer, sales: [], amount: 0 };
    existing.sales.push(sale);
    existing.amount += sale.owed;
    byCustomer.set(customer.id, existing);
  }
  return [...byCustomer.values()];
}

export function renderManualSms(
  locale: Locale,
  vars: { customer: string; shop: string; amount: number; phone: string },
) {
  const clamp = (v: string, max: number) => {
    const clean = v.trim().replace(/\s+/g, " ");
    return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
  };
  const customer = clamp(vars.customer || (locale === "rw" ? "Mukiriya" : "Customer"), 14);
  const shop = clamp(vars.shop, 16);
  const amount = vars.amount.toLocaleString("en-US");
  const app = "Curuza";
  const body =
    locale === "rw"
      ? `Muraho ${customer}, ideni ${amount} RWF ${shop}. Hamagara ${vars.phone}. Murakoze! Powered by ${app}.`
      : `Hello ${customer}, you owe ${amount} RWF at ${shop}. Pay/call ${vars.phone}. Thanks! Powered by ${app}.`;
  const totalLength = body.length + BRAND_SUFFIX.length;
  const segments = Math.max(1, Math.ceil(totalLength / MAX_SMS_LENGTH));
  return {
    body,
    fullBody: `${body}${BRAND_SUFFIX}`,
    totalLength,
    maxLength: MAX_SMS_LENGTH,
    segments,
    cost: segments * 10,
    overBudget: totalLength > MAX_SMS_LENGTH,
  };
}

export function cooldownUntilFor(customer: MockCustomer, cooldownHours: number): Date | null {
  if (!customer.lastReminderAt) return null;
  const next = new Date(customer.lastReminderAt).getTime() + cooldownHours * 60 * 60 * 1000;
  return next > Date.now() ? new Date(next) : null;
}

export function gatewayInfo() {
  return {
    dryRun: true,
    configured: false,
    senderId: process.env.SMS_CONNECT_SENDER_ID ?? null,
  };
}
