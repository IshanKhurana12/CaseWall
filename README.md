# CASEWALL — Phone Cover Store

A full storefront: customers browse products, add them to a cart, and check out with
Cashfree. Paid orders are shipped through the store's shipping partner, and the order-status
page shows live, server-verified payment status. Returns follow the policy on
the `/returnPolicy` page (`src/components/Returnpolicy.jsx`): 2-day return/exchange as
store credit with a ₹100 fee, and free replacement for damaged items with an unboxing video.

## How the checkout flow works (and why it's safe)

1. The cart (`localStorage`) only ever stores product ids and quantities for display —
   never the amount that gets charged.
2. `POST /api/create-order` re-reads each product's real price from Firestore, computes
   the total server-side, creates a Firestore `orders/{id}` doc (`status: "created"`),
   and creates a matching Cashfree order (same order id), which returns a one-time
   `payment_session_id`.
3. The browser opens Cashfree's checkout pop-up with that session id — the Cashfree
   App ID and Secret Key never leave the server.
4. When the pop-up closes, `POST /api/verify-payment` asks Cashfree's API directly
   (with the secret key) whether the order has a successful payment, checks the amount,
   and only then marks the order `"paid"` in Firestore via the Firebase Admin SDK. A
   Cashfree **webhook** (`/api/cashfree-webhook`, signature-checked) does the same
   independently, so payment confirmation doesn't rely on the browser staying open.
5. Once paid, the server records the verified payment and leaves shipment booking to the
   configured shipping partner integration (for example, Shiprocket).
6. `/order/:orderId` listens to the Firestore order doc in real time (`onSnapshot`) and
   shows whatever the *server* has confirmed — the client can never write `"paid"`
   itself. `firestore.rules` denies all client writes to `orders` and `products`; every
   write in this app happens through the Admin SDK in `/api`, which bypasses rules
   entirely by design.

## 1. Set up Firebase

1. Go to https://console.firebase.google.com and create a project (or use an existing one).
2. Click the **Web** icon (`</>`) to register a web app, and copy the config it shows you.
3. In the left sidebar, go to **Build → Firestore Database → Create database**.
4. Go to **Project settings → Service accounts → Generate new private key** — you'll need
   this for the Admin SDK (server-side only, see step 4 below).

## 2. Connect this app to your project

Copy `.env.example` to `.env` and fill in the **client** values (the `VITE_...` ones):

```
cp .env.example .env
```

Then open `src/config.js` and set your WhatsApp number, and check the return-policy text.

## 3. Add products in Firestore

In the Firebase console, open **Firestore Database** and create a collection called
`products`. Add one document per phone cover. `price` must be a plain number (in rupees)
since it's used directly, server-side, to compute the Cashfree charge.

| Field         | Type    | Required | Notes                                            |
|---------------|---------|----------|---------------------------------------------------|
| `name`        | string  | yes      | e.g. "Marble Grip Case"                            |
| `price`       | number  | yes      | e.g. 499 — shown formatted as ₹499, and is the actual amount charged |
| `currency`    | string  | no       | ISO code, defaults to INR if omitted               |
| `model`       | string  | no       | e.g. "iPhone 15" — used for the filter chips       |
| `description` | string  | no       | one short line                                     |
| `imageUrl` / `imageUrls` | string / array | no | a public image URL, or an array for a gallery |
| `inStock`     | boolean | no       | set to `false` to show "Sold out" and grey it out  |

**Getting an image URL:** the easiest options are Firebase Storage (upload the photo, then
copy its "download URL"), or any public image link. Paste that URL into `imageUrl`
(or several into `imageUrls`).

You don't need to touch any code to add, edit, or remove products — just edit documents in
the Firestore console and refresh the site.

## 4. Configure server-side integrations (Cashfree, Shipping Partner, Firebase Admin)

These go in your **deployment platform's** environment variables (e.g. Vercel → Project →
Settings → Environment Variables) — never in `.env`/`VITE_...` vars, since those get
bundled into the browser. Full list and where to find each value is in `.env.example`:

- `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY` — Cashfree Merchant Dashboard → Developers →
  API Keys (use the Test keys with `CASHFREE_ENV=sandbox`, Live keys with `production`)
- `CASHFREE_ENV` — `sandbox` or `production`
- `SITE_ORIGIN` — your site's URL; used for Cashfree's return URL and webhook URL
  (`/api/cashfree-webhook`, sent with every order — no dashboard webhook setup needed)
- shipping-partner credentials for your chosen courier (Shiprocket or another provider) —
  add them in your deployment platform's environment variables when you connect the shipping
  integration
- `COD_HANDLING_FEE_RUPEES` — flat COD handling fee collected online when COD is chosen
  (defaults to `50`; must match `COD_HANDLING_FEE_RUPEES` in `src/components/CheckoutPage.jsx`).
  The full order value is due on delivery and is sent to Shiprocket as `cod_amount`; select
  Shadowfax as the courier in Shiprocket or set `SHIPROCKET_COURIER_ID` if using a fixed courier.
- `FIREBASE_SERVICE_ACCOUNT` (or the three `FIREBASE_PROJECT_ID` / `FIREBASE_CLIENT_EMAIL`
  / `FIREBASE_PRIVATE_KEY` vars) — from the service account key you generated in step 1

Also set `VITE_CASHFREE_MODE` (same value as `CASHFREE_ENV` — it's not secret). For
production, whitelist your domain in Cashfree Dashboard → Developers → Whitelisting.

**Publish the Firestore rules** in `firestore.rules` (Firebase Console → Firestore
Database → Rules → paste and publish) — this is what stops anyone from writing directly
to `orders` or `products` from the browser. Everything in this repo writes through the
Admin SDK in `/api` instead, which bypasses rules by design.

## 4b. Customer accounts (Google sign-in)

Customers can sign in with Google to see their order history (`/account`) and
save delivery addresses. Guest checkout still works.

One-time Firebase Console setup:

1. **Authentication → Sign-in method → Add new provider → Google → Enable**, pick a
   support email, save.
2. **Authentication → Settings → Authorized domains → Add domain**: `casewall.in` and
   `www.casewall.in`.
3. **Firestore Database → Rules**: paste `firestore.rules` and publish. The rules let
   anyone open a single order by its ID (email links) but block listing/searching
   orders, and give browsers no access to saved addresses (`users/*`).

How it fits together:

- `src/context/AuthContext.jsx` loads Firebase Auth lazily and exposes `authFetch`,
  which sends the user's ID token as `Authorization: Bearer …`.
- `api/_lib/auth.js` verifies that token server-side.
- `api/account.js` serves order history (orders with the user's `uid`, plus earlier
  guest orders placed with the same verified email) and address CRUD
  (`users/{uid}/addresses`).
- `api/create-order.js` stamps `uid` on orders placed while signed in and can save a
  new address to the account.

CW Points are explained at `/loyalty` and shown in the signed-in customer profile/cart.
Each eligible order earns 200 CW Points only after its order status is `delivered`.
The server reconciles delivered orders into an idempotent points ledger when a signed-in
customer opens their CW Points page, profile, cart, or a delivered order page. Every 1,000
CW Points can be redeemed for ₹100 in the cart; unused points remain in the balance.
Redemptions are reserved during checkout and returned if an order is cancelled.

## 4c. Google Merchant Center product feed

Every build writes `https://casewall.in/merchant-feed.xml` (all products with price,
stock, images and shipping). In Merchant Center: **Products → Add products → Add
products from a file → enter the feed URL → daily schedule**. No spreadsheet needed.

## 5. Run it locally

```
npm install
npm run dev
```

The `/api` functions only run on Vercel (or via `vercel dev`) — plain `vite dev` serves
only the frontend, so checkout requires deploying to Vercel or running `vercel dev`
locally with the env vars from step 4 set.

### Product image performance

The catalog and product pages defer off-screen gallery, review, and cart images, while
prioritizing the first catalog image and product-page hero image. Image file size still
matters: resize product photos to about 1200 px on the longest side for the full product
gallery, and upload compressed WebP or JPEG files (ideally under 200 KB each). Avoid
uploading original phone-camera photos; the site uses the provided image URLs as-is and
does not currently generate resized image variants.

## 6. Deploy it

This app depends on serverless functions (`/api`), so deploy it to **Vercel**:

```
npm install -g vercel
vercel
```

Set all the environment variables from step 4 in the Vercel dashboard before your first
real order, including `SITE_ORIGIN` so Cashfree can reach
`https://yourdomain.com/api/cashfree-webhook`.

## Project structure

```
src/
  firebase.js               Firebase client app + Firestore init
  config.js                 WhatsApp number, store name/tagline, return policy text
  App.jsx / App.css         Routes, layout, filtering, search
  context/
    CartContext.jsx         Cart state (localStorage-persisted)
  lib/
    loadCashfree.js          Lazily loads the Cashfree checkout script
  components/
    ProductGrid.jsx / ProductCard.jsx   Catalog grid + card (Add to Cart / Buy Now / WhatsApp)
    ProductPage.jsx          Full product detail page (/product/:id)
    CartPage.jsx             Cart (/cart)
    CheckoutPage.jsx         Address form + Cashfree checkout (/checkout)
    OrderStatusPage.jsx      Live, read-only order status (/order/:orderId)
  FAQSection.jsx             Renders the FAQs from faqs.js (shared with the SEO prerender)

api/
  create-order.js            Creates Firestore order + Cashfree order (server-priced)
  verify-payment.js          Checks the payment with Cashfree and marks order paid
  cashfree-webhook.js        Server-to-server payment confirmation safety net
  shiprocket-create.js       Creates a Shiprocket order for a paid order
  shiprocket-track.js        Tracks a shipment by AWB or order ID
  _lib/
    firebaseAdmin.js         Firebase Admin SDK singleton (server only)
    cashfree.js               Cashfree PG API client + webhook signature check (server only)
    confirmPayment.js         Marks an order paid, commits stock, emails, books shipment
    shiprocket.js             Shiprocket auth, create, and tracking helpers

firestore.rules              Denies all client writes to products/orders
.env.example                 Every required client + server environment variable
```
