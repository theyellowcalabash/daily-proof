# Daily Proof

A group picks one fitness challenge a month, and everyone proves they did it each day. The calendar turns green as people finish.

**The site: https://theyellowcalabash.github.io/daily-proof/**

- **Calendar** for one person or for everyone. In the everyone view, a deeper green means more of the group finished.
- **Two kinds of proof:** upload a video, or have someone else in the group verify it.
- **Group vote** on next month's challenge, from over 900 exercises with goals in repetitions, time or weight.
- **Reports** on each person's progress and persistence, and a comparison of any two people.
- Google sign-in, profile pictures, live updates, light and dark themes, and confetti.

## Try it on your own computer

You need [Node.js](https://nodejs.org) 22.18 or newer.

```bash
npm install
npm run demo
```

Open http://localhost:3000 and choose one of the invented people. To see live updates, open a second tab as someone else. Nothing is kept when you stop it.

## How it is hosted

| Part | Where | Cost |
| --- | --- | --- |
| The site itself | GitHub Pages | Free for public repositories |
| Accounts, data, videos and the rules | [Supabase](https://supabase.com), free plan | Free |

The free plan has limits, and the app is built around them:

- **Videos are deleted after 14 days.** The day stays done. Storage is 1 GB in all, and a one-minute video takes about 8 MB.
- **50 MB for each video.** Videos are shrunk on the person's own device before they are sent, which also removes the location.
- **The project pauses after a week without use.** Open the [Supabase dashboard](https://supabase.com/dashboard) to wake it.

## Setting it up

`web/.env.production` says which Supabase project and Google client the site uses. Everything in it is visible to anyone who opens the site, so it holds no secrets.

1. **Supabase.** Create a project, then put its URL and publishable key in `web/.env.production`.
2. **Google.** In the [Google Cloud console](https://console.cloud.google.com/auth/clients), create an OAuth client of the type **Web application**. Under **Authorized JavaScript origins**, add the site's address without the path, such as `https://theyellowcalabash.github.io`. Put the client ID in `web/.env.production`. The client secret is not needed. Then publish the app on the **Audience** page, or only test users can sign in.
3. **Deploy to Supabase.** Create an [access token](https://supabase.com/dashboard/account/tokens) and run the command below. It sets up the database, storage, function and sign-in, and is safe to repeat. Delete the token afterwards.
4. **GitHub Pages.** In the repository's settings, under **Pages**, set the source to **GitHub Actions**. Every push to `main` then tests, builds and publishes the site. If you rename the repository, change `base` in `vite.config.ts` and `SITE_URL` to match.

```bash
SUPABASE_ACCESS_TOKEN=your-token npm run deploy
```

Pushing to `main` updates the site only. After changing anything in `api/` or `shared/`, run `npm run deploy` as well.

An earlier version that runs on a server of your own, without Supabase, is in the history at [`791d032`](https://github.com/theyellowcalabash/daily-proof/tree/791d03204fa608767159ae36c33ebe9b0a7708e6).

## How it works

- **Challenges.** Members nominate up to 3 a month and vote. The leader is locked in when the month begins, and the earlier nomination wins a tie. If nobody nominated in time, an admin starts the winner on any later day.
- **Formats.** The same goal daily, a goal that rises, or a different exercise each day with optional rest days. A full month can be uploaded as CSV with the columns `day,exercise,type,target,reps`.
- **Proof.** A video counts at once. Otherwise someone else in the group verifies it, and nobody can verify themselves. Late proof is allowed for 2 days, which an admin can change to 0 to 7. A verification request stays open for 7 days.
- **Everyone view.** The share is counted among people who had joined by that day.
- **Persistence.** After a missed day, how often the person did the next one. Someone who has missed nothing scores 100%.
- **Days** start at midnight in the group's time zone.
- **Privacy.** Only members of a group can see its videos, reports and pictures. Only its admins can see email addresses. Browsers can't read the database or the video storage directly. Everything goes through the function, which checks who is asking.

## Working on the code

Run the first two in separate terminals, then open http://localhost:5173.

```bash
npm run dev:server
npm run dev:web
npm test
npm run check
```

`web/` is the React app, `api/` holds the rules and the database, and `shared/` is what both use. The same rules run on Supabase, in the demo and in the tests. The exercise list is built by `scripts/build-exercises.mjs` from [Free Exercise DB](https://github.com/yuhonas/free-exercise-db), which is in the public domain, plus a few additions.
