import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "Tug",
  description: "Two-player real-time tug-of-war",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
