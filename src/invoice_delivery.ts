export type PaymentEvent = {
  invoiceId: string;
  customerEmail: string;
  amountCents: number;
  currency: string;
  status: "settled" | "pending" | "reversed";
  riskScore: number;
};

export type DeliveryDecision =
  | { kind: "issue"; auditNote: string }
  | { kind: "hold"; auditNote: string };

export function decideInvoiceDelivery(event: PaymentEvent): DeliveryDecision {
  if (event.status !== "settled") {
    return { kind: "hold", auditNote: `Invoice ${event.invoiceId} waits for a settled payment.` };
  }

  if (event.riskScore >= 70) {
    return { kind: "hold", auditNote: `Invoice ${event.invoiceId} needs risk review before delivery.` };
  }

  return { kind: "issue", auditNote: `Invoice ${event.invoiceId} was approved for customer delivery.` };
}

export function invoiceHtml(event: PaymentEvent): string {
  const amount = (event.amountCents / 100).toFixed(2);
  return `<h1>Invoice ${event.invoiceId}</h1><p>Payment received: ${amount} ${event.currency}</p>`;
}
