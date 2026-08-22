import type { Metadata } from "next";
import { Geist } from "next/font/google";
import localFont from "next/font/local";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

// Same file the extension embeds (extension/public/fonts/big-shoulders-
// 800.woff2) — the one piece of brand identity this app already had before
// this pass, kept identical rather than re-picked so the web app and the
// extension read as the same product instead of two different ones.
const bigShoulders = localFont({
  src: "../public/fonts/big-shoulders-800.woff2",
  variable: "--font-display-raw",
  weight: "800",
  display: "swap",
});

export const metadata: Metadata = {
  title: "4th & Long",
  description: "AI-assisted ESPN fantasy football management — real start/sit reasoning, waiver intelligence, and lineup control.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${bigShoulders.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
