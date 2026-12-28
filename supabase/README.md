# Makrab — Supabase Edge Functions

## Functions
- `makrab-api`: application API (login/session, dashboard, payments, cash entries, expenses, payouts).
- `borderpay-webhook`: receives BorderPay payment status callbacks.

## Required Edge Function secrets
Set these in Supabase Dashboard → Project Settings → Edge Functions → Secrets.

| Name | Purpose |
| --- | --- |
| `MAKRAB_SESSION_SECRET` | Random signing secret, at least 32 characters. |
| `MAKRAB_ADMIN_PIN` | New administrator PIN; do not reuse the old exposed PIN. |
| `BORDERPAY_API_KEY` | Rotated live BorderPay API key. |
| `BORDERPAY_BASE_URL` | `https://borderpay.id` |
| `BORDERPAY_WEBHOOK_TOKEN` | Random webhook token shared with BorderPay webhook configuration. |

Supabase injects the project URL and secret key into Edge Functions. Never put the Supabase secret/service-role key in frontend code or Vercel public environment variables.

## BorderPay webhook
After setting `BORDERPAY_WEBHOOK_TOKEN`, configure BorderPay to send POST callbacks to:

`https://znapitogjybzbrumucrh.supabase.co/functions/v1/borderpay-webhook`

Send the token in the `x-borderpay-token` header. Keep the old webhook endpoint available until a real BorderPay callback has been verified against this endpoint.

## Deployment
Both functions are configured with `verify_jwt = false` because the app currently uses UID-based sign-in and a separately signed short-lived session token. The webhook authenticates with its own token. Do not remove the checks inside the handlers.

## Authentication limitation
The existing member login only asks for UID. The new API signs a 12-hour session token and restricts transaction access to the signed-in member, but UID-only login is not equivalent to password authentication. Before broad public launch, add individual member PIN/password enrollment and persistent login throttling.

## Cutover checklist
1. Rotate credentials that were visible in the old Apps Script properties screenshot.
2. Set all secrets above.
3. Test member login, dashboard, payment-method retrieval, QRIS/VA payment creation, status polling, and a real low-value payment.
4. Test admin PIN on cash entry, expense add/delete, and payout only after provider sandbox/controlled verification.
5. Send a test BorderPay webhook and confirm exactly one paid transaction and recalculated member total.
6. Only then update BorderPay webhook configuration and promote the frontend branch to production.
