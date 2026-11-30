import type { ReactNode } from "react";
import { APP_NAME } from "../config";
import { Wordmark } from "./Logo";

const UPDATED = "November 30, 2026";
const CONTACT = (import.meta.env.VITE_CONTACT_EMAIL as string | undefined) || "";

function contactLine() {
  return CONTACT ? (
    <>
      email <a href={`mailto:${CONTACT}`}>{CONTACT}</a>
    </>
  ) : (
    <>open an issue on the project's GitHub repository</>
  );
}

function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="legal">
      <a className="legal__brand" href="/">
        <Wordmark size={22} />
      </a>
      <h1>{title}</h1>
      <p className="muted small">Last updated {UPDATED}</p>
      {children}
      <p className="legal__foot small muted">
        <a href="/privacy">Privacy Policy</a> · <a href="/terms">Terms of Use</a> · <a href="/">Back to {APP_NAME}</a>
      </p>
    </main>
  );
}

export function Privacy() {
  return (
    <LegalPage title="Privacy Policy">
      <p>
        {APP_NAME} helps you find new job postings, tailor your resume and track applications. This page explains what it stores,
        where, and how to delete it.
      </p>

      <h2>What we store</h2>
      <ul>
        <li>Your first and last name, email address and date of birth, which you give when you create an account. Your date of birth is used only to confirm you're old enough to use {APP_NAME}.</li>
        <li>Your password is handled by Firebase Authentication (Google). We never see or store it.</li>
        <li>When you accepted the Terms of Use and this Privacy Policy, and which version.</li>
        <li>What you enter: target roles, level, locations, skills, work-authorization preference, resume header, and the jobs, projects and education in your Experience.</li>
        <li>The companies you follow, the job postings that matched, your applications and their status history, resumes you generate, and the reasons you give when you dismiss a job.</li>
      </ul>
      <p>
        This is stored in Google Cloud Firestore (United States) under your account. Security rules allow only your signed-in account to
        read or change it.
      </p>

      <h2>Resume files and GitHub</h2>
      <p>
        A resume PDF you upload is read in your browser; the file itself is not uploaded. The extracted text is turned into Experience entries
        that you review before saving. GitHub import reads only public repository information (name, description, languages, topics,
        README) from GitHub's public API.
      </p>

      <h2>AI processing</h2>
      <ul>
        <li>When your browser supports it, AI features run on your device with Gemini Nano and nothing is sent for them.</li>
        <li>Otherwise the request (for example, a job description and the Experience entry being matched) is sent to Google's Gemini API through Firebase AI Logic. Every result shows whether it ran on your device or in the cloud.</li>
        <li>Our server uses Gemini to read public job postings and to compare them with your Experience, so alerts can show your fit and include a resume built from your own entries.</li>
        <li>Private mode (in Settings) keeps every AI request on your device.</li>
      </ul>

      <h2>Gmail (Chrome extension only, optional)</h2>
      <p>
        If you connect Gmail, the extension asks for read-only access and reads recent application emails on your device to update your
        tracker. Emails are classified on your device; their subject and body are never sent to our servers or stored. We store only the
        resulting status change and the message IDs already processed, so the same email isn't read twice. You can disconnect at any time
        in your Google Account settings.
      </p>
      <p>
        {APP_NAME}'s use and transfer of information received from Google APIs adheres to the{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noreferrer">
          Google API Services User Data Policy
        </a>
        , including the Limited Use requirements.
      </p>

      <h2>Auto-apply (optional, off by default)</h2>
      <p>
        If you turn on auto-apply, you also store answers for application forms (such as phone, links, location, work authorization and, only
        if you choose to, voluntary self-identification answers). These are kept in a private part of your account. When a new job matches,
        the Chrome extension submits the employer's application form from your browser, which sends your name, email, those answers, a
        resume built from your Experience and AI-written answers based only on your Experience to that employer's hiring system (Greenhouse,
        Lever or Ashby). Their handling of it is governed by the employer's privacy policy. We keep a log of each attempt, including any
        AI-written answers, so you can see exactly what was sent. Turning auto-apply off stops it immediately.
      </p>

      <h2>Emails we send</h2>
      <p>
        Job alerts go only to your account's email address, after you confirm it, and are delivered through our email provider (Resend). We also send account emails (address confirmation and password reset) through Firebase Authentication. Every alert has a
        one-click unsubscribe link, and you can turn alerts off in your profile.
      </p>

      <h2>What we don't do</h2>
      <p>We don't sell your data, show ads, use third-party analytics or tracking, or share your data except with the service providers named above.</p>

      <h2>Keeping and deleting data</h2>
      <ul>
        <li>Your data stays until you delete it. Settings → <strong>Delete all my data</strong> removes it; <strong>Delete my account</strong> removes the account and everything stored for it.</li>
        <li>Records of sent alert emails are deleted after 7 days. Cached AI readings of public job postings are deleted after 45 days.</li>
      </ul>

      <h2>Age</h2>
      <p>You must be at least 16 to create an account.</p>

      <h2>Changes and contact</h2>
      <p>
        If this policy changes, the date above changes and significant changes are shown in the app. Questions or requests: {contactLine()}.
      </p>
    </LegalPage>
  );
}

export function Terms() {
  return (
    <LegalPage title="Terms of Use">
      <p>By creating an account or using {APP_NAME} you agree to these terms. You must be at least 16.</p>

      <h2>The service</h2>
      <p>
        {APP_NAME} is free and provided as-is. It started as a hackathon project and may change or stop. It reads public job boards and
        companies' careers pages and links you to the official application pages. It applies on your behalf only if you turn on auto-apply.
      </p>

      <h2>Your account</h2>
      <p>Keep your password private and give accurate details when you sign up. You can delete your account at any time in Settings.</p>

      <h2>Your content</h2>
      <p>
        You own what you enter. You're responsible for making sure your resume and applications are accurate. {APP_NAME} flags claims it
        can't trace to your Experience, but you should review everything before you send it.
      </p>

      <h2>Auto-apply</h2>
      <p>
        Auto-apply is optional and off until you turn it on and confirm you authorize it. When on, {APP_NAME} submits applications in your name
        to jobs that match your profile, up to your daily limit, using your saved answers, your Experience and AI-written answers based only on
        them. You're responsible for the applications sent, so keep your answers and Experience accurate. {APP_NAME} never solves or bypasses
        CAPTCHAs and stops instead of guessing when it can't answer a question truthfully. Some employers don't allow automated applications;
        you can turn auto-apply off at any time.
      </p>

      <h2>Job postings and AI</h2>
      <p>
        Postings belong to the companies that publish them. Alerts can be delayed or missed, and AI output (fit scores, skill readings, resume
        wording) can be wrong. Check the official posting before relying on it.
      </p>

      <h2>Fair use</h2>
      <p>
        Don't use {APP_NAME} to overload job boards or other services, to access other people's data, or to send email to people who didn't
        ask for it. Accounts are limited to 150 followed companies. We may suspend accounts that break these terms.
      </p>

      <h2>No warranty</h2>
      <p>
        To the extent the law allows, {APP_NAME} is provided without warranties of any kind, and we're not liable for indirect or consequential
        losses, such as a missed opportunity, arising from its use.
      </p>

      <h2>Contact</h2>
      <p>Questions: {contactLine()}.</p>
    </LegalPage>
  );
}
