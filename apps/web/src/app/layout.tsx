import type { Metadata } from "next";
import { Geist } from "next/font/google";
import "./globals.css";

const geist = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "AIOS — AI Management Operating System",
  description: "Manage, connect, monitor and control your AI agents.",
};

// Applies the saved theme before paint to avoid a flash.
const themeScript = `try{if(localStorage.theme==='dark'||(!localStorage.theme&&matchMedia('(prefers-color-scheme: dark)').matches))document.documentElement.classList.add('dark')}catch(e){}`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geist.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      {/* Browser extensions (ColorZilla, password managers, translators…) add attributes to <body> before React loads;
          that is harmless, so React is told not to warn about it. */}
      <body className="min-h-full" suppressHydrationWarning>{children}</body>
    </html>
  );
}
