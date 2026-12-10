# Relay — PR campaigns from one sentence

Relay turns one sentence about your news into a complete PR campaign that has passed quality checks:
news judgement, a channel plan suited to the topic, a ranked media list, AP-style press release,
personalised pitches (exclusive → embargo → launch → one follow-up), platform-native social posts, an
SEO- and AI-search-ready newsroom page, a wire package when the topic needs one, and a results report
that follows the Barcelona Principles.

It is built to beat the usual agency + newswire + media-database setup on **speed** (seconds instead of
1–2 weeks), **cost** (cents of AI usage, plus a wire only when the topic needs one, instead of
$5k–$25k/month) and **reach quality** (relevance- and recency-ranked targets, one reporter per outlet).

* Research behind the design: [`docs/RESEARCH.md`](docs/RESEARCH.md)
* Design and operational standards (each has an ID used by the QA checks and tests): [`docs/STANDARDS.md`](docs/STANDARDS.md)

## Run a test campaign (no setup)

```bash
git clone <this repository> relay && cd relay
npm install          # one dependency: the official Anthropic SDK
npm run demo         # full test campaign with a sample brief
```

Or with your own one-liner:

```bash
node cli.js test "Brightwater Health opens a 24-hour urgent care clinic in Dayton that will create 45 jobs" --org "Brightwater Health"
```

A test campaign builds everything, approves it, runs the whole send sequence into a local **outbox**
(nothing can reach a journalist: demo outlet desks use undeliverable `.test` addresses), simulates
replies and coverage (labelled **SIMULATED** everywhere), and writes a report. Output lands in
`data/campaigns/<id>/`: `report.html`, `press-release.txt`, `pitches.txt`, `social.txt`, `media-list.csv`,
`newsroom-preview.html` and `outbox/`.

## Run it from any folder

`npm start` and `npm run demo` must be run inside the Relay folder. To use Relay from anywhere, install the
`relay` command once:

```bash
cd relay && npm link        # adds a global "relay" command
relay demo                  # from any folder
relay test "Acme opens a second factory in Ohio" --org "Acme"
relay serve                 # web app at http://localhost:8787 (add --port 3000 to change it)
```

Wherever you run it from, campaigns are saved in Relay's own `data/` folder. Set `RELAY_DATA_DIR` to keep them
somewhere else, e.g. `RELAY_DATA_DIR=~/relay-data relay serve`. To remove the command: `npm unlink -g relay-pr`.

## Web app

```bash
npm start            # http://localhost:8787
```

Write the news in one sentence. Under **The basics**, Relay suggests the organisation and city from it. You can
also set the sector, announcement date, spokesperson and budget for paid distribution; all are optional. Press **⌘↵** to build the campaign, or **⇧⌘↵** to run a full test in one go. On a campaign, **⌘↵** always does
the next step (approve and run the test, launch, view results).

| Shortcut | Action |
|----------|--------|
| ⌘K / Ctrl K | Command menu: jump to any campaign or section, run any action |
| ⌘↵ | The main action on the current screen |
| ⇧⌘↵ | Run a full test (new campaign) |
| ⌘S | Save the asset you are editing |
| 1–5 | Overview, Assets, Media list, Launch, Results |
| N / C | New campaign / Campaigns |
| / | Focus the news box |
| ? | Show all shortcuts |

The design follows the "Editorial" direction in `design/options/` (light and dark themes, self-hosted fonts).

## Deploy online (Render)

The repository includes a Render Blueprint (`render.yaml`): one always-on web service with a 1 GB
persistent disk for campaign data, HTTPS, and automatic redeploys on every push to `main`.

1. Create an account at [render.com](https://render.com) and connect GitHub (grant access to `relay-pr`).
2. Dashboard → **New → Blueprint** → choose `relay-pr` → **Apply**.
3. When asked, enter **`RELAY_PASSWORD`** (required) and, optionally, **`ANTHROPIC_API_KEY`**.
4. Open the address Render gives you (e.g. `https://relay-pr.onrender.com`). Sign in with any username and the
   password you set.

Cost: the Starter instance (about $7/month) plus about $0.25/month for the disk — check Render's current
pricing. The free plan is not suitable: it sleeps when idle and has no disk, so campaigns would be lost.

Newsroom pages (`/newsroom/…`), tracked links (`/r/…`) and the health check (`/healthz`) stay public; everything
else needs the password. Relay refuses to start on a public address without `RELAY_PASSWORD`. Links use
Render's address automatically; set `RELAY_PUBLIC_URL` if you add your own domain. Email-provider and social
keys for live campaigns go in the service's **Environment** tab (see the table below).

## Journalist research and the directory

When a campaign is built, Relay researches the reporters who cover the topic. It runs in the background,
and the Media list shows its progress:

1. It finds each relevant outlet's recent articles on the topic, from the news index and the outlet's own RSS
   feed.
2. It reads the bylines and visits each reporter's author page.
3. It reads the outlet's contact, tips and masthead pages.
4. It keeps only addresses the outlet publishes itself, each with a link to where it was found. Nothing is
   guessed or probed, robots.txt is respected, and pages are fetched slowly.

Researched reporters replace placeholder desks in the media list. Pitches open with their own recent article,
and the first message says where their address was published, as GDPR Art. 14 requires.

### Journalists: one database

The **Journalists** page (top navigation, `J`) lists everyone you can pitch in one table:

- your uploaded contacts ("Your list")
- reporters Relay researched, including any found via Apollo.io ("Researched")

Use the source chips, search, topic and **tags** (your own categories such as "Tier 1 tech", "Friendly",
"Texas") to slice it.

Search works by meaning, not exact text:

- "France", "French" and "Paris" find the same people, including anyone with a .fr address or outlet. The same
  goes for about 30 countries.
- Regions expand to their countries: "Nordic", "Europe", "APAC".
- Common themes are understood: "AI" = artificial intelligence, "EV" = electric vehicles, "tech" = technology.
- Plurals and accents are ignored.
- Several words narrow the list, e.g. "French tech".

Each journalist's **latest piece** is filled in automatically after you import a list and shortly after the
server starts. A banner shows progress, or press **Find latest articles**.

- Relay works out the publication's own site from the outlet name, since email domains often differ (e.g.
  informatechtarget.com → Computer Weekly).
- It reads the reporter's author page there and remembers each site's author-page pattern.
- If there's no author page, it uses a news search for their name at that outlet, in the outlet's own language
  edition (Finnish for .fi, French for .fr…), newest first.
- Results are cached for a week. Tick several rows to tag them, add them to a campaign, or mark them do-not-contact. Import a
CSV from the same page (a `tags` column is supported). "Remove" deletes someone from your list; "Forget" deletes
a researched person and blocks their address from being collected again. Over time this becomes your own
media database organised by topic, and new campaigns on familiar topics start with a ready list.

### Researched addresses stay with Relay

Relay sends every pitch itself, so users never need to see a researched journalist's address. Everywhere it would
appear (the Journalists page, search, cards, a campaign's media list, pitch previews, outbox files and exports) it
reads "Address on file · @outlet.com". A journalist who **replies** to a pitch Relay actually sent them in a live
campaign becomes the user's contact, and their address shows from then on. A reply logged for someone never
pitched doesn't count, and neither do test campaigns or the example. Addresses in a user's own uploaded list
always show. The raw directory is for the administrator (Admin → Export database).

### Who pitches come from

Relay always does the sending, so journalists' own settings, limits and opt-outs apply to every pitch. The From
line is the user's:

- **Their own domain:** on a campaign's Launch tab, *Send from your own domain* adds it to Relay's Resend account
  and shows the three DNS records to add; *Check now* verifies it. Then any address at that domain works as a
  sender. One account per domain, so nobody can send as someone else's domain.
- **Until then:** "Jane Smith via Relay <jane.smith@pitch.yourdomain.com>", with replies going to the user. This
  needs a sending domain for Relay itself, verified in Resend: set `RELAY_PITCH_DOMAIN` (or it uses the domain of
  `RELAY_AUTH_FROM`). Without one, users who haven't verified their own domain can't send, and are told why.
- **The administrator** keeps sending from any domain verified in the Resend account, as before.

Adding domains from the app needs a Resend key with full access (a "sending access" key can only send).

### Address formats (Admin → Addresses)

Newsrooms use a few address formats (first.last, flast, f.last, first…). Relay learns each outlet's format and works
out a likely address for every journalist there:

1. From addresses the outlets published for our journalists, including outlets that mail from a parent company's
   domain (Breaking Defense → breakingmedia.com). Apollo-sourced addresses aren't used, as their licence is for
   internal use only.
2. From each remaining outlet's own pages: staff, masthead, contact and Impressum pages (in several languages),
   the sitemap, author pages and article footers ("Reach Sam Lee at slee@…"). Names are paired with addresses on
   the page; a journalist of ours whose own address is published there gets it as a published address.
3. Names are matched with accents dropped or, where an outlet does, German spelling (ä → ae), with Spanish first
   surnames, joined particles ("van der Berg") and hyphenated first names.

An outlet's format is *confirmed* when two or more people's addresses agree. Likely addresses are never shown to
users or sent to until a verification service confirms them. The crawl runs from Admin → Addresses (up to 50
minutes a run, politely, respecting robots.txt) and for 30 minutes after each daily research run.

### Checking likely addresses (Bouncer)

With `BOUNCER_API_KEY` set, Admin → Addresses → *Check likely addresses* checks each likely address with Bouncer
(up to `RELAY_VERIFY_MAX`, default 1,500 checks a run; 300 more run daily after research, `RELAY_VERIFY_DAILY`):

- **Deliverable** on a domain that doesn't accept all mail: it becomes a real, verified address Relay sends to.
  The journalist's page and the pitch footer say how it was found ("worked out from your outlet's address format
  and confirmed with a verification service").
- **Outlets whose examples disagree:** their top formats are tried in turn until one is confirmed.
- **Outlets with no known format:** the four common formats are tried for one or two journalists there; the one
  confirmed becomes the outlet's format for everyone else.
- **Domains that accept all mail** can't be checked: addresses there stay *likely* and aren't sent to yet.

Every result is cached, so no address is checked (or paid for) twice. Runs stop cleanly at their limit or when
credits run out, and the Admin view shows the remaining credits.

### Journalist cards: who to pitch

Click any journalist's name, in a campaign's Media list, on the Journalists page or via "Details" in Add
journalists, to open their card:

- **The outlet:** a one-line profile (type, region, tier, audience band, beats). With `ANTHROPIC_API_KEY` set,
  Claude adds a short summary of what the outlet covers, who reads it and what kind of story fits. It's written
  from the site's own description and recent headlines, cached for 90 days, and costs well under a cent per
  outlet.
- **Recent articles:** their latest pieces, linked and dated, with ones on this campaign's topic marked.
  - Researched reporters: taken from their author page.
  - Your uploaded contacts: Relay looks for their author page on the outlet. If none is found, it uses a news
    search for their name at that outlet, labelled so you can check the byline.
  - Lists refresh weekly, or on demand with **Refresh**.
- **Why they fit this campaign**, where their address came from, and Add / Remove / Restore for this campaign.

Tables also show each person's outlet type and their latest piece ("Wrote 3 days ago: …"). After research,
outlet summaries and recent articles for the media list are filled in automatically in the background.

### Shared inboxes and unnamed contacts

Lists often hold addresses like `contact@maddyness.com` with no name, which used to show up as a journalist
called "contact". Relay now recognises shared addresses (contact, info, hello, newsroom, redaction, tips, press,
editors, section desks and their equivalents in other languages) and:

- **Names them after the outlet:** "Maddyness general inbox", with a *Shared inbox* badge. The outlet name comes
  from your list, Relay's catalogue, researched reporters or the site itself; otherwise it's read from the domain.
- **Greets the team:** pitches open with "Hi Maddyness team," (or "Hello," when the outlet name is only a guess),
  never "Hi contact,". Openers talk about the outlet's coverage, not "your piece".
- **Ranks named reporters first:** a named reporter at the same outlet takes its place on a campaign's media list.
- **Shows the outlet's latest stories** in the Latest piece column instead of "None found".
- **Finds the people behind it:** the card lists named reporters Relay knows at that outlet (with *Use instead* in
  a campaign). **Find reporters at …** reads the outlet's newest stories for bylines and each reporter's author
  page for the address the outlet publishes; the Journalists page can do this for every shared inbox at once.
- **Lets you name who reads it:** "Know who reads it? Add their name" on the card. Any contact in your list can be
  renamed there.

Contacts without a name: a `first.last@` address gives the name ("Anna Dupont"); anything else is marked *No name*
and greeted "Hi," until you add one.

### Daily journalist research

Relay keeps building a database of verified journalists by topic category, aiming for **25 in the US and 25 in
the EU per category** (`RELAY_HARVEST_TARGET`).

**What counts as verified.** A person counts for a category and region only when all of these are true:
- they have a working address: published by their outlet or verified by Apollo, not opted out, and checked within
  12 months;
- the address's mail domain accepts email (an MX record);
- they have a dated, bylined article on that category from the last 2 years, kept as evidence with its link;
- their outlet is in the US or an EU member state. UK, Swiss and Norwegian outlets don't count as EU.

**How a run works.** Each run:
- searches GDELT (all languages, filtered by source country) and Google News US and EU editions for each category;
- reads the bylines and author pages of the outlets found, collecting addresses and X, LinkedIn, Bluesky and
  Mastodon profiles;
- fills a few missing addresses with Apollo (`RELAY_HARVEST_APOLLO_MAX`, default 10 lookups a run);
- stores everything in the directory.

**Order and limits.** Categories furthest from the target go first, and each run is capped at
`RELAY_HARVEST_MINUTES` (default 45). With Claude, EU search phrases are written in each newsroom language once
per category.

**Where it runs.** On a deployment (when `RELAY_PASSWORD` is set) it runs daily at `RELAY_HARVEST_HOUR_UTC`
(default 02:00). The first run starts shortly after a deploy if today's hasn't run yet. Set `RELAY_HARVEST=off` to
stop it, or `RELAY_HARVEST=on` to run it locally.

**The Journalists page** shows the **Daily research** table: verified US and EU counts per category. Click a count
to see those people with their evidence article. **Run now** starts a run, and you can add or remove categories.
A campaign in a new sector adds its sector automatically. Standard shows the first 50 researched journalists;
set `RELAY_PLAN=pro` to see the whole database.

### Top outlets by sector

Users expect Relay to know the publications that matter in their sector. **Journalists → Top outlets by sector**
lists them for each research category, in the US and in the EU: national and business titles, trade press,
specialist sites, newsletters and broadcasters. Each one is ranked and shows why it matters, a recent story on the
sector, and how many journalists Relay knows there.

**How a sector is mapped** (`src/engine/mediamap.js`):
1. Claude proposes up to 30 outlets that matter most for the sector and region (EU member states only; no UK,
   Swiss or Norwegian outlets; no wires, aggregators or company blogs).
2. Google News is searched for the sector's phrases: the US edition for the US, and 12 EU editions in their own
   languages for the EU. Every outlet that covered the sector in the past year is noted, with sample headlines.
3. Proposed outlets with little coverage get a targeted search on their own site.
4. Claude reviews the outlets found only through coverage. It drops vendors, governments, stock-quote sites,
   press-release sites and outlets outside the region, and rates the rest by importance.

An outlet is **confirmed**, and shown to users, only when it has recent stories on the sector. An outlet found only
through coverage also needs Claude to rate it an important title for the sector (3 or more of 5): minor titles
(rated 2) stay visible to the administrator only, and those rated 1 are dropped. Without Claude, only outlets with a
clear country signal and steady coverage are kept. Ranking combines coverage (log scale), Claude's
order or importance rating, and Relay's catalogue tier. US lists keep up to 35 outlets and EU lists up to 50; an
EU list can be narrowed to one country. The map is stored in `directory/mediamap.json`.

**Every night**, after the daily research, Relay:
- refreshes the 5 sectors mapped longest ago (`RELAY_MEDIAMAP_DAILY`), so each sector is renewed about weekly;
- reads the recent sector stories of top-20 outlets where it knows fewer than 3 reporters on the sector, adding the
  reporters with the story as evidence (`RELAY_TOPOUTLETS_DAILY`, default 150 outlets, at most 30 minutes; an
  outlet is retried after 14 days). Up to 8 stories per outlet come from its feed and its news sitemap; at a trade
  or specialist title (or newsletter) every recent story counts as on the sector. An outlet that gives no reporters
  in two sectors (a paywall or bot blocking) is left alone for a month.

**In campaigns**, reporters at a top outlet for the story's sector rank a little higher. The reason line shows
"top US outlet for cybersecurity (#3)".

**The administrator** sees unconfirmed and hidden outlets too. They can:
- **Hide** an outlet from users, or **Show** one that wasn't confirmed;
- **Reset** an outlet to what the evidence says;
- add an outlet by hand;
- **Map this sector again**, or **Map all sectors now** (in the background, about an hour; it then finds reporters
  at the new top outlets). A run cut short by a restart or deploy carries on two minutes after the server starts
  (at most twice, within a day).

Decisions are kept when a sector is refreshed. API: `GET /api/mediamap` (sectors), `GET
/api/mediamap?sector=&zone=us|eu`, `GET /api/admin/mediamap`, and `POST /api/admin/mediamap/run | research |
decide`.

### Accounts and sign-in

On a deployment (Render sets `RENDER=true`, or set `RELAY_AUTH=on`), everyone signs in. There are two ways:
- **Continue with Google.** Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Create them in Google Cloud Console →
  APIs & Services → Credentials → OAuth client ID → Web application, with the authorized redirect URI
  `https://<your Relay address>/auth/google/callback`. Relay uses state and PKCE, and accepts only verified Google
  emails.
- **Email.** Relay emails a 6-digit code and a one-click link through your email service. Each works once and
  expires after 15 minutes, and an address is locked after 5 wrong codes. The sender is `RELAY_AUTH_FROM`, or
  `sign-in@` on your first verified Resend domain.

**What's private and what's shared.** Each account has its own campaigns, imported contact list, tags and activity
log. Shared across accounts:
- the research database (researched journalists, outlets, daily research);
- do-not-contact opt-outs;
- 30-day pitch history, so no journalist is pitched twice in a month by different users.

On shared journalists, users can **Hide** someone for themselves; only the administrator can **Forget**
(erase) a record for everyone.

**The administrator** is `RELAY_OWNER_EMAIL`, or else the first account created. The campaigns and contact list
from before accounts existed move to that account the first time they sign in. More admins can be listed in
`RELAY_ADMIN_EMAILS`. Admins get an **Admin** tab, and their Journalists tab is the same as everyone else's.

### Product name

The name is one setting: **Admin → System → Product name** (or `RELAY_BRAND_NAME` in Render; the Admin setting
wins). It changes every page, the browser tab and favicon initial, sign-in, test and journalist emails, the
footer on new pitches, and the journalist pages and charter, with no redeploy. Pitches already written keep the
name they were written with. People's own words are never changed (a client called "Relay Robotics" stays as it
is), and neither are internal names such as settings keys. The research crawler follows the name too: it
introduces itself to news sites as `<Name>Bot` (e.g. LedelarkBot) with a link to the About page at
`RELAY_PUBLIC_URL`, and still honours robots.txt rules sites wrote for its earlier name, RelayBot.

Outside the app, a rename also needs: the Google sign-in consent screen's app name (Google Cloud console), the
web address (a custom domain in Render), and optionally the sign-in sender (`RELAY_AUTH_FROM`).

### Your own domain

1. In Render: your service → **Settings → Custom Domains** → add the domain (e.g. `ledelark.com`). Render also
   adds `www` and redirects it. At your registrar, add the records Render shows: a CNAME for `www` to your
   `onrender.com` address, and for the bare domain an ALIAS/ANAME to the same address (or an A record to
   `216.24.57.1` if your registrar has no ALIAS). Remove any AAAA records.
2. In Google Cloud (if Google sign-in is on): add `https://<domain>/auth/google/callback` as a redirect URI and
   `https://<domain>` as a JavaScript origin (keep the old ones).
3. In Render's Environment: set `RELAY_PUBLIC_URL=https://<domain>`.

You can do step 3 before DNS is ready: the app checks every 10 minutes whether the domain reaches it, and only
then switches sign-in, journalist and newsroom links to it and redirects page visits on the old address (API,
webhooks, health checks and tracked links aren't redirected). Admin → System → *Web address* shows where it
stands. The `onrender.com` address keeps working, so links in pitches already sent stay valid.

### Getting started (new users)

New accounts are guided to a first campaign with as little reading as possible:

- **Welcome:** a new account lands on New Campaign with a short welcome and **See an example first**, which
  builds a complete example campaign (a made-up company, clearly labelled, never sent) in one click.
- **One tip per page:** the first visit to New Campaign, Campaigns, each campaign tab, Journalists and
  Opportunities shows a two-sentence tip (what the page is for, and the next action), closed with **Got it**.
  Tips aren't pop-ups and don't block the page. **Show tips again** in the account menu brings them back.
- **Checklist:** four steps, ticked off by what you actually do: build a campaign for your own news, review the
  media list, send yourself a test email (or read the pitches, without an email service), and launch. It
  shows as a card on the Campaigns page and a launcher in the corner of other pages, and disappears when done
  (or when hidden).
- **Admin → Users** shows how far new accounts get (signed up → example → own campaign → media list → test
  email → launched), the median time from sign-up to a first campaign, and each account's time to first campaign.

Seen tips and progress are saved per account (`users/<id>/onboarding.json`). Accounts that already had
campaigns when this arrived start with tips seen and no checklist.

### About page and inquiries

`/about` is a public page for new visitors, and it's also the front page (`/`) for anyone not signed in; signed-in
users get the app there, and Sign in takes them straight in. It explains the problem Relay solves, how it works,
what we promise, and has a form to ask a question. The sign-in page and the account menu link to it.

Inquiries are kept in Admin → **Inquiries** (new ones are also flagged on the Overview), where you can reply by
email and mark them handled. With an email service connected, each one is also emailed to `RELAY_INQUIRY_TO`
(or the administrator), with reply-to set to the visitor so you can answer straight from your inbox. A hidden
field stops simple bots, and each visitor can send at most 5 messages an hour. Relay doesn't email the visitor
automatically, so the form can't be used to send mail to someone else's address.

### The Admin tab

Five sections; press 1–5 to switch.

- **Overview.** **Needs attention** lists what's broken or behind, most serious first, each with a one-click
  action. Examples: a connection that isn't working, research that hasn't run in a day, the categories furthest
  from target. Below that are headline numbers (journalists, with an address, verified, coverage toward the goal,
  users, campaigns, pitches sent and replies in 30 days, do-not-contact), new journalists per day for the last 30
  days (hover for each day, or open it as a table) and the research schedule.
- **Research.** The schedule and **Run now** with live progress, plus the run history. Click a run to see its
  log for each category: outlets, reporters, addresses found, evidence, notes.
- **Coverage.** Every category's verified US and EU count against the goal. Filter by All, Behind or Done, sort
  by biggest gap, A–Z or most verified, and search. **Edit** a category's name and search phrases in place,
  **Remove** one, or **Add** a new one with its phrases. Click a count to see those journalists.
- **Users.** Every account: sign-in method, joined, last active, campaigns, live campaigns, and pitches and
  replies in 30 days.
- **System.** Every connection with its status (Working, Off, Needs attention, Not working), what it means, and
  the exact Render settings that control it. Use **Check connection** to see your email domains. Server memory
  and uptime are shown too.

**Export database** downloads the whole journalist database as CSV. Users never see where addresses came from.

**Limiting sign-ups.** Set `RELAY_ALLOWED_EMAILS` to a comma-separated list of addresses and/or `@domains`.

**Sessions** are 30-day HttpOnly, SameSite=Lax cookies, and only hashes of them are stored. Changes from other
sites are refused. `RELAY_PASSWORD` over HTTP Basic, together with the header `X-Relay-Operator: 1`, gives scripts operator access to
the API, acting as the owner. A password a browser remembered from before sign-in existed doesn't skip sign-in. Links in emails use `RELAY_PUBLIC_URL` (or Render's own address), never the request's Host header.

### Sending email

Pitches go out through Resend, Postmark or SendGrid, from the sender address you set on the campaign's Launch tab.
Replies go to the media contact email. To connect Resend, set `RESEND_API_KEY` in Render's Environment tab (`RELAY_EMAIL_PROVIDER=resend` is only
needed if you set keys for more than one service), then verify your domain in Resend (Domains → add the DNS records it shows).

On a campaign's **Launch** tab, **Send me a test email** sends one real message through the provider, from the
campaign's sender address to the address you choose. A failure says what to fix, for example which domain to
verify. Live launch needs a successful test from the current sender address.

### Automatic reply logging

Without this, journalists' replies go to the media contact's inbox and you log them on the Results tab. With it,
each pitch gets its own reply address (`r-<code>@replies.yourdomain.com`), and for every reply Relay:
- logs it on the right journalist and sorts it (interested, declined, question, not my beat, opt-out, out of
  office), using Claude, or keyword rules without it;
- honours opt-outs and stops follow-ups (an out-of-office doesn't count as a reply, so follow-ups still go);
- forwards it to your inbox, where replying goes straight to the journalist.

Pitches still come from your normal sender address.

Setup:
1. **Resend → Domains:** add a subdomain such as `replies.yourdomain.com`, enable receiving, and add the MX record
   Resend shows at your DNS provider. Your main domain's email is unaffected.
2. **Resend → Webhooks:** add `https://<your Relay address>/webhooks/resend` for the `email.received` event, and
   copy its signing secret (`whsec_…`).
3. **Render → Environment:** set `RELAY_REPLY_DOMAIN=replies.yourdomain.com` and `RESEND_WEBHOOK_SECRET=whsec_…`.
   Optionally set `RELAY_REPLY_FORWARD_TO`; by default replies go to the campaign's media contact, then the sender.

The webhook only accepts requests signed with that secret. The Resend API key needs full access (not sending-only),
because Relay fetches each reply's text through the API.

### Talk it through (voice interview)

Instead of typing, press **Talk it through instead** under the news box. Relay interviews you like a PR
consultant would, one question at a time:
- **Spoken questions:** questions are read aloud, and you can mute them.
- **Spoken answers:** you answer out loud with live captions, or type any answer.
- **Running checklist:** **What Relay has so far** fills in as you talk.
- **Finish:** **Fill in the form** copies everything into the fields for you to check before building.

**With Claude**, the interviewer picks the most useful next question (what's new and why now, the numbers, who it's
for, the spokesperson and a quote in their own words, the date, the website). It asks for something concrete when
an answer is vague, takes details only from what you said, and stops when it has enough, usually 6–10 questions.
**Without Claude**, it asks a fixed set of nine questions.

Voice uses the browser's own speech services: speech-to-text works in Chrome, Edge and Safari, and Firefox falls
back to typing. In Chrome the audio is processed by Google's speech service. Only the text reaches Relay.

**The interviewer's voice** is Bella from ElevenLabs: warm, bright and professional, with an American accent. It
needs `ELEVENLABS_API_KEY` on the server. There is no voice menu and no browser voice: without ElevenLabs the
questions appear as text only. Each spoken line is generated once and cached. The model is `eleven_flash_v2_5`
for low delay, and you can change it with `RELAY_TTS_MODEL`. Operators can pin a different voice with
`RELAY_TTS_VOICE_ID`.

### The New Campaign page

- **Sector (optional, in The basics):** leave it empty and Relay works it out (its guess shows in the box); type one
  (any industry, even one Relay has no words for) and it leads the search.
- **Relay reads this as…:** a live line under the news box shows the topic and sector Relay sees and the phrases it
  will search news for, so you can correct it before building.
- **Website:** press **Read website** and Relay reads your home page plus your about, services and press pages
  (respecting robots.txt, at most 4 pages, cached a day, public sites only). With Claude it fills in, for you
  to check:
  - the About text
  - who it's for
  - the sector
  - up to 6 facts the site states, each with a number that really appears on the site

  Without Claude it fills in the About text from the site's own description. When you build, the site is also
  given to Claude as background for the release and boilerplate, and numbers from it pass the fact check.

### For journalists: trust, control and better data

Relay works for journalists as well as for senders. Journalists who trust it give better feedback, and that keeps
the shared database accurate.

- **Every pitch says it came through Relay.** The footer reads: "Sent by <name> via Relay. Relevant to you? Yes ·
  Not my beat", with a link to the journalist's own page. Each recipient's link is stable and unguessable. The
  footer doesn't count toward the 200-word pitch limit.
- **One-click ratings.**
  - **Yes** is recorded on the campaign; the sender sees the ratings on the Results tab, and Admin shows the share
    rated relevant.
  - **Not my beat** records the campaign's topics as not theirs, so no Relay user pitches them on those again.
    It isn't an opt-out.
- **Their page** (`/j/<link>`, no account needed) shows what Relay holds about them and where each detail came
  from. There they can:
  - set the beats they cover, which replace Relay's guesses;
  - list topics they never want to be pitched on;
  - set a monthly limit (1, 2, 4 or 8; the default is 1 per 30 days across all senders);
  - say whether embargoes and exclusives are fine, and the best time to reach them;
  - leave a note to PR people;
  - pause pitches until a date;
  - record that they've moved outlet or left;
  - stop all pitches, or delete everything Relay holds.
- **Their settings bind every user.** They're applied when the media list is built (the Media list says how many
  reporters were left out at their own request) and again at the moment of sending, so a change made after
  approval still wins. Their note shows to senders on the Media list and journalist card, and tailored pitches
  follow it.
- **`/for-journalists`** explains this. Journalists can ask for their link by email; the form never reveals who is
  in the database.
- **`/charter`** sets out what every Relay pitch promises.

### Opportunities (story radar)

Most companies have real news a few times a year, but stories they could usefully comment on break every day.
Journalists value expert sources and speed (Cision's 2026 State of the Media lists expert access among the three
things they value most). Opportunities turns Relay into an always-on source of earned media:

1. **Say what you comment on, once.** Give your topics, sectors, region, your spokespeople and what each can speak
   to, and anything to stay away from. Relay pre-fills this from your campaigns.
2. **Relay scans the news.** It reads the last two days of Google News and GDELT on your topics, every morning or on
   demand. Coverage of your own organisation is skipped.
3. **Claude picks the stories.** It chooses 0–6 stories where your spokesperson can add something useful. For each it
   gives a fit score, how many hours the story stays fresh, why you're credible, the angle, and a **draft comment**.
   The comment uses only facts from your profile, and you edit and approve it.
4. **Relay finds the reporters.** It takes the reporter who wrote the story from the article's byline, plus reporters
   in the database who covered the topic recently and have a working address.
5. **Pitch to N reporters.** One click creates an **expert commentary** campaign. It sends only pitches, with no
   release, wire, newsroom page or follow-up. The pitches go out now, quote your comment exactly, offer the
   spokesperson today, and are tailored to each reporter. As always, you approve before anything is sent.

Opportunities can be saved for later or dismissed, and pitched ones link to their campaign. The header shows how many
new ones are waiting. Without Claude, Relay lists on-topic stories for you to comment on yourself. Set
`RELAY_RADAR=off` to stop the daily scans.

### Pitches written for each reporter

Relevance is the main reason journalists reject pitches (73–86% in Muck Rack and Cision surveys), and most will
block a sender who keeps pitching off-beat. So before anything goes out, for every reporter on the media list
Relay:
1. **Reads their recent work.** It gathers their latest articles (author pages, research and the article lookups)
   and reads up to three in full, respecting robots.txt. Text is cached for 60 days.
2. **Judges fit honestly.** It gives a 0–100 score (strong, possible or weak), backed by 1–3 points of evidence
   linked to their articles, plus the risk of why they might still pass.
3. **Writes their pitch.** It writes their own subject line, a hook tied to something specific they wrote, the
   story angled for their readers, and what to offer them. That part stays under 90 words and uses only facts
   from your brief. The exclusive or embargo terms, the links and the opt-out line are still generated by code
   and checked by QA.
4. **Holds back weak fits.** They move to **Removed** on the Media list with the reason, and you can restore them
   in one click. Relay never holds back someone you added yourself, or the same person twice, and always keeps at
   least three reporters on the list.

This runs in the background after research, and approval waits until it's done. A **Run a full test** tailors
before it launches. The Media list shows each reporter's fit and angle; each pitch on the Assets tab shows **Why
this reporter**. Without Claude, Relay still scores fit from how many of their recent pieces touch the topic,
and holds back weak fits, but doesn't rewrite the pitch. Set `RELAY_AUTO_TAILOR=0` to turn it off.

### Media area

**Media area** in The basics decides where the media list comes from:

| Choice | What Relay does |
|---|---|
| **Automatic** (default) | Local stories (openings, events, community news) go to press near your city; everything else goes nationwide. |
| **Only outlets based in…** | Type a city, state or region (e.g. California). Searches are limited to that place, and only outlets based there are kept: local papers and TV, business journals, and state trade press such as a state legal newspaper. National outlets are left out even if they cover the place. |
| **Nationwide** | Outlets across the country, wherever they're based. |
| **International** | No country limit. |

How Relay knows where an outlet is based:
- **With Claude:** Claude judges each candidate outlet once per area, and the answer is cached. Claude also suggests
  local outlets for the sector, and those are checked against live news before use.
- **Without Claude:** Relay uses the outlet's name and domain (e.g. California Globe), plus repeated recent coverage
  of the place by outlets that aren't national.

The Media list says how many outlets in the area were found, and how many outside it were left out.

### Any sector

Every new campaign works out which beat its story belongs to, whether that's legal services, defense, consumer goods,
veterinary care or anything else:

- **With Claude** (an `ANTHROPIC_API_KEY` is set), Relay asks Claude for the sector, the phrases reporters on that
  beat use, and the trade publications that cover it. Each publication is checked against live Google News before
  it's used: only ones with recent coverage of the beat are kept, ranked as trade press, and researched for
  journalists. A wrong guess costs nothing.
- **Without Claude**, Relay's own sector vocabulary (legal, insurance, defense, consumer goods, logistics,
  manufacturing, agriculture, construction, plus the tech, health, finance and consumer beats) leads the search,
  and the release's own distinctive words do the rest.

A non-tech product (a law firm's new service, a shampoo bar) is treated as business and trade news, not tech news.
The Media list shows the sector, what was searched and which trade publications were confirmed. Journalists found
are saved under that beat, so the next campaign in the same sector starts with them.

### Choosing journalists for a campaign

A campaign's **Media list** starts with Relay's recommendations, from both your list and research, one per
outlet.

- Untick anyone to remove them; they stay under "Removed" so you can restore them.
- Change a role (Exclusive, Backup, Embargo, Launch) with its dropdown. There is always exactly one exclusive.
- Press **Add journalists** (`A`) to pick from your whole database, ranked by fit for this campaign. Filter by
  tag to add a whole group. People without an address are listed but greyed out until one is found.
- The search box above the list searches this campaign **and** your whole database, by meaning (France finds
  French). Matches not yet in the campaign appear under "Also in your database", each with an **Add** button,
  plus **Add all**.

Your choices are kept when research finishes or recommendations are refreshed. The list locks once the campaign
launches.

Rules: [docs/STANDARDS.md §8](docs/STANDARDS.md).

### Apollo.io (optional)

If you have an Apollo plan with API access, add `APOLLO_API_KEY` (in Render: the service's **Environment** tab).
After its own research, Relay then uses Apollo to fill the gaps:

1. Reporters found by byline whose outlet publishes no address are looked up by name and outlet.
2. Relevant outlets where research found no reporter are searched for editorial staff (reporter, editor,
   correspondent…). This search is free. Only the best-fitting titles are looked up, never sales or marketing
   staff.

Only addresses Apollo marks **verified**, at the outlet's own domain, are used. They show as "via Apollo.io",
and the first pitch tells the reporter their work address came from the Apollo.io business directory.
Looking up an address uses Apollo credits (usually 1 per person found; none if there's no match). Relay
looks up at most `RELAY_APOLLO_MAX_PER_CAMPAIGN` people per campaign (default 15) and shows the credits used
on the Media list. Apollo data stays in your own deployment.

## Plans

| | Standard | Pro |
|---|---|---|
| Your own contact list | ✓ | ✓ |
| Reporters researched per campaign | up to 10 | up to 40 (incl. mastheads and staff pages) |
| Directory reuse in new campaigns | up to 15 reporters | unlimited |
| Directory browsing | first 50 | everything |
| Re-check addresses before live sends | — | ✓ |
| Directory export (CSV) | — | ✓ |

The operator sets the plan with `RELAY_PLAN` (`standard` or `pro`). `RELAY_UPGRADE_URL` is where the Upgrade
button points, for example a Stripe payment link or a sales form. Taking the payment and then setting
`RELAY_PLAN=pro` for that customer's deployment is up to you; Relay has no billing system of its own.

## Configuration (all optional)

| Variable | Effect |
|----------|--------|
| `ANTHROPIC_API_KEY` | Claude writes the assets (structured outputs, model `claude-opus-5-5`, with refusal fallback). Without it, the offline writer is used. A typical campaign costs about $0.20–$0.60 in tokens. |
| `RELAY_MODEL` | Override the Claude model. |
| `RELAY_EMAIL_PROVIDER` = `resend` \| `postmark` \| `sendgrid` with `RESEND_API_KEY` / `POSTMARK_TOKEN` / `SENDGRID_API_KEY` | Real email delivery for live campaigns. |
| `RELAY_TEST_INBOX` | In test mode, also send every pitch to this address only (subject shows the intended recipient). |
| `BLUESKY_HANDLE` + `BLUESKY_APP_PASSWORD`, `MASTODON_URL` + `MASTODON_TOKEN` | Live social posting. |
| `RELAY_SOCIAL_WEBHOOK` | Post LinkedIn/X/Threads through Zapier, Make, n8n or Typefully. |
| `RELAY_PUBLIC_URL` | Your own domain, e.g. `https://ledelark.com`: used for links and redirects once it reaches the app (until then, Render's address). |
| `RELAY_NEWSROOM_DIR` | Mirror the newsroom (HTML, RSS, sitemap, llms.txt) into a static-site folder on live publish. |
| `RELAY_OFFLINE=1` | Skip live media discovery (GDELT + Google News). |
| `NODE_USE_ENV_PROXY=1` | Needed only behind an HTTPS proxy (corporate networks, some cloud sandboxes): Node's built-in fetch ignores `HTTPS_PROXY` without it (Node ≥ 22.21). Without it, discovery silently falls back to the built-in outlet list. |
| `RELAY_PASSWORD` | Password for the app (any username). Required when listening beyond localhost, e.g. `HOST=0.0.0.0`. |
| `RELAY_MAX_EMAILS_PER_HOUR` | Live throttle (default 20). |
| `RELAY_PLAN` | `standard` (default) or `pro` — see Plans. |
| `RELAY_UPGRADE_URL` | Link behind the Upgrade button (payment link or sales form). |
| `RELAY_AUTO_RESEARCH=0` | Don't start journalist research automatically when a campaign is built (the Find journalists button still works). |
| `RELAY_RESEARCH_DELAY_MS` | Pause between requests to the same site during research (default 1000). |
| `APOLLO_API_KEY` | Your Apollo.io API key — fills missing reporter addresses after research (see above). |
| `RELAY_APOLLO_MAX_PER_CAMPAIGN` | Most people Relay looks up in Apollo per campaign (default 15; 0 turns lookups off). |

## Going live

1. Import your journalist contacts (`node cli.js import-contacts list.csv` or Journalists → Import in the UI), and/or let research find them. Columns:
   `name,email,outlet,domain,beats,timezone,recent_article_title,recent_article_url,recent_article_date,tags`.
2. Switch the campaign to live mode. Demo desks drop out and the list is rebuilt from your contacts.
3. Fill the compliance items: sender, postal address, legal basis.
4. Clear all blocking QA issues, including every `[TK]` placeholder, and get the drafted quote approved.
5. Approve, then launch. The server sends due messages every minute: Tue–Thu mornings in each reporter's
   time zone, throttled, with one follow-up. Opt-outs and "not my beat" replies are suppressed automatically.

Wire distribution is an *assisted* channel: Relay prepares the release, the schedule (off the hour), the
service choice and a checklist; you submit it to the wire service you choose.

## Tests

```bash
npm test             # 85 tests, named after the standards they enforce
```

The tests run offline and include a mock Messages API that checks the Claude writing path end to end.

## Layout

```
cli.js, server.js        entry points
src/knowledge/           topic playbooks, channel catalog, outlet database
src/engine/              brief, analysis, strategy, discovery, targeting, QA, campaign orchestration, simulation, report
src/generate/            offline writer, Claude writer, per-target pitch/newsroom/wire composition
src/distribute/          email, social, newsroom, click tracking, compliance gate
public/                  web UI (no build step)
docs/                    research and standards
```
