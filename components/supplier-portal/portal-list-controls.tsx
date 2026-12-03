"use client";

import { Search, X, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

export type PortalSortOrder =
  | "newest"
  | "oldest"
  | "highest"
  | "lowest";

interface PortalFilterBarProps {
  search: string;
  onSearchChange: (val: string) => void;
  searchPlaceholder?: string;
  dateFrom: string;
  onDateFromChange: (val: string) => void;
  dateTo: string;
  onDateToChange: (val: string) => void;
  sortOrder: PortalSortOrder;
  onSortOrderChange: (val: PortalSortOrder) => void;
  onClear?: () => void;
}

const inputBase =
  "h-9 rounded-lg border border-gray-300 dark:border-gray-300 bg-white dark:bg-white text-xs sm:text-sm text-gray-900 dark:text-gray-900 placeholder:text-gray-400 dark:placeholder:text-gray-400 focus:outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20";

export function PortalFilterBar({
  search,
  onSearchChange,
  searchPlaceholder = "Search...",
  dateFrom,
  onDateFromChange,
  dateTo,
  onDateToChange,
  sortOrder,
  onSortOrderChange,
  onClear,
}: PortalFilterBarProps) {
  const hasFilters = Boolean(search.trim() || dateFrom || dateTo || sortOrder !== "newest");

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-3 sm:p-3.5 shadow-sm">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-end">
        {/* Search */}
        <div className="sm:col-span-2 lg:col-span-4">
          <label className="block text-[11px] font-medium text-gray-500 mb-1">
            Search
          </label>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-gray-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={searchPlaceholder}
              className={`${inputBase} w-full pl-8 pr-7`}
            />
            {search && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-700"
                aria-label="Clear search"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* From Start date */}
        <div className="lg:col-span-3 min-w-0">
          <label className="block text-[11px] font-medium text-gray-500 mb-1">
            From (Start date)
          </label>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => onDateFromChange(e.target.value)}
            className={`${inputBase} block w-full min-w-0 max-w-full appearance-none px-2.5`}
          />
        </div>

        {/* To End date */}
        <div className="lg:col-span-3 min-w-0">
          <label className="block text-[11px] font-medium text-gray-500 mb-1">
            To (End date)
          </label>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => onDateToChange(e.target.value)}
            className={`${inputBase} block w-full min-w-0 max-w-full appearance-none px-2.5`}
          />
        </div>

        {/* Sort */}
        <div className="sm:col-span-2 lg:col-span-2">
          <label className="block text-[11px] font-medium text-gray-500 mb-1">
            Sort
          </label>
          <select
            value={sortOrder}
            onChange={(e) => onSortOrderChange(e.target.value as PortalSortOrder)}
            className={`${inputBase} w-full px-2.5`}
          >
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="highest">Highest amount</option>
            <option value="lowest">Lowest amount</option>
          </select>
        </div>
      </div>

      {hasFilters && onClear && (
        <div className="mt-2.5 pt-2.5 border-t border-gray-100 flex justify-end">
          <button
            type="button"
            onClick={onClear}
            className="text-xs font-medium text-emerald-700 hover:text-emerald-800 inline-flex items-center gap-1"
          >
            <X className="size-3" />
            Reset filters
          </button>
        </div>
      )}
    </div>
  );
}

interface PortalPaginationProps {
  page: number;
  pageSize: number;
  totalItems: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}

export function PortalPagination({
  page,
  pageSize,
  totalItems,
  onPageChange,
  onPageSizeChange,
}: PortalPaginationProps) {
  if (totalItems === 0) return null;

  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * pageSize + 1;
  const end = Math.min(totalItems, safePage * pageSize);

  return (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1 text-xs text-gray-600">
      <div className="flex items-center gap-3">
        <span>
          Showing <span className="font-medium text-gray-900">{start}–{end}</span> of{" "}
          <span className="font-medium text-gray-900">{totalItems}</span>
        </span>
        <div className="flex items-center gap-1.5">
          <span className="text-gray-500">Per page:</span>
          <select
            value={pageSize}
            onChange={(e) => {
              onPageSizeChange(Number(e.target.value));
              onPageChange(1);
            }}
            className="h-7 rounded-md border border-gray-300 dark:border-gray-300 bg-white dark:bg-white px-2 text-xs text-gray-900 dark:text-gray-900"
          >
            <option value={10}>10</option>
            <option value={25}>25</option>
            <option value={50}>50</option>
          </select>
        </div>
      </div>

      {totalPages > 1 && (
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={safePage <= 1}
            onClick={() => onPageChange(safePage - 1)}
            className="h-7 px-2.5 text-xs bg-white dark:bg-white text-gray-700 dark:text-gray-700 border-gray-300 dark:border-gray-300 hover:bg-gray-50 dark:hover:bg-gray-100 disabled:opacity-40"
          >
            <ChevronLeft className="size-3.5 mr-0.5" />
            Previous
          </Button>
          <span className="px-2 text-xs font-medium text-gray-700">
            Page {safePage} of {totalPages}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={safePage >= totalPages}
            onClick={() => onPageChange(safePage + 1)}
            className="h-7 px-2.5 text-xs bg-white dark:bg-white text-gray-700 dark:text-gray-700 border-gray-300 dark:border-gray-300 hover:bg-gray-50 dark:hover:bg-gray-100 disabled:opacity-40"
          >
            Next
            <ChevronRight className="size-3.5 ml-0.5" />
          </Button>
        </div>
      )}
    </div>
  );
}
