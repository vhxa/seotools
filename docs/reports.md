# Reports and shared links

Each domain has a **Report** page (`/domains/<host>/report`) with its latest full crawl, ready to
hand to a client:

- the figures of the dashboard for that crawl;
- what changed since the previous full crawl. Nothing is shown as new or resolved when the two
  crawls did not measure the same thing (rendering, settings, issue checks or audit rules changed),
  and issue types whose changes could not be observed by both crawls are counted apart, with why;
- up to 15 issue types to fix first, in the order chosen at the top of the page (by importance,
  the default; by pages affected; or by Search Console clicks), each with why it matters, how many
  URLs have it, up to 5 example URLs and, with Search Console data, the clicks and impressions of
  those URLs. Findings the audit rules accept are not listed, only counted;
- the origin's Core Web Vitals, when they were collected with that crawl;
- with Search Console linked, a summary of the newest complete snapshot (28 days of final data):
  the clicks and impressions of the domain's own pages and, on the page in the app only, Google's
  totals for the whole property, which for a domain property include other subdomains.

## Search Console figures

The clicks and impressions of an issue add up the distinct URLs where it is pending (the URLs the
Issues page counts) that the linked Search Console property covers: a domain property covers the
domain and its `www.`, a URL-prefix property only the addresses under its prefix. Each URL is
matched with Search Console's own rule (the crawl's ignored parameters, then exact equality), so two
Google addresses that are one URL of the crawl add up. A covered URL Google reported nothing for had
no impression in the window. A URL the property does not cover is not measured, never 0: an issue
none of whose URLs it covers shows "Not measured by Search Console" and comes after the measured
ones in the clicks order, and one it covers in part shows "at least" its figures with how many of
its URLs are covered. When Google limited the page rows it returned, every figure is "at least".

They are worked out a bounded batch of URLs at a time, and stored once per crawl and snapshot: by the worker after every analysis of
the latest full crawl (a crawl's end, a change of rules, a new issue catalog) and after every
Search Console sync publishes a snapshot, and by the Issues page or the report in the app when they
find nothing current. What is stored names the crawl's analysis and the snapshot it was worked out
from, and a result is stored only if, as it is written, the crawl's analysis, the linked property
and the newest snapshot are still the ones it was worked out from: a delayed writer never replaces
newer figures. Anything else is never read, and what is stored is deleted with its snapshot (a newer one, another
property or unlinking the domain). Until they are worked out again, a shared link says they are not
available yet and orders by importance: it never shows the figures of an older snapshot, or zeros.

Everyone who can see the domain can read and print it. **Print or save as PDF** opens the
browser's print dialog: the page prints on A4 without the sidebar, the header or the buttons, in
light colours.

## Shared links

Editors of the domain can create a link from the Report page that shows the same report to anyone
who has it, without an account. Each link has its own language (English or Spanish) and expires
after 7, 30 or 90 days.

- **What it shows:** the domain's host, the date of the crawl and of the report, the figures, the
  changes, what to fix first (in the order chosen when the link was made) with example URLs of the
  site, Core Web Vitals and the Search Console clicks and impressions of the domain's own pages. It
  always shows the latest full crawl at the moment it is opened, so the report follows new crawls.
- **What it never shows:** who made the link, other people's names, the company, other domains,
  the audit rules or exclusions, the Search Console property or its totals (which can include other
  subdomains), the version of seotools, or links into the app.
- **The link is the key.** Anyone who has it can read the report until it expires or is revoked:
  send it only to whom it is for. The full link is shown once, when it is made; seotools keeps only
  a SHA-256 hash of its token, so it cannot be shown again (make a new one if it is lost).
- **Revoking** a link (Report page, **Shared links**, **Revoke**) stops it at once. The list keeps
  it, with when it was made, by whom, when it expires, how many times it was opened and when last.
- A link of an archived domain shows nothing while the domain is archived. Unknown, expired and
  revoked links all show the same "no longer available" page, with status 404.
- The page is sent with `X-Robots-Tag: noindex, nofollow, noarchive`, `Referrer-Policy:
no-referrer` and `Cache-Control: private, no-store`, so search engines, other sites and caches
  do not keep or pass on its address.
