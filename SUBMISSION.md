# Earlybird: Devpost submission text

**Tagline:** Catch new jobs within minutes, apply with an honest tailored resume, and track everything, with AI that runs on your device first.

**Platform:** Web (Chrome): a Chrome extension (MV3 side panel) and a web dashboard on Firebase Hosting, sharing one codebase.

## Inspiration

Early-career job seekers lose twice. Popular roles get flooded within a day, so applying early matters, but nobody can refresh 40 career sites all day. And "AI resume" tools fix weak resumes by inventing skills and metrics, which recruiters catch and interviews expose. We wanted an assistant that is **fast** about timing and **strict** about the truth, and that respects the most private data in a job search: your inbox.

## What it does

- **Profile in two minutes.** Sign in with Google, set target roles, level, locations and skills, then upload a resume PDF or import GitHub repos. Both become structured Vault records.
- **Job Radar.** Type company names (Earlybird finds the official job board) or paste any number of career URLs, or import your open tabs. Earlybird detects each company's applicant tracking system (Greenhouse, Lever, Ashby, Workday, or an embedded board found in the careers page HTML) and reads its **official public feed**. A Cloud Function polls every 2 minutes and emails you new matches with the role, the minutes since posting, the official apply link, a deep link into the app, and a job-fit summary: your match %, which of your projects to use, and the skills you are missing. Sites with no feed get an AI page scan that can only choose links that actually exist on the page.
- **Matching that explains itself.** Every posting is read into required vs. nice-to-have skills, years, level, sponsorship and salary (Gemini on the server, once per posting, grounded in the text; rules as fallback). The fit score weights required skills double, gives half credit for related skills, checks experience years and level from your Vault, blocks postings that won't sponsor if you need it, and uses embeddings to spot similar work. Alert emails list your strong areas (with proof), what you're lacking, and which projects to use. "Not interested" feedback tunes future matches.
- **Honest resume tailoring.** Your Project Vault holds your real experience as structured records.
  - For each job, Earlybird extracts the JD skills, scores every record in its own AI call, and ranks the records in code.
  - It writes bullets from numbered source lines. Every bullet carries its `source_record_id`.
  - A verification pass flags any number, date, technology or employer that isn't in the source. Flagged bullets stay out of the PDF.
  - A gap report asks about missing skills ("Did your Telemetry dashboard project use PostgreSQL?") instead of assuming.
- **Tracker + Gmail, on-device.** Statuses run Found → Applied → Assessment → Interview → Offer / Rejected. Clicking Apply from the radar marks a card Applied after you confirm. Gmail emails are classified **on-device** by Gemini Nano and update the matching card. Email content never leaves the computer.
- **Insights + Ask.**
  - The dashboard shows the funnel, response rate, time to first reply, applications with no reply in 14+ days, and how many minutes after posting you applied.
  - The "Ask your job search" chat uses Gemini function calling over your own data, for example "Which roles fit me?" or "Who hasn't replied?". Any write asks you first.

## How we used Firebase AI Logic

One hybrid wrapper powers every on-device-capable feature. It uses `getGenerativeModel` with `InferenceMode.PREFER_ON_DEVICE` (or `ONLY_ON_DEVICE` in Private mode) and `onDeviceParams` / `inCloudParams`.

- **The same JSON Schema** constrains Gemini Nano (`promptOptions.responseConstraint`) and cloud Gemini (`responseJsonSchema`), so the app gets identical structured output wherever inference ran.
- **Every AI result shows an On-device / Cloud badge with latency**, read from `response.inferenceSource`.
- **Each task gets the inference mode that fits it:**
  - *On-device first:* JD skill extraction, per-record scoring, bullet writing, claim verification, gap questions, resume import, careers-page scanning.
  - *On-device only:* Gmail classification, which uses `ONLY_ON_DEVICE` with a rule fallback because email must never leave the device.
  - *Cloud only, labeled:* the function-calling chat, because Nano has no tool support. It is disabled in Private mode.
- **The pipeline is designed around Nano's limits.** Nano is single-turn with roughly 9k tokens of context, so tailoring is many small, single-purpose prompts (one record, one bullet at a time). Each fits on-device and is cheap and fast in the cloud.
- **Server-side Gemini in Cloud Functions:** the poller reads each new posting once with structured output (cached and shared across users, every skill grounded in the posting text) and embeds postings and Vault records for meaning-based matching. Rules take over if AI is unavailable.
- **Other Firebase products:**
  - *App Check* with limited-use tokens on AI Logic: reCAPTCHA Enterprise on the web, the debug provider in the extension.
  - *Authentication:* `chrome.identity` → `signInWithCredential` in MV3.
  - *Firestore* with owner-only, schema-validating rules.
  - *Remote Config:* model names, prompt overrides, default filters; also read server-side by the poller.
  - *Cloud Functions:* the 2-minute poller and the instant baseline on add.
  - *Hosting* and *Trigger Email*.

## How we built it

TypeScript throughout: React + Vite for the app, built twice (extension and web), and Cloud Functions bundled with esbuild. All core logic lives in a shared, framework-free package with unit tests:
- ATS adapters, tested against saved real feed JSON
- poll planning
- the honesty checks
- email rules
- metrics

The Cloud Function and the extension's "Check now" call the same poll function, so they can't drift apart.

## Challenges

- **Making Nano useful, not decorative.** Long all-in-one prompts don't fit on-device, so we decomposed tailoring into steps that each fit. Ranking, selection, and copying employers, titles and dates are done in code, so correctness doesn't depend on model size.
- **Honesty you can check.** Prompts alone don't stop invention, so claims are verified twice: deterministic checks (numbers, years, technologies, other employers) plus an AI fact-check against the exact source line.
- **Polling without false alarms.** A company's first poll is a baseline, seen IDs accumulate across polls, and partial feeds (Workday rate limits) never re-alert old jobs.
- **MV3 constraints.** No remote code, no auth popups, and no reCAPTCHA on `chrome-extension://`, so we use the web-extension Auth build and App Check's debug provider.

## What we learned

Hybrid works best when you design for the smallest model first. Small, schema-constrained prompts plus deterministic code produced results we trust from Nano and from the cloud, and the badge makes the trade-off visible to users.

## What's next

Chrome Web Store release with production App Check, more ATS adapters (SmartRecruiters, Workable), interview-prep notes generated from the Vault, and Android once Gemini Nano hybrid is available there.

---

## Judging criteria: how Earlybird addresses each

### Technological Implementation

*How well is it built, and how effectively does it use Firebase AI Logic hybrid inference?*

- **Hybrid inference drives the product, not a single demo call.** Seven AI tasks run on-device first. One task is forced on-device (Gmail). One is cloud-only and labeled as such (function calling), each because of a stated constraint. Mode selection follows the documented `InferenceMode` options, and Private mode flips everything to `ONLY_ON_DEVICE`.
- **Structured output is the same on both paths.** One JSON Schema drives `responseConstraint` on-device and `responseJsonSchema` in the cloud.
- **Inference source is observable.** Every result reads `inferenceSource` and shows its badge and latency, and the resume pipeline summarizes "N AI calls · M on-device".
- **Engineering quality:**
  - Unit tests for the ATS adapters (on saved real feeds), poll planning, honesty checks, email classification and matching, and metrics.
  - A shared core used by both the Cloud Function and the client.
  - Transactional status updates, schema-validating Firestore rules, and App Check with limited-use tokens on AI Logic.
  - The extension follows MV3 rules: no remote code, the web-extension Auth build, and a minimal service worker.
- **Firebase products used together:** AI Logic, App Check, Auth, Firestore, Remote Config (client and server templates), Cloud Functions (scheduled and Firestore-triggered), Hosting, and Trigger Email.

### Design

*Is it a complete, coherent product experience, not just a technical proof of concept?*

- **One end-to-end loop:** find (Radar alert email) → decide (job fit, tailored resume) → apply (official link, one-click "mark Applied") → follow up (on-device Gmail updates, stale reminders) → learn (Insights, Ask).
- **Two surfaces, one codebase.** The side panel works next to the job page you're on, and the web dashboard shows the bigger picture. Email deep links hand off to the extension when it's installed.
- **Built for real use.** Every list has empty, loading and error states. Destructive actions ask for confirmation. Demo data lets anyone try it in two minutes, and "Delete all my data" is one click.
- **Transparency is part of the UI:** On-device / Cloud badges, the "How this resume was made" step list, source lines on hover, flagged claims with fixes, and the tools the chat used under each answer.

### Potential Impact

*A credible, specific case for solving a real problem for a real audience?*

- **Audience:** students and early-career engineers applying to dozens of companies, the group most affected by fast-filling postings and most tempted by resume inflation.
- **Problem 1, timing.** Earlybird watches official feeds every 2 minutes and measures it: Insights reports the median minutes from posting to applying and how many applications were sent within 60 minutes.
- **Problem 2, trust.** Every bullet traces to a Vault record, invented metrics, technologies and employers are flagged and excluded, and gaps become honest questions. Candidates can defend every line in an interview.
- **Problem 3, privacy and tracking overhead.** Applications update themselves from email, while email content never leaves the device.
- **Cost and reach.** On-device inference is free and works offline for the per-record steps, and the cloud fallback keeps it working on machines without Nano.

### Quality of the Idea

*A creative, non-obvious use of Firebase AI Logic, with genuine understanding of the problem space?*

- **Hybrid matched to data sensitivity.** The most sensitive data (email) is on-device only, everyday tailoring prefers on-device, and only the tool-using chat goes to the cloud. Each choice is explained to the user, not hidden.
- **Honesty as an architecture, not a prompt.** AI proposes, and code verifies against user-owned facts. That turns a known failure of AI resume tools into the product's main feature.
- **Problem-space details that matter in practice:**
  - It uses the official ATS APIs that companies themselves publish, not scraping job aggregators. Links always go to the company's own application page.
  - First polls are baselines, so users aren't spammed with old jobs.
  - Workday's day-level posting dates are excluded from the speed metric to keep it honest.
  - Automated email updates can never move a card backwards (a late "thanks for applying" can't undo an interview).
