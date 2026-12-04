# Cure staging acceptance

Run this check against an isolated HTTPS staging deployment with synthetic
records. Record the release commit, date, two client/browser versions,
network types, and pass or fail for each criterion. Use redacted evidence
and omit OTPs, provider keys, session cookies and signed attachment URLs.

## Set up the deployment

1. Follow the [deployment instructions](../README.md#deploy-cure) and verify
   the dedicated MySQL database, Redis instance, and Meilisearch index after
   migrations. Check the deployed web page and API readiness.
2. Set `NODE_ENV=production` and `CURE_DEPLOYMENT_ENV=staging` on the API.
   Enable Paymob with `PAYMENTS_PAYMOB=true`. Use the Paymob dashboard's Test
   secret key, public key, and card integration ID. Configure the account API
   key and HMAC secret in the platform's secret store. Set `PAYMOB_WEBHOOK_URL`
   to the public HTTPS API URL ending in `/api/v1/payments/webhooks/paymob`.
   Confirm the card integration currency is EGP. [Paymob credentials guide](https://developers.paymob.com/paymob-docs/need-help/setup-guides/getting-integration-credentials)
3. Configure an SMS provider and verify its sender setup for the controlled
   Egyptian test numbers. Use a different test account for the patient, doctor,
   and account outside their conversation.
4. Configure a private S3 bucket and the API's `STORAGE_S3_*` settings. Set
   the web's `CURE_STORAGE_ORIGIN` to the browser-reachable storage origin.
   Allow the staging web origin, `PUT` and `GET`, and the `Content-Type` and
   `If-None-Match` request headers in the bucket's CORS configuration.
   The S3 service must support SigV4 conditional writes.
5. Set `CURE_WS_ORIGIN` and configure TURN with timed credentials and public
   listener URLs. Verify the browser can reach the API signaling and TURN
   endpoints from both networks. [TURN verification](../README.md#verify-webrtc-over-turn)

## Run acceptance checks

| Check | Pass criteria |
| --- | --- |
| OTP | Sign in with an Egyptian test number. Confirm delivery and verify that a wrong code and a code past its expiry fail without opening a session. A fresh code succeeds once. |
| Booking and sandbox checkout | Publish two slots. Reserve a slot and use a Paymob test card in Unified Checkout. Confirm that the transaction callback reaches the API and updates the appointment to confirmed. Compare the transaction and amount in Paymob Test with the server's EGP quote. [Paymob test credentials](https://developers.paymob.com/paymob-docs/need-help/setup-guides/test-credentials) |
| Refund and callback replay | Use a separate paid reservation eligible for cancellation. Compare the refund amount and terminal status in Paymob Test and Cure. Confirm that a repeated provider callback preserves the existing result. [Paymob refund reference](https://developers.paymob.com/paymob-docs/developers/manage-payment-apis/refund) |
| Private attachments | In the confirmed appointment's conversation, send a synthetic PNG and PDF. The doctor can open both through the conversation. An account outside the conversation cannot request either download link. Storage denies unsigned access, and the upload cannot replace the stored file. |
| Call | On the retained confirmed booking, open the room from separate devices, one on Wi-Fi and one on mobile data. Confirm each participant receives audio and video. Exercise a network case that requires relaying and confirm `Path: TURN relay`. Check manual ending and expiry in separate calls. |
| Checkout return | Use two reservations on the same account. Open a return link without a booking, order, or transaction reference and check for the neutral message. Complete the intended sandbox checkout and confirm the linked reservation. |
| Attachment retry | Interrupt a send after private storage accepts the file, then retry the same attachment. Confirm that only one message appears and test that cleanup removes an older unattached file while preserving a sent file. |
| Client layouts | Repeat the patient and doctor journeys on the supported mobile and desktop layouts. Verify that loading, denied permissions, reconnecting, and unavailable states have usable feedback. |

Use separate staging and production secrets and stores. The production runtime
requires Live Paymob keys when `CURE_DEPLOYMENT_ENV=production` or the setting
is absent. Keep payment results driven by the verified webhook and compare
refunds with the provider before declaring acceptance complete.

Local checks cover emulator and test-fixture flows. The acceptance table
records results from the deployed environment and the actual provider
accounts used for staging.

## Review an uncertain Paymob refund

After 24 hours an unresolved refund is flagged for operator review and remains
pending. Find the payment ID in the `paymob_refund_requires_operator_review`
event. Use its Paymob order and capture references to check the transaction in
the dashboard. If Paymob confirms that no refund was submitted or is pending,
use the dashboard to issue the expected refund after verifying the amount.
Cure continues checking Paymob and records the refund when the captured
transaction shows the expected refunded amount. Record the outcome without
including any patient or card details.
