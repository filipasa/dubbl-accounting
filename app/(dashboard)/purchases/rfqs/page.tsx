"use client";

import { useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useDebounce } from "@/lib/hooks/use-debounce";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  Plus,
  FileQuestion,
  Search,
  X,
  Loader2,
} from "lucide-react";
import { useCreateDrawer } from "@/components/dashboard/create-drawer";
import { useDocumentTitle } from "@/lib/hooks/use-document-title";
import { PageHeader } from "@/components/dashboard/page-header";
import { DataTable, type Column } from "@/components/dashboard/data-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DatePicker } from "@/components/ui/date-picker";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatMoney } from "@/lib/money";
import { formatDate } from "@/lib/date";
import { BrandLoader } from "@/components/dashboard/brand-loader";
import { ContentReveal } from "@/components/ui/content-reveal";
import { motion, MotionConfig } from "motion/react";

interface RfqItem {
  id: string;
  rfqNumber: string;
  issueDate: string;
  responseDeadline: string | null;
  status: string;
  total: number;
  currencyCode: string;
  contact: { name: string } | null;
  convertedPo?: { id: string; poNumber: string; status: string } | null;
  lines: { id: string }[];
}

const statusColors: Record<string, string> = {
  draft: "",
  sent: "border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950 dark:text-blue-300",
  received:
    "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  converted:
    "border-purple-200 bg-purple-50 text-purple-700 dark:border-purple-800 dark:bg-purple-950 dark:text-purple-300",
  cancelled:
    "border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300",
};

const statusLabels: Record<string, string> = {
  draft: "draft",
  sent: "sent",
  received: "quote received",
  converted: "converted to PO",
  cancelled: "cancelled",
};

function buildColumns(): Column<RfqItem>[] {
  return [
    {
      key: "number",
      header: "Number",
      sortKey: "number",
      className: "w-32",
      render: (r) => <span className="font-mono text-sm">{r.rfqNumber}</span>,
    },
    {
      key: "contact",
      header: "Supplier",
      render: (r) => (
        <span className="text-sm font-medium">{r.contact?.name || "-"}</span>
      ),
    },
    {
      key: "date",
      header: "Issue Date",
      sortKey: "date",
      className: "w-28",
      render: (r) => <span className="text-sm">{formatDate(r.issueDate)}</span>,
    },
    {
      key: "deadline",
      header: "Deadline",
      className: "w-28",
      render: (r) => (
        <span className="text-sm">
          {r.responseDeadline ? formatDate(r.responseDeadline) : "-"}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      className: "w-44",
      render: (r) =>
        r.status === "converted" && r.convertedPo ? (
          <Link
            href={`/purchases/orders/${r.convertedPo.id}`}
            onClick={(e) => e.stopPropagation()}
            title={`Open ${r.convertedPo.poNumber}`}
            className="inline-block"
          >
            <Badge
              variant="outline"
              className={`${statusColors[r.status] || ""} hover:bg-purple-100 dark:hover:bg-purple-900/60 transition-colors cursor-pointer`}
            >
              Converted → {r.convertedPo.poNumber}
            </Badge>
          </Link>
        ) : (
          <Badge variant="outline" className={statusColors[r.status] || ""}>
            {statusLabels[r.status] || r.status}
          </Badge>
        ),
    },
    {
      key: "total",
      header: "Quoted Total",
      sortKey: "total",
      className: "w-32 text-right",
      render: (r) => (
        <span className="font-mono text-sm tabular-nums">
          {r.total > 0 ? formatMoney(r.total, r.currencyCode || "GBP") : "—"}
        </span>
      ),
    },
  ];
}

export default function RfqsPage() {
  const router = useRouter();
  const { open: openDrawer } = useCreateDrawer();
  const [items, setItems] = useState<RfqItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refetching, setRefetching] = useState(false);
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounce(search);
  const [sortBy, setSortBy] = useState("created");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [fetchKey, setFetchKey] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [totalCount, setTotalCount] = useState(0);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const orgId =
    typeof window !== "undefined" ? localStorage.getItem("activeOrgId") : null;

  useDocumentTitle("Purchases · RFQs");

  const columns = useMemo(() => buildColumns(), []);

  const buildParams = useCallback(
    (pg: number) => {
      const params = new URLSearchParams();
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (debouncedSearch) params.set("search", debouncedSearch);
      if (sortBy !== "created") params.set("sortBy", sortBy);
      if (sortOrder !== "desc") params.set("sortOrder", sortOrder);
      if (dateFrom) params.set("from", dateFrom);
      if (dateTo) params.set("to", dateTo);
      params.set("page", String(pg));
      params.set("limit", "50");
      return params;
    },
    [statusFilter, debouncedSearch, sortBy, sortOrder, dateFrom, dateTo]
  );

  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    const isRefetch = !loading;

    setPage(1);
    setHasMore(true);
    if (isRefetch) setRefetching(true);

    fetch(`/api/v1/rfqs?${buildParams(1)}`, {
      headers: { "x-organization-id": orgId },
    })
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        if (data.data) setItems(data.data);
        if (data.pagination) {
          setTotalCount(data.pagination.total);
          setHasMore(data.pagination.page < data.pagination.totalPages);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setRefetching(false);
          setFetchKey((k) => k + 1);
        }
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    orgId,
    statusFilter,
    debouncedSearch,
    sortBy,
    sortOrder,
    dateFrom,
    dateTo,
  ]);

  const loadMore = useCallback(() => {
    if (loadingMore || !hasMore || !orgId) return;
    const nextPage = page + 1;
    setLoadingMore(true);

    fetch(`/api/v1/rfqs?${buildParams(nextPage)}`, {
      headers: { "x-organization-id": orgId },
    })
      .then((r) => r.json())
      .then((data) => {
        if (data.data) setItems((prev) => [...prev, ...data.data]);
        if (data.pagination) {
          setPage(data.pagination.page);
          setHasMore(data.pagination.page < data.pagination.totalPages);
        }
      })
      .finally(() => setLoadingMore(false));
  }, [loadingMore, hasMore, orgId, page, buildParams]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) loadMore();
      },
      { rootMargin: "200px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [loadMore]);

  const handleSort = useCallback((key: string) => {
    setSortBy((prev) => {
      if (prev === key) {
        setSortOrder((o) => (o === "desc" ? "asc" : "desc"));
        return key;
      }
      setSortOrder("desc");
      return key;
    });
  }, []);

  const pendingSearch = search !== debouncedSearch;
  const hasFilters = dateFrom || dateTo;

  if (loading) return <BrandLoader />;

  if (
    totalCount === 0 &&
    statusFilter === "all" &&
    !debouncedSearch &&
    !hasFilters
  ) {
    return (
      <ContentReveal>
        <div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-0 rounded-lg border overflow-hidden mb-8">
            {[
              {
                label: "Draft",
                desc: "List items & specs",
                color: "bg-gray-400",
                bg: "bg-gray-50 dark:bg-gray-900/30",
              },
              {
                label: "Sent",
                desc: "Request supplier quote",
                color: "bg-blue-500",
                bg: "bg-blue-50 dark:bg-blue-900/20",
              },
              {
                label: "Quote Received",
                desc: "Record supplier pricing",
                color: "bg-emerald-500",
                bg: "bg-emerald-50 dark:bg-emerald-900/20",
              },
              {
                label: "Converted",
                desc: "Turn into a PO",
                color: "bg-purple-500",
                bg: "bg-purple-50 dark:bg-purple-900/20",
              },
            ].map(({ label, desc, color, bg }, i) => (
              <div
                key={label}
                className={`relative flex flex-col items-center py-6 px-3 text-center border-r last:border-r-0 ${bg}`}
              >
                <div
                  className={`absolute top-0 left-0 right-0 h-1 ${color} opacity-30`}
                />
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-xs font-bold text-muted-foreground/50 tabular-nums">
                    {i + 1}
                  </span>
                  <div className={`size-2.5 rounded-full ${color}`} />
                </div>
                <p className="text-sm font-medium">{label}</p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  {desc}
                </p>
              </div>
            ))}
          </div>

          <div className="relative">
            <div className="pointer-events-none w-full rounded-lg border overflow-hidden">
              <div className="flex items-center gap-4 border-b bg-muted/50 px-4 h-10">
                <div className="h-2 w-28 rounded bg-muted-foreground/20" />
                <div className="h-2 w-24 rounded bg-muted-foreground/20" />
                <div className="h-2 w-16 rounded bg-muted-foreground/20 hidden sm:block" />
                <div className="ml-auto h-2 w-16 rounded bg-muted-foreground/20" />
                <div className="h-2 w-16 rounded bg-muted-foreground/20" />
              </div>
              {Array.from({ length: 6 }).map((_, i) => (
                <div
                  key={i}
                  className="flex items-center gap-4 border-b last:border-0 px-4 h-12"
                >
                  <div
                    className={`h-2.5 rounded bg-muted flex-1 max-w-[200px] ${
                      i % 2 === 0 ? "max-w-[180px]" : "max-w-[220px]"
                    }`}
                  />
                  <div
                    className={`h-2.5 rounded bg-muted/60 ${
                      i % 2 === 0 ? "w-24" : "w-20"
                    } hidden sm:block`}
                  />
                  <div className="h-2.5 w-20 rounded bg-muted/50 hidden sm:block" />
                  <div
                    className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[10px] font-medium hidden sm:block ${
                      i % 3 === 0
                        ? "bg-blue-100 text-blue-400 dark:bg-blue-900/40 dark:text-blue-500"
                        : i % 3 === 1
                        ? "bg-emerald-100 text-emerald-400 dark:bg-emerald-900/40 dark:text-emerald-500"
                        : "bg-purple-100 text-purple-400 dark:bg-purple-900/40 dark:text-purple-500"
                    }`}
                  >
                    {i % 3 === 0
                      ? "sent"
                      : i % 3 === 1
                      ? "quote received"
                      : "converted"}
                  </div>
                  <div
                    className={`h-2.5 rounded bg-muted/40 ${
                      i % 2 === 0 ? "w-16" : "w-14"
                    }`}
                  />
                </div>
              ))}
            </div>
            <div className="absolute inset-0 bg-gradient-to-b from-content-bg/20 via-content-bg/70 to-content-bg" />

            <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
              <div className="flex size-14 items-center justify-center rounded-2xl bg-emerald-100 dark:bg-emerald-950/50">
                <FileQuestion className="size-7 text-emerald-600 dark:text-emerald-400" />
              </div>
              <h2 className="mt-5 text-xl font-semibold tracking-tight">
                No requests for quotation yet
              </h2>
              <p className="mt-2 max-w-md text-sm text-muted-foreground leading-relaxed">
                Send RFQs to suppliers to collect pricing and lead times, then
                convert accepted quotes directly into purchase orders.
              </p>
              <Button
                onClick={() => openDrawer("rfq")}
                size="lg"
                className="mt-6 bg-emerald-600 hover:bg-emerald-700"
              >
                <Plus className="mr-2 size-4" />
                New RFQ
              </Button>
            </div>
          </div>
        </div>
      </ContentReveal>
    );
  }

  return (
    <ContentReveal>
      <div className="space-y-3 sm:space-y-6">
        <PageHeader
          title="Requests for Quotation"
          description="Request supplier pricing and convert accepted quotes into purchase orders."
        >
          <Button
            size="sm"
            onClick={() => openDrawer("rfq")}
            className="bg-emerald-600 hover:bg-emerald-700"
          >
            <Plus className="mr-2 size-4" />
            New RFQ
          </Button>
        </PageHeader>

        <div className="h-px bg-border" />

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="overflow-x-auto -mx-3 px-3 sm:mx-0 sm:px-0">
            <Tabs value={statusFilter} onValueChange={setStatusFilter}>
              <TabsList>
                <TabsTrigger value="all" className="whitespace-nowrap">
                  All ({totalCount})
                </TabsTrigger>
                <TabsTrigger value="draft" className="whitespace-nowrap">
                  Draft
                </TabsTrigger>
                <TabsTrigger value="sent" className="whitespace-nowrap">
                  Sent
                </TabsTrigger>
                <TabsTrigger value="received" className="whitespace-nowrap">
                  Quote Received
                </TabsTrigger>
                <TabsTrigger value="converted" className="whitespace-nowrap">
                  Converted
                </TabsTrigger>
                <TabsTrigger value="cancelled" className="whitespace-nowrap">
                  Cancelled
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
          <div className="relative w-full sm:max-w-xs">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
            <Input
              placeholder="Search RFQs..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground shrink-0">From</span>
            <DatePicker
              value={dateFrom}
              onChange={(v) => setDateFrom(v)}
              placeholder="Start date"
              className="h-8 w-40 text-xs"
            />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground shrink-0">To</span>
            <DatePicker
              value={dateTo}
              onChange={(v) => setDateTo(v)}
              placeholder="End date"
              className="h-8 w-40 text-xs"
            />
          </div>
          <Select
            value={`${sortBy}:${sortOrder}`}
            onValueChange={(v) => {
              const [key, order] = v.split(":");
              setSortBy(key);
              setSortOrder(order as "asc" | "desc");
            }}
          >
            <SelectTrigger className="h-8 w-44 text-xs">
              <SelectValue placeholder="Sort by..." />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="created:desc">Newest first</SelectItem>
              <SelectItem value="created:asc">Oldest first</SelectItem>
              <SelectItem value="total:desc">Highest amount</SelectItem>
              <SelectItem value="total:asc">Lowest amount</SelectItem>
              <SelectItem value="number:asc">Number (A-Z)</SelectItem>
              <SelectItem value="number:desc">Number (Z-A)</SelectItem>
            </SelectContent>
          </Select>
          {hasFilters && (
            <Button
              variant="ghost"
              size="sm"
              className="h-8 text-xs text-muted-foreground"
              onClick={() => {
                setDateFrom("");
                setDateTo("");
              }}
            >
              <X className="mr-1 size-3" />
              Clear dates
            </Button>
          )}
        </div>

        {refetching || pendingSearch ? (
          <BrandLoader className="h-40" />
        ) : (
          <MotionConfig reducedMotion="never">
            <motion.div
              key={fetchKey}
              initial={{ opacity: 0, y: 12, filter: "blur(10px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              transition={{
                duration: 0.8,
                delay: 0.12,
                ease: [0.22, 1, 0.36, 1],
              }}
              style={{ willChange: "opacity, transform, filter" }}
            >
              <DataTable
                columns={columns}
                data={items}
                loading={loading}
                emptyMessage="No RFQs match your filters."
                onRowClick={(r) => router.push(`/purchases/rfqs/${r.id}`)}
                sortBy={sortBy}
                sortOrder={sortOrder}
                onSort={handleSort}
              />
            </motion.div>
          </MotionConfig>
        )}

        {hasMore && !refetching && (
          <div
            ref={sentinelRef}
            className="flex items-center justify-center py-6"
          >
            {loadingMore && (
              <Loader2 className="size-5 animate-spin text-muted-foreground" />
            )}
          </div>
        )}
      </div>
    </ContentReveal>
  );
}
