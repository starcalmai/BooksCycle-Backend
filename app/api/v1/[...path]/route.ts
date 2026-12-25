import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { finished } from "node:stream/promises";
import { NextRequest, NextResponse } from "next/server";
import { accountView, adminConfigured, checkAdminPassword, createSession, currentUser, googleSignIn, isAdmin, passwordHash, passwordMatches, safeUser } from "@/lib/auth";
import { answerQuestion } from "@/lib/faq";
import { priceQuote } from "@/lib/pricing";
import { newId, now, readDatabase, updateDatabase, type Database, type User } from "@/lib/data";
import { imageBucket, useMongo } from "@/lib/mongo";
import { capturePayment, createRazorpayOrder, fetchPayment, publicKey, refundPayment, verifyCheckout, verifyWebhook, type RazorpayPayment } from "@/lib/razorpay";
import { activeTier, addMonths, prices, ranks, type PaidTier } from "@/lib/plans";
import { canonicalIsbn } from "@/lib/isbn";

class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

function fail(status: number, message: string): never { throw new ApiError(status, message); }
const clean = (value: unknown, max = 300): string => typeof value === "string" ? value.trim().slice(0, max) : "";
const required = (value: unknown, name: string, max = 300): string => clean(value, max) || fail(400, `${name} is required.`);
const asObject = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : fail(400, "Invalid request body.");
const json = async (request: NextRequest) => { try { return asObject(await request.json()); } catch { return fail(400, "Expected a JSON request body."); } };

async function userOrFail(request: NextRequest): Promise<User> {
  return await currentUser(request) ?? fail(401, "Sign in to continue.");
}

function adminOrFail(request: NextRequest, write = false) {
  if (!isAdmin(request)) fail(401, "Admin sign-in required.");
  if (write && request.headers.get("x-bookcycle-admin") !== "1") fail(403, "Admin request token missing.");
  if (write && request.headers.get("origin")) {
    const origin = request.headers.get("origin")!;
    const adminOrigin = process.env.ADMIN_ORIGIN || "https://admin.bookscycle.in";
    if (origin !== request.nextUrl.origin && origin !== adminOrigin) fail(403, "Admin requests must come from this site.");
  }
}

function listingView(data: Database, listing: Database["listings"][number]) {
  const seller = data.users.find((u) => u.id === listing.sellerId);
  const reviews = data.reviews.filter((review) => review.sellerId === listing.sellerId && review.status !== "removed");
  return { ...listing, seller: seller ? { ...safeUser(seller), activePlan: activeTier(seller) } : null, rating: reviews.length ? Math.round(reviews.reduce((sum, review) => sum + review.rating, 0) / reviews.length * 10) / 10 : null, reviewCount: reviews.length };
}

function orderView(data: Database, order: Database["orders"][number]) {
  return { ...order, listing: data.listings.find((listing) => listing.id === order.listingId) ?? null, buyer: data.users.find((user) => user.id === order.buyerId)?.name ?? "Unknown", seller: data.users.find((user) => user.id === order.sellerId)?.name ?? "Unknown" };
}

function chatView(data: Database, chat: Database["chats"][number], viewerId: string) {
  return { ...chat, listing: data.listings.find((listing) => listing.id === chat.listingId) ?? null, otherUser: safeUser(data.users.find((user) => user.id === (viewerId === chat.buyerId ? chat.sellerId : chat.buyerId))!), messages: chat.messages };
}

async function handle(request: NextRequest, method: string, parts: string[]): Promise<NextResponse> {
  if (method === "OPTIONS") return new NextResponse(null, { status: 204 });
  const [resource, id, action, detail] = parts;
  if (resource === "health" && method === "GET") return NextResponse.json({ ok: true, service: "BookCycle API" });
  if (resource === "payments" && id === "razorpay" && action === "webhook" && method === "POST") {
    const raw = await request.text();
    if (!verifyWebhook(raw, request.headers.get("x-razorpay-signature") || "")) fail(401, "Invalid webhook signature.");
    const event = JSON.parse(raw) as { event?: string; payload?: { payment?: { entity?: RazorpayPayment }; refund?: { entity?: { id: string; payment_id: string; status: string } } } };
    if (event.event === "payment.captured" && event.payload?.payment?.entity) {
      const payment = event.payload.payment.entity;
      if (payment.status === "captured") {
        const db = await readDatabase();
        if (db.planPurchases?.some((purchase) => purchase.razorpayOrderId === payment.order_id)) await completePlanPayment(payment);
        else await completePayment(payment);
      }
    }
    if (event.event === "refund.processed" && event.payload?.refund?.entity?.status === "processed") {
      const refund = event.payload.refund.entity;
      await updateDatabase((db) => {
        const order = db.orders.find((item) => item.razorpayPaymentId === refund.payment_id && item.paymentStatus === "refund_pending" && (!item.razorpayRefundId || item.razorpayRefundId === refund.id));
        if (order) { order.razorpayRefundId = refund.id; order.paymentStatus = "refunded"; order.history.push({ label: "Refund processed", at: now() }); }
      });
    }
    return NextResponse.json({ ok: true });
  }

  if (resource === "auth" && id === "google" && method === "POST") {
    const body = await json(request);
    const result = await googleSignIn(required(body.idToken, "Google ID token", 5000));
    return NextResponse.json(result);
  }
  if (resource === "auth" && id === "register" && method === "POST") {
    const body = await json(request);
    const username = required(body.username, "Username", 30).toLowerCase();
    const password = required(body.password, "Password", 128);
    if (!/^[a-z0-9_]{3,30}$/.test(username)) fail(400, "Username must be 3–30 letters, numbers or underscores.");
    if (password.length < 8) fail(400, "Password must be at least 8 characters.");
    const hash = await passwordHash(password);
    const user = await updateDatabase((db) => {
      if (db.users.some((item) => item.username?.toLowerCase() === username)) fail(409, "Username is already taken.");
      const item: User = { id: newId("user"), username, passwordHash: hash, name: clean(body.name, 80) || username, email: "", seller: false, status: "active", joinedAt: now(), wishlist: [] };
      db.users.push(item);
      return item;
    });
    return NextResponse.json({ user: accountView(user), token: createSession(user.id, "user") }, { status: 201 });
  }
  if (resource === "auth" && id === "password" && method === "POST") {
    const body = await json(request);
    const username = required(body.username, "Username", 30).toLowerCase();
    const password = required(body.password, "Password", 128);
    const user = (await readDatabase()).users.find((item) => item.username?.toLowerCase() === username);
    if (!user || !await passwordMatches(password, user.passwordHash) || user.status !== "active") fail(401, "Invalid username or password.");
    return NextResponse.json({ user: accountView(user), token: createSession(user.id, "user") });
  }

  if (resource === "faq" && method === "GET") return NextResponse.json({ faqs: (await readDatabase()).faqs });
  if (resource === "faq" && id === "ask" && method === "POST") {
    const body = await json(request);
    return NextResponse.json(answerQuestion(required(body.question, "Question", 500), (await readDatabase()).faqs));
  }

  if (resource === "images" && id && method === "GET") {
    if (!/^[a-f0-9-]{36}\.(jpg|png|webp)$/.test(id)) fail(404, "Image not found.");
    try {
      let bytes: Buffer;
      if (useMongo) {
        const stream = (await imageBucket()).openDownloadStreamByName(id);
        const chunks: Buffer[] = [];
        for await (const chunk of stream) chunks.push(Buffer.from(chunk));
        bytes = Buffer.concat(chunks);
      } else bytes = await readFile(path.join(process.cwd(), "data", "uploads", id));
      const type = id.endsWith("png") ? "image/png" : id.endsWith("webp") ? "image/webp" : "image/jpeg";
      return new NextResponse(new Uint8Array(bytes).buffer as ArrayBuffer, { headers: { "content-type": type, "cache-control": "public, max-age=3600" } });
    } catch { fail(404, "Image not found."); }
  }

  if (resource === "admin") return await handleAdmin(request, method, id, action, detail);

  if (resource === "listings" && method === "GET") {
    const data = await readDatabase();
    if (id) {
      const listing = data.listings.find((item) => item.id === id && item.status !== "removed" && data.users.some((user) => user.id === item.sellerId && user.status === "active"));
      if (!listing) fail(404, "Listing not found.");
      return NextResponse.json({ listing: listingView(data, listing) });
    }
    const query = clean(request.nextUrl.searchParams.get("q")).toLowerCase();
    const kind = clean(request.nextUrl.searchParams.get("kind"));
    const category = clean(request.nextUrl.searchParams.get("category"));
    const listings = data.listings.filter((listing) => listing.status === "active" && data.users.some((u) => u.id === listing.sellerId && u.status === "active") && (!kind || listing.kind === kind) && (!category || listing.category === category) && (!query || [listing.title, listing.author, listing.isbn, listing.category].some((item) => item.toLowerCase().includes(query)))).sort((a, b) => ranks[activeTier(data.users.find((u) => u.id === b.sellerId))] - ranks[activeTier(data.users.find((u) => u.id === a.sellerId))]).map((listing) => listingView(data, listing));
    return NextResponse.json({ listings });
  }

  if (resource === "me") {
    const user = await userOrFail(request);
    if (method === "GET") return NextResponse.json({ user: accountView(user) });
    if (method === "PATCH") {
      const body = await json(request);
      const updated = await updateDatabase((data) => {
        const mine = data.users.find((item) => item.id === user.id)!;
        if (body.name !== undefined) mine.name = required(body.name, "Name", 80);
        if (body.area !== undefined) mine.area = clean(body.area, 100);
        if (body.phone !== undefined) {
          const phone = clean(body.phone, 20);
          if (phone && !/^\+?[0-9\s-]{10,16}$/.test(phone)) fail(400, "Enter a valid mobile number.");
          mine.phone = phone;
        }
        if (body.contactEmail !== undefined) {
          const contactEmail = clean(body.contactEmail, 254).toLowerCase();
          if (contactEmail && !/^[^\s@]+@gmail\.com$/.test(contactEmail)) fail(400, "Enter a Gmail address.");
          mine.contactEmail = contactEmail;
        }
        if (body.address !== undefined) mine.address = clean(body.address, 300);
        if (body.profilePhoto !== undefined) {
          const photo = clean(body.profilePhoto, 150);
          if (photo && !/^\/api\/v1\/images\/[a-f0-9-]{36}\.(jpg|png|webp)$/.test(photo)) fail(400, "Upload a valid profile photo.");
          mine.profilePhoto = photo;
        }
        return mine;
      });
      return NextResponse.json({ user: accountView(updated) });
    }
  }
  if (resource === "wishlist") {
    const user = await userOrFail(request);
    if (method === "GET") {
      const db = await readDatabase();
      const mine = db.users.find((item) => item.id === user.id)!;
      return NextResponse.json({ ids: mine.wishlist ?? [], listings: db.listings.filter((item) => (mine.wishlist ?? []).includes(item.id) && item.status === "active").map((item) => listingView(db, item)) });
    }
    if (id && (method === "POST" || method === "DELETE")) {
      const ids = await updateDatabase((db) => {
        const mine = db.users.find((item) => item.id === user.id)!;
        const listing = db.listings.find((item) => item.id === id && item.status === "active");
        if (method === "POST" && !listing) fail(404, "Book not found.");
        mine.wishlist ??= [];
        if (method === "POST" && !mine.wishlist.includes(id)) mine.wishlist.push(id);
        if (method === "DELETE") mine.wishlist = mine.wishlist.filter((item) => item !== id);
        return mine.wishlist;
      });
      return NextResponse.json({ ids });
    }
  }

  if (resource === "seller" && method === "POST") {
    const user = await userOrFail(request);
    const body = await json(request);
    const name = required(body.name, "Full name", 80);
    const phone = required(body.phone, "Mobile number", 20);
    const area = required(body.area, "Pickup area", 100);
    if (!/^\+?[0-9\s-]{10,16}$/.test(phone)) fail(400, "Enter a valid mobile number.");
    const updated = await updateDatabase((data) => {
      const mine = data.users.find((item) => item.id === user.id)!;
      mine.name = name; mine.phone = phone; mine.area = area; mine.upi = clean(body.upi, 100); mine.seller = true;
      return mine;
    });
    return NextResponse.json({ user: accountView(updated) });
  }

  if (resource === "plans") return await handlePlans(request, method, id, action);
  if (resource === "plan-notifications" && id && method === "DELETE") {
    const user = await userOrFail(request);
    await updateDatabase((data) => {
      const account = data.users.find((item) => item.id === user.id)!;
      account.planNotifications = (account.planNotifications ?? []).filter((item) => item.id !== id);
    });
    return NextResponse.json({ ok: true });
  }

  if (resource === "my-listings" && method === "GET") {
    const user = await userOrFail(request);
    const data = await readDatabase();
    return NextResponse.json({ listings: data.listings.filter((listing) => listing.sellerId === user.id).map((listing) => listingView(data, listing)) });
  }

  if (resource === "uploads" && method === "POST") {
    await userOrFail(request);
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) fail(400, "Choose an image.");
    if (file.size > 5_000_000) fail(400, "Image must be 5 MB or smaller.");
    const extension = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : file.type === "image/jpeg" ? "jpg" : fail(400, "Use a JPG, PNG or WebP image.");
    const filename = `${crypto.randomUUID()}.${extension}`;
    const bytes = Buffer.from(await file.arrayBuffer());
    if (useMongo) {
      const stream = (await imageBucket()).openUploadStream(filename, { metadata: { contentType: file.type } });
      stream.end(bytes);
      await finished(stream);
    } else {
      const directory = path.join(process.cwd(), "data", "uploads");
      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, filename), bytes, { flag: "wx" });
    }
    return NextResponse.json({ path: `/api/v1/images/${filename}` }, { status: 201 });
  }

  if (resource === "listings" && method === "POST") {
    const user = await userOrFail(request);
    if (!user.seller) fail(403, "Complete seller registration before listing a book.");
    const body = await json(request);
    const kind: "sale" | "donation" = body.kind === "donation" ? "donation" : body.kind === "sale" ? "sale" : fail(400, "Choose sale or donation.");
    const isbn = canonicalIsbn(required(body.isbn, "ISBN", 20));
    if (!isbn) fail(400, "Enter a valid ISBN-10 or ISBN-13 including its check digit.");
    const pricePaise = kind === "donation" ? 0 : Math.round(Number(body.price) * 100);
    if (kind === "sale" && (!Number.isSafeInteger(pricePaise) || pricePaise < 100 || pricePaise > 10_000_000)) fail(400, "Enter a price between ₹1 and ₹100,000.");
    const availableQuantity = Number(body.availableQuantity ?? 1);
    if (!Number.isSafeInteger(availableQuantity) || availableQuantity < 1 || availableQuantity > 999) fail(400, "Enter an available quantity from 1 to 999.");
    const images = Array.isArray(body.images) ? body.images.filter((image): image is string => typeof image === "string" && /^\/api\/v1\/images\/[a-f0-9-]{36}\.(jpg|png|webp)$/.test(image)).slice(0, 5) : [];
    const listing = await updateDatabase((data) => {
      if (data.listings.some((item) => item.sellerId === user.id && item.status === "active" && canonicalIsbn(item.isbn) === isbn)) fail(409, "You already have an active listing for this edition. Update its quantity instead.");
      const item = { id: newId("listing"), sellerId: user.id, kind, title: required(body.title, "Title", 120), author: required(body.author, "Author", 100), isbn, category: required(body.category, "Category", 80), condition: required(body.condition, "Condition", 30), description: clean(body.description, 1000), area: user.area || "Area not set", pricePaise, mrpPaise: Math.max(0, Math.round(Number(body.mrp || 0) * 100) || 0), images, availableQuantity, status: "active" as const, createdAt: now() };
      data.listings.unshift(item);
      return item;
    });
    return NextResponse.json({ listing }, { status: 201 });
  }

  if (resource === "listings" && id && method === "PATCH") {
    const user = await userOrFail(request);
    const body = await json(request);
    const listing = await updateDatabase((data) => {
      const item = data.listings.find((candidate) => candidate.id === id && candidate.sellerId === user.id);
      if (!item) fail(404, "Listing not found.");
      if (item.status !== "active") fail(409, "This listing can no longer be edited.");
      for (const field of ["title", "author", "category", "condition", "description"] as const) if (body[field] !== undefined) item[field] = clean(body[field], field === "description" ? 1000 : 120);
      if (body.status === "removed") item.status = "removed";
      if (body.availableQuantity !== undefined) {
        const quantity = Number(body.availableQuantity);
        if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999) fail(400, "Enter an available quantity from 1 to 999.");
        const reserved = data.orders.filter((order) => order.listingId === item.id && order.status === "pending_payment" && !!order.reservedUntil && order.reservedUntil > now()).length;
        if (quantity < reserved) fail(409, "Quantity cannot be less than active checkouts.");
        item.availableQuantity = quantity;
      }
      if (body.price !== undefined && item.kind === "sale") {
        const paise = Math.round(Number(body.price) * 100);
        if (!Number.isSafeInteger(paise) || paise < 100) fail(400, "Enter a valid price.");
        item.pricePaise = paise;
      }
      return item;
    });
    return NextResponse.json({ listing });
  }

  if (resource === "chats") return await handleChats(request, method, id, action);
  if (resource === "orders") return await handleOrders(request, method, id, action);
  if (resource === "reviews") return await handleReviews(request, method);
  if (resource === "donation-requests") return await handleDonations(request, method, id);

  if (resource === "queries" && method === "GET") {
    const user = await userOrFail(request);
    return NextResponse.json({ queries: (await readDatabase()).queries.filter((query) => query.userId === user.id) });
  }
  if (resource === "queries" && method === "POST") {
    const user = await userOrFail(request);
    const body = await json(request);
    const query = await updateDatabase((data) => {
      const item = { id: newId("query"), userId: user.id, subject: required(body.subject, "Subject", 100), message: required(body.message, "Message", 2000), status: "open" as const, createdAt: now() };
      data.queries.unshift(item); return item;
    });
    return NextResponse.json({ query }, { status: 201 });
  }
  if (resource === "reports" && method === "POST") {
    const user = await userOrFail(request);
    const body = await json(request);
    const targetType = body.targetType;
    if (targetType !== "user" && targetType !== "listing" && targetType !== "order") fail(400, "Invalid report target.");
    const report = await updateDatabase((data) => {
      const targetExists = targetType === "listing" ? data.listings.some((item) => item.id === body.targetId) : targetType === "order" ? data.orders.some((item) => item.id === body.targetId && [item.buyerId, item.sellerId].includes(user.id)) : data.users.some((item) => item.id === body.targetId);
      if (!targetExists) fail(404, "Report target not found.");
      const item = { id: newId("report"), reporterId: user.id, targetType: targetType as "user" | "listing" | "order", targetId: required(body.targetId, "Target"), reason: required(body.reason, "Reason", 100), details: clean(body.details, 2000), status: "open" as const, createdAt: now() };
      data.reports.unshift(item); return item;
    });
    return NextResponse.json({ report }, { status: 201 });
  }

  fail(404, "Endpoint not found.");
}

async function handleChats(request: NextRequest, method: string, id?: string, action?: string) {
  const user = await userOrFail(request);
  if (!id && method === "GET") {
    const data = await readDatabase();
    return NextResponse.json({ chats: data.chats.filter((chat) => chat.buyerId === user.id || chat.sellerId === user.id).map((chat) => chatView(data, chat, user.id)) });
  }
  if (!id && method === "POST") {
    const body = await json(request);
    const listingId = required(body.listingId, "Listing");
    const chat = await updateDatabase((data) => {
      const listing = data.listings.find((item) => item.id === listingId && data.users.some((seller) => seller.id === item.sellerId && seller.status === "active") && (item.status === "active" || data.orders.some((order) => order.listingId === item.id && order.buyerId === user.id && order.paymentStatus === "paid")));
      if (!listing) fail(404, "Listing not found.");
      if (listing.sellerId === user.id) fail(400, "You cannot chat with yourself about your listing.");
      let existing = data.chats.find((item) => item.listingId === listingId && item.buyerId === user.id);
      if (!existing) { existing = { id: newId("chat"), listingId, buyerId: user.id, sellerId: listing.sellerId, messages: [] }; data.chats.unshift(existing); }
      return existing;
    });
    const data = await readDatabase();
    return NextResponse.json({ chat: chatView(data, chat, user.id) });
  }
  if (id && method === "GET") {
    const data = await readDatabase();
    const chat = data.chats.find((item) => item.id === id && [item.buyerId, item.sellerId].includes(user.id));
    if (!chat) fail(404, "Chat not found.");
    return NextResponse.json({ chat: chatView(data, chat, user.id) });
  }
  if (id && action === "messages" && method === "POST") {
    const body = await json(request);
    const text = required(body.text, "Message", 2000);
    const message = await updateDatabase((data) => {
      const chat = data.chats.find((item) => item.id === id && [item.buyerId, item.sellerId].includes(user.id));
      if (!chat) fail(404, "Chat not found.");
      const item = { id: newId("message"), senderId: user.id, text, createdAt: now() };
      chat.messages.push(item); return item;
    });
    return NextResponse.json({ message }, { status: 201 });
  }
  fail(404, "Chat endpoint not found.");
}

async function completePlanPayment(payment: RazorpayPayment) {
  return updateDatabase((data) => {
    const purchase = data.planPurchases?.find((item) => item.razorpayOrderId === payment.order_id);
    if (!purchase || payment.currency !== "INR" || payment.amount !== purchase.amountPaise || payment.status !== "captured") fail(400, "Payment does not match a plan purchase.");
    if (purchase.status === "paid") {
      if (purchase.razorpayPaymentId !== payment.id) fail(409, "This purchase already has a payment.");
      return purchase;
    }
    const user = data.users.find((item) => item.id === purchase.userId);
    if (!user) fail(404, "Seller not found.");
    const start = activeTier(user) === purchase.tier && user.planExpiresAt ? new Date(user.planExpiresAt) : new Date();
    user.plan = purchase.tier;
    user.planExpiresAt = addMonths(start, purchase.months).toISOString();
    (user.planNotifications ??= []).push({ id: newId("plan-notification"), tier: purchase.tier, expiresAt: user.planExpiresAt });
    purchase.status = "paid";
    purchase.razorpayPaymentId = payment.id;
    return purchase;
  });
}

async function handlePlans(request: NextRequest, method: string, id?: string, action?: string) {
  const user = await userOrFail(request);
  if (!user.seller) fail(403, "Register as a seller first.");
  if (!id && method === "GET") return NextResponse.json({ tier: activeTier(user), expiresAt: user.planExpiresAt ?? null, prices });
  if (!id && method === "POST") {
    const body = await json(request);
    const tier = clean(body.tier) as PaidTier;
    const months = Number(body.months);
    if (!Object.hasOwn(prices, tier) || ![1, 6, 12].includes(months)) fail(400, "Choose a valid plan and duration.");
    const keyId = publicKey();
    const purchase = await updateDatabase((data) => {
      const item = { id: newId("plan"), userId: user.id, tier, months, amountPaise: prices[tier][months], status: "pending" as const, createdAt: now() };
      (data.planPurchases ??= []).push(item);
      return item;
    });
    const created = await createRazorpayOrder(purchase.id, purchase.amountPaise);
    if (!created.id || created.amount !== purchase.amountPaise || created.currency !== "INR") fail(502, "Payment order could not be created.");
    await updateDatabase((data) => { const item = data.planPurchases!.find((p) => p.id === purchase.id)!; item.razorpayOrderId = created.id; });
    return NextResponse.json({ purchaseId: purchase.id, keyId, razorpayOrderId: created.id, amountPaise: purchase.amountPaise, currency: "INR", email: user.email, name: "BookCycle", description: `${tier} seller plan` });
  }
  if (id && action === "verify" && method === "POST") {
    const body = await json(request);
    const purchase = (await readDatabase()).planPurchases?.find((item) => item.id === id && item.userId === user.id);
    if (!purchase) fail(404, "Plan purchase not found.");
    const paymentId = required(body.razorpay_payment_id, "Payment ID", 100);
    const providerId = required(body.razorpay_order_id, "Razorpay order ID", 100);
    const signature = required(body.razorpay_signature, "Payment signature", 200);
    if (!purchase.razorpayOrderId || purchase.razorpayOrderId !== providerId || !verifyCheckout(purchase.razorpayOrderId, paymentId, signature)) fail(400, "Payment verification failed.");
    let payment = await fetchPayment(paymentId);
    if (payment.order_id !== purchase.razorpayOrderId || payment.amount !== purchase.amountPaise || payment.currency !== "INR") fail(400, "Payment details do not match this plan.");
    payment = await capturePayment(payment);
    if (payment.status !== "captured") fail(409, "Payment has not been captured yet.");
    await completePlanPayment(payment);
    return NextResponse.json({ user: accountView((await readDatabase()).users.find((item) => item.id === user.id)!) });
  }
  fail(404, "Plan endpoint not found.");
}

async function handleOrders(request: NextRequest, method: string, id?: string, action?: string) {
  const user = await userOrFail(request);
  if (!id && method === "GET") {
    const data = await readDatabase();
    return NextResponse.json({ orders: data.orders.filter((order) => order.buyerId === user.id || order.sellerId === user.id).map((order) => orderView(data, order)) });
  }
  if (!id && method === "POST") {
    const body = await json(request);
    const handover: "pickup" | "delivery" = body.handover === "delivery" ? "delivery" : "pickup";
    const order = await updateDatabase((data) => {
      const listing = data.listings.find((item) => item.id === body.listingId && item.kind === "sale" && item.status === "active" && data.users.some((seller) => seller.id === item.sellerId && seller.status === "active"));
      if (!listing || !listing.availableQuantity) fail(404, "This book is not available for purchase.");
      if (listing.sellerId === user.id) fail(400, "You cannot buy your own listing.");
      const existing = data.orders.find((item) => item.listingId === listing.id && item.buyerId === user.id && item.status === "pending_payment");
      if (existing) return existing;
      const seller = data.users.find((item) => item.id === listing.sellerId);
      const { feePaise, totalPaise } = activeTier(seller) === "platinum" ? { feePaise: 0, totalPaise: listing.pricePaise } : priceQuote(listing.pricePaise);
      const createdAt = now();
      const item = { id: newId("order"), listingId: listing.id, buyerId: user.id, sellerId: listing.sellerId, amountPaise: listing.pricePaise, feePaise, totalPaise, handover, status: "pending_payment" as const, paymentStatus: "pending" as const, trackingNumber: `BC-${Date.now().toString(36).toUpperCase()}`, createdAt, history: [{ label: "Order started", at: createdAt }] };
      data.orders.unshift(item); return item;
    });
    return NextResponse.json({ order }, { status: 201 });
  }
  if (id && method === "GET") {
    const data = await readDatabase();
    const order = data.orders.find((item) => item.id === id && [item.buyerId, item.sellerId].includes(user.id));
    if (!order) fail(404, "Order not found.");
    return NextResponse.json({ order: orderView(data, order) });
  }
  if (id && action === "checkout" && method === "POST") {
    const data = await readDatabase();
    const order = data.orders.find((item) => item.id === id && item.buyerId === user.id);
    if (!order) fail(404, "Order not found.");
    if (order.status !== "pending_payment") fail(409, "This order has already been processed.");
    const keyId = publicKey();
    await updateDatabase((db) => {
      const current = db.orders.find((item) => item.id === id && item.buyerId === user.id);
      if (!current || current.status !== "pending_payment") fail(409, "This order has already been processed.");
      const listing = db.listings.find((item) => item.id === current.listingId && item.status === "active");
      if (!listing) fail(409, "This book is no longer available.");
      const activeReservations = db.orders.filter((candidate) => candidate.listingId === listing.id && candidate.id !== current.id && candidate.status === "pending_payment" && !!candidate.reservedUntil && candidate.reservedUntil > now()).length;
      if ((listing.availableQuantity ?? 0) <= activeReservations) fail(409, "All available copies are being checked out. Try again shortly.");
      current.reservedUntil = new Date(Date.now() + 15 * 60_000).toISOString();
    });
    let razorpayOrderId = order.razorpayOrderId;
    if (!razorpayOrderId) {
      const created = await createRazorpayOrder(order.id, order.totalPaise);
      if (created.amount !== order.totalPaise || created.currency !== "INR" || !created.id) fail(502, "Razorpay returned an invalid order.");
      razorpayOrderId = created.id;
      await updateDatabase((db) => {
        const item = db.orders.find((candidate) => candidate.id === id && candidate.buyerId === user.id);
        if (!item || item.status !== "pending_payment") fail(409, "This order has already been processed.");
        item.razorpayOrderId ||= created.id;
      });
      razorpayOrderId = (await readDatabase()).orders.find((item) => item.id === id)?.razorpayOrderId;
    }
    return NextResponse.json({ keyId, razorpayOrderId, amountPaise: order.totalPaise, currency: "INR", name: "BookCycle", description: "Book purchase", email: user.email });
  }
  if (id && action === "verify" && method === "POST") {
    const body = await json(request);
    const data = await readDatabase();
    const order = data.orders.find((item) => item.id === id && item.buyerId === user.id);
    if (!order) fail(404, "Order not found.");
    const paymentId = required(body.razorpay_payment_id, "Payment ID", 100);
    const providerOrderId = required(body.razorpay_order_id, "Razorpay order ID", 100);
    const signature = required(body.razorpay_signature, "Payment signature", 200);
    if (!order.razorpayOrderId || order.razorpayOrderId !== providerOrderId || !verifyCheckout(providerOrderId, paymentId, signature)) fail(400, "Payment verification failed.");
    let payment = await fetchPayment(paymentId);
    if (payment.order_id !== providerOrderId || payment.amount !== order.totalPaise || payment.currency !== "INR") fail(400, "Payment details do not match this order.");
    payment = await capturePayment(payment);
    if (payment.status !== "captured") fail(409, "Payment has not been captured yet.");
    const completed = await completePayment(payment);
    if (completed.paymentStatus !== "paid" || completed.razorpayPaymentId !== payment.id) fail(409, "Book unavailable after payment. A refund has been initiated; contact support if it is delayed.");
    return NextResponse.json({ order: completed });
  }
  if (id && action === "confirm" && method === "POST") {
    const order = await updateDatabase((data) => {
      const item = data.orders.find((candidate) => candidate.id === id && candidate.buyerId === user.id);
      if (!item) fail(404, "Order not found.");
      if (item.status !== "placed") fail(409, "Only placed orders can be confirmed.");
      item.status = "confirmed"; item.history.push({ label: "Buyer confirmed handover", at: now() }); return item;
    });
    return NextResponse.json({ order });
  }
  fail(404, "Order endpoint not found.");
}

async function completePayment(payment: RazorpayPayment) {
  try { return await updateDatabase((data) => {
    const order = data.orders.find((item) => item.razorpayOrderId === payment.order_id);
    if (!order || payment.currency !== "INR" || payment.amount !== order.totalPaise || payment.status !== "captured") fail(400, "Payment does not match an order.");
    if (order.paymentStatus === "refunded" || (order.paymentStatus === "refund_pending" && order.razorpayRefundId)) return order;
    if (order.paymentStatus === "refund_pending") fail(409, "Refund still needs confirmation.");
    if (order.paymentStatus === "paid") {
      if (order.razorpayPaymentId !== payment.id) fail(409, "Order already has another payment.");
      return order;
    }
    const listing = data.listings.find((item) => item.id === order.listingId && item.status === "active" && (item.availableQuantity ?? 0) > 0);
    if (!listing) fail(409, "Book became unavailable after payment. Contact support for a refund.");
    const otherReservations = data.orders.filter((item) => item.id !== order.id && item.listingId === listing.id && item.status === "pending_payment" && !!item.reservedUntil && item.reservedUntil > now()).length;
    if (!order.reservedUntil || order.reservedUntil <= now()) {
      if ((listing.availableQuantity ?? 0) <= otherReservations) fail(409, "Book became unavailable after payment. Contact support for a refund.");
    }
    order.paymentStatus = "paid";
    order.paymentMethod = "razorpay";
    order.razorpayPaymentId = payment.id;
    order.status = "placed";
    order.history.push({ label: "Razorpay payment captured", at: now() });
    listing.availableQuantity = (listing.availableQuantity ?? 0) - 1;
    if (listing.availableQuantity === 0) listing.status = "sold";
    delete order.reservedUntil;
    return order;
  }); } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 409) throw error;
    const pending = await updateDatabase((data) => {
      const order = data.orders.find((item) => item.razorpayOrderId === payment.order_id);
      if (!order) fail(400, "Payment does not match an order.");
      if (order.paymentStatus === "paid" || order.paymentStatus === "refunded" || order.paymentStatus === "refund_pending") return order;
      order.paymentStatus = "refund_pending";
      order.status = "cancelled";
      delete order.reservedUntil;
      order.razorpayPaymentId = payment.id;
      order.history.push({ label: "Book unavailable; refund requested", at: now() });
      return order;
    });
    if (pending.paymentStatus === "paid" && pending.razorpayPaymentId === payment.id) return pending;
    if (pending.paymentStatus === "refund_pending" && pending.razorpayPaymentId === payment.id && !pending.razorpayRefundId) {
      const refund = await refundPayment(payment);
      return updateDatabase((data) => {
        const order = data.orders.find((item) => item.id === pending.id)!;
        order.razorpayRefundId = refund.id;
        if (refund.status === "processed") order.paymentStatus = "refunded";
        order.history.push({ label: refund.status === "processed" ? "Refund processed" : "Refund pending", at: now() });
        return order;
      });
    }
    return pending;
  }
}

async function handleReviews(request: NextRequest, method: string) {
  if (method === "GET") {
    const data = await readDatabase();
    const sellerId = request.nextUrl.searchParams.get("sellerId");
    const listingId = request.nextUrl.searchParams.get("listingId");
    const reviewerId = request.nextUrl.searchParams.get("reviewerId");
    const viewer = await currentUser(request);
    if (reviewerId && reviewerId !== viewer?.id) fail(403, "You can only view your own written reviews.");
    return NextResponse.json({ reviews: data.reviews.filter((review) => review.status !== "removed" && (!sellerId || review.sellerId === sellerId) && (!listingId || review.listingId === listingId) && (!reviewerId || review.reviewerId === reviewerId)).map((review) => ({ ...review, reviewer: data.users.find((user) => user.id === review.reviewerId)?.name ?? "Reader" })) });
  }
  if (method === "POST") {
    const user = await userOrFail(request);
    const body = await json(request);
    const rating = Number(body.rating);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) fail(400, "Choose a rating from 1 to 5.");
    const review = await updateDatabase((data) => {
      const order = data.orders.find((item) => item.id === body.orderId && item.buyerId === user.id && item.status === "confirmed");
      if (!order) fail(403, "You can review a seller after confirming an order.");
      if (data.reviews.some((item) => item.orderId === order.id)) fail(409, "This order has already been reviewed.");
      const item = { id: newId("review"), orderId: order.id, listingId: order.listingId, sellerId: order.sellerId, reviewerId: user.id, rating, comment: clean(body.comment, 1000), createdAt: now() };
      data.reviews.unshift(item); return item;
    });
    return NextResponse.json({ review }, { status: 201 });
  }
  fail(405, "Method not allowed.");
}

async function handleDonations(request: NextRequest, method: string, id?: string) {
  const user = await userOrFail(request);
  if (method === "GET") {
    const data = await readDatabase();
    return NextResponse.json({ requests: data.donationRequests.filter((item) => item.requesterId === user.id || data.listings.some((listing) => listing.id === item.listingId && listing.sellerId === user.id)).map((item) => ({ ...item, listing: data.listings.find((listing) => listing.id === item.listingId), requester: data.users.find((person) => person.id === item.requesterId)?.name })) });
  }
  if (!id && method === "POST") {
    const body = await json(request);
    const donation = await updateDatabase((data) => {
      const listing = data.listings.find((item) => item.id === body.listingId && item.kind === "donation" && item.status === "active" && data.users.some((seller) => seller.id === item.sellerId && seller.status === "active"));
      if (!listing || !listing.availableQuantity) fail(404, "Donation not available.");
      if (listing.sellerId === user.id) fail(400, "You cannot request your own donation.");
      if (data.donationRequests.some((item) => item.listingId === listing.id && item.requesterId === user.id && item.status !== "declined")) fail(409, "You have already requested this book.");
      const item = { id: newId("donation"), listingId: listing.id, requesterId: user.id, message: required(body.message, "Message", 500), status: "pending" as const, createdAt: now() };
      data.donationRequests.unshift(item); return item;
    });
    return NextResponse.json({ request: donation }, { status: 201 });
  }
  if (id && method === "PATCH") {
    const body = await json(request);
    if (body.status !== "accepted" && body.status !== "declined" && body.status !== "received") fail(400, "Choose accepted, declined or received.");
    const donation = await updateDatabase((data) => {
      const item = data.donationRequests.find((candidate) => candidate.id === id);
      const listing = data.listings.find((candidate) => candidate.id === item?.listingId);
      if (!item || !listing) fail(404, "Donation request not found.");
      if (body.status === "received") {
        if (item.requesterId !== user.id) fail(403, "Only the recipient can confirm receipt.");
        if (item.status !== "accepted") fail(409, "Only accepted donations can be marked received.");
        item.status = "received";
        item.receivedAt = now();
        return item;
      }
      if (listing.sellerId !== user.id) fail(403, "Only the donor can decide this request.");
      if (item.status !== "pending" || listing.status !== "active" || !listing.availableQuantity) fail(409, "This request is already closed.");
      item.status = body.status as "accepted" | "declined";
      if (item.status === "accepted") {
        listing.availableQuantity -= 1;
        if (listing.availableQuantity === 0) {
          listing.status = "sold";
          for (const other of data.donationRequests) if (other.listingId === listing.id && other.id !== item.id && other.status === "pending") other.status = "declined";
        }
        if (!data.chats.some((chat) => chat.listingId === listing.id && chat.buyerId === item.requesterId)) data.chats.unshift({ id: newId("chat"), listingId: listing.id, buyerId: item.requesterId, sellerId: user.id, messages: [] });
      }
      return item;
    });
    return NextResponse.json({ request: donation });
  }
  fail(404, "Donation endpoint not found.");
}

async function handleAdmin(request: NextRequest, method: string, id?: string, action?: string, detail?: string) {
  if (id === "session" && method === "GET") return NextResponse.json({ authenticated: isAdmin(request), configured: adminConfigured() });
  if (id === "login" && method === "POST") {
    const body = await json(request);
    if (!checkAdminPassword(clean(body.identifier ?? body.email, 200), clean(body.password, 300))) fail(401, "Invalid admin credentials or setup is incomplete.");
    const response = NextResponse.json({ ok: true });
    response.cookies.set("bc_admin", createSession(process.env.ADMIN_EMAIL!, "admin"), { httpOnly: true, sameSite: "strict", secure: request.nextUrl.protocol === "https:" || request.headers.get("x-forwarded-proto") === "https", path: "/", maxAge: 60 * 60 * 24 * 14 });
    return response;
  }
  if (id === "logout" && method === "POST") {
    adminOrFail(request, true);
    const response = NextResponse.json({ ok: true });
    response.cookies.delete("bc_admin");
    return response;
  }
  adminOrFail(request, method !== "GET");
  const data = await readDatabase();
  if (id === "dashboard" && method === "GET") return NextResponse.json({
    stats: { users: data.users.length, sellers: data.users.filter((u) => u.seller).length, listings: data.listings.length, orders: data.orders.length, donations: data.listings.filter((l) => l.kind === "donation").length, queries: data.queries.length, reports: data.reports.length, openQueries: data.queries.filter((q) => q.status === "open").length, openReports: data.reports.filter((r) => r.status === "open").length },
    containsDemoRecords: data.users.some((user) => ["user-aarav", "user-tanvi", "user-meera", "user-sneha"].includes(user.id)),
    charts: { listingTypes: [{ label: "For sale", value: data.listings.filter((l) => l.kind === "sale").length }, { label: "Donations", value: data.listings.filter((l) => l.kind === "donation").length }], orderStatuses: ["pending_payment", "placed", "confirmed", "cancelled"].map((status) => ({ label: status.replaceAll("_", " "), value: data.orders.filter((order) => order.status === status).length })) },
    recentActivity: [
      ...data.users.map((item) => ({ kind: "User joined", label: item.name, at: item.joinedAt })),
      ...data.listings.map((item) => ({ kind: item.kind === "donation" ? "Donation listed" : "Book listed", label: item.title, at: item.createdAt })),
      ...data.orders.map((item) => ({ kind: "Order placed", label: item.trackingNumber, at: item.createdAt })),
      ...data.queries.map((item) => ({ kind: "Support query", label: item.subject, at: item.createdAt })),
      ...data.reports.map((item) => ({ kind: "Fraud report", label: item.reason, at: item.createdAt })),
    ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8),
    recentOrders: data.orders.slice(0, 5).map((order) => orderView(data, order)), recentReports: data.reports.slice(0, 5), recentQueries: data.queries.slice(0, 5),
  });
  if (id === "users" && method === "GET") return NextResponse.json({ users: data.users.map((user) => ({ ...accountView(user), listingCount: data.listings.filter((listing) => listing.sellerId === user.id).length, orderCount: data.orders.filter((order) => order.buyerId === user.id || order.sellerId === user.id).length })) });
  if (id === "sellers" && method === "GET") return NextResponse.json({ sellers: data.users.filter((user) => user.seller).map((user) => {
    const listings = data.listings.filter((listing) => listing.sellerId === user.id);
    const reviews = data.reviews.filter((review) => review.sellerId === user.id && review.status !== "removed");
    return { ...accountView(user), listingCount: listings.length, activeListings: listings.filter((listing) => listing.status === "active").length, sales: listings.filter((listing) => listing.kind === "sale").length, donations: listings.filter((listing) => listing.kind === "donation").length, orderCount: data.orders.filter((order) => order.sellerId === user.id).length, rating: reviews.length ? Math.round(reviews.reduce((sum, review) => sum + review.rating, 0) / reviews.length * 10) / 10 : null, listings: listings.map((listing) => ({ id: listing.id, title: listing.title, status: listing.status, kind: listing.kind })), recentActivity: [...listings.map((listing) => ({ label: `${listing.kind === "donation" ? "Donated" : "Listed"} ${listing.title}`, at: listing.createdAt })), ...data.orders.filter((order) => order.sellerId === user.id).map((order) => ({ label: `Order ${order.trackingNumber}`, at: order.createdAt }))].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6) };
  }) });
  if (id === "users" && action && detail === "plan" && method === "POST") {
    const body = await json(request);
    const tier = clean(body.tier);
    const months = Number(body.months);
    if (!["registered", "silver", "gold", "platinum"].includes(tier) || (tier !== "registered" && ![1, 6, 12].includes(months))) fail(400, "Choose a valid plan and duration.");
    const updated = await updateDatabase((db) => {
      const user = db.users.find((item) => item.id === action);
      if (!user) fail(404, "User not found.");
      if (!user.seller || user.status !== "active") fail(409, "Choose an active registered seller.");
      if (tier === "registered") { delete user.plan; delete user.planExpiresAt; }
      else {
        user.plan = tier as PaidTier;
        user.planExpiresAt = addMonths(new Date(), months).toISOString();
        (user.planNotifications ??= []).push({ id: newId("plan-notification"), tier: user.plan, expiresAt: user.planExpiresAt });
      }
      return user;
    });
    return NextResponse.json({ user: accountView(updated) });
  }
  if (id === "users" && action && detail === "suspend" && method === "POST") {
    const user = await updateDatabase((db) => { const item = db.users.find((candidate) => candidate.id === action); if (!item) fail(404, "User not found."); if (item.status === "removed") fail(409, "Restore this account before suspending it."); item.status = "suspended"; return item; });
    return NextResponse.json({ user: accountView(user) });
  }
  if (id === "users" && action && detail === "remove" && method === "POST") {
    const user = await updateDatabase((db) => {
      const item = db.users.find((candidate) => candidate.id === action);
      if (!item) fail(404, "User not found.");
      item.status = "removed";
      for (const listing of db.listings) if (listing.sellerId === item.id && listing.status === "active") listing.status = "removed";
      return item;
    });
    return NextResponse.json({ user: accountView(user) });
  }
  if (id === "users" && action && detail === "restore" && method === "POST") {
    const user = await updateDatabase((db) => {
      const item = db.users.find((candidate) => candidate.id === action);
      if (!item) fail(404, "User not found.");
      item.status = "active"; return item;
    });
    return NextResponse.json({ user: accountView(user) });
  }
  if (id === "listings" && method === "GET") return NextResponse.json({ listings: data.listings.map((listing) => listingView(data, listing)) });
  if (id === "donations" && method === "GET") return NextResponse.json({ donations: data.listings.filter((listing) => listing.kind === "donation").map((listing) => ({ ...listingView(data, listing), requestCount: data.donationRequests.filter((item) => item.listingId === listing.id).length })) });
  if (id === "donationRequests" && method === "GET") return NextResponse.json({ donationRequests: data.donationRequests.map((item) => ({ ...item, listingTitle: data.listings.find((listing) => listing.id === item.listingId)?.title ?? "Unknown book", requester: data.users.find((user) => user.id === item.requesterId)?.name ?? "Unknown", donor: data.users.find((user) => user.id === data.listings.find((listing) => listing.id === item.listingId)?.sellerId)?.name ?? "Unknown" })) });
  if (id === "donationRequests" && action && detail === "decline" && method === "POST") {
    const donationRequest = await updateDatabase((db) => { const item = db.donationRequests.find((candidate) => candidate.id === action); if (!item) fail(404, "Donation request not found."); if (item.status !== "pending") fail(409, "Only pending requests can be declined."); item.status = "declined"; return item; });
    return NextResponse.json({ request: donationRequest });
  }
  if (id === "listings" && action && detail === "remove" && method === "POST") {
    const listing = await updateDatabase((db) => {
      const item = db.listings.find((candidate) => candidate.id === action);
      if (!item) fail(404, "Listing not found.");
      item.status = "removed"; return item;
    });
    return NextResponse.json({ listing });
  }
  if (id === "orders" && method === "GET") return NextResponse.json({ orders: data.orders.map((order) => orderView(data, order)) });
  if (id === "queries" && method === "GET") return NextResponse.json({ queries: data.queries.map((query) => ({ ...query, user: data.users.find((u) => u.id === query.userId)?.name ?? "Unknown" })) });
  if (id === "queries" && action && detail === "reply" && method === "POST") {
    const body = await json(request);
    const query = await updateDatabase((db) => { const item = db.queries.find((candidate) => candidate.id === action); if (!item) fail(404, "Query not found."); item.response = required(body.response, "Response", 2000); item.respondedAt = now(); item.status = "resolved"; return item; });
    return NextResponse.json({ query });
  }
  if (id === "queries" && action && detail === "reopen" && method === "POST") {
    const query = await updateDatabase((db) => { const item = db.queries.find((candidate) => candidate.id === action); if (!item) fail(404, "Query not found."); item.status = "open"; return item; });
    return NextResponse.json({ query });
  }
  if (id === "queries" && action && detail === "resolve" && method === "POST") {
    const query = await updateDatabase((db) => { const item = db.queries.find((candidate) => candidate.id === action); if (!item) fail(404, "Query not found."); item.status = "resolved"; return item; });
    return NextResponse.json({ query });
  }
  if (id === "reports" && method === "GET") return NextResponse.json({ reports: data.reports.map((report) => ({ ...report, reporter: data.users.find((u) => u.id === report.reporterId)?.name ?? "Unknown", target: report.targetType === "user" ? data.users.find((user) => user.id === report.targetId) ?? null : report.targetType === "listing" ? data.listings.find((listing) => listing.id === report.targetId) ?? null : data.orders.find((order) => order.id === report.targetId) ?? null })) });
  if (id === "reports" && action && (detail === "review" || detail === "dismiss") && method === "POST") {
    const report = await updateDatabase((db) => { const item = db.reports.find((candidate) => candidate.id === action); if (!item) fail(404, "Report not found."); item.status = detail === "review" ? "reviewed" : "dismissed"; return item; });
    return NextResponse.json({ report });
  }
  if (id === "reviews" && method === "GET") return NextResponse.json({ reviews: data.reviews.map((review) => ({ ...review, status: review.status ?? "active", reviewer: data.users.find((user) => user.id === review.reviewerId)?.name ?? "Unknown", seller: data.users.find((user) => user.id === review.sellerId)?.name ?? "Unknown", listingTitle: data.listings.find((listing) => listing.id === review.listingId)?.title ?? "Unknown book" })) });
  if (id === "reviews" && action && detail === "remove" && method === "POST") {
    const review = await updateDatabase((db) => { const item = db.reviews.find((candidate) => candidate.id === action); if (!item) fail(404, "Review not found."); item.status = "removed"; return item; });
    return NextResponse.json({ review });
  }
  if (id === "faqs" && method === "GET") return NextResponse.json({ faqs: data.faqs });
  if (id === "faqs" && !action && method === "POST") {
    const body = await json(request);
    const keywords = Array.isArray(body.keywords) ? body.keywords.map((value) => clean(value, 60)).filter(Boolean).slice(0, 20) : [];
    if (!keywords.length) fail(400, "Add at least one keyword for Cloura matching.");
    const faq = await updateDatabase((db) => { const item = { id: newId("faq"), topic: required(body.topic, "Topic", 80), question: required(body.question, "Question", 300), answer: required(body.answer, "Answer", 2000), keywords }; db.faqs.push(item); return item; });
    return NextResponse.json({ faq }, { status: 201 });
  }
  if (id === "faqs" && action && detail === "move" && method === "POST") {
    const body = await json(request);
    if (body.direction !== "up" && body.direction !== "down") fail(400, "Choose up or down.");
    await updateDatabase((db) => { const index = db.faqs.findIndex((candidate) => candidate.id === action); if (index < 0) fail(404, "FAQ not found."); const other = index + (body.direction === "up" ? -1 : 1); if (other >= 0 && other < db.faqs.length) [db.faqs[index], db.faqs[other]] = [db.faqs[other], db.faqs[index]]; });
    return NextResponse.json({ ok: true });
  }
  if (id === "faqs" && action && method === "PATCH") {
    const body = await json(request);
    const faq = await updateDatabase((db) => { const item = db.faqs.find((candidate) => candidate.id === action); if (!item) fail(404, "FAQ not found."); if (body.topic !== undefined) item.topic = required(body.topic, "Topic", 80); if (body.question !== undefined) item.question = required(body.question, "Question", 300); if (body.answer !== undefined) item.answer = required(body.answer, "Answer", 2000); if (body.keywords !== undefined) { const keywords = Array.isArray(body.keywords) ? body.keywords.map((value) => clean(value, 60)).filter(Boolean).slice(0, 20) : []; if (!keywords.length) fail(400, "Add at least one keyword."); item.keywords = keywords; } return item; });
    return NextResponse.json({ faq });
  }
  if (id === "faqs" && action && method === "DELETE") {
    await updateDatabase((db) => { const index = db.faqs.findIndex((candidate) => candidate.id === action); if (index < 0) fail(404, "FAQ not found."); db.faqs.splice(index, 1); });
    return NextResponse.json({ ok: true });
  }
  fail(404, "Admin endpoint not found.");
}

type Context = { params: Promise<{ path: string[] }> };
async function respond(request: NextRequest, method: string, context: Context) {
  let response: NextResponse;
  try {
    const { path } = await context.params;
    response = await handle(request, method, path);
  } catch (error) {
    if (error instanceof ApiError) response = NextResponse.json({ error: error.message }, { status: error.status });
    else { console.error("BookCycle API error", error); const unconfigured = error instanceof Error && /Razorpay is not configured|Razorpay webhook secret is not configured/.test(error.message); response = NextResponse.json({ error: unconfigured ? error.message : "Something went wrong." }, { status: unconfigured ? 503 : 500 }); }
  }
  const origin = request.headers.get("origin");
  const allowed = origin && (origin === process.env.APP_ORIGIN || (process.env.NODE_ENV !== "production" && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)));
  if (allowed) {
    response.headers.set("access-control-allow-origin", origin);
    response.headers.set("access-control-allow-methods", "GET, POST, PATCH, DELETE, OPTIONS");
    response.headers.set("access-control-allow-headers", "authorization, content-type, x-bookcycle-admin");
    response.headers.set("vary", "Origin");
  }
  return response;
}

export const GET = (request: NextRequest, context: Context) => respond(request, "GET", context);
export const POST = (request: NextRequest, context: Context) => respond(request, "POST", context);
export const PATCH = (request: NextRequest, context: Context) => respond(request, "PATCH", context);
export const DELETE = (request: NextRequest, context: Context) => respond(request, "DELETE", context);
export const OPTIONS = (request: NextRequest) => respond(request, "OPTIONS", { params: Promise.resolve({ path: [] }) });
