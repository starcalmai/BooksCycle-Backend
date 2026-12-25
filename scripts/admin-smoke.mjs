import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

// Exercise admin and public APIs against an isolated local data file.
const root = process.cwd();
const env = Object.fromEntries(
  (await readFile(path.join(root, ".env.local"), "utf8"))
    .split(/\r?\n/)
    .filter((line) => line.includes("="))
    .map((line) => [
      line.slice(0, line.indexOf("=")),
      line.slice(line.indexOf("=") + 1),
    ]),
);
assert.ok(
  env.ADMIN_EMAIL && env.ADMIN_PASSWORD && env.SESSION_SECRET?.length >= 32,
  "Configure local admin credentials first.",
);
const tempDir = await mkdtemp(path.join(tmpdir(), "bookcycle-admin-smoke-"));
const listener = createServer();
await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
const port = listener.address().port;
await new Promise((resolve) => listener.close(resolve));
const base = `http://127.0.0.1:${port}/api/v1`;
const testDataFile = path.join(tempDir, "bookcycle.json");
const razorpayKeySecret = "isolated_smoke_secret";
const payments = new Map();
const mock = createHttpServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  res.setHeader("content-type", "application/json");
  if (req.method === "POST" && url.pathname === "/v1/orders") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const id = `order_mock_${payments.size + 1}`;
    payments.set(`pay_${id}`, {
      id: `pay_${id}`,
      order_id: id,
      amount: body.amount,
      currency: body.currency,
      status: "authorized",
    });
    res.end(
      JSON.stringify({
        id,
        amount: body.amount,
        currency: body.currency,
        status: "created",
      }),
    );
  } else if (req.method === "GET" && url.pathname.startsWith("/v1/payments/")) {
    const payment = payments.get(url.pathname.split("/")[3]);
    res.statusCode = payment ? 200 : 404;
    res.end(JSON.stringify(payment || {}));
  } else if (req.method === "POST" && url.pathname.endsWith("/capture")) {
    const payment = payments.get(url.pathname.split("/")[3]);
    if (payment) payment.status = "captured";
    res.statusCode = payment ? 200 : 404;
    res.end(JSON.stringify(payment || {}));
  } else if (req.method === "POST" && url.pathname.endsWith("/refund")) {
    const payment = payments.get(url.pathname.split("/")[3]);
    res.statusCode = payment?.status === "captured" ? 200 : 404;
    res.end(
      JSON.stringify(
        payment ? { id: `rfnd_${payment.id}`, status: "processed" } : {},
      ),
    );
  } else {
    res.statusCode = 404;
    res.end("{}");
  }
});
await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
const mockUrl = `http://127.0.0.1:${mock.address().port}/v1`;
const testEnv = {
  ...process.env,
  BOOKCYCLE_DATA_FILE: testDataFile,
  RAZORPAY_API_BASE_URL: mockUrl,
  RAZORPAY_KEY_ID: "rzp_test_isolated",
  RAZORPAY_KEY_SECRET: razorpayKeySecret,
  RAZORPAY_WEBHOOK_SECRET: "isolated_webhook_secret",
};
const child = spawn(
  process.execPath,
  [
    "node_modules/next/dist/bin/next",
    "start",
    "-p",
    String(port),
    "-H",
    "127.0.0.1",
  ],
  { cwd: root, env: testEnv, stdio: "ignore" },
);
let cookie = "";

function userToken(userId) {
  const body = Buffer.from(
    JSON.stringify({
      sub: userId,
      role: "user",
      exp: Math.floor(Date.now() / 1000) + 900,
    }),
  ).toString("base64url");
  return `${body}.${createHmac("sha256", env.SESSION_SECRET).update(body).digest("base64url")}`;
}
async function request(
  route,
  { method = "GET", body, admin = false, user, expected = 200 } = {},
) {
  const response = await fetch(`${base}/${route}`, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      ...(admin ? { cookie, "x-bookcycle-admin": "1" } : {}),
      ...(user ? { authorization: `Bearer ${userToken(user)}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(5000),
  });
  const result = await response.json();
  assert.equal(
    response.status,
    expected,
    `${method} ${route}: ${JSON.stringify(result)}`,
  );
  return { result, response };
}

try {
  let ready = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    if (child.exitCode !== null)
      throw new Error("The test server stopped before becoming ready.");
    try {
      const response = await fetch(`${base}/health`, {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      /* Retry while Next starts. */
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  assert.ok(ready, "The test server did not become ready.");
  const preflight = await fetch(`${base}/listings`, {
    method: "OPTIONS",
    headers: {
      origin: "http://localhost:5000",
      "access-control-request-method": "GET",
      "access-control-request-headers": "content-type",
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get("access-control-allow-origin"),
    "http://localhost:5000",
  );
  const catalog = await fetch(`${base}/listings`, {
    headers: { origin: "http://localhost:5000" },
  });
  assert.equal(catalog.status, 200);
  assert.equal(
    catalog.headers.get("access-control-allow-origin"),
    "http://localhost:5000",
  );
  await promisify(execFile)(process.execPath, ["scripts/smoke.mjs"], {
    cwd: root,
    env: { ...testEnv, BOOKCYCLE_TEST_URL: base },
    timeout: 30000,
  });
  await request("admin/dashboard", { expected: 401 });
  const login = await request("admin/login", {
    method: "POST",
    body: {
      identifier: env.ADMIN_USERNAME || env.ADMIN_EMAIL,
      password: env.ADMIN_PASSWORD,
    },
  });
  cookie = login.response.headers.get("set-cookie")?.split(";")[0] || "";
  assert.ok(cookie.startsWith("bc_admin="));
  const dashboard = (await request("admin/dashboard", { admin: true })).result;
  assert.equal(dashboard.stats.users, 4);
  assert.equal(dashboard.stats.donations, 1);
  assert.ok(Array.isArray(dashboard.recentActivity));
  assert.equal(
    (await request("admin/sellers", { admin: true })).result.sellers.length,
    2,
  );
  assert.equal(
    (await request("admin/donations", { admin: true })).result.donations.length,
    1,
  );

  const registered = (
    await request("auth/register", {
      method: "POST",
      body: { username: "testreader", password: "long-password-123" },
      expected: 201,
    })
  ).result;
  assert.ok(registered.token && registered.user.id);
  assert.ok(!("passwordHash" in registered.user));
  const readerId = registered.user.id;
  await request("auth/password", {
    method: "POST",
    body: { username: "testreader", password: "wrong-password" },
    expected: 401,
  });
  const signedIn = (
    await request("auth/password", {
      method: "POST",
      body: { username: "testreader", password: "long-password-123" },
    })
  ).result;
  assert.equal(signedIn.user.id, readerId);
  assert.ok(!("passwordHash" in signedIn.user));
  await request("me", {
    method: "PATCH",
    user: readerId,
    body: {
      name: "Test Reader",
      address: "Test address",
      contactEmail: "reader@gmail.com",
    },
  });
  await request("wishlist/listing-physics", { method: "POST", user: readerId });
  assert.ok(
    (await request("wishlist", { user: readerId })).result.ids.includes(
      "listing-physics",
    ),
  );
  assert.equal(
    (
      await request("auth/password", {
        method: "POST",
        body: { username: "testreader", password: "long-password-123" },
      })
    ).result.user.address,
    "Test address",
  );
  assert.ok(
    (
      await request("auth/password", {
        method: "POST",
        body: { username: "testreader", password: "long-password-123" },
      })
    ).result.user.wishlist.includes("listing-physics"),
  );
  assert.ok((await readFile(testDataFile, "utf8")).includes("passwordHash"));

  await request("plans", { method: "POST", user: readerId, body: { tier: "gold", months: 1 }, expected: 403 });
  const planCheckout = (await request("plans", { method: "POST", user: "user-aarav", body: { tier: "silver", months: 6 } })).result;
  assert.equal(planCheckout.amountPaise, 39900);
  const planPaymentId = `pay_${planCheckout.razorpayOrderId}`;
  const planSignature = createHmac("sha256", razorpayKeySecret).update(`${planCheckout.razorpayOrderId}|${planPaymentId}`).digest("hex");
  const planBody = { razorpay_order_id: planCheckout.razorpayOrderId, razorpay_payment_id: planPaymentId, razorpay_signature: planSignature };
  await request(`plans/${planCheckout.purchaseId}/verify`, { method: "POST", user: "user-aarav", body: { ...planBody, razorpay_signature: "bad" }, expected: 400 });
  const boughtPlan = (await request(`plans/${planCheckout.purchaseId}/verify`, { method: "POST", user: "user-aarav", body: planBody })).result.user;
  assert.equal(boughtPlan.plan, "silver");
  assert.equal((await request(`plans/${planCheckout.purchaseId}/verify`, { method: "POST", user: "user-aarav", body: planBody })).result.user.planExpiresAt, boughtPlan.planExpiresAt);
  const planWebhookBody = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: planPaymentId, order_id: planCheckout.razorpayOrderId, amount: 39900, currency: "INR", status: "captured" } } } });
  const planWebhookSignature = createHmac("sha256", testEnv.RAZORPAY_WEBHOOK_SECRET).update(planWebhookBody).digest("hex");
  const planWebhook = await fetch(`${base}/payments/razorpay/webhook`, { method: "POST", headers: { "x-razorpay-signature": planWebhookSignature }, body: planWebhookBody });
  assert.equal(planWebhook.status, 200);
  assert.equal((await request("me", { user: "user-aarav" })).result.user.planExpiresAt, boughtPlan.planExpiresAt);
  assert.equal((await request("me", { user: "user-aarav" })).result.user.planNotifications.length, 1);
  await request("admin/users/user-aarav/plan", { method: "POST", body: { tier: "platinum", months: 1 }, expected: 401 });
  const planRequest = (origin) => fetch(`${base}/admin/users/user-aarav/plan`, { method: "POST", headers: { cookie, origin, "x-bookcycle-admin": "1", "content-type": "application/json" }, body: JSON.stringify({ tier: "platinum", months: 1 }) });
  assert.equal((await planRequest("https://malicious.example")).status, 403);
  assert.equal((await planRequest("https://admin.bookscycle.in")).status, 200);
  const notifications = (await request("me", { user: "user-aarav" })).result.user.planNotifications;
  assert.equal(notifications.length, 2);
  assert.equal(notifications[1].tier, "platinum");
  await request(`plan-notifications/${notifications[0].id}`, { method: "DELETE", user: "user-meera" });
  assert.equal((await request("me", { user: "user-aarav" })).result.user.planNotifications.length, 2);
  await request(`plan-notifications/${notifications[0].id}`, { method: "DELETE", user: "user-aarav" });
  assert.equal((await request("me", { user: "user-aarav" })).result.user.planNotifications.length, 1);
  assert.equal((await request("listings")).result.listings[0].seller.activePlan, "platinum");
  const platinumOrder = (await request("orders", { method: "POST", user: readerId, expected: 201, body: { listingId: "listing-accountancy" } })).result.order;
  assert.equal(platinumOrder.feePaise, 0);
  await request("admin/users/user-aarav/plan", { method: "POST", admin: true, body: { tier: "registered" } });

  const multiCopy = (await request("listings", {
    method: "POST", user: "user-aarav", expected: 201,
    body: { kind: "sale", isbn: "9780141439518", title: "Two copy test", author: "BookCycle", category: "Fiction", condition: "Good", price: 100, availableQuantity: 2, images: [] },
  })).result.listing;
  assert.equal(multiCopy.availableQuantity, 2);
  const listingBody = { kind: "sale", isbn: "0141439513", title: "Another copy", author: "BookCycle", category: "Fiction", condition: "Good", price: 100, images: [] };
  await request("listings", { method: "POST", user: "user-aarav", body: listingBody, expected: 409 });
  await request("listings", { method: "POST", user: "user-tanvi", body: { ...listingBody, isbn: "9780141439519" }, expected: 400 });
  await request("listings", { method: "POST", user: "user-tanvi", body: listingBody, expected: 201 });
  const buyers = ["user-sneha", "user-meera"];
  const checkouts = [];
  for (const buyer of buyers) {
    const created = (await request("orders", { method: "POST", user: buyer, expected: 201, body: { listingId: multiCopy.id } })).result.order;
    const checkout = (await request(`orders/${created.id}/checkout`, { method: "POST", user: buyer, body: {} })).result;
    checkouts.push({ buyer, created, checkout });
  }
  const waiting = (await request("orders", { method: "POST", user: readerId, expected: 201, body: { listingId: multiCopy.id } })).result.order;
  await request(`orders/${waiting.id}/checkout`, { method: "POST", user: readerId, body: {}, expected: 409 });
  for (const [index, { buyer, created, checkout }] of checkouts.entries()) {
    const paymentId = `pay_${checkout.razorpayOrderId}`;
    const signature = createHmac("sha256", razorpayKeySecret).update(`${checkout.razorpayOrderId}|${paymentId}`).digest("hex");
    await request(`orders/${created.id}/verify`, { method: "POST", user: buyer, body: { razorpay_order_id: checkout.razorpayOrderId, razorpay_payment_id: paymentId, razorpay_signature: signature } });
    const listing = (await request(`listings/${multiCopy.id}`)).result.listing;
    assert.equal(listing.availableQuantity, 1 - index);
    assert.equal(listing.status, index === 0 ? "active" : "sold");
  }
  const multiDonation = (await request("listings", {
    method: "POST", user: "user-tanvi", expected: 201,
    body: { kind: "donation", isbn: "9780061120084", title: "Two donation copies", author: "BookCycle", category: "Fiction", condition: "Good", availableQuantity: 2, images: [] },
  })).result.listing;
  for (const [index, requester] of buyers.entries()) {
    const donationRequest = (await request("donation-requests", { method: "POST", user: requester, expected: 201, body: { listingId: multiDonation.id, message: "Please" } })).result.request;
    await request(`donation-requests/${donationRequest.id}`, { method: "PATCH", user: requester, body: { status: "received" }, expected: 409 });
    await request(`donation-requests/${donationRequest.id}`, { method: "PATCH", user: "user-tanvi", body: { status: "accepted" } });
    await request(`donation-requests/${donationRequest.id}`, { method: "PATCH", user: "user-tanvi", body: { status: "received" }, expected: 403 });
    const received = (await request(`donation-requests/${donationRequest.id}`, { method: "PATCH", user: requester, body: { status: "received" } })).result.request;
    assert.equal(received.status, "received");
    assert.ok(received.receivedAt);
    assert.equal((await request("donation-requests", { user: requester })).result.requests.find((item) => item.id === donationRequest.id).status, "received");
    assert.equal((await request("admin/donationRequests", { admin: true })).result.donationRequests.find((item) => item.id === donationRequest.id).status, "received");
    await request(`donation-requests/${donationRequest.id}`, { method: "PATCH", user: requester, body: { status: "received" }, expected: 409 });
    const listing = (await request(`listings/${multiDonation.id}`)).result.listing;
    assert.equal(listing.availableQuantity, 1 - index);
    assert.equal(listing.status, index === 0 ? "active" : "sold");
  }

  await request("admin/users/user-aarav/suspend", {
    method: "POST",
    admin: true,
  });
  assert.ok(
    !(await request("listings")).result.listings.some(
      (item) => item.id === "listing-accountancy",
    ),
  );
  await request("listings/listing-accountancy", { expected: 404 });
  await request("admin/users/user-aarav/restore", {
    method: "POST",
    admin: true,
  });
  assert.ok(
    (await request("listings")).result.listings.some(
      (item) => item.id === "listing-accountancy",
    ),
  );

  const faq = (
    await request("admin/faqs", {
      method: "POST",
      admin: true,
      body: {
        topic: "Testing",
        question: "Test answer?",
        answer: "A stored response.",
        keywords: ["codexsmokefaq"],
      },
      expected: 201,
    })
  ).result.faq;
  assert.equal(
    (
      await request("faq/ask", {
        method: "POST",
        body: { question: "codexsmokefaq" },
      })
    ).result.answer,
    "A stored response.",
  );
  await request(`admin/faqs/${faq.id}`, {
    method: "PATCH",
    admin: true,
    body: { answer: "An updated response." },
  });
  assert.equal(
    (
      await request("faq/ask", {
        method: "POST",
        body: { question: "codexsmokefaq" },
      })
    ).result.answer,
    "An updated response.",
  );
  await request(`admin/faqs/${faq.id}/move`, {
    method: "POST",
    admin: true,
    body: { direction: "up" },
  });
  await request(`admin/faqs/${faq.id}`, { method: "DELETE", admin: true });
  assert.equal(
    (
      await request("faq/ask", {
        method: "POST",
        body: { question: "codexsmokefaq" },
      })
    ).result.faq,
    null,
  );

  await request("admin/queries/query-sample-1/reply", {
    method: "POST",
    admin: true,
    body: { response: "Please arrange pickup in chat." },
  });
  assert.equal(
    (await request("queries", { user: "user-sneha" })).result.queries[0]
      .response,
    "Please arrange pickup in chat.",
  );
  const donation = (
    await request("donation-requests", {
      method: "POST",
      user: "user-sneha",
      body: { listingId: "listing-biology", message: "I need this book." },
      expected: 201,
    })
  ).result.request;
  await request(`admin/donationRequests/${donation.id}/decline`, {
    method: "POST",
    admin: true,
  });
  assert.equal(
    (await request("admin/donationRequests", { admin: true })).result
      .donationRequests[0].status,
    "declined",
  );
  await request("admin/reports/report-sample-1/dismiss", {
    method: "POST",
    admin: true,
  });
  assert.equal(
    (await request("admin/reports", { admin: true })).result.reports[0].status,
    "dismissed",
  );
  await request("admin/listings/listing-physics/remove", {
    method: "POST",
    admin: true,
  });
  assert.ok(
    !(await request("listings")).result.listings.some(
      (item) => item.id === "listing-physics",
    ),
  );

  const order = (
    await request("orders", {
      method: "POST",
      user: "user-sneha",
      body: { listingId: "listing-accountancy", handover: "pickup" },
      expected: 201,
    })
  ).result.order;
  const checkout = (
    await request(`orders/${order.id}/checkout`, {
      method: "POST",
      user: "user-sneha",
      body: {},
    })
  ).result;
  const paymentId = `pay_${checkout.razorpayOrderId}`;
  const signature = createHmac("sha256", razorpayKeySecret)
    .update(`${checkout.razorpayOrderId}|${paymentId}`)
    .digest("hex");
  await request(`orders/${order.id}/verify`, {
    method: "POST",
    user: "user-sneha",
    body: {
      razorpay_order_id: checkout.razorpayOrderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: signature,
    },
  });
  await request(`orders/${order.id}/confirm`, {
    method: "POST",
    user: "user-sneha",
  });
  const review = (
    await request("reviews", {
      method: "POST",
      user: "user-sneha",
      body: { orderId: order.id, rating: 5, comment: "Test review" },
      expected: 201,
    })
  ).result.review;
  await request(`admin/reviews/${review.id}/remove`, {
    method: "POST",
    admin: true,
  });
  assert.ok(
    !(await request("reviews")).result.reviews.some(
      (item) => item.id === review.id,
    ),
  );
  const sale = (
    await request("listings", {
      method: "POST",
      user: "user-aarav",
      body: {
        kind: "sale",
        isbn: "9780743273565",
        title: "Refund test book",
        author: "BookCycle",
        category: "Fiction",
        condition: "Good",
        description: "Test",
        price: 100,
        images: [],
      },
      expected: 201,
    })
  ).result.listing;
  const first = (
    await request("orders", {
      method: "POST",
      user: "user-sneha",
      body: { listingId: sale.id },
      expected: 201,
    })
  ).result.order;
  const second = (
    await request("orders", {
      method: "POST",
      user: "user-meera",
      body: { listingId: sale.id },
      expected: 201,
    })
  ).result.order;
  const firstCheckout = (
    await request(`orders/${first.id}/checkout`, {
      method: "POST",
      user: "user-sneha",
      body: {},
    })
  ).result;
  const snapshot = JSON.parse(await readFile(testDataFile, "utf8"));
  snapshot.orders.find((item) => item.id === first.id).reservedUntil =
    "2000-01-01T00:00:00.000Z";
  await writeFile(testDataFile, JSON.stringify(snapshot));
  const secondCheckout = (
    await request(`orders/${second.id}/checkout`, {
      method: "POST",
      user: "user-meera",
      body: {},
    })
  ).result;
  const firstPaymentId = `pay_${firstCheckout.razorpayOrderId}`;
  const firstSignature = createHmac("sha256", razorpayKeySecret)
    .update(`${firstCheckout.razorpayOrderId}|${firstPaymentId}`)
    .digest("hex");
  await request(`orders/${first.id}/verify`, {
    method: "POST",
    user: "user-sneha",
    body: {
      razorpay_order_id: firstCheckout.razorpayOrderId,
      razorpay_payment_id: firstPaymentId,
      razorpay_signature: firstSignature,
    },
    expected: 409,
  });
  assert.equal(
    (await request(`orders/${first.id}`, { user: "user-sneha" })).result.order
      .paymentStatus,
    "refunded",
  );
  const secondPaymentId = `pay_${secondCheckout.razorpayOrderId}`;
  const secondSignature = createHmac("sha256", razorpayKeySecret)
    .update(`${secondCheckout.razorpayOrderId}|${secondPaymentId}`)
    .digest("hex");
  assert.equal(
    (
      await request(`orders/${second.id}/verify`, {
        method: "POST",
        user: "user-meera",
        body: {
          razorpay_order_id: secondCheckout.razorpayOrderId,
          razorpay_payment_id: secondPaymentId,
          razorpay_signature: secondSignature,
        },
      })
    ).result.order.paymentStatus,
    "paid",
  );
  console.log(
    "Admin smoke passed: authorization, admin flows, signed checkout, webhook idempotency, competing checkout, and captured-payment refund.",
  );
} finally {
  child.kill();
  mock.close();
  await rm(tempDir, { recursive: true, force: true });
}
