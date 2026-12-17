# Sports Turf – Backend

A small platform where players find sports turfs near them, see which hourly slots are free and how likely rain is for each slot, and book with a fair refund if rain spoils the game.
# Deployed on AWS
This repo is the REST API: Node.js, Express 5, MongoDB with Mongoose.

## Live demo

- **App:** https://turf-fe.vercel.app/
- **Demo login:** `owner1@turf.test` / `Password@123`

The seed script creates this account along with the other demo data. See [Seed data](#seed-data).

## Run it locally

### Prerequisites

- **Node.js 22+:** the test script uses `node --test` with a glob.
- **MongoDB:** a local instance (`mongodb://127.0.0.1:27017`) or a MongoDB Atlas cluster.
- **Optional:** a free [WeatherAPI.com](https://www.weatherapi.com/) key. Without one, the app uses Open-Meteo only.

### Steps

```bash
# 1. Install dependencies
npm install

# 2. Create your env file and fill it in
cp .env.example .env
#    Set at least MONGO_URI and JWT_SECRET (any long random string), e.g.
#    node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"

# 3. Load demo users, turfs and bookings
npm run seed

# 4. Start the API with auto-reload, at http://localhost:5000
npm run dev

# 5. Check it is up
curl http://localhost:5000/api/v1/health
```

On startup the server connects to MongoDB and makes sure the unique booking index exists before it accepts requests (see [Data model](#data-model)).

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start with auto-reload (nodemon) |
| `npm start` | Start without auto-reload |
| `npm test` | Run the test suite. Database and external APIs are mocked; no MongoDB or network needed. |
| `npm run seed` | Add demo data. Stops if it is already there. |
| `npm run seed -- --fresh` | Delete **all** users, turfs and bookings, then seed |
| `npm run db:clear -- --yes` | Delete **all** users, turfs and bookings |

The seed and clear scripts refuse to run when `NODE_ENV=production`.

### Environment variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `MONGO_URI` | yes | – | MongoDB connection string |
| `JWT_SECRET` | yes | – | Secret for signing login tokens |
| `PORT` | | `5000` | HTTP port |
| `NODE_ENV` | | `development` | `development` / `production` / `test` |
| `JWT_EXPIRES_IN` | | `7d` | Login token lifetime |
| `APP_TIMEZONE` | | `Asia/Kolkata` | Timezone all turfs operate in. Spelling is corrected automatically; an invalid zone stops startup. |
| `WEATHERAPI_KEY` | | – | WeatherAPI.com key. If unset, only Open-Meteo is used. |
| `WEATHERAPI_DAYS` | | `3` | How many days ahead WeatherAPI is used for |
| `WEATHERAPI_CACHE_TTL_MS` | | `900000` | WeatherAPI cache time (15 min) |
| `WEATHER_BASE_URL` | | Open-Meteo | Open-Meteo base URL |
| `WEATHER_TIMEOUT_MS` | | `2500` | Weather request timeout |
| `WEATHER_CACHE_TTL_MS` | | `3600000` | Open-Meteo cache time (1 h) |
| `WEATHER_RATE_LIMIT_BACKOFF_MS` | | `600000` | Pause after a 429 response if no `Retry-After` header |
| `GEOCODER_BASE_URL` | | Nominatim | Geocoder base URL |
| `GEOCODER_USER_AGENT` | | `sports-turf-be/1.0` | Identifying User-Agent, which Nominatim requires |
| `GEOCODER_COUNTRY_CODES` | | – | Limit geocoding to these countries, e.g. `in` |
| `GEOCODER_TIMEOUT_MS` | | `5000` | Geocoding request timeout |
| `RAIN_WARNING_THRESHOLD` | | `60` | Rain % above which booking needs confirmation |
| `FULL_REFUND_HOURS` | | `24` | Cancel at least this many hours ahead for a 100% refund |
| `LATE_CANCEL_REFUND_PERCENT` | | `50` | Refund % for later cancellations |
| `RAIN_REFUND_THRESHOLD` | | `60` | Rain % above which a late cancellation is still 100% |
| `META_PAGE_ID` / `META_PAGE_TOKEN` | | – | Facebook Page to post promotions to, and its Page token. Empty turns publishing off. See [Facebook Page promotion](#facebook-page-promotion). |
| `META_GRAPH_VERSION` | | `v25.0` | Graph API version |
| `PROMOTION_LINK` | | `https://turf-fe.vercel.app` | Link in each post. `:id` is replaced with the turf id. |
| `PROMOTION_COOLDOWN_MINUTES` | | `30` | Same turf and date can't be posted again within this time, unless `force` is sent |
| `TRUST_PROXY` | | `0` | Number of reverse proxies in front of the app. **Set `1` on Render**, see [Rate limiting](#rate-limiting). |
| `RATE_LIMIT_ENABLED` | | `true` | `false` turns all rate limits off |
| `RATE_LIMIT_MAX` / `_WINDOW_MS` | | `300` / 15 min | All API requests, per IP |
| `LOGIN_RATE_LIMIT_MAX` / `_WINDOW_MS` | | `10` / 15 min | Failed logins, per IP |
| `REGISTER_RATE_LIMIT_MAX` / `_WINDOW_MS` | | `5` / 1 h | Sign-ups, per IP |
| `WRITE_RATE_LIMIT_MAX` / `_WINDOW_MS` | | `30` / 10 min | Bookings, cancellations and turf changes, per user |

### Seed data

`npm run seed` creates:

- **Users:** 2 turf owners (`owner1@turf.test`, `owner2@turf.test`) and 3 players (`player1@turf.test` to `player3@turf.test`). All use the password `Password@123`.
- **Turfs:** 8 turfs in Pune, Mumbai and Bengaluru, with a mix of sports, prices and opening hours. One is inactive.
- **Bookings:** about 150, from yesterday to 6 days ahead. Yesterday's are `completed`, upcoming ones are `confirmed`, and some are `cancelled` with a simulated refund.

## API overview

Base path: `/api/v1`. 🔒 means the request needs `Authorization: Bearer <token>`; get a token from register or login.

| Method | Endpoint | Description |
|---|---|---|
| GET | `/health` | Server and database status |
| POST | `/auth/register` | Create an account and get a token |
| POST | `/auth/login` | Log in and get a token |
| GET | `/turfs?city=&sport=` | List active turfs |
| GET | `/turfs/:id` | Turf details |
| POST 🔒 | `/turfs` | Add a turf. Its location is geocoded from the address. |
| PATCH 🔒 | `/turfs/:id` | Edit a turf (owner only) |
| DELETE 🔒 | `/turfs/:id` | Delete a turf (owner only) |
| GET | `/turfs/:id/slots?date=YYYY-MM-DD` | Hourly slots, each `free` / `booked` / `past`, with rain chance |
| POST 🔒 | `/turfs/:id/bookings` | Book a slot: `{ date, startTime, acknowledgeRainRisk? }` |
| POST 🔒 | `/turfs/:id/promote` | Post the turf's free slots and rain chances to the Facebook Page (owner only): `{ date?, dryRun?, force? }` |
| GET 🔒 | `/turfs/:id/promotions` | The turf's Facebook posts with live reactions, comments, shares and views (owner only) |
| GET | `/share/turfs/:id?date=` | Link preview for sharing a turf: link-preview bots (Facebook, WhatsApp, …) get Open Graph tags with the free slots for the date; people are redirected to the booking page |
| GET 🔒 | `/bookings` | My bookings |
| GET 🔒 | `/bookings/:id/refund-quote` | Refund I'd get if I cancelled now |
| POST 🔒 | `/bookings/:id/cancel` | Cancel: `{ expectedRefundAmount }` |

Errors look like `{ success: false, message, code?, details? }`. Notable codes:

- `SLOT_TAKEN`: the slot is already booked.
- `RAIN_RISK_UNACKNOWLEDGED`: rain chance is above 60%; resend with `acknowledgeRainRisk: true`.
- `REFUND_CHANGED`: the refund changed since the quote; confirm again.
- `NO_FREE_SLOTS` / `ALREADY_PROMOTED`: nothing to promote, or the date was posted in the last 30 minutes (send `force: true` to post again).
- `META_AUTH_ERROR` / `META_PERMISSION_ERROR` / `META_RATE_LIMITED` / `META_API_ERROR`: Facebook rejected the request. `details.fbtraceId` identifies it in Meta's logs.
- `SLOT_STARTED`: the slot has started and can't be cancelled.

## Rate limiting

| Applies to | Limit | Counted per |
|---|---|---|
| Every `/api/v1` request (except `/health`) | 300 per 15 min | IP |
| `POST /auth/login` | 10 **failed** attempts per 15 min | IP |
| `POST /auth/register` | 5 per hour | IP |
| Booking, cancelling, adding/editing/deleting a turf | 30 per 10 min | Logged-in user |

When a limit is hit, the API returns **429** with `code: "RATE_LIMITED"` and `details.retryAfterSeconds`, plus a `Retry-After` header. Every response carries standard `RateLimit` / `RateLimit-Policy` headers. All limits can be changed through environment variables.

**On Render (or any host behind a proxy), set `TRUST_PROXY=1`.** Otherwise every request appears to come from the proxy's IP, and all users share one limit. Keep it `0` when the app is reached directly, otherwise clients could fake their IP with an `X-Forwarded-For` header.

## Data model

Three MongoDB collections.

### User
`name`, `email` (unique), `phone`, `password` (bcrypt hash, never returned by the API), `role` (`user` / `owner` / `admin`).

### Turf
`owner` (User who added it; can't be changed), `name`, `sports[]`, `address`, `city`, `location`, `pricePerHour`, `openingTime` / `closingTime` (`HH:mm`, closing after opening), `isActive`.

- **Location:** stored as a GeoJSON point with a `2dsphere` index, ready for "near me" queries. It is always geocoded from the address; clients can't set it. The API returns it as `{ lat, lng }`.
- **Slots are not stored.** They are generated on request: one per hour from opening until the last full hour before closing.

### Booking
`turf`, `user`, `date` (`YYYY-MM-DD`, local), `startTime` / `endTime` (`HH:mm`), `amount`, `status`, `weatherAtBooking`, `rainRiskAcknowledged`, `cancelledAt`, `refund`.

- **`status`:** one of `pending`, `confirmed`, `cancelled` or `completed`.
- **`weatherAtBooking`:** `{ available, rainChance, checkedAt }`, a snapshot of the forecast when the booking was made. The rain-check refund falls back to it if the weather API is down.
- **`refund`:** `{ percent, amount, reason, rainChance, status: 'simulated', processedAt }`.
- **No double bookings:** a **unique partial index** on `{ turf, date, startTime }` covering only `pending` and `confirmed` bookings. MongoDB rejects a second active booking for the same slot, even when two users click "Book" at the same moment. Cancelled bookings fall outside the index, so the slot can be booked again.

### Refund rules

| When cancelled | Refund |
|---|---|
| 24 hours or more before the slot | 100% |
| Under 24 hours, chance of rain above 60% | 100% (rain check) |
| Under 24 hours otherwise | 50% |
| Slot already started | Can't cancel |

## Facebook Page promotion

Turf owners can advertise their free slots on the platform's Facebook Page through the [Meta Graph API](https://developers.facebook.com/docs/pages-api/posts).

1. `POST /turfs/:id/promote` takes the free slots for a date (default today; up to 6 days ahead) with their chance of rain, writes a post and publishes it to the Page. Send `dryRun: true` to see the text without publishing.
2. The post is saved as a **Promotion** (turf, date, slots, text, Facebook post id and link).
3. `GET /turfs/:id/promotions` lists them with **live** reactions, comments, shares and views read from the Graph API. If Facebook is slow or down, the posts are still listed, with `stats: null`.
4. **Posts stay accurate.** When a slot on a promoted day is booked or cancelled, the post is edited (`POST /{post-id}` with the new text): booked slots are marked "❌ Booked", the headline becomes "X of Y slots still free" or "SOLD OUT", freed slots show as free again, and an "🔄 Updated" time is added. This runs in the background after the booking has been answered, so Facebook never delays or fails a booking. Syncs for the same turf and day run one at a time (newest state posted last), and a post isn't edited when its slot list hasn't changed.

Details:

- **Graph API calls:** `POST /{page-id}/feed` to publish; `GET /{post-id}?fields=reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),shares,insights.metric(post_media_view)` for stats. `post_media_view` (views) replaced the retired impressions metrics.
- **The token is sent in the `Authorization` header**, never in the URL, so it can't leak into logs.
- **No double posts:** the same turf and date can't be promoted again within 30 minutes unless `force: true` is sent.
- **One platform Page.** Posting to each owner's own Page through the API would need Facebook Login and Meta's Advanced Access (App Review and business verification).
- **Sharing on the owner's own Page, without approval.** The frontend's "Share on my own Page" button copies the post text and opens Facebook's share window (`sharer.php`), so the owner posts it themselves and the app needs no permissions. It shares `GET /share/turfs/:id?date=`, whose Open Graph tags give the link card the turf name and free slots (a single-page app alone would show a blank card). These posts have no stats and are not kept in sync, as the app doesn't know about them.

### Setup

1. Create a Facebook Page and a Meta app (developers.facebook.com) with the Pages use case.
2. In [Graph API Explorer](https://developers.facebook.com/tools/explorer), generate a user token for the app with `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `pages_read_user_content` and `read_insights`, and allow it for the Page.
3. Exchange it for a long-lived token (`GET /oauth/access_token?grant_type=fb_exchange_token`, needs the app id and secret), then read `GET /me/accounts` with it. The Page token it returns **does not expire**.
4. Set `META_PAGE_ID` and `META_PAGE_TOKEN`.

While the Meta app is in development mode this works without App Review, because the token belongs to an admin of the app and the Page is our own. Posts made then may be visible only to people with a role on the app.

## External services

All are free.

| Purpose | Service | Notes |
|---|---|---|
| Address → coordinates | [OpenStreetMap Nominatim](https://nominatim.org/) | No key. Max 1 request/second per app. Requires attribution: "© OpenStreetMap contributors". |
| Rain chance (next 3 days) | [WeatherAPI.com](https://www.weatherapi.com/) | Free key. Quota is per key. |
| Promoting free slots on Facebook | [Meta Graph API](https://developers.facebook.com/docs/graph-api/) | Page token in `META_PAGE_TOKEN`. Works in development mode for an app admin's own Page. |
| Rain chance (later dates, and fallback) | [Open-Meteo](https://open-meteo.com/) | No key. Free for non-commercial use. Quota is per IP. Requires attribution: "Weather data by Open-Meteo.com". |

If the weather services are slow or down, slots and bookings still work with `rainChance: null`.

## Limitations

- **No payments.** Bookings are confirmed immediately, and refunds are only recorded with status `simulated`.
- **One timezone for all turfs** (`APP_TIMEZONE`). Turfs in other timezones would need a per-turf setting.
- **No overnight opening hours.** Closing time must be after opening time on the same day, so 18:00 to 02:00 isn't possible.
- **Changing opening hours can create overlaps.** Moving opening from 06:00 to 06:30 shifts the slot times, and new bookings could then overlap existing ones. The unique index only catches identical start times.
- **No "turfs near me" search yet.** The geo index is in place, but there's no endpoint for it.
- **Geocoding:**
  - A vague address may be placed in the wrong spot, and owners can't correct the location by hand.
  - Nominatim's 1 request/second limit isn't enforced in the app.
- **Weather:**
  - Forecasts are cached in memory, so each server instance keeps its own copy and it's lost on restart.
  - Open-Meteo's free tier is non-commercial, and on shared hosts such as Render other apps share its per-IP quota.
- **The rain check uses the forecast at the time of cancelling.** It does not use the actual weather during the game.
- **Basic auth.**
  - JWT only: no refresh tokens, logout or password reset.
  - Any logged-in user can add a turf; the `owner` role isn't enforced.
- **Rate-limit counters are kept in memory**, per server instance. They reset on restart, and multiple instances count separately. A shared store such as Redis would be needed to scale out.
- **Startup changes booking indexes.** It drops any booking index not defined in the code.
- **Tests don't use a real database.** They mock MongoDB, so the unique-index behaviour is simulated rather than tested against a real MongoDB.
