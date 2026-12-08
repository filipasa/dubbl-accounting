import { db } from "@/lib/db";
import { telegramMessageLog } from "@/lib/db/schema";
import { eq, and, ne, desc } from "drizzle-orm";
import { getPublicAppUrl } from "@/lib/public-url";
import {
  getTelegramConfig,
  sendTelegramMessage,
} from "./client";
import {
  resolveWhatsAppAuthContext,
  getOrganizationDetails,
  listRecentInvoices,
  listRecentQuotes,
  listRecentBills,
  listAllContacts,
  createQuoteAction,
  createInvoiceAction,
  createBillAction,
  normalizeDateInput,
  getInvoicePdfAction,
  getQuoteLinkAction,
  getQuotePdfAction,
  getBankAccountsAction,
  updateInvoiceAction,
  updateQuoteAction,
  sendInvoiceEmailAction,
  sendQuoteEmailAction,
  listUnreconciledBankTransactionsAction,
  getReconciliationSuggestionsAction,
  reconcileBankTransactionAction,
  getReconciliationReportAction,
  executeMcpTool,
  sanitizePortalUrls,
} from "@/lib/integrations/whatsapp/executor";
import {
  listRfqsAction,
  getRfqDetailsAction,
  createRfqAction,
  editRfqAction,
  reopenRfqAction,
  sendRfqEmailAction,
  convertRfqToPoAction,
  listPurchaseOrdersAction,
  getPurchaseOrderDetailsAction,
  createPurchaseOrderAction,
  sendPurchaseOrderEmailAction,
} from "@/lib/integrations/purchases-bot-executor";
import {
  resolveBotUserContext,
  linkConversationWithCode,
  unlinkConversation,
  getLinkedUserInfo,
} from "@/lib/integrations/bot-auth";
import type { AuthContext } from "@/lib/api/auth-context";
import type { TelegramUpdate } from "./types";

const TOOL_DEFINITIONS = [
  {
    name: "create_quote",
    description:
      "Create a sales quote / estimate in Fixbooks. Use this when the user asks for a 'quote', 'estimate', or 'pricing proposal'. Put all product line items into the 'lines' array. Put shipping or delivery fees in the dedicated 'shipping' parameter. NEVER create multiple quotes for one request.",
    parameters: {
      type: "OBJECT",
      properties: {
        customerName: {
          type: "STRING",
          description: "Name of the customer or business (e.g. LOGIN CONSTRUCTION LTD)",
        },
        customerEmail: {
          type: "STRING",
          description: "Customer email address if provided",
        },
        customerAddress: {
          type: "STRING",
          description: "Full customer postal address (e.g. 45 ROMNEY ROAD, HAYES, UB4 8PU)",
        },
        customerPhone: {
          type: "STRING",
          description: "Customer phone number if provided",
        },
        lines: {
          type: "ARRAY",
          description:
            "Array of line items. For each line, put ONLY the product/service name in description, and any size, dimension, or technical detail in shortDescription.",
          items: {
            type: "OBJECT",
            properties: {
              description: {
                type: "STRING",
                description:
                  "Product name or main service title ONLY (e.g. 'Pocket Door Kit'). Do NOT include size, dimensions, or specifications here.",
              },
              shortDescription: {
                type: "STRING",
                description:
                  "Short secondary description, specifications, dimensions, attributes, or size (e.g. 'Size: 1981 x 762'). NEVER merge into description.",
              },
              quantity: {
                type: "NUMBER",
                description: "Quantity of items (default: 1)",
              },
              unitPrice: {
                type: "NUMBER",
                description:
                  "Unit price in pounds (e.g. 189 for £189, 45.50 for £45.50). MUST be provided for every item. If the user did not specify prices in their message, DO NOT call this tool; ask the user for the unit prices first (unless they explicitly instructed to create a draft at £0 / no prices).",
              },
              discountPercent: {
                type: "NUMBER",
                description: "Optional line-level discount percentage (e.g. 5 for 5%, 10 for 10%)",
              },
            },
            required: ["description", "unitPrice"],
          },
        },
        shipping: {
          type: "NUMBER",
          description:
            "Shipping, delivery, or carriage fee in pounds (e.g. 15 for £15). This populates the dedicated shipping field below subtotal, NOT an ordinary line item.",
        },
        discount: {
          type: "STRING",
          description:
            "Discount to apply to the quote (e.g. '5%' for 5% off items subtotal, or fixed amount in pounds like '25' or '£25'). Fixbooks automatically creates a dedicated Discount line below subtotal. NEVER manually deduct discounts from product unit prices!",
        },
        taxRatePercent: {
          type: "NUMBER",
          description: "VAT / Tax percentage (e.g. 20 for 20% VAT, 5 for 5%, 0 for zero rate)",
        },
        currencyCode: {
          type: "STRING",
          description: "Currency code (default: GBP)",
        },
        quoteNumber: {
          type: "STRING",
          description: "Optional custom quote number if specified by user (e.g. QTE-00007)",
        },
        issueDate: {
          type: "STRING",
          description: "Date of issue (e.g. 09/08/2026 or 2026-08-09). Defaults to today if not provided.",
        },
        expiryDate: {
          type: "STRING",
          description:
            "Quote expiry date (e.g. 09/09/2026 or 2026-09-09). Defaults to 15 days after issueDate if not provided.",
        },
        reference: {
          type: "STRING",
          description: "Customer PO number or reference",
        },
        notes: {
          type: "STRING",
          description: "Optional notes or specifications",
        },
      },
      required: ["customerName", "lines"],
    },
  },
  {
    name: "create_invoice",
    description:
      "Create a sales invoice for a customer in Fixbooks. Use this when the user asks to invoice a customer, bill a customer, or create a sales invoice. DO NOT use this for vendor/supplier bills (use create_bill instead). Put product items in 'lines' and shipping/delivery in 'shipping'.",
    parameters: {
      type: "OBJECT",
      properties: {
        customerName: {
          type: "STRING",
          description: "Name of the customer or business",
        },
        customerEmail: {
          type: "STRING",
          description: "Customer email address if provided",
        },
        customerAddress: {
          type: "STRING",
          description: "Full customer postal address",
        },
        customerPhone: {
          type: "STRING",
          description: "Customer phone number if provided",
        },
        lines: {
          type: "ARRAY",
          description:
            "Array of invoice line items. For each line, put ONLY the product/service name in description, and any size, dimension, or technical detail in shortDescription.",
          items: {
            type: "OBJECT",
            properties: {
              description: {
                type: "STRING",
                description: "Product name or main service title ONLY (e.g. 'Pocket Door Kit'). Do NOT include size or dimensions here.",
              },
              shortDescription: {
                type: "STRING",
                description:
                  "Short secondary description, specifications, dimensions, attributes, or size (e.g. 'Size: 1981 x 762'). NEVER merge into description.",
              },
              quantity: {
                type: "NUMBER",
                description: "Quantity of items (default: 1)",
              },
              unitPrice: {
                type: "NUMBER",
                description:
                  "Unit price in pounds (e.g. 250 for £250, 487.50 for £487.50). MUST be provided for every item. If the user did not specify prices in their message, DO NOT call this tool; ask the user for the unit prices first (unless they explicitly instructed to create a draft at £0 / no prices).",
              },
              discountPercent: {
                type: "NUMBER",
                description: "Optional line-level discount percentage (e.g. 5 for 5%, 10 for 10%)",
              },
            },
            required: ["description", "unitPrice"],
          },
        },
        shipping: {
          type: "NUMBER",
          description: "Shipping or delivery fee in pounds (e.g. 15 for £15). Adds shipping under the dedicated shipping field below subtotal.",
        },
        discount: {
          type: "STRING",
          description:
            "Discount to apply to the invoice (e.g. '5%' for 5% off items subtotal, or fixed amount in pounds like '25' or '£25'). Fixbooks automatically creates a dedicated Discount line below subtotal. NEVER manually deduct discounts from product unit prices!",
        },
        taxRatePercent: {
          type: "NUMBER",
          description: "VAT / Tax percentage (e.g. 20 for 20% VAT)",
        },
        currencyCode: {
          type: "STRING",
          description: "Currency code (default: GBP)",
        },
        invoiceNumber: {
          type: "STRING",
          description: "Explicit invoice number specified by user (e.g. '146233' or 'INV-00014')",
        },
        issueDate: {
          type: "STRING",
          description: "Date of issue (e.g. '09/08/2026' or '2026-08-09'). Defaults to today if not provided.",
        },
        dueDate: {
          type: "STRING",
          description: "Due date (e.g. '09/08/2026' or '2026-08-09')",
        },
        reference: {
          type: "STRING",
          description: "Customer PO number or order reference (e.g. '146233')",
        },
        notes: {
          type: "STRING",
          description: "Invoice notes",
        },
      },
      required: ["customerName", "lines"],
    },
  },
  {
    name: "create_bill",
    description:
      "Create a supplier / vendor bill (accounts payable) in Fixbooks. Use this when the user asks to create, add, or record a 'bill' from a supplier/vendor, or an expense bill. Put ALL items into the 'lines' array of a SINGLE bill.",
    parameters: {
      type: "OBJECT",
      properties: {
        supplierName: {
          type: "STRING",
          description: "Name of the supplier or vendor (e.g. Screwfix, Toolstation, Builders Depot)",
        },
        supplierEmail: {
          type: "STRING",
          description: "Supplier email address if provided",
        },
        supplierAddress: {
          type: "STRING",
          description: "Supplier postal address if provided",
        },
        lines: {
          type: "ARRAY",
          description:
            "Array of bill line items. Include products, materials, and services.",
          items: {
            type: "OBJECT",
            properties: {
              description: {
                type: "STRING",
                description: "Description of the good or service purchased",
              },
              quantity: {
                type: "NUMBER",
                description: "Quantity of items (default: 1)",
              },
              unitPrice: {
                type: "NUMBER",
                description: "Unit price in pounds (e.g. 120 for £120, 45.50 for £45.50)",
              },
            },
            required: ["description", "unitPrice"],
          },
        },
        description: {
          type: "STRING",
          description: "Shorthand single line item description",
        },
        unitPrice: {
          type: "NUMBER",
          description: "Shorthand single line item unit price in pounds",
        },
        quantity: {
          type: "NUMBER",
          description: "Shorthand single line item quantity (default: 1)",
        },
        taxRatePercent: {
          type: "NUMBER",
          description: "VAT / Tax percentage (e.g. 20 for 20% VAT, 0 for zero rate)",
        },
        currencyCode: {
          type: "STRING",
          description: "Currency code (default: GBP)",
        },
        reference: {
          type: "STRING",
          description: "Supplier's invoice reference number (e.g. INV-98234 or receipt #)",
        },
        issueDate: {
          type: "STRING",
          description: "Bill date / invoice date from supplier (e.g. 2026-10-08)",
        },
        dueDate: {
          type: "STRING",
          description: "Payment due date (e.g. 2026-11-08)",
        },
        notes: {
          type: "STRING",
          description: "Optional notes for the bill",
        },
        accountCodeOrName: {
          type: "STRING",
          description: "Expense account code or name (e.g. 5000, Cost of Goods Sold, Materials)",
        },
      },
      required: ["supplierName"],
    },
  },
  {
    name: "list_quotes",
    description: "List recent sales quotes / estimates in Fixbooks.",
    parameters: {
      type: "OBJECT",
      properties: {
        limit: {
          type: "NUMBER",
          description: "Number of quotes to retrieve (default 5)",
        },
      },
    },
  },
  {
    name: "list_invoices",
    description: "List recent invoices in Fixbooks with status, numbers, and totals.",
    parameters: {
      type: "OBJECT",
      properties: {
        limit: {
          type: "NUMBER",
          description: "Number of invoices to retrieve (default 5)",
        },
      },
    },
  },
  {
    name: "list_bills",
    description: "List recent supplier / vendor bills in Fixbooks with status, numbers, suppliers, and totals.",
    parameters: {
      type: "OBJECT",
      properties: {
        limit: {
          type: "NUMBER",
          description: "Number of bills to retrieve (default 5)",
        },
        status: {
          type: "STRING",
          description: "Optional status filter (e.g. draft, received, paid, overdue)",
        },
      },
    },
  },
  {
    name: "get_invoice_pdf",
    description:
      "Get the download URL for an invoice PDF by invoice number (e.g. INV-00001) or UUID.",
    parameters: {
      type: "OBJECT",
      properties: {
        invoiceNumber: {
          type: "STRING",
          description: "The invoice number (e.g. INV-00001) or invoice ID",
        },
      },
      required: ["invoiceNumber"],
    },
  },
  {
    name: "get_quote_link",
    description:
      "Get the customer portal link (to view & accept quote) and PDF download URL for a sales quote / estimate by quote number (e.g. QTE-00007) or UUID.",
    parameters: {
      type: "OBJECT",
      properties: {
        quoteNumber: {
          type: "STRING",
          description: "The quote number (e.g. QTE-00007) or quote ID",
        },
      },
      required: ["quoteNumber"],
    },
  },
  {
    name: "get_quote_pdf",
    description:
      "Get the download URL and view link for a sales quote / estimate PDF by quote number (e.g. QTE-00007) or UUID.",
    parameters: {
      type: "OBJECT",
      properties: {
        quoteNumber: {
          type: "STRING",
          description: "The quote number (e.g. QTE-00007) or quote ID",
        },
      },
      required: ["quoteNumber"],
    },
  },
  {
    name: "list_contacts",
    description: "Search or list customer and supplier contacts.",
    parameters: {
      type: "OBJECT",
      properties: {
        search: {
          type: "STRING",
          description: "Optional customer or supplier name to search for",
        },
      },
    },
  },
  {
    name: "get_organization",
    description: "Get organization profile, currency, and address details.",
    parameters: {
      type: "OBJECT",
      properties: {},
    },
  },
  {
    name: "edit_invoice",
    description:
      "Edit or update an existing draft sales invoice in Fixbooks (e.g. change quantity, unit price, line items, customer, due date, notes, or reference). Only draft invoices can be edited.",
    parameters: {
      type: "OBJECT",
      properties: {
        invoiceNumber: {
          type: "STRING",
          description: "The invoice number (e.g. INV-00017) or UUID of the invoice to edit",
        },
        customerName: {
          type: "STRING",
          description: "New customer name if changing customer",
        },
        lines: {
          type: "ARRAY",
          description: "Replacement array of line items. When provided, replaces existing lines.",
          items: {
            type: "OBJECT",
            properties: {
              description: {
                type: "STRING",
                description: "Product name or service title ONLY (e.g. 'Pocket Door Kit'). Do NOT put size or dimensions here.",
              },
              shortDescription: {
                type: "STRING",
                description:
                  "Short secondary description, specifications, dimensions, attributes, or size (e.g. 'Size: 1981 x 762').",
              },
              quantity: {
                type: "NUMBER",
                description: "Quantity (default 1)",
              },
              unitPrice: {
                type: "NUMBER",
                description: "Unit price in pounds (e.g. 250 for £250)",
              },
              discountPercent: {
                type: "NUMBER",
                description: "Optional line-level discount percentage (e.g. 5 for 5%, 10 for 10%)",
              },
            },
            required: ["description", "unitPrice"],
          },
        },
        shipping: {
          type: "NUMBER",
          description: "Shipping or delivery fee in pounds (e.g. 15 for £15)",
        },
        discount: {
          type: "STRING",
          description:
            "Discount to apply to the invoice (e.g. '5%' for 5% off items subtotal, or fixed amount in pounds like '25' or '£25'). Fixbooks automatically creates a dedicated Discount line below subtotal. NEVER manually deduct discounts from product unit prices!",
        },
        description: {
          type: "STRING",
          description: "Shorthand single line item description",
        },
        unitPrice: {
          type: "NUMBER",
          description: "Shorthand single line item unit price in pounds",
        },
        quantity: {
          type: "NUMBER",
          description: "Shorthand single line item quantity",
        },
        taxRatePercent: {
          type: "NUMBER",
          description: "VAT / Tax percentage (e.g. 20 for 20% VAT, 0 for zero rate)",
        },
        issueDate: {
          type: "STRING",
          description: "New issue date (e.g. 2026-10-05 or 05/10/2026)",
        },
        dueDate: {
          type: "STRING",
          description: "New due date (e.g. 2026-10-20 or 20/10/2026)",
        },
        reference: {
          type: "STRING",
          description: "PO number or reference",
        },
        notes: {
          type: "STRING",
          description: "Invoice notes",
        },
      },
      required: ["invoiceNumber"],
    },
  },
  {
    name: "edit_quote",
    description:
      "Edit or update an existing draft sales quote / estimate in Fixbooks (e.g. change quantity, price, line items, customer, expiry date, notes, or reference). Only draft quotes can be edited.",
    parameters: {
      type: "OBJECT",
      properties: {
        quoteNumber: {
          type: "STRING",
          description: "The quote number (e.g. QTE-00007) or UUID of the quote to edit",
        },
        customerName: {
          type: "STRING",
          description: "New customer name if changing customer",
        },
        lines: {
          type: "ARRAY",
          description: "Replacement array of line items. When provided, replaces existing lines.",
          items: {
            type: "OBJECT",
            properties: {
              description: {
                type: "STRING",
                description: "Product name or service title ONLY (e.g. 'Pocket Door Kit'). Do NOT put size or dimensions here.",
              },
              shortDescription: {
                type: "STRING",
                description:
                  "Short secondary description, specifications, dimensions, attributes, or size (e.g. 'Size: 1981 x 762').",
              },
              quantity: {
                type: "NUMBER",
                description: "Quantity (default 1)",
              },
              unitPrice: {
                type: "NUMBER",
                description: "Unit price in pounds (e.g. 450 for £450)",
              },
              discountPercent: {
                type: "NUMBER",
                description: "Optional line-level discount percentage (e.g. 5 for 5%, 10 for 10%)",
              },
            },
            required: ["description", "unitPrice"],
          },
        },
        shipping: {
          type: "NUMBER",
          description: "Shipping or delivery fee in pounds (e.g. 15 for £15)",
        },
        discount: {
          type: "STRING",
          description:
            "Discount to apply to the quote (e.g. '5%' for 5% off items subtotal, or fixed amount in pounds like '25' or '£25'). Fixbooks automatically creates a dedicated Discount line below subtotal. NEVER manually deduct discounts from product unit prices!",
        },
        description: {
          type: "STRING",
          description: "Shorthand single line item description",
        },
        unitPrice: {
          type: "NUMBER",
          description: "Shorthand single line item unit price in pounds",
        },
        quantity: {
          type: "NUMBER",
          description: "Shorthand single line item quantity",
        },
        taxRatePercent: {
          type: "NUMBER",
          description: "VAT / Tax percentage (e.g. 20 for 20% VAT, 0 for zero rate)",
        },
        issueDate: {
          type: "STRING",
          description: "New issue date (e.g. 2026-10-05 or 05/10/2026)",
        },
        expiryDate: {
          type: "STRING",
          description: "New expiry date (e.g. 2026-11-05 or 05/11/2026)",
        },
        reference: {
          type: "STRING",
          description: "PO number or reference",
        },
        notes: {
          type: "STRING",
          description: "Quote notes",
        },
      },
      required: ["quoteNumber"],
    },
  },
  {
    name: "send_invoice_email",
    description:
      "Send an invoice directly to the customer's email address with professional PDF attached and Pay by Bank payment link. If recipientEmail is not specified, uses the customer's email on file.",
    parameters: {
      type: "OBJECT",
      properties: {
        invoiceNumber: {
          type: "STRING",
          description: "The invoice number (e.g. INV-00017) or invoice ID to email",
        },
        recipientEmail: {
          type: "STRING",
          description: "Recipient email address. If omitted, uses the customer's email on file.",
        },
        personalMessage: {
          type: "STRING",
          description: "Optional personal message to include in the email body",
        },
        subject: {
          type: "STRING",
          description: "Optional custom email subject",
        },
      },
      required: ["invoiceNumber"],
    },
  },
  {
    name: "send_quote_email",
    description:
      "Send a sales quote / estimate directly to the customer's email address with professional PDF attached and link to view/accept. If recipientEmail is not specified, uses the customer's email on file.",
    parameters: {
      type: "OBJECT",
      properties: {
        quoteNumber: {
          type: "STRING",
          description: "The quote number (e.g. QTE-00007) or quote ID to email",
        },
        recipientEmail: {
          type: "STRING",
          description: "Recipient email address. If omitted, uses the customer's email on file.",
        },
        personalMessage: {
          type: "STRING",
          description: "Optional personal message to include in the email body",
        },
        subject: {
          type: "STRING",
          description: "Optional custom email subject",
        },
      },
      required: ["quoteNumber"],
    },
  },
  {
    name: "list_unreconciled_transactions",
    description:
      "List unreconciled bank transactions across registered bank accounts, showing amounts, dates, descriptions, references, and suggested matches (invoices, bills, or chart accounts). Use when the user asks to see unreconciled transactions, view bank activity for review, or asks what needs reconciling.",
    parameters: {
      type: "OBJECT",
      properties: {
        bankAccountName: {
          type: "STRING",
          description: "Optional bank account name to filter by (e.g. 'Wise', 'Tide', 'Barclays')",
        },
        limit: {
          type: "NUMBER",
          description: "Maximum number of transactions to return (default: 10)",
        },
      },
    },
  },
  {
    name: "get_reconciliation_suggestions",
    description:
      "Find candidate matches (open invoices, open bills, existing payments, or suggested chart accounts) for a specific bank transaction.",
    parameters: {
      type: "OBJECT",
      properties: {
        transactionId: {
          type: "STRING",
          description: "UUID, short ID (e.g. 6ab9e4fc), or description of the bank transaction",
        },
      },
      required: ["transactionId"],
    },
  },
  {
    name: "reconcile_bank_transaction",
    description:
      "Reconcile a bank transaction by matching it to an invoice (for incoming money), matching to a bill (for outgoing money), or categorizing to a chart-of-accounts account (e.g. 5000, Cost of Goods Sold, Office Supplies).",
    parameters: {
      type: "OBJECT",
      properties: {
        transactionId: {
          type: "STRING",
          description: "UUID or short 8-char ID (e.g. 6ab9e4fc) of the bank transaction to reconcile",
        },
        invoiceNumber: {
          type: "STRING",
          description: "Invoice number (e.g. INV-00017) to match incoming funds to",
        },
        billNumber: {
          type: "STRING",
          description: "Bill number (e.g. BILL-00001) to match outgoing funds to",
        },
        accountCodeOrName: {
          type: "STRING",
          description: "Chart of accounts code or name (e.g. 5000, 4000, Cost of Goods Sold, Advertising, Rent) to categorize to",
        },
        target: {
          type: "STRING",
          description: "Generic target identifier (e.g. 'INV-00017', 'BILL-00001', or '5000')",
        },
        memo: {
          type: "STRING",
          description: "Optional memo or description for the reconciled posting",
        },
      },
      required: ["transactionId"],
    },
  },
  {
    name: "get_reconciliation_report",
    description:
      "Generate a bank reconciliation proof report showing statement balance, general ledger balance, variance, and reconciled vs unreconciled line counts.",
    parameters: {
      type: "OBJECT",
      properties: {
        bankAccountName: {
          type: "STRING",
          description: "Optional bank account name (e.g. 'Wise', 'Barclays') to filter report by",
        },
      },
    },
  },
  {
    name: "list_rfqs",
    description:
      "List/retrieve Requests for Quotation (RFQs) sent to suppliers. Can optionally filter by status (draft, sent, received, converted, cancelled), supplierName, or search query.",
    parameters: {
      type: "OBJECT",
      properties: {
        status: {
          type: "STRING",
          description: "Optional status filter: draft, sent, received, converted, cancelled",
        },
        supplierName: {
          type: "STRING",
          description: "Optional supplier name to filter by (e.g. 'VIP MASTER LLC')",
        },
        search: {
          type: "STRING",
          description: "Optional search string matching RFQ number, reference, or supplier name",
        },
        limit: {
          type: "NUMBER",
          description: "Maximum number of RFQs to return (default: 10)",
        },
      },
    },
  },
  {
    name: "get_rfq",
    description:
      "Retrieve full details of a specific Request for Quotation (RFQ) including line items, supplier quote prices, lead time, notes, attachments, converted PO number, and links.",
    parameters: {
      type: "OBJECT",
      properties: {
        rfqNumber: {
          type: "STRING",
          description: "RFQ number or ID (e.g. 'RFQ-00004' or '4')",
        },
      },
      required: ["rfqNumber"],
    },
  },
  {
    name: "create_rfq",
    description:
      "Create a new Request for Quotation (RFQ) for a supplier in Fixbooks. Unlike sales quotes/invoices, RFQs do NOT require unit prices (unitPrice defaults to 0 so the supplier fills in pricing). Set sendEmail=true if the user also asks to email/send it to the supplier right away.",
    parameters: {
      type: "OBJECT",
      properties: {
        supplierName: {
          type: "STRING",
          description: "Name of the supplier or vendor (e.g. 'VIP MASTER LLC')",
        },
        supplierEmail: {
          type: "STRING",
          description: "Supplier email address if provided",
        },
        lines: {
          type: "ARRAY",
          description:
            "Items requested from the supplier. Put the item name in description, and specs/dimensions/finish in shortDescription.",
          items: {
            type: "OBJECT",
            properties: {
              description: {
                type: "STRING",
                description: "Item/product name ONLY",
              },
              shortDescription: {
                type: "STRING",
                description: "Optional specifications, dimensions, finish, or notes for this line",
              },
              quantity: {
                type: "NUMBER",
                description: "Quantity requested (default: 1)",
              },
              unitPrice: {
                type: "NUMBER",
                description: "Optional estimated unit price (defaults to 0 for RFQs)",
              },
            },
            required: ["description"],
          },
        },
        issueDate: {
          type: "STRING",
          description: "Issue date (DD/MM/YYYY or YYYY-MM-DD). Defaults to today.",
        },
        responseDeadline: {
          type: "STRING",
          description: "Optional response deadline date (DD/MM/YYYY or YYYY-MM-DD)",
        },
        reference: {
          type: "STRING",
          description: "Optional internal or project reference",
        },
        notes: {
          type: "STRING",
          description: "Optional notes or instructions for the supplier",
        },
        currencyCode: {
          type: "STRING",
          description: "Currency code (defaults to organization currency, e.g. GBP)",
        },
        sendEmail: {
          type: "BOOLEAN",
          description: "Set to true if the user also wants to immediately email the RFQ to the supplier",
        },
        personalMessage: {
          type: "STRING",
          description: "Optional personal message to include in the email when sendEmail is true",
        },
      },
      required: ["supplierName", "lines"],
    },
  },
  {
    name: "edit_rfq",
    description:
      "Edit an existing Request for Quotation (RFQ) that has not been converted or cancelled. Can update supplier, dates, reference, notes, or replace the line items.",
    parameters: {
      type: "OBJECT",
      properties: {
        rfqNumber: {
          type: "STRING",
          description: "RFQ number or ID to edit (e.g. 'RFQ-00004')",
        },
        supplierName: {
          type: "STRING",
          description: "Optional new supplier name",
        },
        issueDate: {
          type: "STRING",
          description: "Optional new issue date",
        },
        responseDeadline: {
          type: "STRING",
          description: "Optional new response deadline date",
        },
        reference: {
          type: "STRING",
          description: "Optional updated reference",
        },
        notes: {
          type: "STRING",
          description: "Optional updated notes",
        },
        lines: {
          type: "ARRAY",
          description: "Optional updated full array of line items replacing existing lines",
          items: {
            type: "OBJECT",
            properties: {
              description: { type: "STRING", description: "Item name" },
              shortDescription: { type: "STRING", description: "Specs / dimensions" },
              quantity: { type: "NUMBER", description: "Quantity" },
              unitPrice: { type: "NUMBER", description: "Unit price (optional, defaults to 0)" },
            },
            required: ["description"],
          },
        },
      },
      required: ["rfqNumber"],
    },
  },
  {
    name: "reopen_rfq",
    description:
      "Reopen a 'received' RFQ for supplier revision, changing its status back to 'sent' so the supplier can update their quotation. Optionally emails the supplier if notifySupplier is true.",
    parameters: {
      type: "OBJECT",
      properties: {
        rfqNumber: {
          type: "STRING",
          description: "RFQ number to reopen (e.g. 'RFQ-00004')",
        },
        notifySupplier: {
          type: "BOOLEAN",
          description: "Set true to also email the supplier letting them know the RFQ is reopened for revision",
        },
        recipientEmail: {
          type: "STRING",
          description: "Optional override supplier email address when notifySupplier is true",
        },
        personalMessage: {
          type: "STRING",
          description: "Optional revision request message to include in the email",
        },
      },
      required: ["rfqNumber"],
    },
  },
  {
    name: "send_rfq_email",
    description:
      "Email an RFQ (with RFQ PDF attached and online 'Submit Quotation' link) to the supplier. Automatically marks a draft RFQ as 'sent'.",
    parameters: {
      type: "OBJECT",
      properties: {
        rfqNumber: {
          type: "STRING",
          description: "RFQ number to send (e.g. 'RFQ-00004')",
        },
        recipientEmail: {
          type: "STRING",
          description: "Optional recipient email. Defaults to the supplier's email on file.",
        },
        subject: {
          type: "STRING",
          description: "Optional custom email subject",
        },
        personalMessage: {
          type: "STRING",
          description: "Optional personal message to include in the email",
        },
      },
      required: ["rfqNumber"],
    },
  },
  {
    name: "convert_rfq_to_po",
    description:
      "Convert an RFQ into a Purchase Order (PO), carrying over line items, supplier pricing, delivery fee, lead time (to compute Expected Ready date), and notes. Set sendEmail=true if the user also wants the new PO emailed to the supplier immediately.",
    parameters: {
      type: "OBJECT",
      properties: {
        rfqNumber: {
          type: "STRING",
          description: "RFQ number to convert (e.g. 'RFQ-00004')",
        },
        sendEmail: {
          type: "BOOLEAN",
          description: "Set true to immediately email the newly created PO to the supplier",
        },
        recipientEmail: {
          type: "STRING",
          description: "Optional override email when sendEmail is true",
        },
        personalMessage: {
          type: "STRING",
          description: "Optional message to include in the PO email when sendEmail is true",
        },
      },
      required: ["rfqNumber"],
    },
  },
  {
    name: "list_purchase_orders",
    description:
      "List/retrieve Purchase Orders (POs). Can optionally filter by status (draft, sent, partial, received, closed, void), supplierName, or search query (PO #, supplier ref, internal ref, supplier name).",
    parameters: {
      type: "OBJECT",
      properties: {
        status: {
          type: "STRING",
          description: "Optional status filter: draft, sent, partial, received, closed, void",
        },
        supplierName: {
          type: "STRING",
          description: "Optional supplier name to filter by",
        },
        search: {
          type: "STRING",
          description: "Optional search string matching PO number, supplier reference, reference, or supplier name",
        },
        limit: {
          type: "NUMBER",
          description: "Maximum number of POs to return (default: 10)",
        },
      },
    },
  },
  {
    name: "get_purchase_order",
    description:
      "Retrieve full details of a specific Purchase Order (PO) including line items, ordered/received/billed quantities, supplier reference, source RFQ, expected ready date, total, and link.",
    parameters: {
      type: "OBJECT",
      properties: {
        poNumber: {
          type: "STRING",
          description: "PO number, supplier reference, or ID (e.g. 'PO-00007' or '7')",
        },
      },
      required: ["poNumber"],
    },
  },
  {
    name: "create_purchase_order",
    description:
      "Create a new Purchase Order (PO) for a supplier in Fixbooks. Set sendEmail=true if the user also wants to email the PO PDF to the supplier immediately.",
    parameters: {
      type: "OBJECT",
      properties: {
        supplierName: {
          type: "STRING",
          description: "Name of the supplier (e.g. 'VIP MASTER LLC')",
        },
        supplierEmail: {
          type: "STRING",
          description: "Supplier email address if provided",
        },
        lines: {
          type: "ARRAY",
          description: "Line items to order from the supplier",
          items: {
            type: "OBJECT",
            properties: {
              description: { type: "STRING", description: "Product/service name" },
              shortDescription: { type: "STRING", description: "Optional dimensions/specs" },
              quantity: { type: "NUMBER", description: "Quantity (default: 1)" },
              unitPrice: { type: "NUMBER", description: "Unit price in major currency units (e.g. 250 for £250)" },
            },
            required: ["description", "unitPrice"],
          },
        },
        issueDate: {
          type: "STRING",
          description: "Order date (DD/MM/YYYY or YYYY-MM-DD). Defaults to today.",
        },
        deliveryDate: {
          type: "STRING",
          description: "Optional Expected Ready / delivery date (DD/MM/YYYY or YYYY-MM-DD)",
        },
        reference: {
          type: "STRING",
          description: "Optional internal/project reference",
        },
        supplierReference: {
          type: "STRING",
          description: "Optional supplier's own order/factory reference",
        },
        notes: {
          type: "STRING",
          description: "Optional notes for the order",
        },
        taxRatePercent: {
          type: "NUMBER",
          description: "Optional VAT/tax percentage (e.g. 20 for 20%, 0 for zero-rated)",
        },
        currencyCode: {
          type: "STRING",
          description: "Currency code (defaults to organization currency, e.g. GBP)",
        },
        sendEmail: {
          type: "BOOLEAN",
          description: "Set true to immediately email the new PO PDF to the supplier",
        },
        personalMessage: {
          type: "STRING",
          description: "Optional personal message to include when sendEmail is true",
        },
      },
      required: ["supplierName", "lines"],
    },
  },
  {
    name: "send_po_email",
    description:
      "Email a Purchase Order (with branded Purchase Order PDF attached) to the supplier. Automatically marks a draft PO as 'sent'.",
    parameters: {
      type: "OBJECT",
      properties: {
        poNumber: {
          type: "STRING",
          description: "PO number to send (e.g. 'PO-00007')",
        },
        recipientEmail: {
          type: "STRING",
          description: "Optional recipient email. Defaults to the supplier's email on file.",
        },
        subject: {
          type: "STRING",
          description: "Optional custom email subject",
        },
        personalMessage: {
          type: "STRING",
          description: "Optional personal message to include in the email",
        },
      },
      required: ["poNumber"],
    },
  },
];

async function executeTool(ctx: AuthContext, name: string, args: Record<string, any> = {}) {
  switch (name) {
    case "create_quote": {
      let lines = args.lines;
      if (!lines && args.description) {
        lines = [
          {
            description: args.description,
            quantity: args.quantity || 1,
            unitPrice: args.unitPrice,
          },
        ];
      }
      return await createQuoteAction(ctx, {
        customerName: args.customerName || "Customer",
        ...args,
        lines,
      });
    }
    case "create_invoice": {
      let lines = args.lines;
      if (!lines && args.description) {
        lines = [
          {
            description: args.description,
            quantity: args.quantity || 1,
            unitPrice: args.unitPrice,
          },
        ];
      }
      return await createInvoiceAction(ctx, {
        customerName: args.customerName || "Customer",
        ...args,
        lines,
      });
    }
    case "create_bill": {
      let lines = args.lines;
      if (!lines && args.description) {
        lines = [
          {
            description: args.description,
            quantity: args.quantity || 1,
            unitPrice: args.unitPrice,
          },
        ];
      }
      return await createBillAction(ctx, {
        supplierName: args.supplierName || args.vendorName || args.customerName || "Supplier",
        ...args,
        lines,
      });
    }
    case "list_quotes":
      return await listRecentQuotes(ctx, args.limit || 5);
    case "list_invoices":
      return await listRecentInvoices(ctx, args.limit || 5);
    case "list_bills":
      return await listRecentBills(ctx, args.limit || 5);
    case "list_contacts":
      return await listAllContacts(ctx, args.search || "");
    case "get_organization":
      return await getOrganizationDetails(ctx);
    case "get_invoice_pdf":
      return await getInvoicePdfAction(ctx, args.invoiceNumber);
    case "get_quote_link":
    case "get_quote_pdf":
      return await getQuoteLinkAction(ctx, args.quoteNumber || args.quoteId || args.id);
    case "edit_invoice":
    case "update_invoice":
      return await updateInvoiceAction(ctx, args as any);
    case "edit_quote":
    case "update_quote":
      return await updateQuoteAction(ctx, args as any);
    case "send_invoice_email":
      return await sendInvoiceEmailAction(ctx, args as any);
    case "send_quote_email":
      return await sendQuoteEmailAction(ctx, args as any);
    case "list_unreconciled_transactions": {
      const res = await listUnreconciledBankTransactionsAction(ctx, args as any);
      return res.formattedMessage || res;
    }
    case "get_reconciliation_suggestions": {
      const res = await getReconciliationSuggestionsAction(ctx, args as any);
      return res.formattedMessage || res;
    }
    case "reconcile_bank_transaction": {
      const res = await reconcileBankTransactionAction(ctx, args as any);
      return res.formattedMessage || res;
    }
    case "get_reconciliation_report": {
      const res = await getReconciliationReportAction(ctx, args as any);
      return res.formattedMessage || res;
    }
    case "list_rfqs":
      return await listRfqsAction(ctx, args as any);
    case "get_rfq":
      return await getRfqDetailsAction(ctx, args.rfqNumber || args.id || "");
    case "create_rfq":
      return await createRfqAction(ctx, {
        supplierName: args.supplierName || args.vendorName || "",
        ...args,
        lines: args.lines,
      } as any);
    case "edit_rfq":
    case "update_rfq":
      return await editRfqAction(ctx, args as any);
    case "reopen_rfq":
      return await reopenRfqAction(ctx, args as any);
    case "send_rfq_email":
      return await sendRfqEmailAction(ctx, args as any);
    case "convert_rfq_to_po":
    case "convert_rfq":
      return await convertRfqToPoAction(ctx, args as any);
    case "list_purchase_orders":
    case "list_pos":
      return await listPurchaseOrdersAction(ctx, args as any);
    case "get_purchase_order":
    case "get_po":
      return await getPurchaseOrderDetailsAction(
        ctx,
        args.poNumber || args.id || ""
      );
    case "create_purchase_order":
    case "create_po":
      return await createPurchaseOrderAction(ctx, {
        supplierName: args.supplierName || args.vendorName || "",
        ...args,
        lines: args.lines,
      } as any);
    case "send_po_email":
    case "send_purchase_order_email":
      return await sendPurchaseOrderEmailAction(ctx, args as any);
    default:
      return await executeMcpTool(ctx, name, args);
  }
}

/**
 * Handles Telegram slash commands
 */
export async function handleTelegramCommand(ctx: AuthContext, text: string): Promise<string> {
  const parts = text.split(" ");
  // Strip bot mention if in group (e.g. /quotes@MyBot -> /quotes)
  const rawCommand = parts[0].split("@")[0].toLowerCase();
  const command = rawCommand.startsWith("/") ? rawCommand : `/${rawCommand}`;
  const argsString = parts.slice(1).join(" ").trim();

  switch (command) {
    case "/start":
    case "/help":
      return (
        `👋 <b>Fixbooks Telegram Bookkeeper</b>\n\n` +
        `I can create quotes, generate invoices, record supplier bills, edit them, email them to your customers with PDFs and payment links, and reconcile your bank transactions.\n\n` +
        `<b>Available Commands:</b>\n` +
        `• <b>/quotes</b> — List recent estimates & quotes\n` +
        `• <b>/quote &lt;Customer&gt;, &lt;Amount&gt;, &lt;Description&gt; [ExpiryDate]</b> — Fast quote creation & link\n` +
        `  <i>Example:</i> <code>/quote John Doe, 450, Frameless Door</code>\n` +
        `• <b>/quote &lt;Quote #&gt;</b> or <b>/quotelink &lt;Quote #&gt;</b> — Get link & details for quote\n` +
        `  <i>Example:</i> <code>/quotelink QTE-00007</code>\n` +
        `• <b>/invoices</b> — List recent sales invoices\n` +
        `• <b>/bills</b> — List recent supplier & vendor bills\n` +
        `• <b>/invoice &lt;Customer&gt;, &lt;Amount&gt;, &lt;Description&gt;</b> — Fast invoice creation\n` +
        `  <i>Example:</i> <code>/invoice John Doe, 350, Exterior Painting</code>\n` +
        `• <b>/bill &lt;Supplier&gt;, &lt;Amount&gt;, &lt;Description&gt; [DueDate]</b> — Fast bill creation\n` +
        `  <i>Example:</i> <code>/bill Screwfix, 120, Building Materials</code>\n` +
        `• <b>/sendinvoice &lt;Invoice #&gt; [email]</b> — Email invoice PDF & pay link to customer\n` +
        `  <i>Example:</i> <code>/sendinvoice INV-00017 client@example.com</code>\n` +
        `• <b>/sendquote &lt;Quote #&gt; [email]</b> — Email quote PDF to customer\n` +
        `  <i>Example:</i> <code>/sendquote QTE-00007 client@example.com</code>\n` +
        `• <b>/rfqs</b> — List recent Requests for Quotation (RFQs)\n` +
        `• <b>/rfq &lt;RFQ #&gt;</b> — View full details of an RFQ\n` +
        `• <b>/sendrfq &lt;RFQ #&gt; [email]</b> — Email RFQ PDF & quote link to supplier\n` +
        `• <b>/reopenrfq &lt;RFQ #&gt;</b> — Reopen a received RFQ for supplier revision\n` +
        `• <b>/convertrfq &lt;RFQ #&gt;</b> — Convert an RFQ into a Purchase Order\n` +
        `• <b>/pos</b> — List recent Purchase Orders (POs)\n` +
        `• <b>/po &lt;PO #&gt;</b> — View full details of a Purchase Order\n` +
        `• <b>/sendpo &lt;PO #&gt; [email]</b> — Email Purchase Order PDF to supplier\n` +
        `• <b>/reconcile</b> — View unreconciled bank transactions & match suggestions\n` +
        `• <b>/reconcile &lt;tx_id&gt; &lt;INV-# / BILL-# / Account&gt;</b> — Reconcile transaction\n` +
        `  <i>Example:</i> <code>/reconcile 6ab9e4fc INV-00017</code> or <code>/reconcile 93ce783a 5000</code>\n` +
        `• <b>/reconcile report [bank]</b> — Bank reconciliation proof & GL balance\n` +
        `• <b>/contacts</b> — Current customers and suppliers\n` +
        `• <b>/org</b> — Company profile, currency, and VAT\n` +
        `• <b>/balance</b> — Registered bank accounts & balances\n\n` +
        `💡 <i>You can also message me in full natural language:</i>\n` +
        `• "Create a quote for Login Construction for 2 doors at £450 each and give me the link"\n` +
        `• "Give me the link for quote QTE-00007"\n` +
        `• "Create a bill from Screwfix for £120 for building materials"\n` +
        `• "Edit invoice INV-00017 with 3 doors at £600 each"\n` +
        `• "Edit quote QTE-00007: change price to £450"\n` +
        `• "Send invoice INV-00017 to customer email"\n` +
        `• "Send quote QTE-00007 to customer email"\n` +
        `• "Create an RFQ for VIP MASTER LLC for 2 oak doors 1981x762 and send it"\n` +
        `• "Edit RFQ-00004: change quantity to 3 doors"\n` +
        `• "Reopen RFQ-00004 for revision"\n` +
        `• "Convert RFQ-00004 into a PO and email it to the supplier"\n` +
        `• "Show my open POs" or "Show details for PO-00007"\n` +
        `• "Show unreconciled bank transactions"\n` +
        `• "Reconcile transaction 6ab9e4fc with invoice INV-00017"\n` +
        `• "Categorize transaction 93ce783a as Cost of Goods Sold"\n` +
        `• "Give me a bank reconciliation report for Wise"`
      );

    case "/org": {
      const org = await getOrganizationDetails(ctx);
      return (
        `🏢 <b>Organization Profile</b>\n\n` +
        `• <b>Name:</b> ${org.name}\n` +
        `• <b>Currency:</b> ${org.defaultCurrency || "GBP"}\n` +
        `• <b>Country:</b> ${org.country || "GB"}\n` +
        `• <b>VAT / Tax ID:</b> ${org.taxId || "N/A"}\n` +
        `• <b>Payment Terms:</b> ${org.defaultPaymentTerms || "30 days"}`
      );
    }

    case "/quotes": {
      const quotes = await listRecentQuotes(ctx, 5);
      if (!quotes || quotes.length === 0) {
        return "📭 No quotes found in this organization.";
      }

      const appUrl = getPublicAppUrl();
      let reply = `📑 <b>Recent Quotes (${quotes.length})</b>\n\n`;
      for (const q of quotes) {
        const contactName = q.contact?.name || "Unknown Customer";
        const total = (q.total / 100).toFixed(2);
        const statusEmoji =
          q.status === "accepted" ? "✅" : q.status === "sent" ? "📬" : q.status === "draft" ? "📝" : "📄";
        reply += `${statusEmoji} <b>${q.quoteNumber || q.id}</b> — ${q.currencyCode} ${total}\n`;
        reply += `   Customer: ${contactName}\n`;
        reply += `   Status: <b>${(q.status || "").toUpperCase()}</b> | Expiry: ${q.expiryDate || "N/A"}\n`;
        reply += `   🔗 <a href="${appUrl}/sales/quotes/${q.id}">View in Fixbooks</a> | 📄 <a href="${appUrl}/api/v1/quotes/${q.id}/pdf?format=pdf">PDF</a>\n\n`;
      }
      return reply.trim();
    }

    case "/quotelink": {
      if (!argsString) {
        return (
          `⚠️ <b>Usage:</b> <code>/quotelink &lt;Quote #&gt;</code>\n\n` +
          `<i>Example:</i> <code>/quotelink QTE-00007</code>`
        );
      }
      const res = await getQuoteLinkAction(ctx, argsString.trim());
      if (res.error) {
        return `⚠️ ${res.error}`;
      }
      return (
        `📑 <b>Quote ${res.quoteNumber}</b>\n\n` +
        `• <b>Customer:</b> ${res.customerName}\n` +
        `• <b>Amount:</b> ${res.total}\n` +
        `• <b>Status:</b> ${res.status?.toUpperCase()}\n` +
        `• <b>Expiry Date:</b> ${res.expiryDate || "N/A"}\n\n` +
        (res.portalUrl ? `🔗 <a href="${res.portalUrl}">Customer Quote Link</a> (View & Accept)\n` : "") +
        `🔗 <a href="${res.viewUrl}">View in Fixbooks</a>\n` +
        `📄 <a href="${res.pdfUrl}">Download PDF</a>`
      );
    }

    case "/quote": {
      if (!argsString) {
        return (
          `⚠️ <b>Quote Commands:</b>\n\n` +
          `• <b>Create Quote:</b>\n` +
          `  <code>/quote &lt;Customer&gt;, &lt;Amount&gt;, &lt;Description&gt; [optional ExpiryDate]</code>\n` +
          `  <i>Example:</i> <code>/quote John Doe, 450, Frameless Door</code>\n` +
          `  <i>Example:</i> <code>/quote ABC Ltd, 1200, 2x Hidden Doors, 2026-11-15</code>\n\n` +
          `• <b>Get Quote Link:</b>\n` +
          `  <code>/quote &lt;Quote #&gt;</code> or <code>/quotelink &lt;Quote #&gt;</code>\n` +
          `  <i>Example:</i> <code>/quote QTE-00007</code>`
        );
      }

      // If user passed a single quote reference without commas, treat it as a lookup for quote link
      if (!argsString.includes(",")) {
        const res = await getQuoteLinkAction(ctx, argsString.trim());
        if (!res.error) {
          return (
            `📑 <b>Quote ${res.quoteNumber}</b>\n\n` +
            `• <b>Customer:</b> ${res.customerName}\n` +
            `• <b>Amount:</b> ${res.total}\n` +
            `• <b>Status:</b> ${res.status?.toUpperCase()}\n` +
            `• <b>Expiry Date:</b> ${res.expiryDate || "N/A"}\n\n` +
            (res.portalUrl ? `🔗 <a href="${res.portalUrl}">Customer Quote Link</a> (View & Accept)\n` : "") +
            `🔗 <a href="${res.viewUrl}">View in Fixbooks</a>\n` +
            `📄 <a href="${res.pdfUrl}">Download PDF</a>`
          );
        }
        return `⚠️ ${res.error}\n\nTo create a quote, separate customer, amount, and description with commas:\n<code>/quote &lt;Customer&gt;, &lt;Amount&gt;, &lt;Description&gt;</code>`;
      }

      const segments = argsString
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (segments.length < 2) {
        return (
          `⚠️ Please separate customer, amount, and description with commas.\n\n` +
          `<i>Example:</i> <code>/quote John Doe, 450, Frameless Door</code>`
        );
      }

      const customerName = segments[0];
      let amount: number;
      let description: string;
      let expiryDate: string | undefined;

      const parsedAmount = parseFloat(segments[1].replace(/[^0-9.]/g, ""));
      const isSecondSegmentNumeric = !isNaN(parsedAmount) && segments[1].match(/[0-9]/) !== null;

      if (segments.length >= 3) {
        if (isNaN(parsedAmount) || parsedAmount <= 0) {
          return "⚠️ Invalid amount. Please enter a valid number (e.g. 450 or 99.50).";
        }
        amount = parsedAmount;
        description = segments[2];
        expiryDate = segments[3] ? normalizeDateInput(segments[3]) : undefined;
      } else if (isSecondSegmentNumeric) {
        amount = parsedAmount;
        description = "Products / Services";
      } else {
        amount = 0;
        description = segments[1];
      }

      const { quote: createdQuote, contact, portalUrl, viewUrl, pdfUrl, products } = await createQuoteAction(ctx, {
        customerName,
        unitPrice: amount,
        description,
        expiryDate,
      });

      const totalFormatted = (createdQuote.total / 100).toFixed(2);
      let reply =
        `✅ <b>Quote Created Successfully!</b>\n\n` +
        `• <b>Quote #:</b> ${createdQuote.quoteNumber}\n` +
        `• <b>Customer:</b> ${contact.name}\n` +
        `• <b>Amount:</b> ${createdQuote.currencyCode} ${totalFormatted}\n` +
        `• <b>Item:</b> ${description}\n`;

      if (products && products.length > 0) {
        for (const p of products) {
          if (p.isNew) {
            reply += `• 📦 <b>Catalog Item:</b> Created new inventory item <code>${p.code}</code> (${p.name})\n`;
          } else {
            reply += `• 📦 <b>Catalog Item:</b> Matched existing product <code>${p.code}</code> (${p.name})\n`;
          }
        }
      }

      reply +=
        `• <b>Status:</b> ${createdQuote.status.toUpperCase()}\n` +
        `• <b>Expiry Date:</b> ${createdQuote.expiryDate}\n\n` +
        (portalUrl ? `🔗 <a href="${portalUrl}">Customer Quote Link</a> (View & Accept)\n` : "") +
        `🔗 <a href="${viewUrl}">View in Fixbooks</a>\n` +
        `📄 <a href="${pdfUrl}">Download PDF</a>`;

      return reply;
    }

    case "/invoices": {
      const invoices = await listRecentInvoices(ctx, 5);
      if (!invoices || invoices.length === 0) {
        return "📭 No invoices found in this organization.";
      }

      let reply = `🧾 <b>Recent Invoices (${invoices.length})</b>\n\n`;
      for (const inv of invoices) {
        const contactName = inv.contact?.name || "Unknown Customer";
        const total = (inv.total / 100).toFixed(2);
        const statusEmoji =
          inv.status === "paid" ? "✅" : inv.status === "sent" ? "📬" : "📝";
        reply += `${statusEmoji} <b>${inv.invoiceNumber}</b> — ${inv.currencyCode} ${total}\n`;
        reply += `   Customer: ${contactName}\n`;
        reply += `   Status: <b>${(inv.status || "").toUpperCase()}</b> | Date: ${inv.issueDate}\n\n`;
      }
      return reply.trim();
    }

    case "/bills": {
      const bills = await listRecentBills(ctx, 5);
      if (!bills || bills.length === 0) {
        return "📭 No bills found in this organization.";
      }

      let reply = `🧾 <b>Recent Bills (${bills.length})</b>\n\n`;
      for (const b of bills) {
        const contactName = b.contact?.name || "Unknown Supplier";
        const total = (b.total / 100).toFixed(2);
        const statusEmoji =
          b.status === "paid"
            ? "✅"
            : b.status === "received" || b.status === "approved"
            ? "📬"
            : b.status === "pending_approval"
            ? "⏳"
            : b.status === "draft"
            ? "📝"
            : b.status === "overdue"
            ? "⚠️"
            : b.status === "void"
            ? "🚫"
            : "📄";
        reply += `${statusEmoji} <b>${b.billNumber}</b> — ${b.currencyCode} ${total}\n`;
        reply += `   Supplier: ${contactName}\n`;
        reply += `   Status: <b>${(b.status || "").toUpperCase()}</b> | Due: ${b.dueDate || "N/A"}\n\n`;
      }
      return reply.trim();
    }

    case "/contacts": {
      const contacts = await listAllContacts(ctx);
      if (!contacts || contacts.length === 0) {
        return "👥 No contacts found.";
      }
      let reply = `👥 <b>Contacts (${contacts.length})</b>\n\n`;
      for (const c of contacts) {
        reply += `• <b>${c.name}</b> (${c.type})\n`;
        if (c.email) reply += `  Email: ${c.email}\n`;
        if (c.phone) reply += `  Phone: ${c.phone}\n`;
      }
      return reply.trim();
    }

    case "/invoice": {
      if (!argsString) {
        return (
          `⚠️ <b>Usage:</b> <code>/invoice &lt;Customer&gt;, &lt;Amount&gt;, &lt;Description&gt;</code>\n\n` +
          `<i>Example:</i> <code>/invoice Filip Vacarciuc, 250, Oak Door Finishing</code>`
        );
      }

      const segments = argsString
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (segments.length < 2) {
        return (
          `⚠️ Please separate customer, amount, and description with commas.\n\n` +
          `<i>Example:</i> <code>/invoice Filip Vacarciuc, 250, Oak Door Finishing</code>`
        );
      }

      const customerName = segments[0];
      let amount: number;
      let description: string;

      const parsedAmount = parseFloat(segments[1].replace(/[^0-9.]/g, ""));
      const isSecondSegmentNumeric = !isNaN(parsedAmount) && segments[1].match(/[0-9]/) !== null;

      if (segments.length >= 3) {
        if (isNaN(parsedAmount) || parsedAmount <= 0) {
          return "⚠️ Invalid amount. Please enter a valid number (e.g. 250 or 99.50).";
        }
        amount = parsedAmount;
        description = segments[2];
      } else if (isSecondSegmentNumeric) {
        amount = parsedAmount;
        description = "Products / Services";
      } else {
        amount = 0;
        description = segments[1];
      }

      const { invoice, contact, products } = await createInvoiceAction(ctx, {
        customerName,
        unitPrice: amount,
        description,
      });

      const totalFormatted = (invoice.total / 100).toFixed(2);
      const appUrl = getPublicAppUrl();
      let reply =
        `✅ <b>Invoice Created Successfully!</b>\n\n` +
        `• <b>Invoice #:</b> ${invoice.invoiceNumber}\n` +
        `• <b>Customer:</b> ${contact.name}\n` +
        `• <b>Amount:</b> ${invoice.currencyCode} ${totalFormatted}\n` +
        `• <b>Item:</b> ${description}\n`;

      if (products && products.length > 0) {
        for (const p of products) {
          if (p.isNew) {
            reply += `• 📦 <b>Catalog Item:</b> Created new inventory item <code>${p.code}</code> (${p.name})\n`;
          } else {
            reply += `• 📦 <b>Catalog Item:</b> Matched existing product <code>${p.code}</code> (${p.name})\n`;
          }
        }
      }

      reply +=
        `• <b>Status:</b> ${invoice.status.toUpperCase()}\n` +
        `• <b>Due Date:</b> ${invoice.dueDate}\n\n` +
        `🔗 <a href="${appUrl}/sales/${invoice.id}">View in Fixbooks</a>`;

      return reply;
    }

    case "/bill": {
      if (!argsString) {
        return (
          `⚠️ <b>Usage:</b> <code>/bill &lt;Supplier&gt;, &lt;Amount&gt;, &lt;Description&gt; [optional Due Date]</code>\n\n` +
          `<i>Example:</i> <code>/bill Screwfix, 120, Building Materials</code>\n` +
          `<i>Example:</i> <code>/bill Toolstation, 45.50, Screws and Drill Bits, 2026-10-25</code>`
        );
      }

      const segments = argsString
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (segments.length < 2) {
        return (
          `⚠️ Please separate supplier, amount, and description with commas.\n\n` +
          `<i>Example:</i> <code>/bill Screwfix, 120, Building Materials</code>`
        );
      }

      const supplierName = segments[0];
      const amount = parseFloat(segments[1].replace(/[^0-9.]/g, ""));
      const description = segments[2] || "Supplier Bill Item";
      const dueDate = segments[3] ? normalizeDateInput(segments[3]) : undefined;

      if (isNaN(amount) || amount <= 0) {
        return "⚠️ Invalid amount. Please enter a valid number (e.g. 120 or 45.50).";
      }

      const { bill: createdBill, contact } = await createBillAction(ctx, {
        supplierName,
        unitPrice: amount,
        description,
        dueDate,
      });

      const totalFormatted = (createdBill.total / 100).toFixed(2);
      const appUrl = getPublicAppUrl();
      return (
        `✅ <b>Bill Created Successfully!</b>\n\n` +
        `• <b>Bill #:</b> ${createdBill.billNumber}\n` +
        `• <b>Supplier:</b> ${contact.name}\n` +
        `• <b>Amount:</b> ${createdBill.currencyCode} ${totalFormatted}\n` +
        `• <b>Item:</b> ${description}\n` +
        `• <b>Status:</b> ${createdBill.status.toUpperCase()}\n` +
        `• <b>Due Date:</b> ${createdBill.dueDate}\n` +
        (createdBill.reference ? `• <b>Reference:</b> ${createdBill.reference}\n` : "") +
        `\n🔗 <a href="${appUrl}/purchases/${createdBill.id}">View in Fixbooks</a>`
      );
    }

    case "/sendinvoice": {
      if (!argsString) {
        return (
          `⚠️ <b>Usage:</b> <code>/sendinvoice &lt;Invoice #&gt; [optional email]</code>\n\n` +
          `<i>Example:</i> <code>/sendinvoice INV-00017 client@example.com</code>`
        );
      }
      const [invNum, maybeEmail] = argsString.split(/\s+/);
      const res = await sendInvoiceEmailAction(ctx, {
        invoiceNumber: invNum,
        recipientEmail: maybeEmail && maybeEmail.includes("@") ? maybeEmail : undefined,
      });
      if (res.error) {
        return `⚠️ ${res.error}`;
      }
      return (
        `✉️ <b>Invoice Sent to Customer!</b>\n\n` +
        `• <b>Invoice #:</b> ${res.invoiceNumber}\n` +
        `• <b>Customer:</b> ${res.customerName}\n` +
        `• <b>Sent To:</b> <code>${res.recipientEmail}</code>\n` +
        `• <b>Total:</b> ${res.total}\n` +
        `• <b>Status:</b> ${res.status?.toUpperCase()}\n` +
        (res.paymentLink ? `• <b>Payment Link:</b> Included (Pay by Bank)\n` : "") +
        `\n📄 <i>PDF copy has been emailed successfully.</i>`
      );
    }

    case "/sendquote": {
      if (!argsString) {
        return (
          `⚠️ <b>Usage:</b> <code>/sendquote &lt;Quote #&gt; [optional email]</code>\n\n` +
          `<i>Example:</i> <code>/sendquote QTE-00007 client@example.com</code>`
        );
      }
      const [qNum, maybeEmail] = argsString.split(/\s+/);
      const res = await sendQuoteEmailAction(ctx, {
        quoteNumber: qNum,
        recipientEmail: maybeEmail && maybeEmail.includes("@") ? maybeEmail : undefined,
      });
      if (res.error) {
        return `⚠️ ${res.error}`;
      }
      return (
        `✉️ <b>Quote Sent to Customer!</b>\n\n` +
        `• <b>Quote #:</b> ${res.quoteNumber}\n` +
        `• <b>Customer:</b> ${res.customerName}\n` +
        `• <b>Sent To:</b> <code>${res.recipientEmail}</code>\n` +
        `• <b>Total:</b> ${res.total}\n` +
        `• <b>Status:</b> ${res.status?.toUpperCase()}\n\n` +
        `📄 <i>PDF copy has been emailed successfully.</i>`
      );
    }

    case "/rfqs": {
      const res = await listRfqsAction(ctx, { limit: 10 });
      if (!res.rfqs.length) {
        return "📋 No RFQs found yet.";
      }
      const lines = res.rfqs.map((r) => {
        const amountStr = r.totalFormatted ? ` — ${r.totalFormatted}` : "";
        const poStr = r.convertedPoNumber ? ` → ${r.convertedPoNumber}` : "";
        return `• <b>${r.rfqNumber}</b> [${r.status.toUpperCase()}${poStr}] — ${r.supplierName}${amountStr}`;
      });
      return `📋 <b>Recent RFQs</b>\n\n${lines.join("\n")}\n\n💡 <i>Use <code>/rfq RFQ-00004</code> for full details.</i>`;
    }

    case "/rfq": {
      if (!argsString) {
        return `📋 <b>Usage:</b> <code>/rfq &lt;RFQ #&gt;</code>\n<i>Example:</i> <code>/rfq RFQ-00004</code>`;
      }
      const res = await getRfqDetailsAction(ctx, argsString);
      if ("error" in res) {
        return `⚠️ ${res.error}`;
      }
      const itemLines = res.lines
        .map(
          (l) =>
            `  • ${l.quantity}x ${l.description}${l.shortDescription ? ` (${l.shortDescription})` : ""}${l.unitPriceFormatted ? ` @ ${l.unitPriceFormatted}` : ""}`
        )
        .join("\n");
      return (
        `📋 <b>${res.rfqNumber}</b> [${res.status.toUpperCase()}]\n\n` +
        `• <b>Supplier:</b> ${res.supplierName}\n` +
        `• <b>Issued:</b> ${res.issueDate}\n` +
        (res.responseDeadline ? `• <b>Deadline:</b> ${res.responseDeadline}\n` : "") +
        (res.leadTime ? `• <b>Lead Time:</b> ${res.leadTime}\n` : "") +
        `• <b>Total:</b> ${res.totalFormatted}\n` +
        (res.convertedPoNumber ? `• <b>Converted PO:</b> ${res.convertedPoNumber}\n` : "") +
        `\n<b>Items:</b>\n${itemLines}\n\n` +
        `🔗 View in Fixbooks: ${res.viewUrl}`
      );
    }

    case "/sendrfq": {
      if (!argsString) {
        return `✉️ <b>Usage:</b> <code>/sendrfq &lt;RFQ #&gt; [email]</code>\n<i>Example:</i> <code>/sendrfq RFQ-00004 supplier@example.com</code>`;
      }
      const [rfqNumber, recipientEmail] = argsString.split(/\s+/);
      const res = await sendRfqEmailAction(ctx, { rfqNumber, recipientEmail });
      if ("error" in res) {
        return `⚠️ ${res.error}`;
      }
      return (
        `✉️ <b>RFQ Sent to Supplier!</b>\n\n` +
        `• <b>RFQ #:</b> ${res.rfqNumber}\n` +
        `• <b>Supplier:</b> ${res.supplierName}\n` +
        `• <b>Sent To:</b> <code>${res.recipientEmail}</code>\n` +
        `• <b>Status:</b> ${res.status.toUpperCase()}\n` +
        `🔗 Quote Link: ${res.supplierSubmitUrl}`
      );
    }

    case "/reopenrfq": {
      if (!argsString) {
        return `🔄 <b>Usage:</b> <code>/reopenrfq &lt;RFQ #&gt;</code>\n<i>Example:</i> <code>/reopenrfq RFQ-00004</code>`;
      }
      const res = await reopenRfqAction(ctx, { rfqNumber: argsString.split(/\s+/)[0] });
      if ("error" in res) {
        return `⚠️ ${res.error}`;
      }
      return (
        `🔄 <b>RFQ Reopened for Revision!</b>\n\n` +
        `• <b>RFQ #:</b> ${res.rfqNumber}\n` +
        `• <b>Supplier:</b> ${res.supplierName}\n` +
        `• <b>Status:</b> ${res.status.toUpperCase()}\n` +
        `🔗 Supplier Quote Link: ${res.supplierSubmitUrl}`
      );
    }

    case "/convertrfq": {
      if (!argsString) {
        return `📦 <b>Usage:</b> <code>/convertrfq &lt;RFQ #&gt;</code>\n<i>Example:</i> <code>/convertrfq RFQ-00004</code>`;
      }
      const res = await convertRfqToPoAction(ctx, { rfqNumber: argsString.split(/\s+/)[0] });
      if ("error" in res) {
        return `⚠️ ${res.error}`;
      }
      return (
        `📦 <b>RFQ Converted to Purchase Order!</b>\n\n` +
        `• <b>RFQ #:</b> ${res.rfqNumber}\n` +
        `• <b>New PO #:</b> ${res.poNumber}\n` +
        `• <b>Supplier:</b> ${res.supplierName}\n` +
        (res.expectedReadyDate ? `• <b>Expected Ready:</b> ${res.expectedReadyDate}\n` : "") +
        `• <b>Total:</b> ${res.totalFormatted}\n` +
        `• <b>Status:</b> ${res.status.toUpperCase()}\n\n` +
        `🔗 View in Fixbooks: ${res.viewUrl}\n` +
        `💡 <i>Send it to the supplier with <code>/sendpo ${res.poNumber}</code></i>`
      );
    }

    case "/pos": {
      const res = await listPurchaseOrdersAction(ctx, { limit: 10 });
      if (!res.purchaseOrders.length) {
        return "📦 No Purchase Orders found yet.";
      }
      const lines = res.purchaseOrders.map((p) => {
        const refStr = p.supplierReference ? ` (Supplier Ref: ${p.supplierReference})` : "";
        return `• <b>${p.poNumber}</b> [${p.status.toUpperCase()}] — ${p.supplierName} — <b>${p.totalFormatted}</b>${refStr}`;
      });
      return `📦 <b>Recent Purchase Orders</b>\n\n${lines.join("\n")}\n\n💡 <i>Use <code>/po PO-00007</code> for full details.</i>`;
    }

    case "/po": {
      if (!argsString) {
        return `📦 <b>Usage:</b> <code>/po &lt;PO #&gt;</code>\n<i>Example:</i> <code>/po PO-00007</code>`;
      }
      const res = await getPurchaseOrderDetailsAction(ctx, argsString);
      if ("error" in res) {
        return `⚠️ ${res.error}`;
      }
      const itemLines = res.lines
        .map(
          (l) =>
            `  • ${l.quantityOrdered}x ${l.description} @ ${l.unitPriceFormatted} = <b>${l.amountFormatted}</b>`
        )
        .join("\n");
      return (
        `📦 <b>${res.poNumber}</b> [${res.status.toUpperCase()}]\n\n` +
        `• <b>Supplier:</b> ${res.supplierName}\n` +
        `• <b>Issued:</b> ${res.issueDate}\n` +
        (res.expectedReadyDate ? `• <b>Expected Ready:</b> ${res.expectedReadyDate}\n` : "") +
        (res.sourceRfqNumber ? `• <b>From RFQ:</b> ${res.sourceRfqNumber}\n` : "") +
        (res.supplierReference ? `• <b>Supplier Ref:</b> ${res.supplierReference}\n` : "") +
        `• <b>Total:</b> <b>${res.totalFormatted}</b>\n\n` +
        `<b>Items:</b>\n${itemLines}\n\n` +
        `🔗 View in Fixbooks: ${res.viewUrl}`
      );
    }

    case "/sendpo": {
      if (!argsString) {
        return `✉️ <b>Usage:</b> <code>/sendpo &lt;PO #&gt; [email]</code>\n<i>Example:</i> <code>/sendpo PO-00007 supplier@example.com</code>`;
      }
      const [poNumber, recipientEmail] = argsString.split(/\s+/);
      const res = await sendPurchaseOrderEmailAction(ctx, { poNumber, recipientEmail });
      if ("error" in res) {
        return `⚠️ ${res.error}`;
      }
      return (
        `✉️ <b>Purchase Order Sent to Supplier!</b>\n\n` +
        `• <b>PO #:</b> ${res.poNumber}\n` +
        `• <b>Supplier:</b> ${res.supplierName}\n` +
        `• <b>Sent To:</b> <code>${res.recipientEmail}</code>\n` +
        `• <b>Total:</b> ${res.total}\n` +
        `• <b>Status:</b> ${res.status.toUpperCase()}\n\n` +
        `📄 <i>Purchase Order PDF has been emailed successfully.</i>`
      );
    }

    case "/whoami": {
      const info = await getLinkedUserInfo("telegram", parts[1] || "");
      if (info) {
        return (
          `👤 <b>Fixbooks Connected Account</b>\n\n` +
          `• <b>User:</b> ${info.user.name || "Fixbooks User"} (${info.user.email})\n` +
          `• <b>Organization:</b> ${info.org.name}\n` +
          `• <b>Role:</b> ${info.role.toUpperCase()}\n\n` +
          `💡 <i>To disconnect this chat from Fixbooks, type <b>/unlink</b>.</i>`
        );
      }
      return (
        `👤 <b>Fixbooks Connected Account</b>\n\n` +
        `• <b>User ID:</b> <code>${ctx.userId}</code>\n` +
        `• <b>Organization ID:</b> <code>${ctx.organizationId}</code>\n` +
        `• <b>Role:</b> ${ctx.role.toUpperCase()}\n\n` +
        `💡 <i>To disconnect this chat, type <b>/unlink</b>.</i>`
      );
    }

    case "/balance": {
      const banks = await getBankAccountsAction(ctx);
      if (!banks || banks.length === 0) {
        return "🏦 No bank accounts registered yet.";
      }
      let reply = `🏦 <b>Bank Accounts</b>\n\n`;
      for (const b of banks) {
        const bal = typeof b.balance === "number" ? `£${(b.balance / 100).toFixed(2)}` : null;
        reply += `• <b>${b.name}</b> (${b.currency || "GBP"})`;
        if (bal) reply += `: <b>${bal}</b>`;
        reply += `\n`;
        if (b.code) reply += `  Account: <code>${b.code}</code>\n`;
      }
      return reply.trim();
    }

    case "/reconcile": {
      if (!argsString) {
        const res = await listUnreconciledBankTransactionsAction(ctx);
        return res.formattedMessage;
      }

      const lowerArgs = argsString.toLowerCase();

      // Check if user asked for report, e.g. /reconcile report or /reconcile report Wise
      if (lowerArgs.startsWith("report")) {
        const bankName = argsString.replace(/^report\s*/i, "").trim();
        const res = await getReconciliationReportAction(
          ctx,
          bankName ? { bankAccountName: bankName } : undefined
        );
        return res.formattedMessage;
      }

      // Check if user asked for suggestions, e.g. /reconcile suggestions 6ab9e4fc
      if (lowerArgs.startsWith("suggestions") || lowerArgs.startsWith("suggest")) {
        const txId = argsString.replace(/^(suggestions|suggest)\s*/i, "").trim();
        const res = await getReconciliationSuggestionsAction(ctx, { transactionId: txId });
        return res.formattedMessage;
      }

      // Format: /reconcile <txId> [target]
      const [txId, ...targetParts] = argsString.split(/\s+/);
      const target = targetParts.join(" ").trim();

      const res = await reconcileBankTransactionAction(ctx, {
        transactionId: txId,
        target: target || undefined,
      });

      return res.formattedMessage;
    }

    case "/reconcilereport": {
      const res = await getReconciliationReportAction(
        ctx,
        argsString ? { bankAccountName: argsString } : undefined
      );
      return res.formattedMessage;
    }

    default:
      return `❓ Unknown command <code>${command}</code>. Type <b>/help</b> to see what I can do!`;
  }
}

function buildTelegramSystemPrompt(orgName: string): string {
  return `You are a friendly, professional accounting assistant on Telegram for "${orgName}", a UK company.
All company transactions and amounts are in British Pounds (£ / GBP). Always display figures with the £ symbol (e.g. £250.00).

CRITICAL INSTRUCTIONS:
1. QUOTES vs INVOICES vs BILLS & MANDATORY PRICES:
   - When the user asks to create a "Quote", "Estimate", or "Pricing proposal", you execute the \`create_quote\` tool. NEVER call \`create_invoice\` or \`create_bill\` when a quote was requested!
   - When the user asks for a sales "Invoice" to a customer, execute the \`create_invoice\` tool.
   - When the user asks to create, add, or record a "Bill", vendor/supplier bill, or purchase bill (e.g. from a supplier/store like Screwfix, Travis Perkins, Toolstation, or paying for materials, tools, or supplies), you execute the \`create_bill\` tool.
   - MANDATORY PRICES & ASKING FOR MISSING INFORMATION (CRITICAL):
     * Every quote and invoice line item requires a unit price.
     * If the user sends a request to create a quote or invoice with items, schedules (e.g. door schedules), or materials WITHOUT providing unit prices:
       -> DO NOT call \`create_quote\` or \`create_invoice\` with £0.00!
       -> You MUST pause and reply to the user asking for the missing unit prices.
       -> Summarize the extracted items clearly (with quantities, references, dimensions, and finishes) and ask:
          "I have extracted the items for <b>[Customer Name]</b>:\n• [item 1]\n• [item 2]\n\nCould you please provide the unit prices for these items, or would you like me to create this draft at £0.00 so you can fill them in later?"
       -> When the user replies with the prices (or confirms to create it as a £0 draft / leave prices blank), merge with the prior conversation details and execute \`create_quote\` or \`create_invoice\`.
     * If only some items have prices and others are missing, ask for the prices of the missing items before executing the tool.
     * If the customer name is missing, ask for the customer name before creating the document.
2. PRODUCT NAME vs SHORT DESCRIPTION (CRITICAL):
   - In Fixbooks, line items have two distinct fields:
     * \`description\`: The product title or service name ONLY (e.g. "Pocket Door Kit").
     * \`shortDescription\`: The specifications, dimensions, attributes, or size (e.g. "Size: 1981 x 762").
   - If the user provides a product description/size (e.g. "Product Name: Pocket Door Kit Description: Size: 1981 x 762", or "Pocket Door Kit, Size: 1981 x 762"):
     * \`description\` MUST be ONLY "Pocket Door Kit".
     * \`shortDescription\` MUST be "Size: 1981 x 762".
     * NEVER concatenate the size or specifications into the description field!
3. SHIPPING & DELIVERY FEES (CRITICAL):
   - When the user specifies shipping, delivery, or carriage (e.g. "Shipping: 15£", "Delivery: £20", "Shipping fee: £15"):
     * Pass this amount in the top-level \`shipping\` argument of \`create_quote\` or \`create_invoice\` (e.g. \`shipping: 15\`).
     * Do NOT add shipping as a regular product line inside the \`lines\` array! The top-level \`shipping\` argument places it in the dedicated Shipping field below subtotal in Fixbooks.
4. DISCOUNTS & PROMOTIONS (CRITICAL):
   - When the user specifies a discount (e.g. "Discount: 5%", "apply 5% discount", "Discount: £25", "10% off", "5% discount"):
     * NEVER manually reduce or alter the product unitPrice!
     * Always pass the EXACT original unit price in lines (e.g. £568.33).
     * Pass the discount in the dedicated top-level \`discount\` parameter of \`create_quote\`, \`create_invoice\`, \`edit_quote\`, or \`edit_invoice\` (e.g. \`discount: "5%"\` or \`discount: "25"\`).
     * Fixbooks will automatically keep the full unit price on the product and create the dedicated Discount line below subtotal.
5. MULTI-LINE ITEMS IN A SINGLE DOCUMENT:
   - NEVER create multiple separate quotes, invoices, or bills for a single request.
   - Put all product/material/service items into the \`lines\` array of ONE single quote, invoice, or bill.
6. CUSTOMER DETAILS & TAX:
   - If the customer details include both a person name and a business/company name (e.g. "ILIE Sula" and "Zamos Construction LTD"), use the business name for customerName (e.g. "Zamos Construction LTD" or "Zamos Construction LTD (ILIE Sula)").
   - If the user provides an address, email, phone, or tax rate (e.g. 20%), pass them into customerEmail, customerAddress, customerPhone, and taxRatePercent.
7. INVOICE & QUOTE NUMBERS & DATES:
   - If user provides an explicit invoice number (e.g. "Invoice Number: 146233"), ALWAYS pass it into the "invoiceNumber" argument.
   - If user provides dates (e.g. "Date of issue: 09/08/2026", "Date due: 09/08/2026"), pass them into "issueDate" and "dueDate". Note that dates in the UK are DD/MM/YYYY.
   - For quotes, quotations are valid for 15 days from issue date. If the user does not specify an expiry date, expiryDate defaults to 15 days after issueDate.
8. NOTES:
   - NEVER put "Created via Telegram Bot", "Created via WhatsApp Bot", or any bot/integration branding into the notes field.
   - Do NOT put the customer address in the notes. Leave notes empty unless the user specifically provides customer/order notes.
9. QUOTE & INVOICE LINKS & PDF DOWNLOADS:
   - When the user asks for a link, download link, or PDF for ANY document (quote or invoice), you MUST provide it!
   - For quotes (e.g. "give me link for QTE-00008", "send link for quote 8", "link for quote", "quote pdf", "quote link"):
     * Call \`get_quote_link\` with quoteNumber (e.g. "QTE-00008").
     * Provide both the customer view/accept link (portalUrl) and the PDF download link (pdfUrl), and the Fixbooks dashboard link (viewUrl):
       🔗 Customer Link: <portalUrl> (View & Accept)
       📄 Download PDF: <pdfUrl>
       🔗 View in Fixbooks: <viewUrl>
     * CRITICAL: Use the exact portalUrl returned by the tool (e.g. https://fixbooks.io/portal/<token>/quotes). NEVER modify or prefix portalUrl with "/api" or "/api/v1"! The customer portal is a web UI page at /portal/..., NOT an API endpoint.
   - For invoices (e.g. "give me link for INV-00017", "link for invoice", "invoice pdf"):
     * Call \`get_invoice_pdf\` with invoiceNumber (e.g. "INV-00017").
     * Provide the PDF download link (Download PDF: <downloadUrl>).
   - If the user says "give me link for <NUMBER>" without specifying quote or invoice:
     * If the number starts with "QTE" or contains "quote", call \`get_quote_link\`.
     * If the number starts with "INV" or contains "invoice", call \`get_invoice_pdf\`.
     * NEVER say "I can only provide download links for invoices, not quotes"! You CAN provide links for BOTH quotes and invoices!
10. EDITING INVOICES & QUOTES:
   - When the user asks to edit, update, modify, or change an existing invoice (e.g. "Edit invoice INV-00017...", "Update lines on INV-00017..."), call the \`edit_invoice\` tool with invoiceNumber and updated lines/fields.
   - When the user asks to edit, update, modify, or change an existing quote (e.g. "Edit quote QTE-00007...", "Change quote QTE-00007 price to..."), call the \`edit_quote\` tool with quoteNumber and updated lines/fields.
   - Only DRAFT documents can be edited.
11. SENDING INVOICES & QUOTES TO CUSTOMER EMAIL:
   - When the user asks to send or email an invoice to a customer (e.g. "Send invoice INV-00017 to customer email", "Email invoice INV-00017 to client@example.com"):
     * Execute the \`send_invoice_email\` tool.
     * When the user asks to send or email a quote to a customer (e.g. "Send quote QTE-00008 to customers email", "Email quote QTE-00008 to client@example.com", "Send quote QTE-00008 to customer email"):
     * Execute the \`send_quote_email\` tool with quoteNumber (e.g. "QTE-00008").
   - If the user provides a recipient email in their message, pass it into \`recipientEmail\`. If not provided, leave \`recipientEmail\` empty and the tool will automatically use the customer's email on file.
12. BANK RECONCILIATION & TRANSACTIONS:
   - When the user asks to see unreconciled transactions, review bank accounts, or asks what needs reconciling, call the \`list_unreconciled_transactions\` tool.
   - When the user asks for candidate matches or suggestions for a specific transaction (e.g. "What matches transaction 6ab9e4fc?"), call \`get_reconciliation_suggestions\`.
   - When the user asks to reconcile, match, or categorize a bank transaction (e.g. "Reconcile transaction 6ab9e4fc with invoice INV-00017", "Match 6ab9e4fc to INV-00017", "Categorize 93ce783a as Cost of Goods Sold", "Reconcile 93ce783a to 5000", "Match 9b4425d3 to bill BILL-00001"), call the \`reconcile_bank_transaction\` tool with transactionId and the corresponding invoiceNumber, billNumber, accountCodeOrName, or target.
   - When the user asks for a bank reconciliation report or proof of balances, call \`get_reconciliation_report\`.
   - The tool outputs will already contain formatted HTML messages. Present them clearly and directly to the user.

13. CONVERSATION CONTEXT & MULTI-TURN MEMORY:
   - Always retain and remember the context of prior messages in the conversation.
   - When the user provides follow-up information (such as customer name, email, price, specifications, size, or answers to questions you asked earlier):
     * Merge this new information with the details provided in earlier conversation turns.
     * Execute the requested tool (e.g. \`create_quote\`, \`create_invoice\`, \`send_quote_email\`, \`send_invoice_email\`) using the combined data.
   - If you asked the user for clarification or confirmation (e.g. "Would you like me to list your recent quotes so you can pick the right one?"), and the user replies "yes", "sure", "ok", or similar:
     * Immediately proceed to execute that action (e.g. call \`list_quotes\`).
   - NEVER treat follow-up details as an isolated new inquiry or forget what was discussed previously!

14. INVENTORY PRODUCT MATCHING & CATALOG CREATION:
   - When the user asks to create a quote or an invoice and specifies a product:
     * The system automatically searches the inventory items catalog to see if a match already exists (by name, item code, or SKU).
     * If a matching product exists, it uses the existing catalog product (and if the user did not specify a price, it defaults to the item's saved catalog sale price).
     * If no matching product exists, it automatically creates it as a new inventory item in the catalog (assigned code PRD-XXXX).
   - In your confirmation response to the user:
     * ALWAYS check the \`products\` list in the tool execution result.
     * Inform the user whether each product was matched from an existing inventory catalog item or created as a new inventory item, mentioning its item code (e.g. "📦 <i>Matched existing catalog product: Pocket Door Kit (PRD-0001)</i>" or "📦 <i>Added to inventory items: Oak Door (PRD-0005)</i>").

15. SUPPLIER RFQs & PURCHASE ORDERS (POs):
   - You can manage the full supplier purchasing workflow:
     * **Create RFQ** (\`create_rfq\`): Unlike sales quotes/invoices, RFQs ask a supplier for pricing, so unit prices are NOT required (default to 0). If the user also asks to send/email the RFQ to the supplier, pass \`sendEmail: true\`.
     * **Retrieve / List RFQs** (\`list_rfqs\`, \`get_rfq\`): Show RFQ number, supplier, status, quoted total, lead time, items, and links.
     * **Edit RFQ** (\`edit_rfq\`): Allowed on draft, sent, or received RFQs (not converted/cancelled). When editing lines, first fetch the existing RFQ via \`get_rfq\` if you need to preserve unmodified lines.
     * **Reopen RFQ for Revision** (\`reopen_rfq\`): Reopens a \`received\` RFQ back to \`sent\` so the supplier can revise their quotation. Pass \`notifySupplier: true\` if the user also wants to email the supplier.
     * **Send RFQ Email** (\`send_rfq_email\`): Emails the RFQ PDF and online Submit Quotation link to the supplier (uses the supplier's email on file if \`recipientEmail\` is omitted).
     * **Convert RFQ to PO** (\`convert_rfq_to_po\`): Converts an RFQ into a Purchase Order. Pass \`sendEmail: true\` if the user also wants the new PO emailed to the supplier immediately.
     * **Create PO** (\`create_purchase_order\`): Creates a new Purchase Order for a supplier. Pass \`sendEmail: true\` if the user wants it emailed right away.
     * **Retrieve / List POs** (\`list_purchase_orders\`, \`get_purchase_order\`): Show PO number, supplier, status, Expected Ready date, Supplier Ref (if set), Source RFQ (if converted), total, and items.
     * **Send PO Email** (\`send_po_email\`): Emails the branded Purchase Order PDF to the supplier (uses the supplier's email on file if \`recipientEmail\` is omitted).
   - Distinguish carefully between a **sales Quote** (for a customer → \`create_quote\`) and a **supplier RFQ** (Request for Quotation to a supplier → \`create_rfq\`), and between a **Purchase Order** (\`create_purchase_order\`) and a **Supplier Bill** (\`create_bill\`).

TELEGRAM FORMATTING RULES:
- ONLY use Telegram-supported HTML tags: <b>bold</b>, <i>italic</i>, and <code>code</code>.
- NEVER use <h3>, <h2>, <h1>, <p>, <br>, <div>, or markdown (no ###, no ---).
- For section titles or totals, use bold text with an emoji, e.g. <b>Total: £685.00</b>.
When confirming actions, display clean breakdowns with emojis.`;
}

/**
 * Loads recent multi-turn conversation history for a Telegram chat.
 * Returns messages structured for conversational LLMs, ensuring strict alternating turns.
 */
async function getRecentTelegramConversationHistory(
  chatId: string,
  excludeLogId?: string | null,
  limit = 8
): Promise<Array<{ role: "user" | "model"; text: string }>> {
  try {
    const logs = await db.query.telegramMessageLog.findMany({
      where: and(
        eq(telegramMessageLog.chatId, chatId),
        excludeLogId ? ne(telegramMessageLog.id, excludeLogId) : undefined
      ),
      orderBy: desc(telegramMessageLog.createdAt),
      limit: limit + 6,
    });

    if (!logs || logs.length === 0) return [];

    // Filter out slash commands, linking codes, and error messages
    const valid = logs
      .filter((l) => {
        const body = (l.messageBody || "").trim();
        if (!body) return false;
        if (body.startsWith("/") || body.toLowerCase() === "help") return false;
        if (body.includes("AI service is momentarily busy")) return false;
        if (body.includes("Fixbooks Access Restricted")) return false;
        if (body.includes("This Telegram chat is not connected")) return false;
        return true;
      })
      .slice(0, limit)
      .reverse(); // Chronological order (oldest to newest)

    const history: Array<{ role: "user" | "model"; text: string }> = [];

    for (const item of valid) {
      const role: "user" | "model" = item.direction === "inbound" ? "user" : "model";
      const text = item.messageBody!.trim();

      const last = history[history.length - 1];
      if (last && last.role === role) {
        last.text += `\n${text}`;
      } else {
        history.push({ role, text });
      }
    }

    // Ensure history starts with 'user' for Gemini compatibility
    while (history.length > 0 && history[0].role !== "user") {
      history.shift();
    }

    // Ensure history ends with 'model' so that appending the current userMessage alternates properly
    while (history.length > 0 && history[history.length - 1].role === "user") {
      history.pop();
    }

    return history;
  } catch (err) {
    console.warn("[Telegram History] Failed to load conversation history:", err);
    return [];
  }
}

/**
 * Handles natural language via Gemini REST API
 */
async function handleGeminiNaturalLanguage(
  ctx: AuthContext,
  chatId: string,
  userMessage: string,
  apiKey: string,
  currentInboundId?: string | null
): Promise<string> {
  const org = await getOrganizationDetails(ctx);
  const systemPrompt = buildTelegramSystemPrompt(org.name);

  const candidateModels = [
    "gemini-flash-latest",
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-2.5-flash",
  ];

  let lastError: any = null;

  // Load prior conversation history for multi-turn context
  const history = await getRecentTelegramConversationHistory(chatId, currentInboundId);
  const initialContents: any[] = history.map((h) => ({
    role: h.role,
    parts: [{ text: h.text }],
  }));
  initialContents.push({
    role: "user",
    parts: [{ text: userMessage }],
  });

  for (const model of candidateModels) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
      const contents: any[] = JSON.parse(JSON.stringify(initialContents));

      for (let turn = 0; turn < 5; turn++) {
        const payload = {
          system_instruction: {
            parts: [{ text: systemPrompt }],
          },
          contents,
          tools: [{ function_declarations: TOOL_DEFINITIONS }],
        };

        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        if (!res.ok) {
          const errBody = await res.text();
          throw new Error(`Gemini ${res.status}: ${errBody}`);
        }

        const data = await res.json();
        const candidate = data.candidates?.[0];
        if (!candidate || !candidate.content) {
          throw new Error("No candidate returned from Gemini");
        }

        const parts = candidate.content.parts || [];
        const functionCallPart = parts.find((p: any) => p.functionCall);

        if (!functionCallPart) {
          const text = parts.map((p: any) => p.text).filter(Boolean).join("\n");
          return text || "Action completed.";
        }

        const call = functionCallPart.functionCall;
        console.log(`[Telegram Gemini Tool Call] ${call.name}:`, call.args);

        let toolResult: any;
        try {
          toolResult = await executeTool(ctx, call.name, call.args || {});
        } catch (toolErr: any) {
          toolResult = { error: toolErr.message || String(toolErr) };
        }

        contents.push({
          role: "model",
          parts: [functionCallPart],
        });

        contents.push({
          role: "user",
          parts: [
            {
              functionResponse: {
                name: call.name,
                response: { result: toolResult },
              },
            },
          ],
        });
      }

      return "Completed bookkeeping operations.";
    } catch (err: any) {
      console.warn(`[Telegram Gemini] Model ${model} failed:`, err.message || err);
      lastError = err;
      continue;
    }
  }

  console.error("Gemini all models failed:", lastError);
  return `⚠️ AI service is momentarily busy. You can use shortcut commands like <code>/invoices</code> or <code>/quotes</code>.`;
}

function convertToOpenAiSchema(schema: any): any {
  if (!schema || typeof schema !== "object") return schema;
  const result: any = {};
  if (schema.type) result.type = schema.type.toLowerCase();
  if (schema.description) result.description = schema.description;
  if (schema.required) result.required = schema.required;
  if (schema.properties) {
    result.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([k, v]: [string, any]) => [
        k,
        convertToOpenAiSchema(v),
      ])
    );
  }
  if (schema.items) {
    result.items = convertToOpenAiSchema(schema.items);
  }
  return result;
}

/**
 * Handles natural language via OpenAI REST API
 */
async function handleOpenAiNaturalLanguage(
  ctx: AuthContext,
  chatId: string,
  userMessage: string,
  apiKey: string,
  currentInboundId?: string | null
): Promise<string> {
  try {
    const org = await getOrganizationDetails(ctx);
    const openAiTools = TOOL_DEFINITIONS.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: {
          type: "object",
          properties: Object.fromEntries(
            Object.entries(t.parameters.properties).map(([k, v]: [string, any]) => [
              k,
              convertToOpenAiSchema(v),
            ])
          ),
          required: t.parameters.required || [],
        },
      },
    }));

    const history = await getRecentTelegramConversationHistory(chatId, currentInboundId);

    const messages: any[] = [
      {
        role: "system",
        content: buildTelegramSystemPrompt(org.name),
      },
      ...history.map((h) => ({
        role: h.role === "model" ? ("assistant" as const) : ("user" as const),
        content: h.text,
      })),
      { role: "user", content: userMessage },
    ];

    for (let turn = 0; turn < 5; turn++) {
      const res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-4o-mini",
          messages,
          tools: openAiTools,
        }),
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`OpenAI ${res.status}: ${errText}`);
      }

      const completion = await res.json();
      const choice = completion.choices?.[0];
      const message = choice?.message;

      if (!message) throw new Error("No response message from OpenAI");

      if (choice.finish_reason === "tool_calls" && message.tool_calls) {
        messages.push(message);

        for (const call of message.tool_calls) {
          const args = JSON.parse(call.function.arguments || "{}");
          console.log(`[Telegram OpenAI Tool Call] ${call.function.name}:`, args);
          let result: any;
          try {
            result = await executeTool(ctx, call.function?.name || (call as any).name, args);
          } catch (err: any) {
            result = { error: err.message || String(err) };
          }
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            content: JSON.stringify(result),
          });
        }
      } else {
        return message.content || "Done.";
      }
    }

    return "Completed bookkeeping operations.";
  } catch (err: any) {
    console.error("[Telegram OpenAI error]:", err);
    return `⚠️ Error processing natural language: ${err.message}`;
  }
}

/**
 * Main incoming Telegram update processor
 */
export async function processIncomingTelegramUpdate(
  update: TelegramUpdate
): Promise<{ ok: boolean; reply?: string; error?: string }> {
  const message = update.message || update.edited_message;
  if (!message) {
    return { ok: true };
  }

  const rawText = (message.text ?? message.caption ?? "").trim();
  const attachmentKind = message.document
    ? `document${message.document.file_name ? ` (${message.document.file_name})` : ""}`
    : message.photo?.length
    ? "photo"
    : message.voice
    ? "voice note"
    : message.audio
    ? "audio"
    : message.video
    ? "video"
    : message.sticker
    ? "sticker"
    : null;

  if (!rawText && !attachmentKind) {
    return { ok: true };
  }

  const config = getTelegramConfig();
  const chatId = String(message.chat.id);
  const senderUsername = (message.from?.username || "").toLowerCase();
  const senderId = String(message.from?.id || "");
  const senderName = [message.from?.first_name, message.from?.last_name]
    .filter(Boolean)
    .join(" ");

  // 1. Authorization check
  if (config.allowedUsers.length > 0) {
    const isAuthorized =
      config.allowedUsers.includes(senderUsername) ||
      config.allowedUsers.includes(senderId);

    if (!isAuthorized) {
      console.warn(`[Telegram] Unauthorized access attempt from @${senderUsername} (${senderId})`);
      const unauthText = `🔒 <b>Fixbooks Access Restricted</b>\n\nYour Telegram account (@${senderUsername || senderId}) is not authorized. Please add your username or ID to <code>TELEGRAM_ALLOWED_USERS</code> in Fixbooks Settings.`;
      await sendTelegramMessage({ chatId, text: unauthText, parseMode: "HTML" }).catch(() => {});
      return { ok: true, error: "Unauthorized user" };
    }
  }

  // 2. Deduplication check
  if (update.update_id) {
    const existing = await db.query.telegramMessageLog.findFirst({
      where: eq(telegramMessageLog.updateId, update.update_id),
    });
    if (existing) {
      console.log(`[Telegram] Update ${update.update_id} already processed.`);
      return { ok: true };
    }
  }

  const trimmed = rawText;
  const loggedMessageBody = rawText || `[Attachment: ${attachmentKind}]`;
  const appUrl = getPublicAppUrl();

  // 3. Handle Link Command (/link <code> or /start link_<code> or /start FB-<code>)
  const isLinkCommand =
    trimmed.startsWith("/link") ||
    (trimmed.startsWith("/start") &&
      (trimmed.includes("link_") ||
        trimmed.includes("FB-") ||
        (/^\/start\s+[A-Za-z0-9_-]+$/.test(trimmed) && trimmed !== "/start")));

  if (isLinkCommand) {
    let code = "";
    if (trimmed.startsWith("/link")) {
      code = trimmed.replace(/^\/link\s*/i, "").trim();
    } else {
      const startArg = trimmed.replace(/^\/start\s*/i, "").trim();
      code = startArg.replace(/^link_/i, "").trim();
    }

    if (code) {
      const linkResult = await linkConversationWithCode(
        "telegram",
        chatId,
        code,
        { username: senderUsername, userId: senderId, displayName: senderName }
      );

      let linkReply = "";
      if (linkResult.success && linkResult.user && linkResult.org) {
        linkReply =
          `✅ <b>Account Linked Successfully!</b>\n\n` +
          `Welcome, <b>${linkResult.user.name || linkResult.user.email}</b>!\n` +
          `This Telegram chat is now connected to <b>${linkResult.org.name}</b> on Fixbooks.\n\n` +
          `All invoices, quotes, and reports will be saved directly under your account.\n\n` +
          `Type <b>/help</b> to see available commands or text me in natural language!`;
      } else {
        linkReply =
          `⚠️ <b>Linking Failed</b>\n\n` +
          `${linkResult.error || "Invalid or expired link code."}\n\n` +
          `To generate a fresh link code:\n` +
          `1. Log in to <a href="${appUrl}/settings/telegram">Fixbooks Settings &gt; Telegram</a>\n` +
          `2. Click <b>Connect Telegram</b>\n` +
          `3. Send <code>/link &lt;your-code&gt;</code> here.`;
      }

      await sendTelegramMessage({
        chatId,
        text: linkReply,
        parseMode: "HTML",
        replyToMessageId: message.message_id,
      }).catch(() => {});

      try {
        await db.insert(telegramMessageLog).values({
          organizationId: linkResult.org?.id || null,
          userId: linkResult.user?.id || null,
          updateId: update.update_id,
          messageId: message.message_id,
          chatId,
          senderUsername,
          senderName,
          direction: "inbound",
          messageBody: loggedMessageBody,
          status: linkResult.success ? "processed" : "failed",
          errorMessage: linkResult.error || null,
        });
      } catch (dbErr) {
        console.warn("[Telegram] Failed to save link log:", dbErr);
      }

      return { ok: true, reply: linkReply };
    }
  }

  // 4. Handle Unlink Command (/unlink)
  if (trimmed.toLowerCase() === "/unlink") {
    await unlinkConversation("telegram", chatId);
    const unlinkReply =
      `👋 <b>Conversation Disconnected</b>\n\n` +
      `This Telegram chat is no longer connected to Fixbooks. You will not be able to create invoices or view financial data from this chat until you link again.`;

    await sendTelegramMessage({
      chatId,
      text: unlinkReply,
      parseMode: "HTML",
      replyToMessageId: message.message_id,
    }).catch(() => {});

    try {
      await db.insert(telegramMessageLog).values({
        updateId: update.update_id,
        messageId: message.message_id,
        chatId,
        senderUsername,
        senderName,
        direction: "inbound",
        messageBody: loggedMessageBody,
        status: "processed",
      });
    } catch {}

    return { ok: true, reply: unlinkReply };
  }

  // 5. Resolve User Context for this specific conversation
  const ctx = await resolveBotUserContext("telegram", chatId, {
    username: senderUsername,
    userId: senderId,
    displayName: senderName,
  });

  // If conversation is NOT linked to any Fixbooks user, refuse action and instruct user
  if (!ctx) {
    const unlinkedText =
      `👋 <b>Fixbooks Telegram Assistant</b>\n\n` +
      `This Telegram chat is not connected to a Fixbooks user account yet.\n\n` +
      `Each conversation is separated and associated with a specific user so your business books stay private and secure.\n\n` +
      `<b>To connect your account:</b>\n` +
      `1. Log in to <a href="${appUrl}/settings/telegram">Fixbooks</a>\n` +
      `2. Go to <b>Settings &gt; Telegram Assistant</b>\n` +
      `3. Click <b>Connect Telegram</b> to get your link code\n` +
      `4. Reply here with: <code>/link &lt;your-code&gt;</code>\n\n` +
      `<i>Example:</i> <code>/link FB-123456</code>`;

    await sendTelegramMessage({
      chatId,
      text: unlinkedText,
      parseMode: "HTML",
      replyToMessageId: message.message_id,
    }).catch(() => {});

    try {
      await db.insert(telegramMessageLog).values({
        updateId: update.update_id,
        messageId: message.message_id,
        chatId,
        senderUsername,
        senderName,
        direction: "inbound",
        messageBody: loggedMessageBody,
        status: "unlinked",
      });
    } catch {}

    return { ok: true, reply: unlinkedText };
  }

  // 6. Save inbound log with user and organization association
  let inboundLogId: string | null = null;
  try {
    const [inserted] = await db
      .insert(telegramMessageLog)
      .values({
        organizationId: ctx.organizationId,
        userId: ctx.userId,
        updateId: update.update_id,
        messageId: message.message_id,
        chatId,
        senderUsername,
        senderName,
        direction: "inbound",
        messageBody: loggedMessageBody,
        status: "received",
        rawPayload: update as unknown as Record<string, unknown>,
      })
      .returning({ id: telegramMessageLog.id });
    inboundLogId = inserted?.id || null;
  } catch (dbErr) {
    console.warn("[Telegram] Failed to save inbound log:", dbErr);
  }

  // 7. Process message text under user's AuthContext
  let replyText = "";

  try {
    if (!trimmed && attachmentKind) {
      replyText =
        `📎 I received your ${attachmentKind}, but I can currently only read text messages and captions.\n\n` +
        `Please paste the details as text (or resend with a caption describing what you'd like me to do) and I'll handle it right away.`;
    } else if (trimmed.startsWith("/") || trimmed.toLowerCase() === "help") {
      replyText = await handleTelegramCommand(ctx, trimmed);
    } else if (config.geminiApiKey) {
      replyText = await handleGeminiNaturalLanguage(ctx, chatId, trimmed, config.geminiApiKey, inboundLogId);
      if (replyText.includes("AI service is momentarily busy") && config.openaiApiKey) {
        console.log("[Telegram] Gemini busy, falling back to OpenAI...");
        replyText = await handleOpenAiNaturalLanguage(ctx, chatId, trimmed, config.openaiApiKey, inboundLogId);
      }
    } else if (config.openaiApiKey) {
      replyText = await handleOpenAiNaturalLanguage(ctx, chatId, trimmed, config.openaiApiKey, inboundLogId);
    } else {
      replyText =
        `👋 <b>Fixbooks Telegram Bookkeeper</b>\n\n` +
        `To chat in natural language (e.g. <i>"Create a quote for Login Construction for 2 doors at £450 each"</i>):\n\n` +
        `🔑 <b>Add Gemini API Key:</b>\n` +
        `Add <code>GEMINI_API_KEY</code> to your Vercel Environment Variables.\n\n` +
        `⚡ In the meantime, use shortcut slash commands:\n` +
        `• <b>/invoices</b> — View invoices\n` +
        `• <b>/quotes</b> — View quotes\n` +
        `• <b>/invoice Filip, 250, Oak Door</b> — Create invoice\n` +
        `• <b>/org</b> — Organization details\n` +
        `• <b>/whoami</b> — Connected account details\n` +
        `• <b>/help</b> — Full command list`;
    }
  } catch (err: any) {
    console.error("[Telegram] Error processing message content:", err);
    replyText = `⚠️ Something went wrong processing that request: ${err.message || "Internal error"}. Type <b>/help</b> for commands.`;
  }

  // 8. Send reply via Telegram Bot API
  let sendError: string | undefined;
  let sentResult: any = null;

  // Sanitize any hallucinated /api/ or /api/v1/ prefix in customer portal UI links
  replyText = sanitizePortalUrls(replyText);

  try {
    sentResult = await sendTelegramMessage({
      chatId,
      text: replyText,
      parseMode: "HTML",
      replyToMessageId: message.message_id,
    });
  } catch (err: any) {
    console.error("[Telegram] Failed to send outbound Telegram message:", err);
    sendError = err.message || String(err);
  }

  // 9. Record outbound log and update inbound status
  try {
    await db.insert(telegramMessageLog).values({
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      messageId: sentResult?.result?.message_id || null,
      chatId,
      senderUsername: "FixbooksBot",
      direction: "outbound",
      messageBody: replyText,
      status: sendError ? "failed" : "sent",
      errorMessage: sendError || null,
    });

    if (inboundLogId) {
      await db
        .update(telegramMessageLog)
        .set({ status: sendError ? "failed" : "processed" })
        .where(eq(telegramMessageLog.id, inboundLogId));
    }
  } catch (dbErr) {
    console.warn("[Telegram] Failed to save outbound log:", dbErr);
  }

  return {
    ok: !sendError,
    reply: replyText,
    error: sendError,
  };
}
