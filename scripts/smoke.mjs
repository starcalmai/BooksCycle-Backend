import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { copyFile, readFile, rm } from "node:fs/promises";
import path from "node:path";

// Runs local API flows against seeded sample users, then restores the data file.
const base = process.env.BOOKCYCLE_TEST_URL || "http://127.0.0.1:3000/api/v1";
const dataFile = process.env.BOOKCYCLE_DATA_FILE || path.join(process.cwd(), "data", "bookcycle.json");
const backup = `${dataFile}.smoke.backup.json`;
const env = Object.fromEntries((await readFile(path.join(process.cwd(), ".env.local"), "utf8")).split(/\r?\n/).filter((line) => line.includes("=")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
assert.ok(env.SESSION_SECRET?.length >= 32, "Configure SESSION_SECRET first");
assert.ok(process.env.BOOKCYCLE_DATA_FILE && process.env.RAZORPAY_API_BASE_URL && process.env.RAZORPAY_KEY_SECRET, "Smoke tests require an isolated data file and mock Razorpay server.");

function token(userId) {
  const body = Buffer.from(JSON.stringify({ sub: userId, role: "user", exp: Math.floor(Date.now() / 1000) + 900 })).toString("base64url");
  const signature = createHmac("sha256", env.SESSION_SECRET).update(body).digest("base64url");
  return `${body}.${signature}`;
}

async function request(route, method = "GET", userId, body, expected = 200) {
  const response = await fetch(`${base}/${route}`, { method, headers: { ...(userId ? { authorization: `Bearer ${token(userId)}` } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json();
  assert.equal(response.status, expected, `${method} ${route}: ${JSON.stringify(data)}`);
  return data;
}

await request("listings");
await copyFile(dataFile, backup);
try {
  const buyer = "user-sneha";
  const seller = "user-tanvi";
  await request("listings", "POST", buyer, { kind: "donation" }, 403);
  const registration = await request("seller", "POST", buyer, { name: "Sneha Pillai", phone: "9821344107", area: "Andheri East, Mumbai", upi: "" });
  assert.equal(registration.user.seller, true);
  const profile = await request("me", "PATCH", buyer, { name: "Sneha Test", phone: "9821344107", contactEmail: "sneha@gmail.com", address: "Private test address", area: "Andheri East" });
  assert.equal(profile.user.contactEmail, "sneha@gmail.com");
  assert.equal((await request("me", "GET", buyer)).user.address, "Private test address");
  const created = await request("listings", "POST", buyer, { kind: "donation", isbn: "9780061122415", title: "A test book", author: "BookCycle", category: "Fiction", condition: "Good", description: "For API verification", price: 0, images: [] }, 201);
  assert.equal(created.listing.kind, "donation");
  const chat = await request("chats", "POST", buyer, { listingId: "listing-accountancy" });
  await request(`chats/${chat.chat.id}/messages`, "POST", buyer, { text: "Is the book available?" }, 201);
  const thread = await request(`chats/${chat.chat.id}`, "GET", buyer);
  assert.equal(thread.chat.messages.length, 1);
  const order = await request("orders", "POST", buyer, { listingId: "listing-accountancy", handover: "pickup" }, 201);
  assert.equal(order.order.feePaise, 27);
  assert.equal(order.order.totalPaise, 18027);
  assert.match(order.order.trackingNumber, /^BC-/);
  await request(`orders/${order.order.id}/pay`, "POST", buyer, {}, 404);
  const checkout = await request(`orders/${order.order.id}/checkout`, "POST", buyer, {});
  assert.equal(checkout.amountPaise, 18027);
  const competing = await request("orders", "POST", "user-meera", { listingId: "listing-accountancy", handover: "pickup" }, 201);
  await request(`orders/${competing.order.id}/checkout`, "POST", "user-meera", {}, 409);
  const paymentId = `pay_${checkout.razorpayOrderId}`;
  const signature = createHmac("sha256", process.env.RAZORPAY_KEY_SECRET).update(`${checkout.razorpayOrderId}|${paymentId}`).digest("hex");
  await request(`orders/${order.order.id}/verify`, "POST", buyer, { razorpay_order_id: checkout.razorpayOrderId, razorpay_payment_id: paymentId, razorpay_signature: "invalid" }, 400);
  const paid = await request(`orders/${order.order.id}/verify`, "POST", buyer, { razorpay_order_id: checkout.razorpayOrderId, razorpay_payment_id: paymentId, razorpay_signature: signature });
  assert.equal(paid.order.status, "placed");
  assert.equal(paid.order.paymentStatus, "paid");
  assert.equal((await request("chats", "POST", buyer, { listingId: "listing-accountancy" })).chat.id, chat.chat.id);
  const webhookBody = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: paymentId, order_id: checkout.razorpayOrderId, amount: 18027, currency: "INR", status: "captured" } } } });
  const webhookSignature = createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET).update(webhookBody).digest("hex");
  const invalidWebhook = await fetch(`${base}/payments/razorpay/webhook`, { method: "POST", headers: { "x-razorpay-signature": "invalid" }, body: webhookBody });
  assert.equal(invalidWebhook.status, 401);
  for (let attempt = 0; attempt < 2; attempt++) {
    const webhook = await fetch(`${base}/payments/razorpay/webhook`, { method: "POST", headers: { "x-razorpay-signature": webhookSignature }, body: webhookBody });
    assert.equal(webhook.status, 200);
  }
  const afterWebhook = await request(`orders/${order.order.id}`, "GET", buyer);
  assert.equal(afterWebhook.order.history.filter((item) => item.label === "Razorpay payment captured").length, 1);
  const confirmed = await request(`orders/${order.order.id}/confirm`, "POST", buyer, {});
  assert.equal(confirmed.order.status, "confirmed");
  await request("reviews", "POST", buyer, { orderId: order.order.id, rating: 5, comment: "Accurate listing" }, 201);
  const donation = await request("donation-requests", "POST", buyer, { listingId: "listing-biology", message: "I can use this book for school." }, 201);
  const accepted = await request(`donation-requests/${donation.request.id}`, "PATCH", seller, { status: "accepted" });
  assert.equal(accepted.request.status, "accepted");
  await request("queries", "POST", buyer, { subject: "Question", message: "How do I collect my book?" }, 201);
  await request("reports", "POST", buyer, { targetType: "order", targetId: order.order.id, reason: "Test report" }, 201);
  console.log("Smoke check passed: seller gate, listing, chat, fee, signed Razorpay payment, tracking, review, donation, support and report.");
} finally {
  await copyFile(backup, dataFile);
  await rm(backup);
}
