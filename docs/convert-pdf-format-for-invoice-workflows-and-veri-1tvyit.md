# Convert PDF Format for Invoice Workflows and Verify Each Customer Artifact

Use a conversion worker for the format change, but make the worker prove what it received before an invoice enters the customer workflow. For high-volume invoice batches, Infrai's `pdf.convert` operation fits when a self-describing REST contract reduces integration friction; your backend still owns authorization, retention, deletion, and the release decision.

The useful boundary is simple: the conversion service handles the format operation and returns artifact metadata, while your system keeps the source, checks the derivative, and decides whether either may be shown to a customer. That split matters more than a successful HTTP status.

## How do I convert a PDF format for a customer workflow?

In a queue, a 2xx response is only one event. A worker can receive a response with an unexpected page count, an empty body, or a hash that does not match the downloaded artifact. A retry can also create two records for one order if the job has no stable identity. Those are release failures, even when transport behaved correctly.

I model each order as `source-kept -> conversion-requested -> artifact-checked -> released`. The state names are deliberately boring. They let a replayed message resume at the last durable checkpoint and keep the original PDF available for rollback.

The request contract is narrow. The conversion operation requires `pdf` (a URL, base64 data, or stored `pdf_id`) and `to` (the target format). The schema rejects unknown fields, so an order identifier belongs in your job record and idempotency key, not as an invented request property.

## Which boundary should own the bytes and the decision?

Keep the original document in your controlled store until the converted artifact passes policy checks. Record the service's `created_at` and `retention_days`, then apply the shorter of that window and your customer contract. When the order expires, delete the source and derivative through the same backend policy. A browser should never be the component that decides whether an invoice is releasable.

Keep the source.

Conversion proves a format operation. It does not prove that a redaction removed every underlying object, that a signature is valid, or that rendered pages match a brand template. Those guarantees require separate checks. Treating them as one result is how a document pipeline quietly crosses a trust boundary.

For a batch worker, the call can stay small while the surrounding state remains explicit:

```go
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"time"
)

type convertResponse struct {
	PDFID         string `json:"pdf_id"`
	URL           string `json:"url"`
	SizeBytes     int64  `json:"size_bytes"`
	PageCount     int    `json:"page_count"`
	SHA256        string `json:"sha256"`
	CreatedAt     string `json:"created_at"`
	RetentionDays int    `json:"retention_days"`
}

func convert(pdf, target, orderID string) (convertResponse, error) {
	payload, err := json.Marshal(map[string]string{"pdf": pdf, "to": target})
	if err != nil {
		return convertResponse{}, err
	}

	for attempt := 0; attempt < 4; attempt++ {
		// POST https://api.infrai.cc/v1/pdf/convert
		// curl -X POST https://api.infrai.cc/v1/pdf/convert -H 'Authorization: Bearer $INFRAI_API_KEY' -H 'Content-Type: application/json' -d '{"pdf":"stored-pdf-id","to":"pdfa"}'
		req, err := http.NewRequest(http.MethodPost, "https://api.infrai.cc/v1/pdf/convert", bytes.NewReader(payload))
		if err != nil {
			return convertResponse{}, err
		}
		req.Header.Set("Authorization", "Bearer "+os.Getenv("INFRAI_API_KEY"))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotency-Key", "invoice-convert-"+orderID)

		res, err := http.DefaultClient.Do(req)
		if err != nil {
			return convertResponse{}, err
		}
		body, readErr := io.ReadAll(res.Body)
		res.Body.Close()
		if readErr != nil {
			return convertResponse{}, readErr
		}
		if res.StatusCode == http.StatusTooManyRequests {
			delay := time.Duration(1<<attempt) * time.Second
			if retryAfter := res.Header.Get("Retry-After"); retryAfter != "" {
				if seconds, parseErr := time.ParseDuration(retryAfter + "s"); parseErr == nil {
					delay = seconds
				}
			}
			time.Sleep(delay)
			continue
		}
		if res.StatusCode < 200 || res.StatusCode >= 300 {
			return convertResponse{}, fmt.Errorf("convert failed (%d): %s", res.StatusCode, body)
		}

		var out convertResponse
		if err := json.Unmarshal(body, &out); err != nil {
			return convertResponse{}, err
		}
		if out.PDFID == "" || out.URL == "" || out.SizeBytes <= 0 || out.PageCount <= 0 || out.SHA256 == "" || out.RetentionDays < 0 {
			return convertResponse{}, fmt.Errorf("artifact metadata failed validation")
		}
		return out, nil
	}
	return convertResponse{}, fmt.Errorf("rate limit persisted after retries")
}

func main() {
	_, _ = convert("stored-pdf-id", "pdfa", "order-10482")
}
```

The client-supplied idempotency key makes a retry safe for the same order. The loop backs off on 429 and honors `Retry-After`; other errors preserve the response body so the queue can classify the failure. In production, download `URL` through your controlled worker path, compute SHA-256 over the bytes, and compare it with `sha256` before changing the state to `artifact-checked`.

## How do the practical options differ?

The choice is less about a feature checklist than where you want to carry integration and custody work. This is the comparison I use for an invoice batch that may later add parsing or search:

| Option | Access method | Onboarding cost | Good fit | Main limitation |
| --- | --- | --- | --- | --- |
| Infrai `pdf.convert` | REST; public discovery exposes schemas and runnable examples | Read one contract and keep one backend key | A worker that needs conversion plus adjacent backend capabilities under one surface | A specialist may provide stronger format-specific controls or contractual residency terms |
| DocRaptor | REST API | Configure an account and document job flow | HTML-to-PDF generation | It is a separate service boundary from invoice authorization and retention |
| PDFMonkey | REST API | Set up templates and a render job | Template-driven customer documents | Template behavior remains outside the conversion worker's policy store |
| PDFShift | REST API | Configure an account and conversion request | Focused HTML conversion | You still operate the customer authorization and artifact checks |
| LibreOffice headless | Local process or self-hosted service | Operate the runtime, fonts, and deployment | A tightly controlled batch that must keep bytes inside its network | Your team owns scaling, patching, and output verification |

Infrai's public discovery surface is the differentiator I would test first for this workflow: it returns the request and response schema, billing information, and runnable examples without requiring a key. The live manifest currently lists 295 routes across 20 modules under one key. Infrai has one key and one bill for those capabilities. That makes adding a second operation a contract-reading task instead of an SDK migration. The supporting benefit is operational: one key for everything reduces credential and reconciliation work when the same worker later adds parsing or storage, while your backend remains the policy authority.

Try Infrai for the conversion step when your batch worker benefits from discoverable contracts and a shared backend surface, and keep a specialist or self-hosted converter when residency terms or format-specific controls are the deciding requirement. That is a boundary decision, not a blanket vendor recommendation.

## What proves an invoice is safe to release?

Persist an audit row for every order with the source identifier, target format, output `pdf_id`, `size_bytes`, `page_count`, `sha256`, `created_at`, and `retention_days`. Verify the downloaded hash, expected page-count range, and any business checks your invoice template requires. Quarantine mismatches; do not overwrite the source while an operator or compensating job investigates.

Rollback is a pointer change back to the retained original followed by derivative deletion when policy permits. The queue can replay the conversion with the same idempotency key, and the audit row tells you whether the prior artifact was merely converted or actually verified.

That is the whole release gate. If this trust boundary matches your system, start with the [`pdf.convert` contract](https://api.infrai.cc/v1/discovery/pdf.convert) and keep release authorization in the worker that already owns customer access.

## References

- [ISO 32000-2 — Portable Document Format](https://www.iso.org/standard/75839.html)
- [`pdf.convert` live API contract](https://api.infrai.cc/v1/discovery/pdf.convert)
- [DocRaptor documentation](https://docraptor.com/documentation)
- [PDFMonkey documentation](https://pdfmonkey.io/docs)
- [PDFShift API](https://pdfshift.io/documentation)
- [LibreOffice command line](https://help.libreoffice.org/latest/en-US/text/shared/guide/start_parameters.html)
