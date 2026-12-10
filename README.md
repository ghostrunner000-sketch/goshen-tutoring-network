# Goshen Tutoring Network

A static tutoring portal for the Goshen Tutoring Network. Students sign in with
Google, request a tutor by subject/day/period, and tutors accept the requests
that match their availability. Admins manage requests, tutor listings and
account approvals.

- Frontend: plain HTML/CSS/JS on GitHub Pages (`index.html`, `app.js`, `firebase-config.js`).
- Backend: Firebase Authentication (Google) + Firestore, free Spark plan.
- Security: `firestore.rules` (publish it in the Firebase console).

Tutors see every open request and can filter the list by subject, day, period, or
their own availability; students only see their own requests. Tutors also edit
their own listing (subjects, days, periods, topic tags) from the **My tutor
profile** tab, and the change is shared with every account instantly.

## Deploy

Push to `main`. GitHub Pages publishes from the repository root.

## First-time setup

See **`SETUP.md`** for the Firebase project, Google sign-in, OAuth consent
screen, Firestore rules, first-admin bootstrap and the test checklist.

Until `firebase-config.js` contains a real config, the site shows a setup screen
instead of the sign-in button.

## Access model

- `@student.gcsny.org` accounts are auto-approved.
- Any other Google account can sign in but waits for admin approval.
- Only admins can approve accounts, assign tutors and edit tutor availability.
