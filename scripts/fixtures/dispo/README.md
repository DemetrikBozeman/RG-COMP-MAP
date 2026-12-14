# Dispo closing fixtures (FIXTURE ONLY)

Synthetic payloads for `POST /api/hooks/dispo-closing` (header `X-RG-Hook-Secret`). They test the
contract until we confirm which system sends the real closing event. No real seller or buyer data.

Contract (JSON, one transaction per request; repeats are no-ops, answered 208):

| Field | Required | Notes |
|---|---|---|
| `transactionId` | yes | Stable ID from the sending system. The same ID always updates the same transaction. |
| `dealId` | one of | RG deal-sheet ID (e.g. `RG-002`) when the closing belongs to a deal already on the map. |
| `address`, `lon`, `lat` | one of | For a deal not on the map yet. `lon`/`lat` are required with `address`. |
| `status` | no | Defaults to `closed`. Also `fell_through`, `under_contract`, `marketing`, `assigned`, `offer_made`. |
| `contractPrice`, `dispoPrice`, `assignmentFee` | no | Whole dollars. |
| `contractDate`, `closeDate` | no | `YYYY-MM-DD`. |
| `leadSource`, `tier`, `propertyType`, `beds`, `baths`, `sqft`, `city`, `zip` | no | Property facts only. |

`verified` is ignored: a closing from the hook shows as **Closed · not verified** until an approver
verifies it in Deal Replay. Changing price, date or status after verification withdraws it.
