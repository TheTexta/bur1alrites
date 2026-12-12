import type { Metadata } from "next";
import "@/lib/shared-cms/workspace.css";
import "./workspace.css";

export const metadata: Metadata = {
  title: "Admin",
  robots: {
    index: false,
    follow: false,
  },
};

export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return children;
}
