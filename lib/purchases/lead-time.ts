/**
 * Parses a free-text supplier lead time (e.g. "2-3 weeks", "15 working days",
 * "10 business days", "14 days", "1 month", "48 hours", or an explicit ISO/UK date)
 * and computes the target Due Date (YYYY-MM-DD) relative to `baseDate` (YYYY-MM-DD).
 *
 * For ranges such as "2-3 weeks" or "10–15 working days", the upper bound is used
 * so the Purchase Order due date reflects the conservative delivery commitment.
 */

function formatIsoDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseBaseDate(baseDate: string | Date): Date {
  if (baseDate instanceof Date) {
    return new Date(
      Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth(), baseDate.getUTCDate())
    );
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(baseDate.trim());
  if (m) {
    return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  }
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function addCalendarDays(start: Date, days: number): Date {
  const result = new Date(start.getTime());
  result.setUTCDate(result.getUTCDate() + Math.max(0, Math.round(days)));
  return result;
}

function addBusinessDays(start: Date, businessDays: number): Date {
  const result = new Date(start.getTime());
  let remaining = Math.max(0, Math.round(businessDays));
  while (remaining > 0) {
    result.setUTCDate(result.getUTCDate() + 1);
    const day = result.getUTCDay(); // 0 = Sun, 6 = Sat
    if (day !== 0 && day !== 6) {
      remaining--;
    }
  }
  return result;
}

function addMonths(start: Date, months: number): Date {
  const result = new Date(start.getTime());
  const whole = Math.max(0, Math.round(months));
  result.setUTCMonth(result.getUTCMonth() + whole);
  return result;
}

export function computeDueDateFromLeadTime(
  baseDate: string | Date,
  leadTime: string | null | undefined
): string | null {
  if (!leadTime || !leadTime.trim()) return null;

  const raw = leadTime.trim();
  const normalized = raw.toLowerCase().replace(/[–—]/g, "-");
  const start = parseBaseDate(baseDate);

  // 1. Explicit ISO date YYYY-MM-DD
  const isoMatch = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(raw);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  // 2. Explicit DD/MM/YYYY date
  const ukDateMatch = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(raw);
  if (ukDateMatch) {
    const day = Number(ukDateMatch[1]);
    const month = Number(ukDateMatch[2]);
    const year = Number(ukDateMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }

  // 3. "same day" / "immediate" / "in stock"
  if (/\b(same\s*day|immediate|immediately|today)\b/.test(normalized)) {
    return formatIsoDate(start);
  }
  if (/\b(next\s*day|tomorrow|overnight)\b/.test(normalized)) {
    return formatIsoDate(addBusinessDays(start, 1));
  }

  // Helper to extract the numeric value (upper bound if range like "2-3" or "2 to 3")
  const matchUnit = (unitPattern: string): number | null => {
    const re = new RegExp(
      `(\\d+(?:\\.\\d+)?)\\s*(?:(?:-|to)\\s*(\\d+(?:\\.\\d+)?))?\\s*(?:${unitPattern})\\b`,
      "i"
    );
    const m = re.exec(normalized);
    if (!m) return null;
    const first = parseFloat(m[1]);
    const second = m[2] ? parseFloat(m[2]) : first;
    const value = Math.max(first, second);
    return Number.isFinite(value) && value > 0 ? value : null;
  };

  // 4. Working / business days
  const workDays = matchUnit(
    "(?:working|work|business)\\s*days?|w\\.?d\\.?|b\\.?d\\.?"
  );
  if (workDays !== null) {
    return formatIsoDate(addBusinessDays(start, workDays));
  }

  // 5. Weeks
  const weeks = matchUnit("weeks?|wks?|w");
  if (weeks !== null) {
    return formatIsoDate(addCalendarDays(start, Math.ceil(weeks * 7)));
  }

  // 6. Months
  const months = matchUnit("months?|mos?|mths?");
  if (months !== null) {
    return formatIsoDate(addMonths(start, months));
  }

  // 7. Calendar days (supports "10 days", "10 calendar days", "10 cal days", "10d")
  const days = matchUnit("(?:calendar|cal\\.?)\\s*days?|days?|d");
  if (days !== null) {
    return formatIsoDate(addCalendarDays(start, days));
  }

  // 8. Hours
  const hours = matchUnit("hours?|hrs?|h");
  if (hours !== null) {
    return formatIsoDate(addCalendarDays(start, Math.ceil(hours / 24)));
  }

  // 9. Bare number or range (e.g. "14" or "10-14") -> treat as calendar days
  const bareMatch = /^(\d+)\s*(?:(?:-|to)\s*(\d+))?$/.exec(normalized);
  if (bareMatch) {
    const n = bareMatch[2] ? Math.max(Number(bareMatch[1]), Number(bareMatch[2])) : Number(bareMatch[1]);
    if (n > 0) return formatIsoDate(addCalendarDays(start, n));
  }

  return null;
}
