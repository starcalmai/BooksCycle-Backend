import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { faqs as defaultFaqs, type Faq } from "./faq";
import { mongoDatabase, useMongo } from "./mongo";

export type User = {
  id: string;
  googleSub?: string;
  username?: string;
  passwordHash?: string;
  name: string;
  email: string;
  avatar?: string;
  profilePhoto?: string;
  contactEmail?: string;
  address?: string;
  phone?: string;
  area?: string;
  upi?: string;
  seller: boolean;
  status: "active" | "suspended" | "removed";
  joinedAt: string;
  wishlist?: string[];
  plan?: "silver" | "gold" | "platinum";
  planExpiresAt?: string;
  planNotifications?: { id: string; tier: "silver" | "gold" | "platinum"; expiresAt: string }[];
};

export type PlanPurchase = {
  id: string; userId: string; tier: "silver" | "gold" | "platinum"; months: number;
  amountPaise: number; status: "pending" | "paid"; createdAt: string;
  razorpayOrderId?: string; razorpayPaymentId?: string;
};

export type Listing = {
  id: string;
  sellerId: string;
  kind: "sale" | "donation";
  title: string;
  author: string;
  isbn: string;
  category: string;
  condition: string;
  description: string;
  area: string;
  pricePaise: number;
  mrpPaise: number;
  images: string[];
  availableQuantity?: number;
  status: "active" | "sold" | "removed";
  createdAt: string;
  reservedByOrderId?: string;
  reservedUntil?: string;
};

export type Chat = {
  id: string;
  listingId: string;
  buyerId: string;
  sellerId: string;
  messages: { id: string; senderId: string; text: string; createdAt: string }[];
};

export type Order = {
  id: string;
  listingId: string;
  buyerId: string;
  sellerId: string;
  amountPaise: number;
  feePaise: number;
  totalPaise: number;
  handover: "pickup" | "delivery";
  status: "pending_payment" | "placed" | "confirmed" | "cancelled";
  paymentStatus: "pending" | "paid" | "failed" | "refund_pending" | "refunded";
  trackingNumber: string;
  createdAt: string;
  history: { label: string; at: string }[];
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  razorpayRefundId?: string;
  reservedUntil?: string;
  paymentMethod?: "razorpay";
};

export type Review = {
  id: string;
  orderId: string;
  listingId: string;
  sellerId: string;
  reviewerId: string;
  rating: number;
  comment: string;
  createdAt: string;
  status?: "active" | "removed";
};

export type DonationRequest = {
  id: string;
  listingId: string;
  requesterId: string;
  message: string;
  status: "pending" | "accepted" | "declined" | "received";
  receivedAt?: string;
  createdAt: string;
};

export type Query = {
  id: string;
  userId?: string;
  subject: string;
  message: string;
  status: "open" | "resolved";
  createdAt: string;
  response?: string;
  respondedAt?: string;
};

export type Report = {
  id: string;
  reporterId: string;
  targetType: "user" | "listing" | "order";
  targetId: string;
  reason: string;
  details: string;
  status: "open" | "reviewed" | "dismissed";
  createdAt: string;
};

export type Database = {
  planPurchases?: PlanPurchase[];
  users: User[];
  listings: Listing[];
  chats: Chat[];
  orders: Order[];
  reviews: Review[];
  donationRequests: DonationRequest[];
  queries: Query[];
  reports: Report[];
  faqs: Faq[];
};

const dataFile = process.env.BOOKCYCLE_DATA_FILE || path.join(process.cwd(), "data", "bookcycle.json");
const sampleDate = "2026-12-14T10:30:00.000Z";

function initialData(): Database {
  return {
    users: [
      { id: "user-aarav", name: "Aarav Mehta", email: "aarav@example.test", area: "Rohini, Delhi", seller: true, status: "active", joinedAt: sampleDate },
      { id: "user-tanvi", name: "Tanvi Sharma", email: "tanvi@example.test", area: "Powai, Mumbai", seller: true, status: "active", joinedAt: sampleDate },
      { id: "user-meera", name: "Meera Kulkarni", email: "meera@example.test", area: "Bandra West, Mumbai", seller: false, status: "active", joinedAt: sampleDate },
      { id: "user-sneha", name: "Sneha Pillai", email: "sneha@example.test", area: "Andheri East, Mumbai", seller: false, status: "active", joinedAt: sampleDate },
    ],
    listings: [
      { id: "listing-accountancy", sellerId: "user-aarav", kind: "sale", title: "Accountancy for Class 11", author: "S. K. Grewal", isbn: "9789355260118", category: "School & Textbooks", condition: "Good", description: "2024 edition, Volume 1. A few pencil marks that erase cleanly.", area: "Rohini, Delhi", pricePaise: 18000, mrpPaise: 46000, images: [], status: "active", createdAt: sampleDate },
      { id: "listing-salt-road", sellerId: "user-meera", kind: "sale", title: "The Salt Road", author: "Ira Menon", isbn: "9780143458185", category: "Fiction", condition: "Like new", description: "A pre-loved novel in excellent condition.", area: "Bandra West, Mumbai", pricePaise: 16500, mrpPaise: 39900, images: [], status: "active", createdAt: sampleDate },
      { id: "listing-physics", sellerId: "user-aarav", kind: "sale", title: "Objective Physics", author: "D. C. Pandit", isbn: "9789355011147", category: "Competitive Exams", condition: "Good", description: "JEE practice book with clean pages.", area: "Rohini, Delhi", pricePaise: 22000, mrpPaise: 65000, images: [], status: "active", createdAt: sampleDate },
      { id: "listing-biology", sellerId: "user-tanvi", kind: "donation", title: "NCERT Biology Class 11", author: "NCERT", isbn: "9788174506293", category: "School & Textbooks", condition: "Fair", description: "Free for a student who can use it.", area: "Powai, Mumbai", pricePaise: 0, mrpPaise: 21500, images: [], status: "active", createdAt: sampleDate },
    ],
    chats: [],
    orders: [],
    reviews: [],
    donationRequests: [],
    queries: [
      { id: "query-sample-1", userId: "user-sneha", subject: "Pickup arrangement", message: "How do I arrange a pickup with the seller?", status: "open", createdAt: sampleDate },
    ],
    reports: [
      { id: "report-sample-1", reporterId: "user-meera", targetType: "listing", targetId: "listing-physics", reason: "Listing details need review", details: "Please check the condition described in this listing.", status: "open", createdAt: sampleDate },
    ],
    faqs: defaultFaqs.map((faq) => ({ ...faq, keywords: [...faq.keywords] })),
  };
}

function normalize(data: Database): Database {
  // Existing local files predate editable FAQs. Preserve their records and add
  // the default FAQ catalog only until an admin saves an explicit catalog.
  if (!Array.isArray(data.faqs)) data.faqs = defaultFaqs.map((faq) => ({ ...faq, keywords: [...faq.keywords] }));
  const outdatedAnswers: Record<string, string> = {
    payment: "The current payment flow is a demonstration. It shows the full order total and a simulated confirmation. Real payments will become available when a payment gateway is connected.",
    order: "Open Profile, then My orders. Tap an order to see its status and BookCycle tracking reference. Delivery is arranged with the seller, so this is a status reference rather than a courier tracking number.",
    refund: "Please contact support with your order number. Refund and cancellation rules will be finalized before live payments are enabled.",
  };
  for (const faq of data.faqs) {
    if (faq.answer === outdatedAnswers[faq.id]) faq.answer = defaultFaqs.find((item) => item.id === faq.id)!.answer;
  }
  for (const listing of data.listings) {
    if (!Number.isSafeInteger(listing.availableQuantity) || (listing.availableQuantity ?? -1) < 0) {
      listing.availableQuantity = listing.status === "active" ? 1 : 0;
    }
    if (listing.reservedByOrderId && listing.reservedUntil) {
      const order = data.orders.find((item) => item.id === listing.reservedByOrderId && item.status === "pending_payment");
      if (order && !order.reservedUntil && listing.reservedUntil > new Date().toISOString()) order.reservedUntil = listing.reservedUntil;
      delete listing.reservedByOrderId;
      delete listing.reservedUntil;
    }
  }
  return data;
}

let writeQueue: Promise<unknown> = Promise.resolve();

type MongoState = { _id: string; version: number; data: Database };
const stateId = "bookcycle";
function emptyData(): Database {
  return { users: [], listings: [], chats: [], orders: [], reviews: [], donationRequests: [], queries: [], reports: [], faqs: defaultFaqs.map((faq) => ({ ...faq, keywords: [...faq.keywords] })) };
}

async function stateCollection() {
  return (await mongoDatabase()).collection<MongoState>("state");
}

async function mongoState(): Promise<MongoState> {
  const collection = await stateCollection();
  await collection.updateOne({ _id: stateId }, { $setOnInsert: { version: 0, data: emptyData() } }, { upsert: true });
  return (await collection.findOne({ _id: stateId }))!;
}

export async function readDatabase(): Promise<Database> {
  if (useMongo) return normalize((await mongoState()).data);
  try {
    return normalize(JSON.parse(await readFile(/*turbopackIgnore: true*/ dataFile, "utf8")) as Database);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await mkdir(path.dirname(dataFile), { recursive: true });
    const data = initialData();
    try {
      await writeFile(dataFile, JSON.stringify(data, null, 2), { flag: "wx" });
      return data;
    } catch (writeError) {
      if ((writeError as NodeJS.ErrnoException).code !== "EEXIST") throw writeError;
      return normalize(JSON.parse(await readFile(/*turbopackIgnore: true*/ dataFile, "utf8")) as Database);
    }
  }
}

export function updateDatabase<T>(change: (data: Database) => T | Promise<T>): Promise<T> {
  const next = writeQueue.then(async () => {
    if (useMongo) {
      const collection = await stateCollection();
      for (let attempt = 0; attempt < 8; attempt++) {
        const state = await mongoState();
        const data = normalize(state.data);
        const result = await change(data);
        const updated = await collection.replaceOne({ _id: stateId, version: state.version }, { version: state.version + 1, data });
        if (updated.modifiedCount === 1) return result;
      }
      throw new Error("Database was busy. Please retry.");
    }
    const data = await readDatabase();
    const result = await change(data);
    const temporary = `${dataFile}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(data, null, 2));
    await rename(temporary, dataFile);
    return result;
  });
  writeQueue = next.catch(() => undefined);
  return next;
}

export const newId = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
export const now = () => new Date().toISOString();
