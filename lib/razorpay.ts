import { createHmac, timingSafeEqual } from "node:crypto";

function configured() {
  const key = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!key || !secret || key.includes("replace") || secret.includes("replace")) throw new Error("Razorpay is not configured. Add a Key ID and Key Secret to the backend environment.");
  return { key, secret };
}

export function publicKey() { return configured().key; }

export function validSignature(payload: string, signature: string, secret: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(payload).digest("hex"), "hex");
  const actual = Buffer.from(signature, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function verifyCheckout(orderId: string, paymentId: string, signature: string): boolean {
  return validSignature(`${orderId}|${paymentId}`, signature, configured().secret);
}

export function verifyWebhook(body: string, signature: string): boolean {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret || secret.includes("replace")) throw new Error("Razorpay webhook secret is not configured.");
  return validSignature(body, signature, secret);
}

type RazorpayOrder = { id: string; amount: number; currency: string; status: string };
export type RazorpayPayment = { id: string; order_id: string; amount: number; currency: string; status: string };

async function call<T>(path: string, method = "GET", body?: object, extraHeaders?: Record<string, string>): Promise<T> {
  const { key, secret } = configured();
  const base = process.env.BOOKCYCLE_DATA_FILE && process.env.RAZORPAY_API_BASE_URL || "https://api.razorpay.com/v1";
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}`, "content-type": "application/json", ...extraHeaders },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Razorpay request failed (${response.status}).`);
  return await response.json() as T;
}

export async function createRazorpayOrder(bookcycleOrderId: string, amountPaise: number): Promise<RazorpayOrder> {
  return call<RazorpayOrder>("/orders", "POST", { amount: amountPaise, currency: "INR", receipt: bookcycleOrderId.slice(0, 40), notes: { bookcycle_order_id: bookcycleOrderId } });
}

export async function fetchPayment(paymentId: string): Promise<RazorpayPayment> {
  return call<RazorpayPayment>(`/payments/${encodeURIComponent(paymentId)}`);
}

export async function capturePayment(payment: RazorpayPayment): Promise<RazorpayPayment> {
  if (payment.status === "captured") return payment;
  if (payment.status !== "authorized") return payment;
  return call<RazorpayPayment>(`/payments/${encodeURIComponent(payment.id)}/capture`, "POST", { amount: payment.amount, currency: "INR" });
}

export async function refundPayment(payment: RazorpayPayment): Promise<{ id: string; status: string }> {
  return call(`/payments/${encodeURIComponent(payment.id)}/refund`, "POST", {
    amount: payment.amount,
    receipt: `bc_${payment.id}`.slice(0, 40),
    notes: { reason: "Book unavailable after capture" },
  }, { "X-Refund-Idempotency": `bc_refund_${payment.id}` });
}
