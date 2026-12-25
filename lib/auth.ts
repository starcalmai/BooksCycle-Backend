import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { OAuth2Client } from "google-auth-library";
import { NextRequest } from "next/server";
import { readDatabase, updateDatabase, type User } from "./data";

type Session = { sub: string; exp: number; role: "user" | "admin" };
const google = new OAuth2Client();
const sessionLifetime = 60 * 60 * 24 * 14;
const scrypt = promisify(scryptCallback);

export async function passwordHash(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const key = await scrypt(password, salt, 64) as Buffer;
  return `${salt}:${key.toString("hex")}`;
}

export async function passwordMatches(password: string, stored?: string): Promise<boolean> {
  if (!stored || !/^[a-f0-9]{32}:[a-f0-9]{128}$/.test(stored)) return false;
  const [salt, digest] = stored.split(":");
  const given = await scrypt(password, salt, 64) as Buffer;
  return timingSafeEqual(given, Buffer.from(digest, "hex"));
}

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters.");
  return secret;
}

function sign(value: string): string {
  return createHmac("sha256", sessionSecret()).update(value).digest("base64url");
}

export function createSession(sub: string, role: Session["role"]): string {
  const body = Buffer.from(JSON.stringify({ sub, role, exp: Math.floor(Date.now() / 1000) + sessionLifetime })).toString("base64url");
  return `${body}.${sign(body)}`;
}

function parseSession(value?: string): Session | null {
  if (!value) return null;
  const [body, signature] = value.split(".");
  if (!body || !signature) return null;
  const expected = Buffer.from(sign(body));
  const received = Buffer.from(signature);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;
  try {
    const session = JSON.parse(Buffer.from(body, "base64url").toString()) as Session;
    if (!session.sub || !["user", "admin"].includes(session.role) || session.exp <= Date.now() / 1000) return null;
    return session;
  } catch {
    return null;
  }
}

export async function currentUser(request: NextRequest): Promise<User | null> {
  const token = request.headers.get("authorization")?.replace(/^Bearer /i, "");
  const session = parseSession(token);
  if (!session || session.role !== "user") return null;
  const db = await readDatabase();
  return db.users.find((user) => user.id === session.sub && user.status === "active") ?? null;
}

export function isAdmin(request: NextRequest): boolean {
  const session = parseSession(request.cookies.get("bc_admin")?.value);
  return session?.role === "admin" && session.sub === process.env.ADMIN_EMAIL;
}

export function adminConfigured(): boolean {
  return !!(process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD && process.env.SESSION_SECRET?.length && process.env.SESSION_SECRET.length >= 32);
}

export function checkAdminPassword(identifier: string, password: string): boolean {
  if (!adminConfigured()) return false;
  const allowedIdentifiers = [process.env.ADMIN_EMAIL!, process.env.ADMIN_USERNAME].filter((value): value is string => !!value).map((value) => value.toLowerCase());
  const givenIdentifier = Buffer.from(identifier.trim().toLowerCase());
  const expectedPassword = Buffer.from(createHmac("sha256", sessionSecret()).update(process.env.ADMIN_PASSWORD!).digest());
  const givenPassword = Buffer.from(createHmac("sha256", sessionSecret()).update(password).digest());
  const identifierMatches = allowedIdentifiers.some((value) => { const expected = Buffer.from(value); return expected.length === givenIdentifier.length && timingSafeEqual(expected, givenIdentifier); });
  return identifierMatches && timingSafeEqual(expectedPassword, givenPassword);
}

export async function googleSignIn(idToken: string): Promise<{ user: Omit<User, "passwordHash">; token: string }> {
  const clientId = process.env.GOOGLE_WEB_CLIENT_ID;
  if (!clientId) throw new Error("Google sign-in is not configured yet.");
  const ticket = await google.verifyIdToken({ idToken, audience: clientId });
  const payload = ticket.getPayload();
  if (!payload?.sub || !payload.email || !payload.email_verified) throw new Error("Google account email could not be verified.");
  const user = await updateDatabase((data) => {
    let existing = data.users.find((candidate) => candidate.googleSub === payload.sub);
    if (!existing) {
      existing = { id: `user-${crypto.randomUUID()}`, googleSub: payload.sub, name: payload.name || payload.email!, email: payload.email!, avatar: payload.picture, seller: false, status: "active", joinedAt: new Date().toISOString() };
      data.users.push(existing);
    }
    if (existing.status === "removed") throw new Error("This account has been removed. Contact support if you think this is a mistake.");
    if (existing.status === "suspended") throw new Error("This account is suspended. Contact support if you think this is a mistake.");
    existing.avatar = payload.picture || existing.avatar;
    return existing;
  });
  return { user: accountView(user), token: createSession(user.id, "user") };
}

export function safeUser(user: User) {
  const { googleSub, passwordHash, upi, phone, email, address, contactEmail, wishlist, planNotifications, ...publicFields } = user;
  void googleSub;
  void passwordHash;
  void wishlist;
  void planNotifications;
  void upi;
  void phone;
  void email;
  void address;
  void contactEmail;
  return publicFields;
}

export function accountView(user: User): Omit<User, "passwordHash"> {
  const { passwordHash, ...view } = user;
  void passwordHash;
  return view;
}
