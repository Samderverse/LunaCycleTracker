# Luna Daily v3.1.0 — Test report

Tested on 26 December 2026 in the build environment.

## Automated checks completed

- JavaScript syntax validation with Node.js.
- 42 core logic tests: the 30 from 3.0.0, plus 12 new tests covering alternating 28/30 day cycles giving a 28–30 day range, one long cycle barely moving the estimate, lengthening and shortening trends, ordinary variation not being reported as a trend, the pattern summary, leaving a cycle out, marked period ends (not joining later bleeding, making a period complete), quick logging keeping the rest of an entry, individual reminder switches, and older settings keeping all reminders on.
- Static PWA audit passes.
- Headless Chromium at iPhone size, dark and light: upgrading stored 3.0.0 data (update notice, summary with trend), "Why this date?", leaving a cycle out from Insights and the summary updating, reminder switches hiding the check-in, "Period started today" with the early-cycle check, one-tap flow, "Period has ended", and the alternating-cycle summary and range. No console errors.

## Remaining real-device check

On the installed iPhone app after GitHub Pages updates: confirm the 3.1.0 notice appears and entries are intact; open "Why this date?"; and try the quick period buttons on the next period.
