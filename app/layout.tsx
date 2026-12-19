import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = { title: "BookCycle Control", description: "BookCycle marketplace administration" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
