import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "BAUST Whisper — Anonymous Campus Chat",
  description: "Meet someone new through anonymous text conversations.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
