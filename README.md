# Earlybird

**Catch new jobs within minutes, apply with an honest tailored resume, and track everything.**
A Chrome extension (MV3 side panel) and web dashboard built on Firebase, with **hybrid AI**: Gemini Nano runs on your device first, and Firebase AI Logic falls back to cloud Gemini only when it has to.

Built for #BuildHybridAI 2026 (Web / Chrome).

## Why

Early-career applicants lose on two fronts:

1. **Timing.** Popular roles get hundreds of applicants in the first day. People who apply in the first hours are far more likely to be seen, but nobody can refresh 40 career sites all day.
2. **Trust.** "AI resume" tools pad resumes with skills, metrics and titles the candidate never had. Recruiters catch it, and candidates get burned in interviews.

Earlybird watches companies' **official** job feeds every 2 minutes and emails you the moment a matching role appears. It writes resumes **only from facts you entered**, and every bullet is traceable and checked. It tracks every application, reading your inbox **on-device** so your email never reaches a server.

## Features

| | |
|---|---|
| **Profile & onboarding** | Sign in with Google, then tell Earlybird the roles you want, your level, locations and skills. Upload your **resume PDF** (read in the browser, never uploaded) or **import GitHub repos**; both become structured Vault records. The profile drives what the radar matches. |
| **Job Radar** | Add any number of companies by **typing their names** (Earlybird finds the official Greenhouse, Ashby or Lever board, skipping abandoned ones) or pasting career URLs, or importing open tabs. Earlybird detects the applicant tracking system (Greenhouse, Lever, Ashby, Workday; also embedded boards found in a careers page's HTML) and uses its public feed. Sites without a feed get an **AI page scan** that can only pick links that exist on the page. A Cloud Function polls every 2 minutes and emails new matches with minutes since posting, the official apply link, a deep link, **your match %, the projects to use and the skills you are missing**. Radar cards show the same fit. |
| **Honest resume tailoring** | The **Project Vault** stores your experience as structured records. For a job: JD skills are extracted, **each record is scored in its own call**, ranking happens **in code**, and bullets are written from numbered source lines. Every bullet carries `source_record_id`. A **verification pass** (deterministic checks plus an AI fact-check against the exact source line) flags any invented number, date, technology or employer. Flagged bullets are kept out of the PDF until you fix them. A **gap report** lists missing JD skills with questions ("Did your Telemetry dashboard project use PostgreSQL?"); answering yes adds the skill to that record as evidence. |
| **Tracker** | Statuses Found → Applied → Assessment → Interview → Offer / Rejected, with full history. Clicking **Apply** from the radar opens the official page, then asks "Did you submit?" and marks the card Applied. |
| **Gmail, on-device** | With `gmail.readonly` via `chrome.identity`, application emails are classified **only on device** (Gemini Nano with `ONLY_ON_DEVICE`, plus a rule fallback) as applied / rejection / interview / assessment / offer, and the matching card is updated. Automatic updates never move a card backwards. Only the status change is stored; neither subject nor body is saved. |
| **Insights** | Funnel, response rate, median time to first reply, **minutes from posting to applying**, applications per week, a per-company table, and applications with no reply in 14+ days. |
| **Ask your job search** | Chat using Gemini **function calling** with `getApplications`, `getNewJobs`, `getJobFit`, `getGaps`, `getStats` and `updateStatus`. Status changes require an in-app confirmation. |

## How hybrid AI is used

All on-device-capable AI goes through one wrapper, [`app/src/ai/hybrid.ts`](app/src/ai/hybrid.ts):

```ts
getGenerativeModel(getAI(app, { backend: new GoogleAIBackend(), useLimitedUseAppCheckTokens: true }), {
  mode: privateMode ? InferenceMode.ONLY_ON_DEVICE : InferenceMode.PREFER_ON_DEVICE,
  onDeviceParams: {
    createOptions: { expectedInputs: [{ type: "text", languages: ["en"] }], initialPrompts: [{ role: "system", ... }] },
    promptOptions: { responseConstraint: jsonSchema },   // Gemini Nano structured output
  },
  inCloudParams: {
    model: remoteConfig("cloud_model"),                    // gemini-3.5-flash-lite
    generationConfig: { responseMimeType: "application/json", responseJsonSchema: jsonSchema },
  },
});
```

- **One JSON Schema per task** constrains both Gemini Nano (`responseConstraint`) and cloud Gemini (`responseJsonSchema`), so results have the same shape wherever they ran.
- **Every AI result shows an "On-device / Cloud" badge with latency**, read from `response.inferenceSource`.
- **The pipeline is designed for Nano's limits.** On-device is single-turn with about 9k tokens of context, so tailoring is split into many small single-purpose prompts (score one record, rewrite one record, verify one bullet). Each fits on-device and stays fast in the cloud.
- **Private mode** switches every call to `ONLY_ON_DEVICE`; calls fail rather than reach the cloud.

| Task | Where it runs | Why |
|---|---|---|
| Extract JD skills, score records, write bullets, verify bullets, gap questions, Vault import, careers-page scan | **On-device first**, cloud fallback | Private by default, free, fast; cloud keeps it working on any machine |
| Classify Gmail emails | **On-device only** (`ONLY_ON_DEVICE`), rule fallback | Email content must never leave the device |
| Ask (function calling) | **Cloud only**, badged "Cloud" | Gemini Nano does not support tools; turned off in Private mode |

## How scanning and matching work

**Scanning.** Each company's official source is read every 2 minutes:
- Public job-board APIs: Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Recruitee, Workable and Personio. Add a company by name and Earlybird finds its board.
- Company careers pages without a job system: schema.org `JobPosting` data on the page or on the job pages it links to (only new links are opened).
- Conditional requests (ETag), so an unchanged feed costs a 304 instead of a full download.

**Reading each posting** ([`shared/src/posting.ts`](shared/src/posting.ts)). Required vs. nice-to-have skills, minimum years, degree, level, visa sponsorship, remote/hybrid/on-site and salary. Rules do this everywhere for free. On the server, **Gemini reads each new posting once** (cached, shared by every user following that company), and every skill it returns must appear in the posting text.

**Matching** ([`shared/src/fit.ts`](shared/src/fit.ts)):

| Signal | How |
|---|---|
| Role | Title must match a target role **or a synonym** (SDE, Member of Technical Staff, Backend Developer, ...); seniority and "never show" words exclude titles |
| Skills | Required skills count double, nice-to-have once; a **related skill** (MySQL for PostgreSQL) earns half credit |
| Experience | Years from your Vault's experience records (overlaps merged) vs. the posting's minimum |
| Level | Intern / entry / mid / senior posting vs. your level |
| Sponsorship | If you need it and the posting says it doesn't sponsor, the job is flagged and never emailed |
| Similar work | Gemini embeddings compare each Vault record to the posting, so related work without shared keywords still counts |
| Feedback | "Not interested" with a reason; role/level reasons hide those title words from then on |

Cards and emails explain the score: strong areas (with the project that proves each), close matches, what you're lacking, what needs proof, and which projects to put on your resume.

## Backend for many users

[`functions/src`](functions/src) is built so cost and work grow with **job boards and new postings**, not with users × companies:

- **Shared feeds.** Each job board or careers page is one `feeds/{id}` document, however many users follow it. Every 2 minutes the poller reads only the feeds that are due (oldest first, capped per run), fetches each once (with ETags, so unchanged boards cost a 304), and diffs it against that board's seen postings.
- **Fan-out only on news.** Followers are looked up (collection-group query on `companies.feedId`) only when a board has a genuinely new posting. AI reads that posting once for everyone.
- **One run at a time.** A Firestore lease lock prevents overlapping runs, so nobody gets duplicate emails. Broken boards back off (2 → 60 min); boards that 404 three times are checked daily.
- **One email per user per run**, sorted by fit, capped at 15 jobs with a link to the rest; sent only to the account's **Google-verified** address (rules and server both enforce it), with a **one-click unsubscribe** link and `List-Unsubscribe` header.
- **Limits and hygiene.** Up to 150 companies per account; a daily job deletes old mail-queue docs, stale AI cache and feeds nobody follows; deleting an account deletes all of its data.
- **New follows** are linked to their shared feed by `onCompanyAdded`, which also stores that user's current matching roles right away (no email for those).

## Honesty guarantees (in code, not just in the prompt)

[`shared/src/honesty.ts`](shared/src/honesty.ts) (unit tested):
- A skill is **evidenced** only if it appears in the record's stack or text (with aliases such as Postgres ↔ PostgreSQL and k8s ↔ Kubernetes).
- **Ranking happens in code**: 55% model relevance and 45% evidenced skill coverage, so the model can't promote a record that lacks the skills.
- **Employers, titles and dates are copied from records by code**; the model never writes them.
- `verifyBullet` flags numbers, years and technologies not present in the source record, and employers that belong to a different record.
- Vault import keeps only lines grounded in your pasted text (word overlap of at least 70%).
- The page scan can only return **numbered links found on the page**, so it cannot invent a URL.

## Architecture

```mermaid
flowchart LR
  subgraph Chrome["Chrome (user's device)"]
    SP["Side panel (React)"] -- "Prompt API" --> Nano["Gemini Nano"]
    SP -- "gmail.readonly" --> Gmail[(Gmail API)]
    SP -- "public feeds" --> ATS[(Greenhouse · Lever · Ashby · Workday)]
  end
  Web["Web dashboard (Hosting)"]
  SP & Web -- "Auth · App Check" --> FS[(Firestore, per-user rules)]
  SP & Web -- "AI Logic cloud fallback, function calling" --> Gemini["Gemini (cloud)"]
  SP & Web --> RC["Remote Config: models, prompts, filters"]
  CF["Cloud Function pollRadar (every 2 min)"] --> ATS
  CF --> FS
  CF -- "mail docs" --> TE["Trigger Email extension"] --> Inbox["User inbox"]
```

| Firebase product | Purpose |
|---|---|
| **AI Logic** (hybrid) | Every AI feature; on-device first, cloud fallback; function calling for Ask |
| **App Check** | Protects AI Logic and Firestore. reCAPTCHA Enterprise on the web; debug provider in the extension (reCAPTCHA can't run on `chrome-extension://`) |
| **Authentication** | Google sign-in: `chrome.identity` → `signInWithCredential` in MV3, popup on the web |
| **Firestore** | Per-user data under `users/{uid}/…` with schema-validating, owner-only rules ([`firestore.rules`](firestore.rules)) |
| **Remote Config** | Model names, prompt overrides, default radar filters (client template + server template used by the poller) |
| **Cloud Functions** | `pollRadar` (every 2 min) and `onCompanyAdded` (instant baseline) in [`functions/src/index.ts`](functions/src/index.ts) |
| **Hosting** | The web dashboard and email deep links (`/open?job=…`, handed to the extension when installed) |
| **Trigger Email** | New-job alert emails from the `mail` collection |

**Repo layout**
- `shared/`: pure TypeScript used by both the app and Cloud Functions (ATS adapters, poll planning, honesty checks, email rules, metrics), plus tests on saved real feed JSON.
- `app/`: one React + Vite codebase built twice, `--mode extension` (MV3 side panel) and `--mode web` (dashboard).
- `functions/`: Cloud Functions, bundled with esbuild (includes `shared/`).

## Setup

Requirements: Node 20+, Chrome 139+ (for on-device AI), a Firebase project on the **Blaze** plan (needed for scheduled functions and Trigger Email).

1. **Firebase project.** Add a **Web app**, enable **Authentication → Google**, create **Firestore**, then provision AI Logic:
   ```bash
   npx -y firebase-tools@latest login
   npx -y firebase-tools@latest use --add          # pick your project
   npx -y firebase-tools@latest init ailogic       # enables the Gemini Developer API
   ```
2. **Config.** `cp app/.env.example app/.env.local` and fill in the web app config (this file is gitignored).
3. **Install and test:** `npm install && npm --prefix functions install && npm test`
4. **App Check.**
   - Web: register the app with **reCAPTCHA Enterprise** and set `VITE_RECAPTCHA_ENTERPRISE_SITE_KEY`.
   - Extension and local dev: run once, copy the *App Check debug token* printed in DevTools, and register it under *App Check → Apps → Manage debug tokens*. Optionally pin it in `VITE_APPCHECK_DEBUG_TOKEN`.
   - Then enforce App Check for AI Logic and Firestore.
5. **Extension OAuth.**
   - Run `npm run build:ext`, open `chrome://extensions` → Developer mode → **Load unpacked** → `app/dist-ext`, and copy the extension ID.
   - In Google Cloud console → APIs & Services, enable the **Gmail API**.
   - Create an **OAuth client ID** of type *Chrome Extension* with that ID. Add your Google account as a test user on the consent screen (`gmail.readonly` is a restricted scope).
   - Set `VITE_EXTENSION_OAUTH_CLIENT_ID` and `VITE_EXTENSION_ID`, then rebuild.
6. **Trigger Email.**
   ```bash
   npx firebase-tools ext:install firebase/firestore-send-email
   ```
   Use `mail` as the collection and give it your SMTP connection (for example, a Gmail app password). It is added to `firebase.json` / `extensions/`.
7. **Deploy.**
   ```bash
   echo "DASHBOARD_URL=https://<project>.web.app" > functions/.env   # used in email links (gitignored)
   npx firebase-tools deploy --only hosting,functions,firestore,remoteconfig
   ```
8. **On-device AI.** Enable `chrome://flags/#prompt-api-for-gemini-nano` and `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input`, relaunch Chrome, then open **Settings → Download Gemini Nano** in Earlybird.

## Try it in two minutes

1. Sign in, open **Settings → Load demo data**. This adds a fictional candidate's Vault, a tracker history and three real public boards (Waymo, Palantir, OpenAI).
2. **Radar**: switch to *All open matches*, click **Apply ↗** on a role, then *Yes, mark Applied*, and check the Tracker.
3. **Resume**: pick a radar job, click **Tailor resume**, and watch each step's On-device / Cloud badge. Hover bullets to see their source line, fix any flagged ones, answer a gap question, then **Export PDF**.
4. **Insights** shows the funnel, response rate and speed-to-apply. **Ask** with "Which roles fit me best right now?"
5. Extension only: **Tracker → Connect Gmail** to classify application emails on-device.

## Development

```bash
npm test                     # shared logic: adapters, poll planning, honesty, email, metrics
npm -w app run dev           # dashboard at http://localhost:5173
npm run build:ext            # extension in app/dist-ext (reload in chrome://extensions)
npm --prefix functions run build
```

## License

[Apache 2.0](LICENSE)
