# Goshen Tutoring Network — setup

A static tutoring portal on GitHub Pages with Google sign-in and a Firestore
database on the free Firebase plan (Spark, no credit card).

The site is static: `index.html` + `app.js` + `firebase-config.js`. There is no
build step. Push to `main` and GitHub Pages publishes it.

## Access model

| Sign-in email | Result |
|---|---|
| `@student.gcsny.org` or `@gcsny.org` | Auto-approved on first sign-in (student/staff access) |
| Any other Google account | Created as **pending**; an admin must approve it |
| Admin | A member with `role: "admin"` in Firestore |

- Names, grades, emails and requests live in Firestore, not in the code.
- Members can only read **their own** member record; only admins see the member list.
- Tutor listings carry **no email addresses**, and tutoring requests carry **no student email**.
- Tutors see every open request and can filter by subject/day/period/their own availability.
- Tutors can edit their own listing (subjects, days, periods, grade, topic tags); only admins
  can create/remove listings, change names, approve accounts and assign tutors.

## Data layout

```
members/{uid}   email, name, role ("member" | "admin"), status ("pending" | "approved" | "denied"),
                isTutor, createdAt, updatedAt
tutors/{uid}    name, grade, subjects[], days[], periods[], topics[]   (no email)
requests/{id}   studentUid, studentName, grade, subject, topic, days[], periods[],
                status, assignedTutorUid, assignedTutorName, passedBy[], createdAt, updatedAt
```

Request statuses: `Waiting for tutor` → `Matched` → `Accepted`, plus `Passed` and `Closed`.
When a tutor passes a request it goes back to `Waiting for tutor` for other tutors;
the student can close their own request at any time.

## 1. Create the Firebase project

1. Go to <https://console.firebase.google.com> and sign in with the account that should own the project.
2. **Add project** → name it `goshen-tutoring` → turn Google Analytics off → **Create project**.

## 2. Register the web app

1. On the project page click the **`</>`** (Web) icon.
2. Nickname: `Goshen Tutoring Network`. Do **not** tick Firebase Hosting → **Register app**.
3. Firebase shows a `firebaseConfig = { ... }` block. Copy the values.

## 3. Paste the config

Open `firebase-config.js` and replace the `PASTE_...` placeholders:

```js
window.GTN_FIREBASE_CONFIG = {
  apiKey: "AIza...",
  authDomain: "goshen-tutoring-12345.firebaseapp.com",
  projectId: "goshen-tutoring-12345",
  storageBucket: "goshen-tutoring-12345.appspot.com",
  messagingSenderId: "1234567890",
  appId: "1:1234567890:web:abc123"
};
```

These values are not secret; they only identify the project to the browser.
Until they are filled in, the site shows a "Finish setup" screen instead of the
sign-in button.

## 4. Enable Google sign-in

1. **Build → Authentication → Get started**.
2. **Sign-in method** tab → **Google** → Enable → choose a support email → **Save**.
3. **Authentication → Settings → Authorized domains** → add:
   - `localhost` (already there by default)
   - `ghostrunner000-sketch.github.io`

## 5. Publish the OAuth consent screen (important)

New projects start in **Testing** mode, where only listed test users can sign in.

1. Open <https://console.cloud.google.com/apis/credentials/consent> for the same project.
2. Set the app name (`Goshen Tutoring Network`) and support email.
3. Click **Publish app**. With only name/email/profile scopes this needs no review.
4. Note: the support email is shown to users by Google during sign-in. Use a
   school or dedicated address if you don't want your personal one displayed.

## 6. Create the database

1. **Build → Firestore Database → Create database**.
2. Choose **Production mode** (the real rules are pasted next).
3. Pick a US location → **Create**.

## 7. Publish the security rules

1. Firestore → **Rules** tab.
2. Replace the contents with `firestore.rules` from this repo → **Publish**.

## 8. Bootstrap the first admin

There is deliberately no admin email in the code or rules.

1. Open the live site and sign in with the account that should be admin.
2. It will say **Waiting for approval** (unless it is a school account).
3. In **Firestore → members**, open that account's document and set:
   - `role`: `admin`
   - `status`: `approved`
4. The site updates automatically — you now have the Admin tab.

From then on, approve everyone else in **Admin → Club members**.

## 9. Deploy

```sh
git add .
git commit -m "Connect Firebase auth and Firestore"
git push origin main
```

GitHub Pages republishes in about a minute. Make sure **Settings → Pages** uses
**Deploy from a branch → main → / (root)**.

On each deploy, change the build stamp in `version.js`, in the `?v=` on the two
scripts at the bottom of `index.html`, and in `var BUILD` in `index.html` (use
the same value for all three). Open tabs then pull the new files automatically.

## 10. Test checklist

- Sign in with a `@student.gcsny.org` or `@gcsny.org` account → should land in the portal immediately.
- Sign in with a personal Gmail → should show "Waiting for approval".
- Approve it from the admin account → the pending tab should switch to the portal by itself.
- Submit a request as a student → refresh → it should still be there.
- Sign in as a tutor → **Requests** shows every open request; test the subject, day, period and “Only my matches” filters.
- Open **My tutor profile** as a tutor → change subjects/days/periods → Save → the student's Tutoring tab and the admin table update without a refresh.
- Accept a request as a tutor → the student's Overview should show the session under "Upcoming events".
- Try to open the browser console and write to `members` as a student → should be denied.

## Troubleshooting

**"This domain isn't authorised for Google sign-in."**
Add `ghostrunner000-sketch.github.io` under Authentication → Settings → Authorized domains.

**Only test users can sign in.**
Publish the OAuth consent screen (step 5).

**A blank tab stays open after sign-in.**
Managed Chromebooks and some school browsers block popup callbacks. Use the
"Trouble signing in? Use full-page sign-in" link on the login screen.

**Sign-in works but the screen says "Could not load your account".**
The Firestore rules were not published, or the database was created in a
different project than `firebase-config.js`.

**A student can't see tutors.**
Their member doc must be `status: "approved"`. School accounts are automatic;
personal accounts need an admin.

## Limits (all free)

- Firebase Spark: 50k monthly users, 1 GiB Firestore, generous daily reads/writes.
- A school club is far below every limit. Do not upgrade to Blaze; nothing here needs it.
- GitHub Pages (free) requires the repository to be public, so the source is visible.
  No student data lives in the source — only in Firestore, behind the rules.
