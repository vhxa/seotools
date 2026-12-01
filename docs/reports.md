# Reports and shared links

Each domain has a **Report** page (`/domains/<host>/report`) with its latest full crawl, ready to
hand to a client:

- the figures of the dashboard for that crawl;
- what changed since the previous full crawl. Nothing is shown as new or resolved when the two
  crawls did not measure the same thing (rendering, settings, issue checks or audit rules changed),
  and issue types whose changes could not be observed by both crawls are counted apart, with why;
- up to 15 issue types to fix first, the most important first, each with why it matters, how many
  URLs have it and up to 5 example URLs. Findings the audit rules accept are not listed, only
  counted;
- the origin's Core Web Vitals, when they were collected with that crawl.

Everyone who can see the domain can read and print it. **Print or save as PDF** opens the
browser's print dialog: the page prints on A4 without the sidebar, the header or the buttons, in
light colours.

## Shared links

Editors of the domain can create a link from the Report page that shows the same report to anyone
who has it, without an account. Each link has its own language (English or Spanish) and expires
after 7, 30 or 90 days.

- **What it shows:** the domain's host, the date of the crawl and of the report, the figures, the
  changes, what to fix first with example URLs of the site, and Core Web Vitals. It always shows
  the latest full crawl at the moment it is opened, so the report follows new crawls.
- **What it never shows:** who made the link, other people's names, the company, other domains,
  the audit rules or exclusions, the version of seotools, or links into the app.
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
