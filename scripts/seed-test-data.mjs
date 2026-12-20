import { readFile } from "node:fs/promises";
import { MongoClient } from "mongodb";

const env = Object.fromEntries((await readFile(new URL("../.env.local", import.meta.url), "utf8")).split(/\r?\n/).filter((line) => line.includes("=")).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
if (!env.MONGODB_URI) throw new Error("Set MONGODB_URI in .env.local first.");
const client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
const date = new Date().toISOString();
const users = [
  { id: "test-dummy-1", name: "Dummy1", email: "dummy1@example.test", area: "New Delhi", seller: true, status: "active", joinedAt: date },
  { id: "test-dummy-2", name: "Dummy2", email: "dummy2@example.test", area: "Mumbai", seller: true, status: "active", joinedAt: date },
  { id: "test-dummy-3", name: "Dummy3", email: "dummy3@example.test", area: "Bengaluru", seller: true, status: "active", joinedAt: date },
];
const books = [
  ["Pride and Prejudice", "Jane Austen", "9780141439518", "Fiction", "Good", 18000, 39900, "test-dummy-1"],
  ["The Great Gatsby", "F. Scott Fitzgerald", "9780743273565", "Fiction", "Like new", 22000, 49900, "test-dummy-2"],
  ["The Alchemist", "Paulo Coelho", "9780061122415", "Fiction", "Good", 25000, 45000, "test-dummy-3"],
  ["Atomic Habits", "James Clear", "9780735211292", "Self-help", "Fair", 32000, 69900, "test-dummy-1"],
  ["To Kill a Mockingbird", "Harper Lee", "9780061120084", "Fiction", "Good", 0, 45000, "test-dummy-2"],
  ["BookCycle ₹1 Test Book", "BookCycle Demo", "9780000000002", "Fiction", "Good", 100, 100, "test-dummy-1"],
].map(([title, author, isbn, category, condition, pricePaise, mrpPaise, sellerId], index) => ({
  id: `test-book-${index + 1}`, sellerId, kind: index === 4 ? "donation" : "sale", title, author, isbn, category, condition,
  description: "TEST LISTING — sample book for trying the BookCycle app and admin panel. No physical copy is offered.",
  area: users.find((user) => user.id === sellerId).area, pricePaise, mrpPaise,
  images: index === 5 ? [] : [`https://covers.openlibrary.org/b/isbn/${isbn}-M.jpg`], availableQuantity: index === 0 ? 3 : index === 4 ? 2 : 1, status: "active", createdAt: date,
}));

try {
  await client.connect();
  const collection = client.db(env.MONGODB_DB || "bookcycle").collection("state");
  for (let attempt = 0; attempt < 8; attempt++) {
    const state = await collection.findOne({ _id: "bookcycle" });
    if (!state) throw new Error("Open the app once to initialize its empty MongoDB state, then run this script.");
    const data = state.data;
    const addUsers = users.filter((user) => !data.users.some((existing) => existing.id === user.id));
    const addBooks = books.filter((book) => !data.listings.some((existing) => existing.id === book.id));
    if (!addUsers.length && !addBooks.length) { console.log("Test data is already present."); break; }
    data.users.push(...addUsers);
    data.listings.unshift(...addBooks);
    const result = await collection.replaceOne({ _id: "bookcycle", version: state.version }, { version: state.version + 1, data });
    if (result.modifiedCount === 1) { console.log(`Added ${addUsers.length} test users and ${addBooks.length} test books.`); break; }
    if (attempt === 7) throw new Error("Database was busy. Run the script again.");
  }
} finally {
  await client.close();
}
