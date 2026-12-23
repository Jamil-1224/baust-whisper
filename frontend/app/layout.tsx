import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "BAUST Whisper — Anonymous Campus Chat",
  description: "Meet someone new through anonymous text conversations.",
  metadataBase: process.env.NEXT_PUBLIC_SITE_URL ? new URL(process.env.NEXT_PUBLIC_SITE_URL) : undefined,
  icons: { icon: "/favicon.ico" },
  openGraph: {
    title: "BAUST Whisper",
    description: "Meet someone new through anonymous text conversations.",
    type: "website"
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
