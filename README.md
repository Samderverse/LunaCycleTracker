# Luna Daily v3.1.0

A private, mobile-first period and cycle tracker for one person's personal use.

## What is included

- Installable Progressive Web App for iPhone Home Screen
- Offline app shell after the first successful load
- Local IndexedDB storage with localStorage fallback
- Period and spotting logging
- Symptoms, mood, energy, sleep, medication and notes
- Optional cervical-fluid, sexual-activity, pregnancy-test and ovulation-test tracking
- Monthly calendar with logged periods, the next three predicted periods, optional fertile-window and ovulation estimates, and swipe between months
- Next-period estimates from the middle value of your last six cycles, with a likely range based on how much your cycles actually vary, trend notes, and a "Why this date?" explanation
- A summary of your pattern (usual length, consistency, trend), and the option to leave unusual cycles out of estimates
- One-tap "Period started", today's flow and "Period has ended" on Today
- Menstrual, follicular, estimated ovulation and luteal phase display
- Optional estimated fertile window with safety wording
- Personal cycle and symptom insights, with your usual cycle range highlighted
- Dark, light and device themes
- Privacy curtain in the app switcher
- Plain or password-encrypted backups using PBKDF2 and AES-GCM
- Restore and delete-all controls
- No accounts, analytics, advertising, database or third-party runtime services


## Install on iPhone

1. Open the GitHub Pages address in **Safari**.
2. Tap **Share**.
3. Choose **Add to Home Screen**.
4. Leave **Open as Web App** enabled.
5. Open Luna Daily from the new Home Screen icon before entering real data.

## Updating later

Upload replacement files with the same names to the same repository and commit them. GitHub Pages will redeploy automatically. The app data is stored separately on the iPhone, but creating an encrypted backup before any update is recommended.

## Run locally for development

Service workers require a web server rather than opening `index.html` directly:

```bash
python -m http.server 8000
```

Then open `http://localhost:8000`.

## Important limitations

- Cycle phases, ovulation timing, fertile windows and future period dates are calendar estimates.
- Do not use the fertile-window estimate as the only method of contraception.
- The tracker does not diagnose conditions or confirm ovulation or pregnancy.
- Deleting the Home Screen web app or clearing Safari website data may remove local entries.
- Keep an encrypted backup somewhere private.


## Smart in-app reminders

Luna Daily can show private reminders when the app is opened. These are calculated locally and are not push notifications. They include daily check-ins, optional fertile-window estimates, backup reminders, end-of-cycle summaries, personal symptom patterns, and app-update notices. Each type can be switched on or off in Settings. The period-due estimate is shown in the main card on Today rather than as a separate reminder.
