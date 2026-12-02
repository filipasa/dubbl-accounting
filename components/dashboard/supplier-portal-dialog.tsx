"use client";

import { useState, useEffect, useCallback } from "react";
import { toast } from "sonner";
import {
  Copy,
  ExternalLink,
  Mail,
  Plus,
  Trash2,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDate } from "@/lib/date";

interface PortalTokenItem {
  id: string;
  token: string;
  portalUrl: string;
  portalPath: string;
  expiresAt: string | null;
  createdAt: string;
}

export function SupplierPortalDialog({
  open,
  onOpenChange,
  contactId,
  contactName,
  contactEmail,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contactId: string;
  contactName: string;
  contactEmail: string | null;
}) {
  const [tokens, setTokens] = useState<PortalTokenItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [expiresInDays, setExpiresInDays] = useState("90");
  const [recipientEmail, setRecipientEmail] = useState(contactEmail || "");

  const fetchTokens = useCallback(async () => {
    const orgId = localStorage.getItem("activeOrgId");
    if (!orgId) return;
    setLoading(true);
    try {
      const res = await fetch(
        `/api/v1/supplier-portal/access?contactId=${encodeURIComponent(contactId)}`,
        { headers: { "x-organization-id": orgId } }
      );
      if (res.ok) {
        const data = await res.json();
        setTokens(data.tokens || []);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [contactId]);

  useEffect(() => {
    if (open) {
      setRecipientEmail(contactEmail || "");
      fetchTokens();
    }
  }, [open, contactEmail, fetchTokens]);

  async function handleGenerate(sendEmail: boolean) {
    const orgId = localStorage.getItem("activeOrgId");
    if (!orgId) return;

    if (sendEmail && !recipientEmail.trim()) {
      toast.error("Please enter an email address for the supplier");
      return;
    }

    setCreating(true);
    try {
      const res = await fetch("/api/v1/supplier-portal/access", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-organization-id": orgId,
        },
        body: JSON.stringify({
          contactId,
          expiresInDays: Number(expiresInDays) || 90,
          sendEmail,
          recipientEmail: sendEmail ? recipientEmail.trim() : undefined,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to generate supplier portal link");
      }

      if (sendEmail) {
        if (data.emailSent) {
          toast.success(`Supplier Portal link emailed to ${recipientEmail.trim()}`);
        } else {
          toast.warning(
            data.emailError ||
              "Portal link created, but failed to send email. You can copy it below."
          );
        }
      } else {
        if (data.token?.portalUrl) {
          await navigator.clipboard.writeText(data.token.portalUrl).catch(() => {});
        }
        toast.success("Supplier Portal link created and copied to clipboard");
      }

      await fetchTokens();
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Failed to create portal link"
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(tokenId: string) {
    const orgId = localStorage.getItem("activeOrgId");
    if (!orgId) return;
    setRevokingId(tokenId);
    try {
      const res = await fetch(
        `/api/v1/supplier-portal/access?tokenId=${encodeURIComponent(tokenId)}`,
        {
          method: "DELETE",
          headers: { "x-organization-id": orgId },
        }
      );
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || "Failed to revoke link");
      }
      toast.success("Supplier Portal link revoked");
      await fetchTokens();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to revoke link");
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="size-5 text-emerald-600" />
            Supplier Portal — {contactName}
          </DialogTitle>
          <DialogDescription>
            Share a private, supplier-scoped link where{" "}
            <span className="font-medium text-foreground">{contactName}</span>{" "}
            can view only their own RFQs (and submit quotes), Purchase Orders,
            and Bills/Payments.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 pt-1">
          {/* Active links */}
          <div className="space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Active Portal Links
            </p>
            {loading ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground py-3">
                <Loader2 className="size-3.5 animate-spin" />
                Loading active links...
              </div>
            ) : tokens.length === 0 ? (
              <p className="text-xs text-muted-foreground rounded-lg border border-dashed p-3.5 text-center">
                No active Supplier Portal link yet. Generate one below.
              </p>
            ) : (
              <div className="space-y-2">
                {tokens.map((t) => (
                  <div
                    key={t.id}
                    className="rounded-lg border p-3 flex flex-col gap-2 bg-muted/30"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span>Created {formatDate(t.createdAt)}</span>
                      {t.expiresAt && (
                        <span>Expires {formatDate(t.expiresAt)}</span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Input
                        readOnly
                        value={t.portalUrl}
                        className="h-8 text-xs font-mono"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 px-2.5 shrink-0"
                        onClick={() => {
                          navigator.clipboard.writeText(t.portalUrl);
                          toast.success("Portal link copied");
                        }}
                        title="Copy link"
                      >
                        <Copy className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 px-2.5 shrink-0"
                        asChild
                        title="Open preview"
                      >
                        <a
                          href={t.portalPath}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          <ExternalLink className="size-3.5" />
                        </a>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 px-2.5 shrink-0 text-red-600 hover:text-red-700"
                        onClick={() => handleRevoke(t.id)}
                        disabled={revokingId === t.id}
                        title="Revoke link"
                      >
                        {revokingId === t.id ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="size-3.5" />
                        )}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Generate / Invite */}
          <div className="rounded-lg border p-4 space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Create or Email New Link
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2 space-y-1.5">
                <Label htmlFor="supplier-portal-email" className="text-xs">
                  Supplier Email (for email invite)
                </Label>
                <Input
                  id="supplier-portal-email"
                  type="email"
                  value={recipientEmail}
                  onChange={(e) => setRecipientEmail(e.target.value)}
                  placeholder="supplier@example.com"
                  className="h-8 text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="supplier-portal-expiry" className="text-xs">
                  Link Validity
                </Label>
                <select
                  id="supplier-portal-expiry"
                  value={expiresInDays}
                  onChange={(e) => setExpiresInDays(e.target.value)}
                  className="h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                >
                  <option value="30">30 days</option>
                  <option value="90">90 days</option>
                  <option value="180">180 days</option>
                  <option value="365">1 year</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={creating}
                onClick={() => handleGenerate(false)}
              >
                {creating ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                ) : (
                  <Plus className="mr-1.5 size-3.5" />
                )}
                Generate &amp; Copy Link
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={creating}
                onClick={() => handleGenerate(true)}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {creating ? (
                  <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                ) : (
                  <Mail className="mr-1.5 size-3.5" />
                )}
                Email Portal Link
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
