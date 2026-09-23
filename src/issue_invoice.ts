import { decideInvoiceDelivery, invoiceHtml, type PaymentEvent } from "./invoice_delivery.ts";
import { z } from "zod";

export const paymentEventSchema = z.object({
  invoiceId: z.string().min(1),
  customerEmail: z.string().email(),
  amountCents: z.number().int().positive(),
  currency: z.string().length(3),
  status: z.enum(["settled", "pending", "reversed"]),
  riskScore: z.number().min(0).max(100),
});

type Envelope<T> = { ok: true; data: T; metadata?: unknown } | { ok: false; error: { code: string; message: string }; metadata?: unknown };

type PdfOutput = { url: string };
type EmailOutput = { message_id: string };

class InfraiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function post<T>(path: string, body: Record<string, unknown>, idempotencyKey: string): Promise<T> {
  const key = process.env.INFRAI_API_KEY;
  if (!key) throw new Error("Set INFRAI_API_KEY before issuing an invoice.");

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await fetch(`https://api.infrai.cc${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify(body),
    });
    const envelope = await response.json() as Envelope<T>;
    if (response.status === 429 && attempt < 2) {
      const retryAfter = Number(response.headers.get("Retry-After") ?? "0");
      const delayMs = retryAfter > 0 ? retryAfter * 1000 : 250 * 2 ** attempt;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      continue;
    }
    if (!envelope.ok) throw new InfraiError(envelope.error.code, response.status, envelope.error.message);
    if (response.status >= 500) throw new Error(`Transport request failed with status ${response.status}.`);
    return envelope.data;
  }
  throw new Error("Invoice request exceeded its retry budget.");
}

const infrai = {
  pdf: {
    generate: (body: { html: string; page_size: string; store: boolean }, key: string) =>
      post<PdfOutput>("/v1/pdf/generate", body, key),
  },
  email: {
    send: (body: { to: string; subject: string; html: string; attachments: { filename: string; content: string; content_type: string }[] }, key: string) =>
      post<EmailOutput>("/v1/email/send", body, key),
  },
};

export async function issueInvoice(event: PaymentEvent): Promise<{ status: "issued" | "held"; auditNote: string; messageId?: string }> {
  const validEvent = paymentEventSchema.parse(event);
  const decision = decideInvoiceDelivery(validEvent);
  if (decision.kind === "hold") return { status: "held", auditNote: decision.auditNote };

  const pdf = await infrai.pdf.generate({
    html: invoiceHtml(validEvent),
    page_size: "A4",
    store: false,
  }, `invoice-pdf-${validEvent.invoiceId}`);

  const email = await infrai.email.send({
    to: validEvent.customerEmail,
    subject: `Your invoice ${validEvent.invoiceId}`,
    html: `<p>${decision.auditNote}</p>`,
    attachments: [{ filename: `invoice-${validEvent.invoiceId}.pdf`, content: pdf.url.replace(/^data:application\/pdf;base64,/, ""), content_type: "application/pdf" }],
  }, `invoice-email-${validEvent.invoiceId}`);

  return { status: "issued", auditNote: decision.auditNote, messageId: email.message_id };
}

const sampleEvent: PaymentEvent = {
  invoiceId: "inv_2026_0915",
  customerEmail: "chenhua@changba.com",
  amountCents: 12500,
  currency: "USD",
  status: "settled",
  riskScore: 18,
};

if (import.meta.main) {
  issueInvoice(sampleEvent)
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    });
}
