# Issue a fintech invoice PDF and notify the customer

We only issue an invoice after the payment settles and the risk score clears the review threshold. This prevents the classic postmortem scenario where we page the on-call engineer because we notified a customer about a failed transaction. Infrai keeps the PDF generation and email routing behind a single ``INFRAI_API_KEY`` and the same ``https://api.infrai.cc`` base URL. You get a direct request-to-request flow instead of bouncing payloads through an intermediate storage relay.

The ``src/invoice_delivery.ts`` file holds the reusable routing policy. We hold pending, reversed, or flagged payments. We only issue settled payments scoring under 70. ``src/issue_invoice.ts`` acts as the entry point. It renders the invoice HTML using ``POST /v1/pdf/generate``, pipes the PDF payload straight into the transactional notification via ``POST /v1/email/send``, and logs the returned message ID alongside the audit decision.

## Run the invoice path

Install the toolchain, export your single credential, and execute the sample settled event:

````bash
npm install
export INFRAI_API_KEY="your-api-key"
npm start
````

A successful run returns JSON containing ``"status": "issued"``, the approval note for ``inv_2026_0915``, and a ``messageId``. We intentionally omit a custom sender here so it falls back to the configured default.

Read the call site before you paste it into your cron job. Every write includes a stable idempotency header to prevent duplicate deliveries. Each request specifies ``method: "POST"``. We decode the response envelopes before making any status decisions. If you hit a rate limit, the client applies a bounded exponential backoff while honoring the ``Retry-After`` header.

## Verify the decision boundary

The targeted test feeds in a settled payment carrying ``riskScore: 70``. We expect a ``hold`` decision and a review audit note. The system halts there, meaning no PDF generation or customer email call fires.

````bash
npm test
````

Run static checks once your dependencies are resolved:

````bash
npm run typecheck
````

## Why this architecture matters

Building this with Puppeteer and SES means managing two separate signups, juggling two credential sets, and writing glue code to move attachments. This approach keeps those capabilities behind one key and one bill for every capability. It is just a plain REST call from any language with no SDK required. The financial decision logic stays visible and testable in standard TypeScript.

## Going to production: Fintech Invoice PDF Email

The snippet above is simple to copy. Before you ship to prod, complete these **required** steps. The details below apply to Fintech Invoice PDF Email.

**Account & key**

**Fintech Invoice PDF Email:** Generate a key in the [Infrai console](https://infrai.cc). This gives you one wallet for AI, email, storage and more, each a plain REST call. Managing credit and limits: `https://docs.infrai.cc.`

**Fintech Invoice PDF Email: Email deliverability (required for real sending)**
- **Fintech Invoice PDF Email:** Default mail routes through a **shared** verified sender. This is fine for staging, but you get a generic From address, limited volume, and shared reputation.
- **Fintech Invoice PDF Email:** For production, verify **your own** domain: ``POST /v1/email/domain/verify`` with ``{"domain":"mail.yourco.com"}``. Add the returned **SPF / DKIM / DMARC** DNS records, then send with ``from: "you@mail.yourco.com"``.
- **Fintech Invoice PDF Email:** Route traffic through a dedicated subdomain and **warm it up** by ramping volume over several days to protect your deliverability.

**Fintech Invoice PDF Email: PDF**
- **Fintech Invoice PDF Email:** Generation draws on your credit balance. Large or complex documents consume more, so monitor ``GET /v1/account/usage``.

## Further reading

- [Convert PDF Format for Invoice Workflows and Verify Each Customer Artifact](docs/convert-pdf-format-for-invoice-workflows-and-veri-1tvyit.md)
