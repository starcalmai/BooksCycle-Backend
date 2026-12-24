# BookCycle backend and admin

This Next.js project serves the marketplace API and a separate admin interface. The admin panel includes users, sellers, sale and donation listings, donation requests, orders, support queries, fraud reports, reviews, and Cloura FAQs. Suspending a user blocks app access and hides their listings until restored. Removing a user also marks their active listings as removed while retaining order history.

## Run locally

```powershell
npm install
npm run dev
```

Open `http://localhost:3000` for the admin panel. A private `.env.local` has been generated in this workspace with a local admin ID, email, password and session secret. It is ignored by Git. Open that file locally to see the credentials. Use `.env.example` when setting up another environment. There is no public admin signup.

The supplied Web OAuth client ID is configured in `.env.local` as `GOOGLE_WEB_CLIENT_ID` and bundled as the Flutter app's default. Android sign-in also requires an Android OAuth client registered for the app package and signing SHA-1 in the same Google Cloud project. The backend verifies Google ID tokens with Google's authentication library before issuing a BookCycle session. [Google's backend sign-in guide](https://developers.google.com/identity/sign-in/android/backend-auth) explains the required audience and signing checks.

## Local data

When `MONGODB_URI` is set, marketplace records are stored in the `MONGODB_DB` database and listing photos in MongoDB GridFS. The MongoDB state starts with empty user, listing, and order data; the built-in Cloura FAQ catalog is available immediately. Existing local JSON demo records are not imported. The local JSON store remains available for isolated development tests when `BOOKCYCLE_DATA_FILE` is set. The current state document follows the existing API architecture and will need collection-level storage before it approaches MongoDB's 16 MB document limit.

Run `npm run seed:test` to add three clearly named `Dummy1`–`Dummy3` seller records and six labelled test books, including a ₹1 checkout test book, to the configured MongoDB database. The command is idempotent and does not overwrite other users or listings. These records have no sign-in identity, so they appear in the app catalog and admin panel but cannot sign in or reply to chats. Use your own Google or username account to test buying and sending a message. The test listings are samples and do not represent physical books for sale.

## API and payment behavior

The API is under `/api/v1`. It supports Google and username/password auth, users, seller registration, listings with available copy counts, photos, direct chats, orders, reviews, donation requests, wishlist entries, FAQ answers, support queries and reports. Passwords are stored as salted scrypt hashes; password hashes are never included in user API responses. Admin routes require an admin session.

Profiles, addresses, account identities, password hashes, wishlists, listings, chats, orders, reviews and support records use the same MongoDB state when `MONGODB_URI` is configured. Signing out only deletes the app's local session token. Guest browsing is not persisted as a user account.

Checkout uses Razorpay. The backend creates a provider order at `POST /api/v1/orders/:id/checkout`, returns only the public Key ID, verifies the checkout signature at `POST /api/v1/orders/:id/verify`, checks the provider payment and captures it before placing the order. `POST /api/v1/payments/razorpay/webhook` accepts a signed `payment.captured` event for asynchronous confirmation. The old dummy `/pay` endpoint is gone. With placeholder keys, checkout returns 503 and cannot mark an order paid.

Seller plans use the same Razorpay credentials and `payment.captured` webhook. The app offers one-time payments for one, six or twelve months; plans do not auto-renew. An active Platinum plan removes the buyer's platform fee for new orders from that seller. An admin can assign or replace a plan for an active registered seller in Users or Sellers. Priority support is displayed as a plan benefit; support queues do not currently prioritize plans.

Listings require a valid ISBN-10 or ISBN-13 with a valid check digit. ISBN-10 and its equivalent ISBN-13 are treated as the same edition. A seller may have one active listing per edition and adjust its quantity; other sellers can list the same edition.

Replace `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` in `.env.local` (or the deployment's server environment). Use Razorpay Test keys first, then Live keys when ready. Register `https://YOUR_BACKEND_HOST/api/v1/payments/razorpay/webhook` in the Razorpay dashboard for `payment.captured` and `refund.processed`, and use the same webhook secret there. Keep the Key Secret and webhook secret on the backend only. Razorpay charges the full buyer total to the merchant account; seller payout or split settlement is not automated by this project.

The current fee rule charges the buyer 0.15% of the book price, rounded to the nearest paise. The rule lives in `lib/pricing.ts`. This matches the sample ZIP checkout and remains provisional because the ZIP leaves the fee payer undecided. Donations carry no fee. Tracking numbers are BookCycle references and there is no courier integration.

Cloura starts with 24 FAQs from `lib/faq.ts`. The admin panel can add, edit, delete, reorder and regroup them; the public FAQ and answer endpoints read the saved catalog. Questions outside that catalog direct users to the support form. Admin responses to queries are saved in the backend and available through authenticated `GET /api/v1/queries`; the Flutter app does not yet display them.

## Verification

```powershell
npm run lint
npx next build --webpack
npm run smoke:admin
```

`npm run smoke:admin` starts a production server with isolated local data and a local Razorpay mock. It verifies password sign-in, saved profile and wishlist data, copy quantities, payment signature rejection and capture, the main marketplace flow, and admin APIs without contacting Atlas or charging anyone.
