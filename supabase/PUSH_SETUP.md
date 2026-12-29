# Push notifications setup (one time)

Push needs a small server piece, so a few steps happen in your Supabase project. The app works without any of this;
the Notifications section in Settings just stays hidden until the public key below is set.

On iPhone, push only works after the app is added to the Home Screen (Share > Add to Home Screen) and needs iOS 16.4 or later.

## 1. Database
Run the whole of `supabase/schema.sql` in the SQL editor (the push block at the bottom creates `push_subscriptions`).

For the optional private timeline, apply `supabase/partner-timeline.sql` after the base schema. It creates a separate table with no direct anonymous or signed-in access. Installations with existing partner sync only need this additional script.

## 2. VAPID keys
```sh
npx web-push generate-vapid-keys
```
Keep the private key secret. The public key is safe to ship.

## 3. Edge Function secrets
```sh
supabase secrets set VAPID_PUBLIC_KEY=<public> VAPID_PRIVATE_KEY=<private> VAPID_SUBJECT=mailto:you@example.com CRON_SECRET=<any long random string>
```

## 4. Deploy the functions
```sh
supabase functions deploy push-api --no-verify-jwt
supabase functions deploy partner-timeline --no-verify-jwt
supabase functions deploy send-reminders --no-verify-jwt
```
`--no-verify-jwt` is intentional: like the sync functions, the secret pairing code is the credential, and
`send-reminders` checks the `x-cron-secret` header instead.

## 5. Schedule the reminders
Enable the `pg_cron` and `pg_net` extensions (Database > Extensions), then in the SQL editor:
```sql
select cron.schedule(
  'send-reminders',
  '*/15 * * * *',
  $$ select net.http_post(
       url := 'https://YOUR-PROJECT.supabase.co/functions/v1/send-reminders',
       headers := jsonb_build_object('x-cron-secret', 'THE-CRON-SECRET-FROM-STEP-3', 'Content-Type', 'application/json'),
       body := '{}'::jsonb
     ) $$
);
```

## 6. App build
Add a repository variable `VITE_VAPID_PUBLIC_KEY` (same place as `VITE_SUPABASE_URL`) with the public key, and redeploy.
For local dev, put it in `.env`.

## What gets sent
- A saved completion sends one private alert to the other phone in the pairing, independent of posting to Activity. If enabled, the alert can include one PR or badge. Skips, partial workouts, demos and history edits are excluded.
- Each workout has a stable event ID. Failed sends stay on the originating phone for up to an hour and retry when the app is open and back online. Unlinking clears the queue. The function uses the existing `last_sent` field to suppress repeat sends and retain reminder limits.
- Taunts are sent separately by `push-api`.
- Workout reminder (at your chosen time on training days), streak at risk (6 pm), and a warm nudge (noon after 2+ days off):
  sent by `send-reminders`, at most one per phone per day, never before 7 am or after 10 pm local time.

## Testing
On each paired phone, open **Settings → Notifications**. Turn on or reconnect notifications, check **Partner trained**, then tap **Test notification on this phone**. A test targets only the current subscription. The service can confirm push acceptance. Check the phone for the banner to verify receipt.

For a local regression test, run `node tests/browser-partner.mjs`. It builds with a simulated backend, generated profiles and a mock push subscription.

The scheduler command below can send real reminders to all eligible phones. Use it only when you intend to send those reminders.
```sh
curl -X POST https://YOUR-PROJECT.supabase.co/functions/v1/send-reminders -H "x-cron-secret: THE-CRON-SECRET"
```

## Likes and comments notifications (community accounts)
These tell a person when someone likes or comments on their Activity post. They need steps 2 to 4 above (VAPID keys, secrets,
and the app build variable), plus the following.

1. Run the "Likes and comments notifications" block at the bottom of `supabase/schema.sql`. It adds the in-app list and the
   `community_push` table.
2. Add one more secret, any long random string, then deploy the function:
   ```sh
   supabase secrets set WEBHOOK_SECRET=<another long random string>
   supabase functions deploy notify-activity --no-verify-jwt
   ```
3. In the SQL editor, create the two triggers (replace `YOUR-PROJECT` and the secret with the value from step 2):
   ```sql
   create or replace trigger notify_activity_like after insert on public.activity_likes
     for each row execute function supabase_functions.http_request(
       'https://YOUR-PROJECT.supabase.co/functions/v1/notify-activity', 'POST',
       '{"Content-Type":"application/json","x-webhook-secret":"THE-WEBHOOK-SECRET"}', '{}', '5000');
   create or replace trigger notify_activity_comment after insert on public.activity_comments
     for each row execute function supabase_functions.http_request(
       'https://YOUR-PROJECT.supabase.co/functions/v1/notify-activity', 'POST',
       '{"Content-Type":"application/json","x-webhook-secret":"THE-WEBHOOK-SECRET"}', '{}', '5000');
   ```
   (This is what Database > Webhooks creates in the dashboard. Use whichever you prefer.)
4. On the Activity tab, tap **Push off** to enable likes and comments. This switch has its own server registration and leaves partner alerts unchanged. On iPhone, open the Home Screen app first.

The in-app list and the badge on the Activity tab work without any of this; only the phone push needs it.
