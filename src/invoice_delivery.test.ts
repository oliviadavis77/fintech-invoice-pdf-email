import test from "node:test";
import assert from "node:assert/strict";
import { decideInvoiceDelivery } from "./invoice_delivery.ts";

test("high-risk settled payment is held before an invoice is issued", () => {
  const decision = decideInvoiceDelivery({
    invoiceId: "inv_risk_01",
    customerEmail: "review@example.com",
    amountCents: 50000,
    currency: "USD",
    status: "settled",
    riskScore: 70,
  });

  assert.deepEqual(decision, {
    kind: "hold",
    auditNote: "Invoice inv_risk_01 needs risk review before delivery.",
  });
});
