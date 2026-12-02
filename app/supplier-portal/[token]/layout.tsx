"use client";

import { useState, useEffect, useRef } from "react";
import { useParams, usePathname } from "next/navigation";
import Link from "next/link";
import { cn } from "@/lib/utils";
import {
  LayoutDashboard,
  FileQuestion,
  ShoppingCart,
  Receipt,
  AlertCircle,
  Loader2,
} from "lucide-react";

interface SupplierPortalInfo {
  contact: { id: string; name: string; email: string | null };
  organization: { name: string; logoUrl: string | null; email: string | null };
}

const tabs = [
  { href: "", label: "Overview", icon: LayoutDashboard },
  { href: "/rfqs", label: "RFQs", icon: FileQuestion },
  { href: "/purchase-orders", label: "Purchase Orders", icon: ShoppingCart },
  { href: "/bills", label: "Bills & Payments", icon: Receipt },
];

export default function SupplierPortalLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { token } = useParams<{ token: string }>();
  const pathname = usePathname();
  const [info, setInfo] = useState<SupplierPortalInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const activeTabRef = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    if (!token) return;
    fetch(`/api/supplier-portal/${token}`)
      .then(async (r) => {
        if (!r.ok) {
          const d = await r.json().catch(() => ({}));
          throw new Error(d.error || "Supplier portal link is unavailable");
        }
        return r.json();
      })
      .then((res) => setInfo(res))
      .catch((err) =>
        setError(
          err instanceof Error ? err.message : "Failed to load supplier portal"
        )
      )
      .finally(() => setLoading(false));
  }, [token]);

  const basePath = `/supplier-portal/${token}`;

  useEffect(() => {
    if (activeTabRef.current) {
      activeTabRef.current.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
        inline: "center",
      });
    }
  }, [pathname]);

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 text-gray-900 [color-scheme:light] flex items-center justify-center p-6">
        <div className="flex items-center gap-2 text-sm text-gray-500">
          <Loader2 className="size-4 animate-spin text-emerald-600" />
          Loading supplier portal...
        </div>
      </div>
    );
  }

  if (error || !info) {
    return (
      <div className="min-h-screen bg-gray-50 text-gray-900 [color-scheme:light] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-xl border border-gray-200 bg-white p-8 text-center shadow-sm space-y-3">
          <AlertCircle className="size-10 text-red-500 mx-auto" />
          <h1 className="text-lg font-semibold text-gray-900">
            Supplier Portal Unavailable
          </h1>
          <p className="text-sm text-gray-500">
            {error || "This supplier portal link is invalid or has expired."}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900 [color-scheme:light] w-full overflow-x-hidden flex flex-col">
      <header className="border-b border-gray-200 bg-white px-4 sm:px-6 py-4">
        <div className="mx-auto max-w-5xl flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            {info.organization.logoUrl && (
              <img
                src={info.organization.logoUrl}
                alt={info.organization.name}
                className="h-8 max-w-[130px] object-contain shrink-0"
              />
            )}
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-semibold text-gray-900 truncate">
                {info.organization.name}
              </h1>
              <p className="text-xs font-medium text-emerald-600 uppercase tracking-wider">
                Supplier Portal
              </p>
            </div>
          </div>
          <div className="text-right shrink-0 min-w-0">
            <p className="text-xs text-gray-500">Signed in as</p>
            <p className="text-sm font-medium text-gray-900 truncate max-w-[160px] sm:max-w-[260px]">
              {info.contact.name}
            </p>
          </div>
        </div>
      </header>

      <nav className="border-b border-gray-200 bg-white w-full sticky top-0 z-10">
        <div className="mx-auto max-w-5xl px-4 sm:px-6">
          <div className="flex gap-1 overflow-x-auto scrollbar-none py-0 -mb-px">
            {tabs.map((tab) => {
              const href = `${basePath}${tab.href}`;
              const isActive =
                tab.href === ""
                  ? pathname === basePath
                  : pathname.startsWith(href);
              return (
                <Link
                  key={tab.href}
                  ref={isActive ? activeTabRef : null}
                  href={href}
                  className={cn(
                    "flex shrink-0 items-center gap-2 px-3.5 py-3 text-sm border-b-2 transition-colors whitespace-nowrap",
                    isActive
                      ? "border-emerald-600 text-emerald-700 font-medium"
                      : "border-transparent text-gray-500 hover:text-gray-800"
                  )}
                >
                  <tab.icon className="size-4 shrink-0" />
                  <span>{tab.label}</span>
                </Link>
              );
            })}
          </div>
        </div>
      </nav>

      <main className="mx-auto max-w-5xl px-4 sm:px-6 py-6 sm:py-8 w-full min-w-0 flex-1">
        {children}
      </main>

      <footer className="border-t border-gray-200 bg-white py-4 px-4 text-center text-xs text-gray-400">
        Powered by Fixbooks
        {info.organization.email && (
          <>
            {" · "}
            <a
              href={`mailto:${info.organization.email}`}
              className="text-gray-500 hover:text-gray-700 underline"
            >
              Contact {info.organization.name}
            </a>
          </>
        )}
      </footer>
    </div>
  );
}
