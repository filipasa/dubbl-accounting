"use client";

import { useState, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Send,
  CheckCircle2,
  XCircle,
  Copy,
  Check,
  Loader2,
  RefreshCw,
  ExternalLink,
  ShieldCheck,
  Bot,
  Zap,
  QrCode,
  FileText,
  Sparkles,
  Search,
  Landmark,
  ChevronDown,
  ChevronUp,
  Terminal,
  UserCheck,
  UserX,
  Link2,
  Unlink,
  KeyRound,
  AlertCircle,
} from "lucide-react";
import { toast } from "sonner";
import { TelegramLogo, TelegramPlaneIcon } from "@/components/icons/telegram-icon";
import { formatDate } from "@/lib/date";

interface StatusResponse {
  isConfigured: boolean;
  botUser: {
    id: number;
    first_name: string;
    username?: string;
  } | null;
  webhookInfo: {
    url: string;
    pending_update_count: number;
    last_error_message?: string;
    last_error_date?: number;
  } | null;
  webhookUrl: string;
  secretToken: string;
  allowedUsers: string[];
  hasBotToken: boolean;
  hasGeminiKey: boolean;
  hasOpenAiKey: boolean;
  autoSynced?: boolean;
  userLink?: {
    id: string;
    chatId: string;
    username: string | null;
    displayName: string | null;
    createdAt: string;
  } | null;
  recentLogs: Array<{
    id: string;
    updateId: number | null;
    messageId: number | null;
    chatId: string;
    senderUsername: string | null;
    senderName: string | null;
    direction: string;
    messageBody: string | null;
    status: string;
    errorMessage: string | null;
    createdAt: string;
  }>;
}

export default function TelegramSettingsPage() {
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [registeringWebhook, setRegisteringWebhook] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // User link & pairing state
  const [linkCode, setLinkCode] = useState<string | null>(null);
  const [codeExpiresAt, setCodeExpiresAt] = useState<string | null>(null);
  const [generatingCode, setGeneratingCode] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [directUsername, setDirectUsername] = useState("");
  const [directLinking, setDirectLinking] = useState(false);
  const [showDirectInput, setShowDirectInput] = useState(false);

  // Test message state
  const [testChatId, setTestChatId] = useState("");
  const [testMessage, setTestMessage] = useState("");
  const [sendingTest, setSendingTest] = useState(false);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/integrations/telegram/status");
      if (!res.ok) throw new Error("Failed to load Telegram integration status");
      const data = await res.json();
      setStatus(data);
    } catch (err: any) {
      toast.error(err.message || "Failed to load status");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  const copyToClipboard = (text: string, field: string) => {
    navigator.clipboard.writeText(text);
    setCopiedField(field);
    toast.success(`Copied ${field} to clipboard`);
    setTimeout(() => setCopiedField(null), 2000);
  };

  const copyPrompt = (promptText: string) => {
    navigator.clipboard.writeText(promptText);
    toast.success("Prompt copied! Paste it in Telegram to send.");
  };

  const handleGenerateCode = async () => {
    setGeneratingCode(true);
    try {
      const res = await fetch("/api/v1/integrations/bot-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform: "telegram" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to generate link code");
      setLinkCode(data.code);
      setCodeExpiresAt(data.expiresAt);
      toast.success("Link code generated! Valid for 15 minutes.");
    } catch (err: any) {
      toast.error(err.message || "Failed to generate code");
    } finally {
      setGeneratingCode(false);
    }
  };

  const handleUnlink = async () => {
    setUnlinking(true);
    try {
      const res = await fetch("/api/v1/integrations/bot-link?platform=telegram", {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to unlink account");
      toast.success("Telegram account unlinked from your Fixbooks profile.");
      setLinkCode(null);
      fetchStatus();
    } catch (err: any) {
      toast.error(err.message || "Failed to unlink account");
    } finally {
      setUnlinking(false);
    }
  };

  const handleDirectLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!directUsername.trim()) {
      toast.error("Please enter a Telegram username (e.g. @yourhandle)");
      return;
    }
    setDirectLinking(true);
    try {
      const res = await fetch("/api/v1/integrations/bot-link", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: "telegram",
          identifier: directUsername.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to link username");
      toast.success(`Telegram handle @${directUsername.replace(/^@/, "")} linked successfully!`);
      setDirectUsername("");
      setShowDirectInput(false);
      fetchStatus();
    } catch (err: any) {
      toast.error(err.message || "Failed to link username");
    } finally {
      setDirectLinking(false);
    }
  };

  const handleRegisterWebhook = async () => {
    setRegisteringWebhook(true);
    try {
      const res = await fetch("/api/v1/integrations/telegram/setup-webhook", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to sync webhook");
      toast.success("Webhook re-synced successfully with Telegram!");
      fetchStatus();
    } catch (err: any) {
      toast.error(err.message || "Error syncing webhook");
    } finally {
      setRegisteringWebhook(false);
    }
  };

  const handleSendTestMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testChatId.trim()) {
      toast.error("Please enter a Chat ID (e.g. 123456789 or @channelusername)");
      return;
    }

    setSendingTest(true);
    try {
      const res = await fetch("/api/v1/integrations/telegram/test-message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: testChatId,
          message: testMessage || undefined,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to send message");
      }

      toast.success("Test Telegram message sent successfully!");
      setTestMessage("");
      fetchStatus();
    } catch (err: any) {
      toast.error(err.message || "Error sending test message");
    } finally {
      setSendingTest(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6 max-w-5xl">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-44 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const isConnected = Boolean(status?.isConfigured && status?.botUser);
  const botUsername = status?.botUser?.username;
  const botLink = botUsername ? `https://t.me/${botUsername}?start=fixbooks` : null;

  // Extract unique recent chat IDs
  const recentChats = Array.from(
    new Map(
      (status?.recentLogs || [])
        .filter((l) => l.chatId)
        .map((l) => [
          l.chatId,
          { chatId: l.chatId, username: l.senderUsername, name: l.senderName },
        ])
    ).values()
  ).slice(0, 5);

  return (
    <div className="space-y-8 max-w-5xl pb-16">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b pb-6">
        <div>
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-[#229ED9]/10 flex items-center justify-center">
              <TelegramLogo className="h-6 w-6" colored />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-foreground">
                Telegram Assistant
              </h1>
              <p className="text-sm text-muted-foreground">
                Conversational bookkeeping bot for natural language invoicing, estimates, and balances.
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {isConnected ? (
            <Badge className="bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/20 border-emerald-300 dark:border-emerald-800 gap-1.5 px-3 py-1">
              <CheckCircle2 className="h-3.5 w-3.5" /> Connected & Active
            </Badge>
          ) : (
            <Badge variant="outline" className="text-muted-foreground gap-1.5 px-3 py-1">
              <XCircle className="h-3.5 w-3.5" /> Setup Required
            </Badge>
          )}

          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setRefreshing(true);
              fetchStatus();
            }}
            disabled={refreshing}
            className="gap-1.5"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {status?.webhookInfo?.last_error_message && (
        <div className="p-4 rounded-xl border border-destructive/40 bg-destructive/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1 text-xs text-destructive">
            <p className="font-semibold flex items-center gap-1.5 text-sm">
              <AlertCircle className="h-4 w-4 shrink-0" />
              Telegram Webhook Delivery Error
            </p>
            <p className="font-mono break-all">{status.webhookInfo.last_error_message}</p>
            {typeof status.webhookInfo.pending_update_count === "number" && status.webhookInfo.pending_update_count > 0 && (
              <p className="opacity-90">
                {status.webhookInfo.pending_update_count} pending update(s) queued on Telegram.
              </p>
            )}
          </div>
          <Button
            size="sm"
            variant="destructive"
            onClick={handleRegisterWebhook}
            disabled={registeringWebhook || !status?.hasBotToken}
            className="shrink-0 gap-1.5"
          >
            {registeringWebhook ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Zap className="h-3.5 w-3.5" />
            )}
            Re-Sync Webhook
          </Button>
        </div>
      )}

      {/* Hero Quick Launch Card */}
      <Card className="border-border shadow-sm overflow-hidden bg-gradient-to-br from-card via-card to-sky-500/5">
        <CardContent className="p-6 md:p-8">
          <div className="flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6">
            <div className="space-y-3 max-w-2xl">
              <div className="flex items-center gap-3">
                <div className="h-12 w-12 rounded-2xl bg-[#229ED9] text-white flex items-center justify-center shadow-md shadow-[#229ED9]/25">
                  <TelegramLogo className="h-7 w-7" colored />
                </div>
                <div>
                  <h2 className="text-xl font-bold text-foreground flex items-center gap-2">
                    {status?.botUser?.first_name || "Fixbooks Assistant"}
                    {botUsername && (
                      <span className="text-sm font-normal text-muted-foreground font-mono">
                        @{botUsername}
                      </span>
                    )}
                  </h2>
                  <p className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1 font-medium">
                    <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                    Live & synced with your accounting books
                  </p>
                </div>
              </div>

              <p className="text-sm text-muted-foreground leading-relaxed">
                Chat directly with Fixbooks to draft estimates, generate sales invoices, check client payment statuses, and view real-time account balances directly in Telegram.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                {botLink ? (
                  <Button asChild size="lg" className="gap-2 bg-[#229ED9] hover:bg-[#1E8EC7] text-white shadow-sm">
                    <a href={botLink} target="_blank" rel="noreferrer">
                      <TelegramPlaneIcon className="h-4 w-4" />
                      Open in Telegram
                      <ExternalLink className="h-3.5 w-3.5 opacity-70" />
                    </a>
                  </Button>
                ) : (
                  <Button disabled size="lg" className="gap-2">
                    <TelegramPlaneIcon className="h-4 w-4" /> Bot Not Configured
                  </Button>
                )}

                {botLink && (
                  <Button
                    variant="outline"
                    size="lg"
                    onClick={() => setShowQr(!showQr)}
                    className="gap-2"
                  >
                    <QrCode className="h-4 w-4 text-sky-600" />
                    {showQr ? "Hide QR Code" : "Scan on Mobile"}
                  </Button>
                )}
              </div>
            </div>

            {/* Mobile QR Code Popover */}
            {botLink && showQr && (
              <div className="flex flex-col items-center p-4 rounded-xl border bg-background shadow-sm text-center shrink-0 animate-in fade-in zoom-in-95 duration-200">
                <img
                  src={`https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(
                    botLink
                  )}`}
                  alt="Scan to open Telegram bot"
                  className="rounded-lg h-40 w-40 bg-white p-1"
                />
                <span className="text-xs font-semibold text-foreground mt-2">
                  Scan with phone camera
                </span>
                <span className="text-[11px] text-muted-foreground">
                  Opens directly in Telegram
                </span>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* User Separation & Account Linking Card */}
      <Card className="border-border shadow-sm">
        <CardHeader>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="h-9 w-9 rounded-lg bg-[#229ED9]/10 flex items-center justify-center">
                <TelegramLogo className="h-5 w-5" colored />
              </div>
              <div>
                <CardTitle className="text-lg">Your Connected Telegram Account</CardTitle>
                <CardDescription>
                  User separation scopes all bot interactions and ledger records to your Fixbooks identity.
                </CardDescription>
              </div>
            </div>
            {status?.userLink ? (
              <Badge className="bg-emerald-500/15 text-emerald-700 hover:bg-emerald-500/20 border-emerald-300 dark:border-emerald-800 gap-1.5 w-fit">
                <CheckCircle2 className="h-3.5 w-3.5" /> Paired with You
              </Badge>
            ) : (
              <Badge variant="outline" className="text-amber-600 border-amber-300 dark:border-amber-800 gap-1.5 w-fit">
                <AlertCircle className="h-3.5 w-3.5" /> Unlinked
              </Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {status?.userLink ? (
            /* Linked State */
            <div className="p-4 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-foreground text-sm">
                    {status.userLink.username ? `@${status.userLink.username}` : `Chat ID: ${status.userLink.chatId}`}
                  </span>
                  {status.userLink.displayName && (
                    <span className="text-xs text-muted-foreground">
                      ({status.userLink.displayName})
                    </span>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  Linked on {formatDate(status.userLink.createdAt)}. Invoices, estimates, and balances requested in this Telegram chat will execute strictly under your user account and permissions.
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {botUsername && (
                  <Button asChild size="sm" variant="outline" className="gap-1.5 text-xs border-[#229ED9]/30 text-[#229ED9] hover:bg-[#229ED9]/10">
                    <a
                      href={`https://t.me/${botUsername}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <TelegramPlaneIcon className="h-3.5 w-3.5 text-[#229ED9]" />
                      Open Chat
                    </a>
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleUnlink}
                  disabled={unlinking}
                  className="gap-1.5 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
                >
                  {unlinking ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Unlink className="h-3.5 w-3.5" />
                  )}
                  Disconnect
                </Button>
              </div>
            </div>
          ) : (
            /* Unlinked State */
            <div className="space-y-4">
              <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50/40 dark:bg-amber-950/20 text-xs text-muted-foreground space-y-1">
                <p className="font-medium text-foreground text-xs flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
                  <AlertCircle className="h-4 w-4" /> Account Not Paired
                </p>
                <p>
                  To prevent unauthorized bookkeeping access, your personal Telegram account must be paired before the bot will process your commands. Choose an option below to connect:
                </p>
              </div>

              {/* Pairing Actions */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                {/* Method 1: Link Code */}
                <div className="p-4 rounded-xl border bg-card space-y-3">
                  <div className="flex items-center gap-2">
                    <div className="h-7 w-7 rounded-lg bg-[#229ED9]/10 flex items-center justify-center">
                      <TelegramLogo className="h-4 w-4" colored />
                    </div>
                    <div>
                      <h4 className="text-sm font-semibold text-foreground">Option 1: 1-Click Link Code</h4>
                      <p className="text-[11px] text-muted-foreground">Generate a secure 15-minute pairing code</p>
                    </div>
                  </div>

                  {linkCode ? (
                    <div className="space-y-3 animate-in fade-in duration-200">
                      <div className="flex items-center justify-between p-3 rounded-lg bg-muted border font-mono text-lg font-bold tracking-wider text-sky-600">
                        <span>{linkCode}</span>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => copyToClipboard(linkCode, "Link Code")}
                          className="h-7 gap-1 text-xs"
                        >
                          {copiedField === "Link Code" ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          Copy
                        </Button>
                      </div>

                      <div className="space-y-2">
                        {botUsername && (
                          <Button asChild size="sm" className="w-full bg-[#229ED9] hover:bg-[#1E8EC7] text-white gap-2 shadow-sm">
                            <a
                              href={`https://t.me/${botUsername}?start=link_${linkCode}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              <TelegramPlaneIcon className="h-3.5 w-3.5" />
                              1-Click Pair on Telegram
                              <ExternalLink className="h-3 w-3 opacity-70" />
                            </a>
                          </Button>
                        )}
                        <p className="text-[11px] text-muted-foreground text-center">
                          Or send <code className="font-mono bg-muted px-1 py-0.5 rounded text-[10px]">/link {linkCode}</code> in your Telegram chat.
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div>
                      <Button
                        size="sm"
                        onClick={handleGenerateCode}
                        disabled={generatingCode || !status?.hasBotToken}
                        className="w-full gap-2 text-xs"
                      >
                        {generatingCode ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Link2 className="h-3.5 w-3.5" />
                        )}
                        Generate 1-Click Code
                      </Button>
                    </div>
                  )}
                </div>

                {/* Method 2: Direct Username */}
                <div className="p-4 rounded-xl border bg-card space-y-3">
                  <div className="flex items-center gap-2">
                    <div className="h-7 w-7 rounded-lg bg-[#229ED9]/10 text-[#229ED9] flex items-center justify-center">
                      <TelegramPlaneIcon className="h-4 w-4" />
                    </div>
                    <div>
                      <h4 className="text-sm font-semibold text-foreground">Option 2: Direct Username</h4>
                      <p className="text-[11px] text-muted-foreground">Pair your public Telegram @handle</p>
                    </div>
                  </div>

                  <form onSubmit={handleDirectLink} className="space-y-2">
                    <div className="flex gap-2">
                      <Input
                        placeholder="e.g. @your_username"
                        value={directUsername}
                        onChange={(e) => setDirectUsername(e.target.value)}
                        disabled={directLinking}
                        className="text-xs font-mono"
                      />
                      <Button
                        type="submit"
                        size="sm"
                        disabled={directLinking || !directUsername.trim()}
                        className="shrink-0 text-xs gap-1.5"
                      >
                        {directLinking ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Check className="h-3.5 w-3.5" />
                        )}
                        Link
                      </Button>
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      Automatically authorizes commands sent by this Telegram username.
                    </p>
                  </form>
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* What You Can Ask Feature Section */}
      <div className="space-y-4">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-foreground flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            What You Can Ask Fixbooks on Telegram
          </h2>
          <p className="text-sm text-muted-foreground">
            Tap any prompt to copy it, or speak naturally in your Telegram chat.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Card 1: Invoices */}
          <div
            onClick={() => copyPrompt("Create invoice for Acme Corp for £850 for web development")}
            className="group p-4 rounded-xl border bg-card hover:border-primary/50 hover:shadow-sm cursor-pointer transition-all space-y-2 relative"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-lg bg-indigo-500/10 text-indigo-600 flex items-center justify-center">
                  <FileText className="h-4 w-4" />
                </div>
                <span className="font-semibold text-sm text-foreground">Instant Invoicing</span>
              </div>
              <Copy className="h-3.5 w-3.5 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
            </div>
            <p className="text-xs text-muted-foreground">
              &ldquo;Create invoice for Acme Corp for £850 for web development&rdquo;
            </p>
            <div className="text-[11px] font-mono text-primary bg-primary/5 px-2 py-1 rounded w-fit">
              Command: /invoice &lt;Customer&gt;, &lt;Amount&gt;, &lt;Desc&gt;
            </div>
          </div>

          {/* Card 2: Quotes */}
          <div
            onClick={() => copyPrompt("Draft a quote for 15 hours of consulting for client Wayne Enterprises")}
            className="group p-4 rounded-xl border bg-card hover:border-primary/50 hover:shadow-sm cursor-pointer transition-all space-y-2 relative"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-lg bg-amber-500/10 text-amber-600 flex items-center justify-center">
                  <Sparkles className="h-4 w-4" />
                </div>
                <span className="font-semibold text-sm text-foreground">Draft Estimates & Quotes</span>
              </div>
              <Copy className="h-3.5 w-3.5 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
            </div>
            <p className="text-xs text-muted-foreground">
              &ldquo;Draft a quote for 15 hours of consulting for Wayne Enterprises&rdquo;
            </p>
            <div className="text-[11px] font-mono text-amber-600 bg-amber-500/10 px-2 py-1 rounded w-fit">
              Command: /quotes
            </div>
          </div>

          {/* Card 3: Overdue & Search */}
          <div
            onClick={() => copyPrompt("Show me all unpaid and overdue invoices")}
            className="group p-4 rounded-xl border bg-card hover:border-primary/50 hover:shadow-sm cursor-pointer transition-all space-y-2 relative"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-lg bg-emerald-500/10 text-emerald-600 flex items-center justify-center">
                  <Search className="h-4 w-4" />
                </div>
                <span className="font-semibold text-sm text-foreground">Track Overdue Bills</span>
              </div>
              <Copy className="h-3.5 w-3.5 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
            </div>
            <p className="text-xs text-muted-foreground">
              &ldquo;Show me all unpaid and overdue invoices&rdquo;
            </p>
            <div className="text-[11px] font-mono text-emerald-600 bg-emerald-500/10 px-2 py-1 rounded w-fit">
              Command: /invoices
            </div>
          </div>

          {/* Card 4: Balances & Organization */}
          <div
            onClick={() => copyPrompt("What is our current bank balance and registered company VAT details?")}
            className="group p-4 rounded-xl border bg-card hover:border-primary/50 hover:shadow-sm cursor-pointer transition-all space-y-2 relative"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="h-8 w-8 rounded-lg bg-sky-500/10 text-sky-600 flex items-center justify-center">
                  <Landmark className="h-4 w-4" />
                </div>
                <span className="font-semibold text-sm text-foreground">Balances & Organization</span>
              </div>
              <Copy className="h-3.5 w-3.5 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
            </div>
            <p className="text-xs text-muted-foreground">
              &ldquo;What is our current bank balance and registered company details?&rdquo;
            </p>
            <div className="text-[11px] font-mono text-sky-600 bg-sky-500/10 px-2 py-1 rounded w-fit">
              Commands: /balance or /org
            </div>
          </div>
        </div>
      </div>

      {/* Recent Message Activity Log */}
      <Card className="border-border shadow-sm">
        <CardHeader>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-primary" />
              <div>
                <CardTitle className="text-lg">Message Activity Log</CardTitle>
                <CardDescription>
                  Audit log of recent bookkeeping requests and automated responses via Telegram.
                </CardDescription>
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {status?.recentLogs && status.recentLogs.length > 0 ? (
            <div className="rounded-md border overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-28">Direction</TableHead>
                    <TableHead className="w-36">User / Chat</TableHead>
                    <TableHead>Message</TableHead>
                    <TableHead className="w-28">Status</TableHead>
                    <TableHead className="w-36 text-right">Time</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {status.recentLogs.map((log) => (
                    <TableRow key={log.id}>
                      <TableCell>
                        <Badge
                          variant={log.direction === "inbound" ? "secondary" : "outline"}
                          className="text-xs"
                        >
                          {log.direction === "inbound" ? "📥 Inbound" : "📤 Outbound"}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs">
                        {log.senderUsername ? `@${log.senderUsername}` : log.chatId}
                      </TableCell>
                      <TableCell className="max-w-md truncate text-xs">
                        {log.messageBody || "—"}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            log.status === "processed" || log.status === "sent"
                              ? "default"
                              : log.status === "failed"
                              ? "destructive"
                              : "secondary"
                          }
                          className="text-xs capitalize"
                        >
                          {log.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right text-xs text-muted-foreground whitespace-nowrap">
                        {new Date(log.createdAt).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                          second: "2-digit",
                        })}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            <div className="text-center py-8 text-muted-foreground text-sm">
              <TelegramLogo className="h-9 w-9 mx-auto mb-2 opacity-40" colored />
              No Telegram messages logged yet. Text your bot to see live logs!
            </div>
          )}
        </CardContent>
      </Card>

      {/* Advanced Connection & Developer Diagnostics (Collapsible) */}
      <Collapsible
        open={advancedOpen}
        onOpenChange={setAdvancedOpen}
        className="rounded-xl border bg-muted/20 overflow-hidden"
      >
        <CollapsibleTrigger asChild>
          <div className="flex items-center justify-between p-4 cursor-pointer hover:bg-muted/40 transition-colors">
            <div className="flex items-center gap-2 text-sm font-medium text-foreground">
              <Terminal className="h-4 w-4 text-muted-foreground" />
              <span>Advanced Connection &amp; Diagnostics</span>
              <Badge variant="outline" className="text-[10px] text-muted-foreground uppercase ml-1">
                Developer
              </Badge>
            </div>
            {advancedOpen ? (
              <ChevronUp className="h-4 w-4 text-muted-foreground" />
            ) : (
              <ChevronDown className="h-4 w-4 text-muted-foreground" />
            )}
          </div>
        </CollapsibleTrigger>

        <CollapsibleContent className="p-4 pt-0 space-y-5 border-t bg-card">
          <div className="text-xs text-muted-foreground pt-3">
            Webhooks are managed and synchronized automatically in the backend. These tools are provided for testing and developer diagnostics.
          </div>

          {/* Webhook Status & Silent Auto-Sync */}
          <div className="space-y-2">
            <Label className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              Webhook Callback URL
            </Label>
            <div className="flex gap-2">
              <Input
                readOnly
                value={status?.webhookUrl || ""}
                className="font-mono text-xs bg-muted/50"
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => copyToClipboard(status?.webhookUrl || "", "Webhook URL")}
                className="shrink-0 gap-1.5"
              >
                {copiedField === "Webhook URL" ? (
                  <Check className="h-4 w-4 text-emerald-600" />
                ) : (
                  <Copy className="h-4 w-4" />
                )}
                Copy
              </Button>
            </div>
            <div className="flex items-center justify-between pt-1">
              <span className="text-xs text-muted-foreground">
                Telegram Status:{" "}
                <strong className={status?.webhookInfo?.last_error_message ? "text-destructive" : "text-foreground"}>
                  {!status?.webhookInfo?.url
                    ? "Pending Registration"
                    : status?.webhookInfo?.last_error_message
                    ? "Delivery Error"
                    : "Active"}
                </strong>
                {typeof status?.webhookInfo?.pending_update_count === "number" && (
                  <span className="ml-2 text-muted-foreground">
                    · Pending updates: <strong className="text-foreground">{status.webhookInfo.pending_update_count}</strong>
                  </span>
                )}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={handleRegisterWebhook}
                disabled={registeringWebhook || !status?.hasBotToken}
                className="text-xs h-7 gap-1 text-primary hover:text-primary"
              >
                {registeringWebhook ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Zap className="h-3 w-3" />
                )}
                Force Re-Sync
              </Button>
            </div>
            {status?.webhookInfo?.url && status.webhookInfo.url !== status.webhookUrl && (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                Registered URL on Telegram: <code className="font-mono">{status.webhookInfo.url}</code>
              </p>
            )}
            {status?.webhookInfo?.last_error_message && (
              <div className="p-3 rounded-lg border border-destructive/30 bg-destructive/10 text-xs text-destructive space-y-1">
                <p className="font-semibold flex items-center gap-1.5">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  Last Telegram Webhook Error
                </p>
                <p className="font-mono break-all">{status.webhookInfo.last_error_message}</p>
                {status.webhookInfo.last_error_date && (
                  <p className="text-[11px] opacity-80">
                    Occurred at {new Date(status.webhookInfo.last_error_date * 1000).toLocaleString()}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Outbound Test Message Sender */}
          <div className="pt-2 border-t space-y-3">
            <span className="text-xs font-semibold text-foreground">
              Send Outbound Test Message
            </span>
            <form onSubmit={handleSendTestMessage} className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor="testChatId" className="text-xs">
                    Telegram Chat ID
                  </Label>
                  <Input
                    id="testChatId"
                    placeholder="e.g. 123456789"
                    value={testChatId}
                    onChange={(e) => setTestChatId(e.target.value)}
                    disabled={sendingTest}
                    className="text-xs font-mono"
                  />
                  {recentChats.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap pt-0.5 text-[11px] text-muted-foreground">
                      <span>Recent:</span>
                      {recentChats.map((c) => (
                        <button
                          key={c.chatId}
                          type="button"
                          onClick={() => setTestChatId(c.chatId)}
                          className="px-1.5 py-0.5 rounded border bg-background hover:bg-muted font-mono text-[11px]"
                        >
                          {c.username ? `@${c.username}` : c.chatId}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="testMsg" className="text-xs">
                    Message Body (Optional)
                  </Label>
                  <Input
                    id="testMsg"
                    placeholder="Leave empty for default greeting"
                    value={testMessage}
                    onChange={(e) => setTestMessage(e.target.value)}
                    disabled={sendingTest}
                    className="text-xs"
                  />
                </div>
              </div>

              <Button
                type="submit"
                size="sm"
                disabled={sendingTest || !status?.hasBotToken}
                className="gap-1.5 text-xs"
              >
                {sendingTest ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Sending...
                  </>
                ) : (
                  <>
                    <TelegramPlaneIcon className="h-3.5 w-3.5 text-sky-600" />
                    Send Diagnostic Message
                  </>
                )}
              </Button>
            </form>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}
