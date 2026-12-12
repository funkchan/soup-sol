import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SOUP — Good things are better shared",
  description: "A cozy place for shared goals and shared tabs.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
