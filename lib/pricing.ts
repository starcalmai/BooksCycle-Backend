// 15 basis points equals 0.15%. The current checkout illustration charges the buyer.
export const platformFeeBasisPoints = 15;

export function priceQuote(amountPaise: number) {
  const feePaise = Math.round(amountPaise * platformFeeBasisPoints / 10_000);
  return { amountPaise, feePaise, totalPaise: amountPaise + feePaise };
}
