import type { User } from "./data";
export type Tier = "registered" | "silver" | "gold" | "platinum";
export type PaidTier = Exclude<Tier, "registered">;
export const prices: Record<PaidTier, Record<number, number>> = {
  silver: { 1: 7900, 6: 39900, 12: 64900 },
  gold: { 1: 29900, 6: 149900, 12: 249900 },
  platinum: { 1: 49900, 6: 199900, 12: 299900 },
};
export const ranks: Record<Tier, number> = { registered: 0, silver: 1, gold: 2, platinum: 3 };
export function activeTier(user?: User): Tier {
  if (!user?.seller || !user.plan || !user.planExpiresAt || user.planExpiresAt <= new Date().toISOString()) return "registered";
  return user.plan;
}
export function addMonths(date: Date, months: number): Date {
  const day = date.getUTCDate();
  const result = new Date(date);
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const last = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, last));
  return result;
}
