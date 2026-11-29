# NebeluRw Service Portal

React + Vite frontend and Express API deployed together on **Vercel**, with Prisma/PostgreSQL and **Resend** for OTP and notification emails.

## Deploy to Vercel
1. Push this repository to GitHub and import `benirbenjamin/nebelu` into Vercel.
2. Set the project root to the repository root. Framework: Vite. Build command: `npm run build`; output: `dist`.
3. Add environment variables in Vercel: `DATABASE_URL` (managed PostgreSQL connection string, e.g. Neon or Supabase), `JWT_SECRET` (long random secret), `ADMIN_EMAIL=benirabok@gmail.com`, `RESEND_API_KEY`, `RESEND_FROM` (a sender on a domain verified in Resend), and `OTP_TTL_MINUTES=10`. Optional: `SESSION_TTL` (default `7d`), `REMEMBER_SESSION_TTL` (default `30d`), `DEVICE_TTL_DAYS` (default `180`).
   For payments add `BENIXPAY_SECRET_KEY` and `BENIXPAY_WEBHOOK_SECRET`. Optional: `BENIXPAY_BASE_URL` (default `https://www.benix.space`) and `APP_URL` (used to build the checkout return URL; defaults to the request host).
   The frontend calls the API on the same origin (`/api`). Only set `VITE_API_URL` at build time if the API is deployed on a different domain.
4. The build runs `prisma generate` and `prisma db push` automatically, so new tables/columns are applied on every deploy. This requires `DATABASE_URL` to be available at build time (it is when set for Production in Vercel). To run it manually: `npm run db:deploy`.
5. Deploy. Frontend calls `/api` on the same Vercel domain. Remove any `VITE_API_URL` left over from earlier setups; only set it if the API is on a different domain.

## Local development
- Install dependencies: `npm install`
- Copy `server/.env.example` to `.env` in the project root and set credentials.
- Run `npm run db:push` then `npm run dev`. Vite runs at `http://localhost:5173` and proxies `/api` to the API on port 4000. In a second terminal run `npm start` to boot the API. Without Resend configured in development, verification codes are printed in the API console.

## Features
- Final service catalogue prices and step-by-step booking wizard.
- Email-code account creation where the client sets a password, then password sign-in afterwards.
- Trusted devices: a remembered device stays signed in for a long time without codes or repeated passwords; revoked on sign out or password reset.
- Password reset by emailed code.
- BenixPay merchant checkout: clients pay for a request from the dashboard and signed webhooks mark the payment as paid.
- Client dashboard with request history, progress timeline, price proposals, decisions and report links.
- Admin dashboard determined server-side by `ADMIN_EMAIL`; update service status, agreed amount, notes and report/image URLs.
- Resend sends verification codes and request/price/status notifications.

## BenixPay payments
1. In the BenixSpace merchant hub (`https://benix.space/dashboard#pay`) activate the merchant account and copy the API secret key (`bp_sec_...`, or `bp_test_sec_...` for the sandbox simulator).
2. Set your webhook URL to `https://<your-domain>/api/webhooks/benixpay` and copy the webhook signing secret.
3. Add both to Vercel: `BENIXPAY_SECRET_KEY` and `BENIXPAY_WEBHOOK_SECRET`, then redeploy.
4. In the client dashboard a request shows a **Pay … with BenixPay** button. The API creates a hosted checkout through `POST /api/v1/benixpay/checkout`, redirects the client, and the signed `payment.successful` webhook marks the payment as paid.

Webhook signatures are HMAC-SHA256 over `<timestamp>.<raw-body>` with header `X-BenixPay-Signature: t=...,v1=...`, so the secret stored in BenixPay and `BENIXPAY_WEBHOOK_SECRET` must match exactly.

## Security and launch notes
Never commit secrets. Configure a verified Resend sender domain and production PostgreSQL with backups. Use HTTPS and publish a privacy policy. The admin email is checked on the server and is not exposed as a client-side secret. This is a deployable starter project; production deployment still requires your Vercel and database setup.
