import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Growth Head Brain OS",
  description: "Admin console for the Growth Head Brain OS knowledge assistant",
  robots: { index: false, follow: false },
  icons: {
    icon: { url: "/images/growth-bot-logo.png?v=3", type: "image/png" },
    shortcut: "/images/growth-bot-logo.png?v=3",
    apple: "/images/growth-bot-logo.png?v=3",
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`dark ${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
