# Google Search Console

Search Console reports clicks, impressions, click-through rate (CTR) and average position for web
search. seotools uses final data and shows Google’s calendar dates in Pacific time. It compares
Google’s reported URLs and index inspections with your latest full crawl.

## Connect a Google account

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project and enable the
   **Google Search Console API**.
2. In Google Auth Platform, configure the OAuth consent screen. Choose **External** and publish the
   app **In production**. Refresh tokens for an external app in **Testing** expire after seven days
   with the Search Console scope. Google may show a verification warning for an unverified app you
   use yourself. Confirm you recognize the project and app before granting access.
3. Create an OAuth client of type **Web application**. In seotools, open **Administration →
   Integrations → Google Search Console** and copy the displayed URI into **Authorized redirect
   URIs** for the Google client. It must match your configured public `BETTER_AUTH_URL` followed by
   `/api/integrations/google/callback`.
4. Paste the client ID and secret into seotools, save, then select **Connect Google account**.
   Sign in with an account that can access your properties and allow read access to Search Console.
5. For each domain, open **Settings → Search Console**, load the eligible properties, choose one
   and save. A URL-prefix property covers the scheme, host and prefix it names. For a domain
   property, page comparisons and URL inspections use the tracked host and its `www.` variant.

Google documents [OAuth for web applications](https://developers.google.com/identity/protocols/oauth2/web-server)
and [Search Console property types](https://support.google.com/webmasters/answer/34592).

## Data and quotas

- The worker syncs linked domains daily. Editors can also queue a sync once an hour. A sync that
  failed because the Google connection broke runs again within an hour of reconnecting. When
  `SEOTOOLS_PAUSE_AUTOMATION=true`, the worker makes no Search Console requests. Archived domains
  retain their readings and do not sync.
- Daily totals use the whole Google property; the change against the previous 28 days compares
  those totals. The 28-day page data uses the page rows returned by Google for that window only. Google may omit rows, including when its API reaches the row limit.
  In the URL drawer, “Google reported no impressions” describes the rows returned for the URL.
  A partial crawl, a scope or depth limit, or an audit exclusion can prevent a conclusion about
  whether a URL was found.
- URL Inspection checks Google's indexed copy. Set a budget from 0 to 2,000 per day in the domain
  settings. The default is 200. The API quota is [2,000 inspections per property per day](https://developers.google.com/webmaster-tools/limits),
  shared with other tools. seotools checks priority URLs first, then pages by traffic, then
  indexable sitemap URLs. It skips URLs inspected in the last seven days. When Google refuses to
  inspect one URL, seotools records the refusal, shows it in the URL drawer and tries that URL
  again after seven days. Ten refusals in a row stop the domain's inspections until the next day in
  Google's time zone, also for a sync queued with **Sync now**.
- seotools sends the selected property and the URLs it inspects to Google. It stores daily
  totals, the latest two completed page snapshots and the latest inspection per URL. Changing or
  removing a link deletes the old property’s data from that domain.
- The OAuth client credentials and refresh token are encrypted at rest. The worker keeps access
  tokens in memory. An administrator can **Disconnect** in **Administration → Integrations** to
  clear the local token and ask Google to revoke it. Changing the client ID does the same, since a
  refresh token belongs to its client, and seotools also revokes access it was granted but will not
  keep (for example without the Search Console scope). If revocation fails, revoke the grant in
  your Google account. If Google expires or revokes the grant, the integration asks you to reconnect.
  If Google rejects the OAuth client itself (a changed secret or a deleted client), syncing stops
  and Integrations asks you to check the client ID and secret; saving them again resumes it.
