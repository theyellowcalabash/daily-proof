# Daily Proof

A group picks one fitness challenge a month, proves it every day, and watches the calendar fill in green.

## Try it with demo data

Needs [Node.js](https://nodejs.org) 22.18 or newer.

```bash
npm install
npm run demo
```

Open http://localhost:3000 and choose who to be. The people and their history are invented. Demo mode skips Google sign-in, keeps its data in `data-demo/`, and refuses to run in production. Delete `data-demo/` to start again.

## Set up Google sign-in

1. Open [Google Cloud credentials](https://console.cloud.google.com/apis/credentials) and create a project.
2. If asked, fill in the consent screen. Choose **External**, and add your app name and email. No extra scopes are needed. **Publish** the app when you are ready, or only the test users you list can sign in.
3. Choose **Create credentials**, **OAuth client ID**, **Web application**.
4. Under **Authorized JavaScript origins**, add your site, such as `https://proof.example.com`. For local use, add both `http://localhost` and `http://localhost:3000`. Redirect URIs can stay empty.
5. Copy the client ID into a file named `.env`:

   ```
   GOOGLE_CLIENT_ID=1234-abc.apps.googleusercontent.com
   ```

There is no client secret to look after. To run it for real on your own computer:

```bash
npm run build
npm start
```

## Put it online

The app is one container that needs **HTTPS** and **a persistent disk mounted at `/data`**. Without the disk, every restart erases all accounts, history and videos.

| Host | What to do |
| --- | --- |
| Render | In the [Render Dashboard](https://dashboard.render.com), choose **New**, **Blueprint**, connect this repository, and paste your Google client ID when asked. `render.yaml` does the rest. Then add the site's address to the Google client's **Authorized JavaScript origins**. |
| Fly.io | `fly launch --no-deploy`, `fly volumes create data`, mount it at `/data` in `fly.toml`, `fly secrets set GOOGLE_CLIENT_ID=...`, `fly deploy`. Keep to one machine. |
| Your own server | Put `GOOGLE_CLIENT_ID` in `.env`, run `docker compose up -d`, and place an HTTPS proxy such as Caddy in front of port 3000. |

Run a single copy of the app, because the database is a file on its disk. To back up, copy `/data` while the app is stopped.

It fits in 512 MB of memory. Videos are converted one at a time in the background, so on a small server a long 4K clip can take a while. The original can be watched until then.

Some proxies limit upload size. Cloudflare's free plan stops at 100 MB, for example.

## How it works

- **Challenges.** Members nominate up to 3 a month and vote. The leader is locked in when the month begins, and the earlier nomination wins a tie. If nobody nominated in time, an admin starts the winner on any later day.
- **Formats.** The same goal daily, a goal that rises, or a different exercise each day with optional rest days. Goals are repetitions, time, or weight. A full month can be uploaded as CSV with the columns `day,exercise,type,target,reps`.
- **Proof.** A video counts at once. Otherwise someone else in the group verifies it, and nobody can verify themselves. Late proof is allowed for 2 days, which an admin can change to 0 to 7. A verification request stays open for 7 days.
- **Everyone view.** The share is counted among people who had joined by that day.
- **Persistence.** After a missed day, how often the person did the next one. Someone who has missed nothing scores 100%.
- **Days** start at midnight in the group's time zone.
- **Privacy.** Only members of a group can see its videos, reports and pictures. Only its admins can see email addresses. When ffmpeg is installed (the container includes it), videos are converted to 720p MP4 and their location data is removed.

## Working on the code

```bash
npm run dev:server
npm run dev:web
npm test
```

`server/` is the API, `web/` the React app, and `shared/` the rules both use. The exercise list is built by `scripts/build-exercises.mjs` from [Free Exercise DB](https://github.com/yuhonas/free-exercise-db), which is in the public domain, plus a few additions.
