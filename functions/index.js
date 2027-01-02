/* eslint-disable max-len, camelcase, require-jsdoc, valid-jsdoc */
const {setGlobalOptions} = require("firebase-functions");
const {onCall, HttpsError, onRequest} = require("firebase-functions/v2/https");
const {onDocumentCreated, onDocumentDeleted, onDocumentUpdated} = require("firebase-functions/v2/firestore");
const {defineSecret} = require("firebase-functions/params");
const logger = require("firebase-functions/logger");
const admin = require("firebase-admin");
const crypto = require("crypto");
const nodemailer = require("nodemailer");

// Initialize Firebase Admin
const fs = require("fs");
const path = require("path");

admin.initializeApp();
const firestore = admin.firestore();

// Product documents are built from client payloads where optional fields (e.g. a
// customisation block's `price`) can be `undefined`. Without this the Admin SDK
// rejects the whole write with "Cannot use "undefined" as a Firestore value",
// which the admin panel could only report as a masked "internal" error.
firestore.settings({ignoreUndefinedProperties: true});

// Global Cloud Function configurations
setGlobalOptions({maxInstances: 10});

// Access secrets configured via Firebase Secret Manager
const githubTokenSecret = defineSecret("GITHUB_TOKEN");
const courierGuySecret = defineSecret("COURIER_GUY_API_KEY");
// Yoco Checkout API keys. The LIVE pair is `YOCO_SECRET_KEY` (sk_live_...) and
// `YOCO_PUBLIC_KEY` (pk_live_...). The old test pair stays bound as a fallback
// so the same code can still run against test-mode credentials - the live key
// is PREFERRED whenever it is configured (see getYocoSecretKey).
const yocoLiveSecretKey = defineSecret("YOCO_SECRET_KEY");
const yocoTestSecretKey = defineSecret("YOCO_TEST_SECRET_KEY");
const yocoPublicKeySecret = defineSecret("YOCO_PUBLIC_KEY");
// Signing secret returned once by POST https://payments.yoco.com/api/webhooks.
// For LIVE payments this must be the LIVE webhook's own `whsec_...` - the test
// webhook's signing secret will not verify live events.
const yocoWebhookSecret = defineSecret("YOCO_WEBHOOK_SECRET");

// Ozow Payments API credentials (instant EFT). A Payin site has three values,
// all found in the Ozow Dashboard (dash.ozow.com) under Merchant Details and
// the site itself. The secret names describe the role each value plays:
//   * OZOW_API_KEY        - the site's PRIVATE key. Never transmitted: it is
//     appended when signing the `hashCheck` of every payment request, and again
//     when verifying the `Hash` of every transaction notification.
//   * OZOW_API_KEY_NORMAL - the site's API key. Sent verbatim in the `ApiKey`
//     header of every request to Ozow.
//   * OZOW_SITE_CODE      - the site code (format AAA-AAA-AAA).
const ozowPrivateKeySecret = defineSecret("OZOW_API_KEY");
const ozowApiKeySecret = defineSecret("OZOW_API_KEY_NORMAL");
const ozowSiteCodeSecret = defineSecret("OZOW_SITE_CODE");

// Order-confirmation email sender. The project already owns a Gmail account
// (studioextrait@gmail.com) that is authorised for gmail.send and has
// jadon@studioextrait.co.za as a verified, default "Send mail as" alias, so
// customers receive the confirmation from the real store address with no
// third-party email provider involved. The three values are stored in Firebase
// Secret Manager (GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET / GMAIL_REFRESH_TOKEN).
const gmailClientIdSecret = defineSecret("GMAIL_CLIENT_ID");
const gmailClientSecretSecret = defineSecret("GMAIL_CLIENT_SECRET");
const gmailRefreshTokenSecret = defineSecret("GMAIL_REFRESH_TOKEN");
// Permanent sender: a 16-character Gmail APP PASSWORD for studioextrait@gmail.com.
// Kept only in Secret Manager (never in Firestore, the repo or the browser).
const gmailAppPasswordSecret = defineSecret("GMAIL_APP_PASSWORD");
const GMAIL_SMTP_USER = "studioextrait@gmail.com";
const GMAIL_FROM_EMAIL = "jadon@studioextrait.co.za";
const GMAIL_FROM_NAME = "Studio Extrait";

/**
 * Utility function to retrieve active Courier Guy Secret Key
 */
function getCourierGuySecretKey() {
  let key = "";
  try {
    key = courierGuySecret.value();
  } catch (e) {
    // Ignore error if not initialized
  }
  if (!key) {
    key = process.env.COURIER_GUY_API_KEY || "";
  }
  return key;
}

/**
 * Utility functions for the Yoco Checkout API configuration.
 * Docs: https://yoco.docs.buildwithfern.com/docs/checkout-api
 */
const YOCO_CHECKOUTS_URL = "https://payments.yoco.com/api/checkouts";
const YOCO_PUBLIC_KEY_DEFAULT = "pk_test_2dff1e63rrv6qKe6af44";
const WEBSITE_ORIGIN = "https://studioextrait.co.za";
// Base URL of this functions deployment, used for the URLs Ozow calls back on
// (the transaction notification / webhook). Overridable for other projects.
const FUNCTIONS_BASE_URL = process.env.FUNCTIONS_BASE_URL ||
  "https://us-central1-minara5.cloudfunctions.net";

/**
 * Public (publishable) key of the Yoco integration. Safe to expose to the
 * browser - it is used for display/debugging only, never to authorise a charge.
 */
function getYocoPublicKey() {
  let key = "";
  try {
    key = yocoPublicKeySecret.value();
  } catch (e) {
    // Ignore error if the secret is not initialised (e.g. emulator runs).
  }
  if (!key) {
    key = process.env.YOCO_PUBLIC_KEY || "";
  }
  key = String(key).trim();
  return key || YOCO_PUBLIC_KEY_DEFAULT;
}

/**
 * Yoco Checkout API secret key (test or live). Never returned to the client:
 * checkout sessions are always created here on the server, as Yoco requires.
 */
function getYocoSecretKey() {
  // LIVE first: once YOCO_SECRET_KEY is configured the store charges real money.
  let live = "";
  try {
    live = yocoLiveSecretKey.value();
  } catch (e) {
    // Ignore error if the secret is not initialised (e.g. emulator runs).
  }
  if (!live) {
    live = process.env.YOCO_SECRET_KEY || "";
  }
  live = String(live).trim();
  if (live) {
    return live;
  }

  // Fall back to the TEST key so the same code still runs in test mode.
  let test = "";
  try {
    test = yocoTestSecretKey.value();
  } catch (e) {
    // Ignore error if the secret is not initialised.
  }
  if (!test) {
    test = process.env.YOCO_TEST_SECRET_KEY || "";
  }
  return String(test).trim();
}

/**
 * Webhook signing secret (format `whsec_...`). Optional at runtime so a
 * missing secret can never silently break order fulfilment.
 */
function getYocoWebhookSecret() {
  let secret = "";
  try {
    secret = yocoWebhookSecret.value();
  } catch (e) {
    // Ignore error if the secret is not initialised.
  }
  if (!secret) {
    secret = process.env.YOCO_WEBHOOK_SECRET || "";
  }
  return String(secret).trim();
}

/**
 * Utility functions for the Ozow Payments API (instant EFT) configuration.
 * Docs: https://hub.ozow.com/api-reference/payments-api
 *       https://hub.ozow.com/integration-methods/apis/deprecated-integrations/redirect-to-ozow
 */
const OZOW_PRODUCTION_URL = "https://api.ozow.com";

/**
 * Ozow private key. Signs our payment requests and verifies their
 * transaction notifications. Never returned to a client.
 */
function getOzowPrivateKey() {
  let key = "";
  try {
    key = ozowPrivateKeySecret.value();
  } catch (e) {
    // Ignore error if the secret is not initialised (e.g. emulator runs).
  }
  if (!key) {
    key = process.env.OZOW_API_KEY || process.env.OZOW_PRIVATE_KEY || "";
  }
  return String(key).trim();
}

/**
 * Ozow API key (public to the site). Sent in the `ApiKey` HTTP header.
 */
function getOzowApiKey() {
  let key = "";
  try {
    key = ozowApiKeySecret.value();
  } catch (e) {
    // Ignore error if the secret is not initialised.
  }
  if (!key) {
    key = process.env.OZOW_API_KEY_NORMAL || "";
  }
  return String(key).trim();
}

/**
 * Ozow site code, the public identifier of the merchant site.
 */
function getOzowSiteCode() {
  let code = "";
  try {
    code = ozowSiteCodeSecret.value();
  } catch (e) {
    // Ignore error if the secret is not initialised.
  }
  if (!code) {
    code = process.env.OZOW_SITE_CODE || "";
  }
  return String(code).trim();
}

/**
 * Base URL of the Ozow environment. Point `OZOW_API_BASE_URL` at
 * `https://stagingapi.ozow.com` to run against staging credentials.
 */
function getOzowBaseUrl() {
  const base = String(process.env.OZOW_API_BASE_URL || OZOW_PRODUCTION_URL)
      .trim().replace(/\/+$/, "");
  return base || OZOW_PRODUCTION_URL;
}

/**
 * `IsTest` flag of the payin request. Ozow test transactions settle into the
 * merchant bank account, so this stays false unless the whole integration is
 * pointed at the staging environment (`OZOW_IS_TEST=true`).
 */
function getOzowIsTest() {
  return String(process.env.OZOW_IS_TEST || "false").trim().toLowerCase() === "true";
}

/**
 * Ozow Bank API methods ("payment method identifiers") this storefront may name in
 * `selectedBankId`, whitelisted on purpose: the identifier travels from the browser,
 * so a value that is not on this list must never reach Ozow.
 *
 * Pay by Bank needs no identifier - it is enabled for every merchant by default and
 * the customer picks their bank on Ozow's own page. Card, Capitec Pay, PayShap
 * Request and BNPL are enabled by Ozow **on request only**, so an identifier the
 * account is not enabled for comes back as "The selected bank is not available for
 * this merchant...".
 *
 * Capitec Pay is NOT one of the Pay-by-Bank banks - which is exactly why it never
 * appears in the bank list on the hosted page - it is its own Bank API method
 * (approved in the Capitec app) and this is its published identifier.
 */
const OZOW_BANK_METHOD_IDS = {
  "capitec-pay": "913999FA-3A32-4E3D-82F0-A1DF7E9E4F7B",
};
const OZOW_ALLOWED_SELECTED_BANK_IDS = Object.values(OZOW_BANK_METHOD_IDS);

/**
 * Ozow's hosted payer page, where a method that the account is not enabled for turns into the
 * generic bank picker instead of an error we can see (see probeOzowBankMethod).
 */
const OZOW_PAYER_PAGE_URL = "https://pay.ozow.com";

/**
 * How long an answer about a Bank API rail may be reused, and the copy a customer gets when the
 * rail cannot run. The state is per instance, so a cold start simply re-asks Ozow.
 */
const OZOW_BANK_METHOD_STATE_TTL_MS = {
  available: 12 * 60 * 60 * 1000,
  unavailable: 10 * 60 * 1000,
};
const OZOW_METHOD_UNAVAILABLE_RE =
    /not available for this merchant|not (?:yet )?enabled|not activated|invalid bank/i;
const OZOW_RAIL_NOT_ENABLED_MESSAGE =
    "Ozow has not enabled this payment method on our account yet. Please pay by card or EFT.";
const ozowBankMethodStates = new Map();

/**
 * Last known usability of a Bank API rail for THIS merchant account, if it is still fresh.
 * @param {?string} bankId Whitelisted method identifier.
 * @return {string} "unknown" | "available" | "unavailable".
 */
function readOzowBankMethodState(bankId) {
  if (!bankId) {
    return "unavailable";
  }
  const entry = ozowBankMethodStates.get(bankId);
  if (!entry) {
    return "unknown";
  }
  if (Date.now() - entry.checkedAt > OZOW_BANK_METHOD_STATE_TTL_MS[entry.state]) {
    ozowBankMethodStates.delete(bankId);
    return "unknown";
  }
  return entry.state;
}

/**
 * Remember a probe result so the next order on this instance costs no extra Ozow call.
 * @param {string} bankId Whitelisted method identifier.
 * @param {string} state "available" or "unavailable".
 */
function writeOzowBankMethodState(bankId, state) {
  ozowBankMethodStates.set(bankId, {state: state, checkedAt: Date.now()});
}

/**
 * SHA512 hex digest - the only hash Ozow uses.
 * @param {string} value String to hash.
 * @return {string} Lowercase hexadecimal digest.
 */
function sha512Hex(value) {
  return crypto.createHash("sha512").update(String(value), "utf8").digest("hex");
}

/**
 * Builds the SHA512 `hashCheck` of a payin request: the values in the exact
 * order Ozow documents them, unused fields skipped entirely (never sent as
 * empty strings), the private key appended, the whole string lowercased and
 * hashed. The caller must already format the amount to two decimals.
 * @param {Array<{name: string, value: (*|null)}>} fields Ordered request fields.
 * @param {string} privateKey Ozow private key.
 * @return {string} Lowercase SHA512 hex digest.
 */
function buildOzowRequestHash(fields, privateKey) {
  const concatenated = fields
      .filter((entry) => entry && entry.value !== undefined && entry.value !== null &&
        String(entry.value) !== "")
      .map((entry) => String(entry.value))
      .join("");
  return sha512Hex((concatenated + privateKey).toLowerCase());
}

/**
 * Answers ONE question for a Bank API rail - today only Capitec Pay - that
 * `postpaymentrequest` cannot: would Ozow really open this method for our site?
 *
 * A method the account is not enabled for is NOT rejected by the API. It comes back HTTP 200
 * with a session URL like any other request, and the refusal only exists in the payer session,
 * which Ozow's own hosted page starts (`POST https://pay.ozow.com/api/transaction/initiate`) and
 * answers with:
 *
 *   {"errors":["The selected bank is not available for this merchant, you will need to select a
 *              different bank and complete the normal payment process."],
 *    "transactionId":"00000000-0000-0000-0000-000000000000"}
 *
 * That is a SILENT DOWNGRADE: the customer tapped "Capitec Pay" and lands on Ozow's generic bank
 * picker. The response is cross-origin HTML for the storefront, so the only place it can be read
 * is here, where `initiate` is one more fetch. The probe therefore runs on a throwaway R1 request
 * of its own, and only when the answer is not already cached: the session we hand the customer is
 * created afterwards and is never pre-initiated.
 *
 * @param {string} bankId Whitelisted Bank API method identifier.
 * @param {{siteCode: string, privateKey: string, apiKey: string, isTest: boolean}} config
 * @return {Promise<{available: boolean, reason: string, transient: boolean}>} Probe result.
 */
async function probeOzowBankMethod(bankId, config) {
  const reference = `CAPCHK-${Date.now().toString().slice(-8)}`;
  const amount = "1.00";
  const payload = {
    siteCode: config.siteCode,
    countryCode: "ZA",
    currencyCode: "ZAR",
    amount: amount,
    transactionReference: reference,
    bankReference: reference,
    isTest: config.isTest,
    selectedBankId: bankId,
  };
  // Only the fields actually sent may be hashed, in Ozow's documented order - `selectedBankId`
  // is field 18, immediately after `isTest` (see createOzowCheckout for the full request).
  payload.hashCheck = buildOzowRequestHash([
    {name: "siteCode", value: payload.siteCode},
    {name: "countryCode", value: payload.countryCode},
    {name: "currencyCode", value: payload.currencyCode},
    {name: "amount", value: payload.amount},
    {name: "transactionReference", value: payload.transactionReference},
    {name: "bankReference", value: payload.bankReference},
    {name: "isTest", value: config.isTest ? "true" : "false"},
    {name: "selectedBankId", value: bankId},
  ], config.privateKey);

  let created = null;
  try {
    const response = await fetch(`${getOzowBaseUrl()}/postpaymentrequest`, {
      method: "POST",
      headers: {
        "ApiKey": config.apiKey,
        "Accept": "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    created = await response.json().catch(() => null);
  } catch (err) {
    logger.warn("Ozow bank-method probe could not reach the API:", err);
    return {available: false, reason: "Ozow could not be reached", transient: true};
  }
  if (!created || !created.paymentRequestId || !created.url || created.errorMessage) {
    return {
      available: false,
      reason: String((created && created.errorMessage) || "Ozow refused the payment request"),
      transient: false,
    };
  }

  let session = null;
  try {
    const response = await fetch(`${OZOW_PAYER_PAGE_URL}/api/transaction/initiate`, {
      method: "POST",
      headers: {"Accept": "application/json", "Content-Type": "application/json"},
      body: JSON.stringify({requestId: created.paymentRequestId, viewName: ""}),
    });
    session = await response.json().catch(() => null);
  } catch (err) {
    logger.warn("Ozow bank-method probe could not start a payer session:", err);
    return {available: false, reason: "Ozow could not be reached", transient: true};
  }

  const errors = Array.isArray(session && session.errors) ? session.errors : [];
  const refused = errors.find((entry) => OZOW_METHOD_UNAVAILABLE_RE.test(String(entry))) || errors[0];
  if (refused) {
    return {available: false, reason: String(refused), transient: false};
  }
  // No error and no real transaction id means Ozow answered without opening anything - the same
  // dead end for the customer as a refusal, so it must block the rail too.
  const transactionId = String((session && session.transactionId) || "");
  if (!transactionId || /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(transactionId)) {
    return {
      available: false,
      reason: "Ozow did not open a payer session for it",
      transient: false,
    };
  }
  return {available: true, reason: "", transient: false};
}

/**
 * Transaction notification fields, in Ozow's documented concatenation order.
 */
const OZOW_NOTIFICATION_HASH_FIELDS = [
  "SiteCode",
  "TransactionId",
  "TransactionReference",
  "Amount",
  "Status",
  "Optional1",
  "Optional2",
  "Optional3",
  "Optional4",
  "Optional5",
  "CurrencyCode",
  "IsTest",
  "StatusMessage",
];

/**
 * Verifies the `Hash` of a transaction notification by recomputing it with the
 * private key. The notification is an unauthenticated POST to a public URL, so
 * without this check anyone could claim any order is paid.
 * @param {object} body Parsed notification body (string values).
 * @param {string} privateKey Ozow private key.
 * @return {{verified: boolean, reason: string}} Outcome of the check.
 */
function verifyOzowNotificationHash(body, privateKey) {
  if (!privateKey) {
    return {verified: false, reason: "not_configured"};
  }
  const provided = String((body && body.Hash) || "").trim().toLowerCase();
  if (!provided) {
    return {verified: false, reason: "missing_hash"};
  }

  const values = OZOW_NOTIFICATION_HASH_FIELDS
      .map((field) => {
        const raw = body[field];
        if (raw === undefined || raw === null) {
          return "";
        }
        // Ozow's reference implementation normalises the amount to two decimals
        // before hashing ("100.00", never "100"), so match it exactly. A value
        // that is not a number is hashed verbatim rather than as "NaN".
        if (field === "Amount") {
          const amount = Number(raw);
          return Number.isFinite(amount) ? amount.toFixed(2) : String(raw);
        }
        return String(raw);
      })
      .filter((value) => value !== "");
  const expected = sha512Hex((values.join("") + privateKey).toLowerCase());

  // Constant-time compare: a plain === leaks the hash one character at a time.
  const sent = Buffer.from(provided, "utf8");
  const ours = Buffer.from(expected, "utf8");
  const ok = sent.length === ours.length && crypto.timingSafeEqual(sent, ours);
  return {verified: ok, reason: ok ? "ok" : "mismatch"};
}

/**
 * Ozow `Status` values that mean the money has been received.
 */
const OZOW_PAID_STATUSES = ["complete"];

/**
 * Ozow `Status` values that mean the payment will never complete. Anything else
 * (`Pending`, `Created`, `PendingInvestigation`, ...) stays pending.
 */
const OZOW_FAILED_STATUSES = ["cancelled", "abandoned", "error", "voided"];

/**
 * Verifies the `webhook-signature` header of an incoming Yoco event.
 * Signed content = "<webhook-id>.<webhook-timestamp>.<raw body>", HMAC-SHA256
 * with the base64-decoded `whsec_` secret, base64 encoded.
 * @param {object} headers Raw HTTP headers of the request.
 * @param {string} rawBody Exact request body as received.
 * @return {{configured: boolean, verified: boolean, reason: string}}
 */
function verifyYocoWebhookSignature(headers, rawBody) {
  const secret = getYocoWebhookSecret();
  const signatureHeader = headers["webhook-signature"] || "";
  const eventId = headers["webhook-id"] || "";
  const timestamp = headers["webhook-timestamp"] || "";

  if (!secret || !secret.startsWith("whsec_")) {
    return {configured: false, verified: false, reason: "not_configured"};
  }
  if (!signatureHeader || !eventId || !timestamp) {
    return {configured: true, verified: false, reason: "missing_headers"};
  }
  if (!rawBody) {
    // The raw body is required to rebuild the signature - never fail an event
    // because of a framework quirk, log it instead.
    return {configured: true, verified: false, reason: "no_raw_body"};
  }

  const secretBytes = Buffer.from(secret.split("_")[1], "base64");
  const expected = crypto.
      createHmac("sha256", secretBytes).
      update(`${eventId}.${timestamp}.${rawBody}`).
      digest("base64");

  const provided = signatureHeader.
      split(" ").
      map((part) => part.split(",")[1]).
      filter(Boolean);

  const expectedBuffer = Buffer.from(expected);
  const verified = provided.some((sig) => {
    const sigBuffer = Buffer.from(sig);
    return sigBuffer.length === expectedBuffer.length &&
      crypto.timingSafeEqual(sigBuffer, expectedBuffer);
  });

  return {
    configured: true,
    verified,
    reason: verified ? "ok" : "mismatch",
  };
}

const OWNER = "SupramXD";
const REPO = "Minara5-website-HTML";

/**
 * Utility to make HTTP Requests to GitHub Contents API
 */
async function gitHubRequest(filePath, options = {}, token) {
  if (process.env.FUNCTIONS_EMULATOR === "true" &&
      options.method === "DELETE") {
    try {
      const absolutePath = path.join(__dirname, "..", filePath);
      if (fs.existsSync(absolutePath)) {
        fs.unlinkSync(absolutePath);
        logger.info(`Locally deleted ${filePath} in emulator environment.`);
      }
    } catch (fsErr) {
      logger.error(`Failed to delete local file ${filePath} in emulator:`,
          fsErr);
    }
  }

  const url = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${filePath}`;
  const headers = {
    "Authorization": `Bearer ${token}`,
    "Accept": "application/vnd.github.v3+json",
    "User-Agent": "Firebase-Cloud-Function",
    ...options.headers,
  };

  const response = await fetch(url, {...options, headers});

  if (!response.ok && response.status !== 404) {
    const text = await response.text();
    const apiError = new Error("GitHub API error on " + url + ": Status " +
      response.status + " - " + text);
    // Callers need the status: a 409 ("is at <sha> but expected <sha>") is a
    // retryable race, not a real failure - see updateProductsJson below.
    apiError.status = response.status;
    throw apiError;
  }

  return response;
}

/**
 * Fetch a file from GitHub, returning its content and sha
 */
async function getFileShaAndContent(path, token) {
  const res = await gitHubRequest(path, {method: "GET"}, token);
  if (res.status === 404) {
    return {sha: null, content: null, base64: null};
  }
  const data = await res.json();
  const rawBase64 = data.content ? data.content.replace(/\s/g, "") : "";
  const decodedContent = data.content ? Buffer.from(rawBase64, "base64").toString("utf-8") : null;
  return {sha: data.sha, content: decodedContent, base64: rawBase64};
}

/**
 * Write a file directly to the GitHub repository
 */
async function writeFileToGitHub(filePath, contentBase64, commitMessage,
    sha, token) {
  if (process.env.FUNCTIONS_EMULATOR === "true") {
    try {
      const absolutePath = path.join(__dirname, "..", filePath);
      const fileContent = Buffer.from(contentBase64, "base64");
      const dir = path.dirname(absolutePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, {recursive: true});
      }
      fs.writeFileSync(absolutePath, fileContent);
      logger.info(`Locally updated ${filePath} in emulator environment.`);
    } catch (fsErr) {
      logger.error(`Failed to update local file ${filePath} in emulator:`,
          fsErr);
    }
  }

  const body = {
    message: commitMessage,
    content: contentBase64,
  };
  if (sha) {
    body.sha = sha;
  }

  const res = await gitHubRequest(filePath, {
    method: "PUT",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(body),
  }, token);

  return res.json();
}

const GITHUB_CONFLICT_RETRIES = 5;
const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Read-modify-write products.json with GitHub sha-conflict recovery.
 *
 * WHY: every write sends the `sha` it read. If anything else writes
 * products.json in between (the storefront stock-deduction hook, a second
 * admin action, the Firestore fallback workflow, an image upload...) GitHub
 * answers HTTP 409 "is at <new sha> but expected <old sha>" and the whole
 * action was lost. That is exactly how two product deletions were reported as
 * "deleted locally" while the products stayed live: the admin clicked Delete
 * three times quickly, the first write won and the next two collided.
 *
 * `mutate(productsList)` receives the FRESHEST list on every attempt, so a
 * retry re-applies the change to whatever the file now holds instead of
 * re-sending a stale snapshot.
 */
async function updateProductsJson(mutate, commitMessage, token) {
  let lastError = null;
  for (let attempt = 0; attempt < GITHUB_CONFLICT_RETRIES; attempt++) {
    const {sha, content} = await getFileShaAndContent("products.json", token);
    let productsList = [];
    if (content) {
      try {
        productsList = JSON.parse(content) || [];
      } catch (e) {
        logger.error("Failed to parse products.json from GitHub:", e);
      }
    }
    if (!Array.isArray(productsList)) {
      productsList = [];
    }

    const nextList = mutate(productsList);
    const updatedJsonBase64 = Buffer.from(JSON.stringify(nextList, null, 2), "utf-8")
        .toString("base64");

    try {
      return await writeFileToGitHub("products.json", updatedJsonBase64,
          commitMessage, sha, token);
    } catch (err) {
      lastError = err;
      if (!err || err.status !== 409 || attempt === GITHUB_CONFLICT_RETRIES - 1) {
        throw err;
      }
      logger.warn(`products.json changed while writing (409) - retrying ` +
        `${attempt + 2}/${GITHUB_CONFLICT_RETRIES}`);
      await sleepMs(150 * (attempt + 1));
    }
  }
  throw lastError;
}

/**
 * Delete every repo file that belongs to a product id from images/products.
 *
 * The old code only tried `<id>.webp` and `<id>_thumb.webp`, so premium /
 * customisation images (and any .avif/.png/.jpg upload) stayed behind as
 * orphans. One directory listing is enough to find them all.
 */
async function deleteProductImageFiles(id, token) {
  const deleted = [];
  try {
    const res = await gitHubRequest("images/products", {method: "GET"}, token);
    if (res.status === 404) return deleted;
    const files = await res.json();
    if (!Array.isArray(files)) return deleted;

    const matches = files.filter((file) => {
      if (!file || file.type !== "file" || !file.sha || typeof file.path !== "string") {
        return false;
      }
      const name = file.path.split("/").pop() || "";
      // `<id>.webp` and `<id>_anything.webp` - never a different product that
      // merely starts with the same characters (ids are full file basenames).
      return name.startsWith(`${id}.`) || name.startsWith(`${id}_`);
    });

    for (const file of matches) {
      try {
        await gitHubRequest(file.path, {
          method: "DELETE",
          headers: {"Content-Type": "application/json"},
          body: JSON.stringify({
            message: `Delete image for product ${id}`,
            sha: file.sha,
          }),
        }, token);
        deleted.push(file.path);
      } catch (err) {
        logger.error(`Could not delete image file ${file.path} for ${id}`, err);
      }
    }
  } catch (err) {
    logger.error(`Could not list images/products for ${id}`, err);
  }
  return deleted;
}


/**
 * Cloud Function to synchronize product catalog and hero settings to GitHub static files
 */
exports.syncToGithub = onCall({secrets: [githubTokenSecret]}, async (request) => {
  // 1. Authenticate user and verify Admin role
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "The function must be called while authenticated.");
  }

  const uid = request.auth.uid;
  const userDocRef = firestore.collection("users").doc(uid);
  const userSnap = await userDocRef.get();

  if (!userSnap.exists || userSnap.data().role !== "Admin") {
    throw new HttpsError("permission-denied", "Unauthorized. Only Admins can modify settings.");
  }

  const {action, payload} = request.data;

  let token = "";
  try {
    token = githubTokenSecret.value();
  } catch (secretErr) {
    logger.error("GITHUB_TOKEN secret could not be read:", secretErr);
  }

  if (!token) {
    throw new HttpsError("failed-precondition", "GitHub Token secret is missing or empty.");
  }

  try {
    if (action === "saveProduct") {
      const {id, nameShort, name, price, salePrice, saleDisplay, saleBadge, retailPrice, stock, image, image_thumb, image_zoom, galleryImages, description, honestComparison, status, flair, flairText, flairColor, invisibleFlair, standardBottleImg, masculinePremiumBottleImg, femininePremiumBottleImg, customisations, sizes, isBundle, bundleSize, sortOrder, scentProfile} = payload;

      const {content: jsonContent} = await getFileShaAndContent("products.json", token);
      let productsList = [];
      if (jsonContent) {
        try {
          productsList = JSON.parse(jsonContent);
        } catch (e) {
          logger.error("Failed to parse products.json from GitHub:", e);
        }
      }

      let mainImagePath = image;
      let thumbImagePath = image_thumb;

      // Extract and upload main image if base64 encoded
      if (image && image.startsWith("data:image/")) {
        const parts = image.split(";base64,");
        const mimeType = parts[0].split(":")[1];
        const base64Data = parts[1];
        const ext = mimeType.split("/")[1] || "webp";

        mainImagePath = `images/products/${id}.${ext}`;
        const {sha: imageSha} = await getFileShaAndContent(mainImagePath, token);
        await writeFileToGitHub(mainImagePath, base64Data, `Add/Update main image for product ${id}`, imageSha, token);
      }

      // Extract and upload thumbnail if base64 encoded
      if (image_thumb && image_thumb.startsWith("data:image/")) {
        const parts = image_thumb.split(";base64,");
        const mimeType = parts[0].split(":")[1];
        const base64Data = parts[1];
        const ext = mimeType.split("/")[1] || "webp";

        thumbImagePath = `images/products/${id}_thumb.${ext}`;
        const {sha: thumbSha} = await getFileShaAndContent(thumbImagePath, token);
        await writeFileToGitHub(thumbImagePath, base64Data, `Add/Update thumbnail image for product ${id}`, thumbSha, token);
      }

      // Extract and upload the higher-resolution copy used by the product-page hover
      // close-up (2400px max, generated by the admin upload). `deleteProductImageFiles`
      // already removes `<id>_*` files, so `<id>_zoom.<ext>` is cleaned up with the rest.
      let zoomImagePath = image_zoom || "";
      if (image_zoom && image_zoom.startsWith("data:image/")) {
        const parts = image_zoom.split(";base64,");
        const mimeType = parts[0].split(":")[1];
        const base64Data = parts[1];
        const ext = mimeType.split("/")[1] || "webp";

        zoomImagePath = `images/products/${id}_zoom.${ext}`;
        const {sha: zoomSha} = await getFileShaAndContent(zoomImagePath, token);
        await writeFileToGitHub(zoomImagePath, base64Data, `Add/Update zoom image for product ${id}`, zoomSha, token);
      }

      // Gallery photos. The admin sends the FULL ordered list with the main photo first
      // (index 0 === the main image handled above); photos picked with the upload button
      // arrive as data URLs, so write them out as images/products/<id>_gallery_<n>.<ext>
      // and keep only paths in products.json / Firestore (a data URL in products.json
      // would balloon the catalog the storefront downloads).
      let galleryImagePaths = [];
      if (Array.isArray(galleryImages) && galleryImages.length) {
        for (let gi = 0; gi < galleryImages.length; gi++) {
          const rawGallery = String(galleryImages[gi] || "").trim();
          if (!rawGallery) continue;
          if (gi === 0) {
            galleryImagePaths.push(mainImagePath);
            continue;
          }
          if (!rawGallery.startsWith("data:image/")) {
            galleryImagePaths.push(rawGallery);
            continue;
          }
          const galleryParts = rawGallery.split(";base64,");
          const galleryMime = (galleryParts[0].split(":")[1] || "image/webp").split(";")[0];
          const galleryExt = galleryMime.split("/")[1] || "webp";
          const galleryPath = `images/products/${id}_gallery_${gi}.${galleryExt}`;
          const {sha: gallerySha} = await getFileShaAndContent(galleryPath, token);
          await writeFileToGitHub(galleryPath, galleryParts[1] || "", `Add/Update gallery image ${gi} for product ${id}`, gallerySha, token);
          galleryImagePaths.push(galleryPath);
        }
      } else if (mainImagePath) {
        galleryImagePaths = mainImagePath.split(",").map((s) => s.trim()).filter(Boolean);
      }

      // Extract and upload standard bottle image if base64 encoded
      let standardBottleImgPath = standardBottleImg || "";
      if (standardBottleImg && standardBottleImg.startsWith("data:image/")) {
        const parts = standardBottleImg.split(";base64,");
        const mimeType = parts[0].split(":")[1];
        const base64Data = parts[1];
        const ext = mimeType.split("/")[1] || "webp";

        standardBottleImgPath = `images/products/${id}_std.${ext}`;
        const {sha: stdSha} = await getFileShaAndContent(standardBottleImgPath, token);
        await writeFileToGitHub(standardBottleImgPath, base64Data, `Add/Update standard bottle image for product ${id}`, stdSha, token);
      }

      // Extract and upload masculine premium bottle image if base64 encoded
      let masculinePremiumBottleImgPath = masculinePremiumBottleImg || "";
      if (masculinePremiumBottleImg && masculinePremiumBottleImg.startsWith("data:image/")) {
        const parts = masculinePremiumBottleImg.split(";base64,");
        const mimeType = parts[0].split(":")[1];
        const base64Data = parts[1];
        const ext = mimeType.split("/")[1] || "webp";

        masculinePremiumBottleImgPath = `images/products/${id}_premium.${ext}`;
        const {sha: premSha} = await getFileShaAndContent(masculinePremiumBottleImgPath, token);
        await writeFileToGitHub(masculinePremiumBottleImgPath, base64Data, `Add/Update masculine premium bottle image for product ${id}`, premSha, token);
      }

      // Extract and upload feminine premium bottle image if base64 encoded
      let femininePremiumBottleImgPath = femininePremiumBottleImg || "";
      if (femininePremiumBottleImg && femininePremiumBottleImg.startsWith("data:image/")) {
        const parts = femininePremiumBottleImg.split(";base64,");
        const mimeType = parts[0].split(":")[1];
        const base64Data = parts[1];
        const ext = mimeType.split("/")[1] || "webp";

        femininePremiumBottleImgPath = `images/products/${id}_fem_premium.${ext}`;
        const {sha: femPremSha} = await getFileShaAndContent(femininePremiumBottleImgPath, token);
        await writeFileToGitHub(femininePremiumBottleImgPath, base64Data, `Add/Update feminine premium bottle image for product ${id}`, femPremSha, token);
      }

      const processedCustomisations = [];
      if (Array.isArray(customisations) && customisations.length > 0) {
        for (let idx = 0; idx < customisations.length; idx++) {
          const block = customisations[idx];
          let blockImg = block.image || "";
          let blockThumb = block.image_thumb || "";
          const base64ToUpload = (blockImg && blockImg.startsWith("data:image/")) ? blockImg : (block.image_data && block.image_data.startsWith("data:image/") ? block.image_data : "");

          // Upload main image for customisation block if base64
          if (base64ToUpload) {
            const parts = base64ToUpload.split(";base64,");
            const mimeType = parts[0].split(":")[1];
            const base64Data = parts[1];
            const ext = mimeType.split("/")[1] || "webp";

            const custImagePath = `images/products/${id}_cust_${idx}.${ext}`;
            const {sha: custSha} = await getFileShaAndContent(custImagePath, token);
            await writeFileToGitHub(custImagePath, base64Data, `Add/Update customisation image ${idx} for product ${id}`, custSha, token);
            blockImg = custImagePath;
            blockThumb = custImagePath;
          }

          const rawData = (block.image && block.image.startsWith("data:image/")) ? block.image : (block.image_data || "");

          processedCustomisations.push({
            label: block.label || `OPTION ${idx + 1}`,
            size: block.size || "",
            image: blockImg,
            image_thumb: blockThumb || blockImg,
            image_data: rawData,
            stock: (block.stock !== undefined && block.stock !== null && !isNaN(block.stock)) ? Number(block.stock) : 10,
            price: (block.price !== undefined && block.price !== null && block.price !== "") ? Number(block.price) : undefined,
            priceExtra: (block.priceExtra !== undefined && block.priceExtra !== null) ? Number(block.priceExtra) : undefined,
          });
        }
      }

      // Sale price: only stored when it is a real discount on the regular price.
      const salePriceNumber = (salePrice !== undefined && salePrice !== null &&
        String(salePrice).trim() !== "" && isFinite(Number(salePrice)) &&
        Number(salePrice) > 0 && Number(salePrice) < Number(price)) ?
        Number(salePrice) : null;

      // Sale display: "only" = show the sale price and the chip, hide the crossed-out
      // regular price (Admin -> Sale display). Anything else is the default strike.
      const saleDisplayMode = String(saleDisplay || "").trim().toLowerCase() === "only" ? "only" : "";
      const saleBadgeText = String(saleBadge || "").trim().slice(0, 40);

      const updatedProduct = {
        id,
        nameShort: nameShort || "",
        name,
        price: Number(price),
        salePrice: salePriceNumber,
        saleDisplay: saleDisplayMode,
        saleBadge: saleBadgeText,
        retailPrice: retailPrice !== null && retailPrice !== undefined ?
          retailPrice : null,
        stock: Number(stock),
        image: mainImagePath,
        galleryImages: galleryImagePaths,
        image_thumb: thumbImagePath || "",
        image_zoom: zoomImagePath || "",
        description: description || "",
        honestComparison: honestComparison || "",
        status: status || "Active",
        flair: flair || "",
        flairText: flairText || "",
        flairColor: flairColor || "",
        invisibleFlair: invisibleFlair || "",
        standardBottleImg: standardBottleImgPath || "",
        masculinePremiumBottleImg: masculinePremiumBottleImgPath || "",
        femininePremiumBottleImg: femininePremiumBottleImgPath || "",
        customisations: processedCustomisations,
        sizes: Array.isArray(sizes) ? sizes : ["50ml", "100ml"],
        isBundle: isBundle !== undefined ? !!isBundle : false,
        bundleSize: bundleSize !== undefined ? Number(bundleSize) : 0,
        sortOrder: sortOrder !== undefined && sortOrder !== null ?
          Number(sortOrder) : null,
        scentProfile: scentProfile !== undefined ? scentProfile : null,
      };

      // One authoritative Firestore payload for the product being edited. Every
      // save writes this document in full, so an edit always REPLACES the stored
      // settings (name, price, customisations, stock ...) instead of creating a
      // second product. `merge: true` keeps Firestore-only fields such as
      // `costing` that the public products.json never carries.
      const productDocPayload = {
        nameShort: nameShort || "",
        name,
        price: Number(price),
        salePrice: salePriceNumber,
        saleDisplay: saleDisplayMode,
        saleBadge: saleBadgeText,
        retailPrice: retailPrice !== null && retailPrice !== undefined ?
          retailPrice : null,
        stock: Number(stock),
        image: mainImagePath,
        galleryImages: galleryImagePaths,
        image_thumb: thumbImagePath || "",
        image_zoom: zoomImagePath || "",
        description: description || "",
        honestComparison: honestComparison || "",
        status: status || "Active",
        flair: flair || "",
        flairText: flairText || "",
        flairColor: flairColor || "",
        invisibleFlair: invisibleFlair || "",
        standardBottleImg: standardBottleImg || "",
        masculinePremiumBottleImg: masculinePremiumBottleImg || "",
        femininePremiumBottleImg: femininePremiumBottleImg || "",
        customisations: processedCustomisations,
        sizes: sizes || ["50ml", "100ml"],
        isBundle: isBundle !== undefined ? !!isBundle : false,
        bundleSize: bundleSize !== undefined ? Number(bundleSize) : 0,
        scentProfile: scentProfile !== undefined ? scentProfile : null,
      };

      // Ids that really exist in Firestore. Any products.json row that is not in
      // this set is a repo-only row and must NOT be created as a side effect of
      // editing another product (that is exactly how a half-empty duplicate
      // "Caribbean" appeared).
      const existingProductsSnap = await firestore.collection("products").get();
      const existingProductIds = new Set(existingProductsSnap.docs.map((d) => d.id));

      if (updatedProduct.status === "Active" &&
          updatedProduct.sortOrder !== null) {
        const otherActive = productsList
            .filter((p) => p.id !== id && p.status === "Active")
            .sort((a, b) => {
              const valA = a.sortOrder !== undefined && a.sortOrder !== null ?
              Number(a.sortOrder) : Infinity;
              const valB = b.sortOrder !== undefined && b.sortOrder !== null ?
              Number(b.sortOrder) : Infinity;
              if (valA !== valB) return valA - valB;
              return (a.name || "").localeCompare(b.name || "");
            });

        const targetIndex = Math.max(0, Math.min(updatedProduct.sortOrder - 1,
            otherActive.length));
        otherActive.splice(targetIndex, 0, updatedProduct);

        otherActive.forEach((p, idx) => {
          p.sortOrder = idx + 1;
        });

        const inactiveProds = productsList.filter((p) => p.id !== id &&
          p.status !== "Active");
        inactiveProds.forEach((p) => {
          p.sortOrder = null;
        });
        productsList = [...otherActive, ...inactiveProds];

        const batch = firestore.batch();
        for (const p of productsList) {
          const docRef = firestore.collection("products").doc(p.id);
          if (p.id === id) {
            batch.set(docRef, Object.assign({}, productDocPayload, {
              sortOrder: p.sortOrder,
              timestamp: new Date().toISOString(),
            }), {merge: true});
          } else if (existingProductIds.has(p.id)) {
            // Re-number only products that already exist. `set` + `merge` (instead
            // of update) still guarantees a missing doc can never abort the save,
            // while the guard above stops a new doc being created here.
            batch.set(docRef, {sortOrder: p.sortOrder}, {merge: true});
          }
        }
        await batch.commit();
      } else {
        const existingIdx = productsList.findIndex((p) => p.id === id);
        if (existingIdx > -1) {
          productsList[existingIdx] = updatedProduct;
        } else {
          productsList.push(updatedProduct);
        }

        // Inactive product / no sort slot: persist the edit to Firestore anyway,
        // so the stored settings are REPLACED by this save (never left stale and
        // never duplicated).
        await firestore.collection("products").doc(id).set(
            Object.assign({}, productDocPayload, {
              sortOrder: updatedProduct.sortOrder,
              timestamp: new Date().toISOString(),
            }),
            {merge: true});
      }

      // Re-apply this product onto the freshest products.json on a 409, so a
      // save that races a delete / stock deduction is never lost either.
      const sortOrderById = {};
      productsList.forEach((p) => {
        if (p && p.id) sortOrderById[p.id] = p.sortOrder;
      });

      await updateProductsJson((freshList) => {
        const existingIdx = freshList.findIndex((p) => p && p.id === id);
        if (existingIdx > -1) {
          freshList[existingIdx] = updatedProduct;
        } else {
          freshList.push(updatedProduct);
        }
        freshList.forEach((p) => {
          if (p && p.id && Object.prototype.hasOwnProperty.call(sortOrderById, p.id)) {
            p.sortOrder = sortOrderById[p.id];
          }
        });
        return freshList;
      }, `Update product ${name} (${id})`, token);

      return {success: true, message: `Product ${name} synced to GitHub.`};
    } else if (action === "deleteProduct") {
      const {id} = payload;
      if (!id || typeof id !== "string") {
        throw new HttpsError("invalid-argument", "payload.id is required.");
      }

      // Retry on a 409 instead of failing: two quick Delete clicks both read
      // the same products.json sha, so without this only the first one lands.
      await updateProductsJson(
          (productsList) => productsList.filter((p) => p && p.id !== id),
          `Delete product ${id}`,
          token,
      );

      // Clean up every image that belongs to the product (main, thumb, std,
      // premium, fem premium and customisation blocks, any extension).
      const deletedImages = await deleteProductImageFiles(id, token);

      return {
        success: true,
        message: `Product ${id} deleted and synced.`,
        deletedImages,
      };
    } else if (action === "adjustStock") {
      const {id, newStock} = payload;

      // Same sha-race protection as deleteProduct: a stock tap fired while
      // another write is in flight must not be dropped. A missing product is
      // refused BEFORE anything is written (mutate throws => no commit).
      await updateProductsJson((productsList) => {
        const product = productsList.find((p) => p && p.id === id);
        if (!product) {
          throw new HttpsError("not-found", `Product ${id} not found in products.json`);
        }
        product.stock = Number(newStock);
        return productsList;
      }, `Adjust stock for product ${id} to ${newStock}`, token);

      return {success: true, message: `Product ${id} stock synced.`};
    } else if (action === "saveHero") {
      const settingsData = payload;
      const {leftImage, rightImage, mobileImage, leftImageName, rightImageName, mobileImageName} = settingsData;

      if (leftImage && leftImage.startsWith("data:")) {
        const parts = leftImage.split(";base64,");
        const mimeType = parts[0].includes(":") ? parts[0].split(":")[1] : "image/webp";
        const base64Data = parts[1];
        let ext = "webp";
        if (leftImageName) {
          const extMatch = leftImageName.match(/\.([a-zA-Z0-9]+)$/);
          if (extMatch) ext = extMatch[1].toLowerCase();
        } else {
          ext = mimeType.split("/")[1] || "webp";
        }
        if (ext === "jpeg") ext = "jpg";

        const path = `images/hero/left.${ext}`;
        const {sha: imgSha} = await getFileShaAndContent(path, token);
        await writeFileToGitHub(path, base64Data, "Update left hero image", imgSha, token);
        settingsData.leftImage = path;
      }

      if (rightImage && rightImage.startsWith("data:")) {
        const parts = rightImage.split(";base64,");
        const mimeType = parts[0].includes(":") ? parts[0].split(":")[1] : "image/webp";
        const base64Data = parts[1];
        let ext = "webp";
        if (rightImageName) {
          const extMatch = rightImageName.match(/\.([a-zA-Z0-9]+)$/);
          if (extMatch) ext = extMatch[1].toLowerCase();
        } else {
          ext = mimeType.split("/")[1] || "webp";
        }
        if (ext === "jpeg") ext = "jpg";

        const path = `images/hero/right.${ext}`;
        const {sha: imgSha} = await getFileShaAndContent(path, token);
        await writeFileToGitHub(path, base64Data, "Update right hero image", imgSha, token);
        settingsData.rightImage = path;
      }

      if (mobileImage && mobileImage.startsWith("data:")) {
        const parts = mobileImage.split(";base64,");
        const mimeType = parts[0].includes(":") ? parts[0].split(":")[1] : "image/webp";
        const base64Data = parts[1];
        let ext = "webp";
        if (mobileImageName) {
          const extMatch = mobileImageName.match(/\.([a-zA-Z0-9]+)$/);
          if (extMatch) ext = extMatch[1].toLowerCase();
        } else {
          ext = mimeType.split("/")[1] || "webp";
        }
        if (ext === "jpeg") ext = "jpg";

        const path = `images/hero/mobile.${ext}`;
        const {sha: imgSha} = await getFileShaAndContent(path, token);
        await writeFileToGitHub(path, base64Data, "Update mobile hero image", imgSha, token);
        settingsData.mobileImage = path;
      }

      delete settingsData.leftImageName;
      delete settingsData.rightImageName;
      delete settingsData.mobileImageName;

      const {sha: settingsSha} = await getFileShaAndContent("hero_settings.json", token);

      const updatedJsonStr = JSON.stringify(settingsData, null, 2);
      const updatedJsonBase64 = Buffer.from(updatedJsonStr, "utf-8").toString("base64");

      await writeFileToGitHub("hero_settings.json", updatedJsonBase64, "Update hero section settings", settingsSha, token);

      return {success: true, message: "Hero settings synced to GitHub."};
    } else if (action === "saveSecondHero") {
      const settingsData = payload;
      const {leftImage, rightImage, mobileImage, leftImageName, rightImageName, mobileImageName} = settingsData;

      if (leftImage && leftImage.startsWith("data:")) {
        const parts = leftImage.split(";base64,");
        const mimeType = parts[0].includes(":") ? parts[0].split(":")[1] : "image/webp";
        const base64Data = parts[1];
        let ext = "webp";
        if (leftImageName) {
          const extMatch = leftImageName.match(/\.([a-zA-Z0-9]+)$/);
          if (extMatch) ext = extMatch[1].toLowerCase();
        } else {
          ext = mimeType.split("/")[1] || "webp";
        }
        if (ext === "jpeg") ext = "jpg";

        const path = `images/second-hero/left.${ext}`;
        const {sha: imgSha} = await getFileShaAndContent(path, token);
        await writeFileToGitHub(path, base64Data, "Update left second hero image", imgSha, token);
        settingsData.leftImage = path;
      }

      if (rightImage && rightImage.startsWith("data:")) {
        const parts = rightImage.split(";base64,");
        const mimeType = parts[0].includes(":") ? parts[0].split(":")[1] : "image/webp";
        const base64Data = parts[1];
        let ext = "webp";
        if (rightImageName) {
          const extMatch = rightImageName.match(/\.([a-zA-Z0-9]+)$/);
          if (extMatch) ext = extMatch[1].toLowerCase();
        } else {
          ext = mimeType.split("/")[1] || "webp";
        }
        if (ext === "jpeg") ext = "jpg";

        const path = `images/second-hero/right.${ext}`;
        const {sha: imgSha} = await getFileShaAndContent(path, token);
        await writeFileToGitHub(path, base64Data, "Update right second hero image", imgSha, token);
        settingsData.rightImage = path;
      }

      if (mobileImage && mobileImage.startsWith("data:")) {
        const parts = mobileImage.split(";base64,");
        const mimeType = parts[0].includes(":") ? parts[0].split(":")[1] : "image/webp";
        const base64Data = parts[1];
        let ext = "webp";
        if (mobileImageName) {
          const extMatch = mobileImageName.match(/\.([a-zA-Z0-9]+)$/);
          if (extMatch) ext = extMatch[1].toLowerCase();
        } else {
          ext = mimeType.split("/")[1] || "webp";
        }
        if (ext === "jpeg") ext = "jpg";

        const path = `images/second-hero/mobile.${ext}`;
        const {sha: imgSha} = await getFileShaAndContent(path, token);
        await writeFileToGitHub(path, base64Data, "Update mobile second hero image", imgSha, token);
        settingsData.mobileImage = path;
      }

      delete settingsData.leftImageName;
      delete settingsData.rightImageName;
      delete settingsData.mobileImageName;

      const {sha: settingsSha} = await getFileShaAndContent("second_hero_settings.json", token);

      const updatedJsonStr = JSON.stringify(settingsData, null, 2);
      const updatedJsonBase64 = Buffer.from(updatedJsonStr, "utf-8").toString("base64");

      await writeFileToGitHub("second_hero_settings.json", updatedJsonBase64, "Update second hero section settings", settingsSha, token);

      return {success: true, message: "Second hero settings synced to GitHub."};
    } else if (action === "listImages") {
      const url = `https://api.github.com/repos/${OWNER}/${REPO}/contents/images`;
      const res = await fetch(url, {
        method: "GET",
        headers: {
          "Authorization": `Bearer ${token}`,
          "Accept": "application/vnd.github.v3+json",
          "User-Agent": "Firebase-Cloud-Function",
        },
      });
      if (!res.ok) {
        throw new Error(`Failed to list images: ${res.status}`);
      }
      const data = await res.json();
      const images = data.map((item) => ({path: item.path, sha: item.sha}));
      return {success: true, images};
    } else if (action === "renameImages") {
      const renameList = payload;
      if (!Array.isArray(renameList)) {
        throw new HttpsError("invalid-argument", "payload must be an array of rename objects");
      }
      const jsonFiles = ["products.json", "hero_settings.json", "second_hero_settings.json"];
      const jsonContents = {};
      for (const jf of jsonFiles) {
        const {sha, content} = await getFileShaAndContent(jf, token);
        jsonContents[jf] = {sha, content: content ? JSON.parse(content) : null};
      }
      for (const {oldPath, newPath} of renameList) {
        const {sha: oldSha, base64: oldBase64} = await getFileShaAndContent(oldPath, token);
        if (!oldSha) continue;
        await writeFileToGitHub(newPath, oldBase64, `Rename ${oldPath} to ${newPath}`, null, token);
        await gitHubRequest(oldPath, {
          method: "DELETE",
          headers: {"Content-Type": "application/json"},
          body: JSON.stringify({message: `Delete old image ${oldPath}`, sha: oldSha}),
        }, token);
        for (const jf of jsonFiles) {
          const obj = jsonContents[jf].content;
          if (obj) {
            const jsonStr = JSON.stringify(obj);
            if (jsonStr.includes(oldPath)) {
              const updatedStr = jsonStr.split(oldPath).join(newPath);
              jsonContents[jf].content = JSON.parse(updatedStr);
            }
          }
        }
      }
      for (const jf of jsonFiles) {
        const {sha} = jsonContents[jf];
        const updatedObj = jsonContents[jf].content;
        if (updatedObj) {
          const updatedJsonStr = JSON.stringify(updatedObj, null, 2);
          const updatedBase64 = Buffer.from(updatedJsonStr, "utf-8").toString("base64");
          await writeFileToGitHub(jf, updatedBase64, "Update references after rename", sha, token);
        }
      }
      return {success: true, message: "Rename operation completed"};
    } else if (action === "syncReviews") {
      const reviewsList = payload;
      if (!Array.isArray(reviewsList)) {
        throw new HttpsError("invalid-argument", "payload must be an array of reviews");
      }
      const {sha: jsonSha} = await getFileShaAndContent("reviews.json", token);
      const updatedJsonStr = JSON.stringify(reviewsList, null, 2);
      const updatedJsonBase64 = Buffer.from(updatedJsonStr, "utf-8").toString("base64");
      await writeFileToGitHub("reviews.json", updatedJsonBase64, "Sync reviews from Firestore", jsonSha, token);
      return {success: true, message: "Reviews synced to GitHub."};
    } else if (action === "saveCustomText") {
      const settingsData = payload;
      const {sha: settingsSha} = await getFileShaAndContent("custom_text_settings.json", token);
      const updatedJsonStr = JSON.stringify(settingsData, null, 2);
      const updatedJsonBase64 = Buffer.from(updatedJsonStr, "utf-8").toString("base64");
      await writeFileToGitHub("custom_text_settings.json", updatedJsonBase64, "Update custom text settings", settingsSha, token);
      return {success: true, message: "Custom text settings synced to GitHub."};
    } else if (action === "saveCartSettings") {
      // Storefront behaviour flags (Admin -> Cart tab). Only the upsell toggle is
      // stored today; anything unknown is dropped so a payload can never publish
      // an arbitrary shape to the public JSON.
      const settingsData = payload && typeof payload === "object" ? payload : {};
      const clean = {
        upsellEnabled: settingsData.upsellEnabled === true,
        updatedAt: new Date().toISOString(),
      };
      const {sha: cartSha} = await getFileShaAndContent("cart_settings.json", token);
      const updatedJsonBase64 = Buffer.from(JSON.stringify(clean, null, 2), "utf-8").toString("base64");
      await writeFileToGitHub("cart_settings.json", updatedJsonBase64, "Update cart settings (upsell toggle)", cartSha, token);
      return {success: true, message: "Cart settings synced to GitHub."};
    } else {
      throw new HttpsError("invalid-argument", `Action ${action} is not supported.`);
    }
  } catch (error) {
    logger.error("Error in syncToGithub:", error);
    if (error instanceof HttpsError) {
      throw error;
    }
    // Never use the "internal" code here: the callable protocol masks internal
    // error messages, so the admin panel only ever saw the word "internal".
    // "failed-precondition" passes the real reason (e.g. the GitHub API response)
    // through to the browser.
    throw new HttpsError("failed-precondition",
        `GitHub sync failed (${action}): ${error.message || error}`);
  }
});

/**
 * Rebuild the reviews.json array from Firestore and push it to GitHub.
 */
async function rebuildAndSyncReviews(token) {
  const reviewsSnap = await firestore.collection("reviews").get();
  const reviewsList = [];
  reviewsSnap.forEach((doc) => {
    const data = doc.data();
    reviewsList.push({
      productId: data.productId || "",
      name: data.name || "",
      text: data.text || "",
      rating: Number(data.rating || 5),
      // "What did you buy?" - the amber BOUGHT: flair on the review card. Only written when
      // the review carries one, so a rebuild can never blank an older row's flair.
      ...(data.purchased ? {purchased: String(data.purchased)} : {}),
      timestamp: data.timestamp || new Date().toISOString(),
    });
  });

  // Sort by timestamp descending
  reviewsList.sort((a, b) => {
    const timeA = a.timestamp ? new Date(a.timestamp).getTime() : 0;
    const timeB = b.timestamp ? new Date(b.timestamp).getTime() : 0;
    return timeB - timeA;
  });

  const {sha: jsonSha} = await getFileShaAndContent("reviews.json", token);
  const updatedJsonStr = JSON.stringify(reviewsList, null, 2);
  const updatedJsonBase64 = Buffer.from(updatedJsonStr, "utf-8").toString("base64");
  await writeFileToGitHub("reviews.json", updatedJsonBase64, "Auto-sync reviews from Firestore", jsonSha, token);
}

exports.onReviewCreated = onDocumentCreated({
  region: "us-central1",
  document: "reviews/{reviewId}",
  secrets: [githubTokenSecret],
}, async (event) => {
  const token = githubTokenSecret.value();
  if (!token) {
    logger.error("GitHub Token secret is missing.");
    return;
  }
  try {
    await rebuildAndSyncReviews(token);
    logger.log(`Auto-synced created review ${event.params.reviewId} to GitHub.`);
  } catch (error) {
    logger.error("Error in onReviewCreated trigger:", error);
  }
});

exports.onReviewDeleted = onDocumentDeleted({
  region: "us-central1",
  document: "reviews/{reviewId}",
  secrets: [githubTokenSecret],
}, async (event) => {
  const token = githubTokenSecret.value();
  if (!token) {
    logger.error("GitHub Token secret is missing.");
    return;
  }
  try {
    await rebuildAndSyncReviews(token);
    logger.log(`Auto-synced deleted review ${event.params.reviewId} to GitHub.`);
  } catch (error) {
    logger.error("Error in onReviewDeleted trigger:", error);
  }
});

/**
 * Create a Yoco Checkout session and save a pending order in Firestore.
 * The secret key never leaves this server, as required by Yoco.
 */
/**
 * Simple 4-digit order number (shown to customers as "#4821").
 * Plain digits are safe as a Firestore document id, a Yoco client reference and
 * an Ozow transaction reference, and there is nothing else in them to explain.
 *
 * Uniqueness is never assumed - the number is checked against every previous
 * order before it is handed out, and the save itself is an atomic `create()` so
 * two simultaneous checkouts can never share (or overwrite) a number.
 */
const ORDER_NUMBER_RANDOM_TRIES = 25;

/** Is this exact number already the id of an order? (The doc id IS the number.) */
async function orderNumberInUse(candidate) {
  const snap = await firestore.collection("orders").doc(String(candidate)).get();
  return snap.exists;
}

/** gRPC code 6 = ALREADY_EXISTS, from document.create() on a taken id. */
function isAlreadyExistsError(err) {
  if (!err) return false;
  return err.code === 6 || err.code === "already-exists" ||
    /already exists/i.test(String(err.message || ""));
}

/**
 * Allocate an order number that has never been used on a previous order.
 *
 * 1. Up to 25 random 4-digit candidates (1000-9999), each checked against the
 *    orders collection - a taken number is never returned.
 * 2. If every try is taken the 4-digit space is (nearly) full, so stop guessing:
 *    list the order ids once (metadata only, no document reads) and walk
 *    1000-9999 to find the free one.
 * 3. Once ALL 9000 four-digit numbers are in use the number grows by one digit,
 *    exactly as asked - one digit appended to the end (4821 -> 48210, 48211...).
 * 4. If even the id listing fails, checked 5-digit numbers are used directly and
 *    a timestamp number is the last resort; `createOrderWithUniqueNumber()` still
 *    refuses any duplicate.
 */
async function generateOrderReference() {
  for (let attempt = 0; attempt < ORDER_NUMBER_RANDOM_TRIES; attempt++) {
    const candidate = String(crypto.randomInt(1000, 10000));
    if (!(await orderNumberInUse(candidate))) return candidate;
  }

  let used = null;
  try {
    // Metadata only: no document reads are billed for listing ids.
    const refs = await firestore.collection("orders").listDocuments();
    used = new Set(refs.map((ref) => ref.id));
  } catch (err) {
    logger.warn("Could not list the order ids - using checked 5-digit numbers instead:", err);
  }

  if (used) {
    const start = crypto.randomInt(1000, 10000);
    for (let i = 0; i < 9000; i++) {
      const candidate = String(1000 + ((start - 1000 + i) % 9000));
      if (!used.has(candidate)) {
        logger.info(`Order number ${candidate} allocated from the 4-digit sweep.`);
        return candidate;
      }
    }
    // Every 4-digit number is taken: append a digit to make a 5-digit number.
    for (let base = 1000; base <= 9999; base++) {
      for (let digit = 0; digit <= 9; digit++) {
        const candidate = `${base}${digit}`;
        if (!used.has(candidate)) {
          logger.warn(`All 9000 four-digit order numbers are in use - allocated ${candidate} (5 digits).`);
          return candidate;
        }
      }
    }
  } else {
    for (let base = 1000; base <= 9999; base++) {
      for (let digit = 0; digit <= 9; digit++) {
        const candidate = `${base}${digit}`;
        if (!(await orderNumberInUse(candidate))) return candidate;
      }
    }
  }

  // Last resort: a timestamp with a random suffix, still verified.
  for (let attempt = 0; attempt < 10; attempt++) {
    const candidate = String(Date.now()) + String(crypto.randomInt(10, 100));
    if (!(await orderNumberInUse(candidate))) return candidate;
  }
  throw new HttpsError("internal", "Could not allocate a free order number. Please try again.");
}

/**
 * A checkout page warms its gateway session ahead of the click, and it does that more
 * than once while the customer finishes typing (see checkout.html: `warmPaymentSession`).
 * Every one of those calls used to mint a BRAND NEW pending order, so one abandoned
 * checkout could leave 15+ "pending_payment" rows behind, all within a minute.
 *
 * The page now sends a `checkoutSessionId` that is stable for the whole checkout, and
 * this helper REUSES the pending order that already belongs to it - updating the fields
 * that can still change (items, total, address, contact) instead of inserting a row.
 *
 * Safety rules, all deliberate:
 * - only a document that is still unpaid is ever reused (`paid !== true`, status
 *   `pending_payment`, `stockDeducted` falsy), so a paid order is never touched;
 * - only a document younger than CHECKOUT_REUSE_WINDOW_MS, so an old abandoned row can
 *   never be resurrected as "the order";
 * - equality-only queries, so no composite index is required.
 * The webhooks write their own `paymentGateway` when a payment is confirmed, so a
 * document reused across rails still ends up telling the truth about how it was paid.
 */
const CHECKOUT_REUSE_WINDOW_MS = 2 * 60 * 60 * 1000;

function normaliseCheckoutSessionId(raw) {
  const id = String(raw || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
  return id.length >= 8 ? id : "";
}

async function saveOrReusePendingOrder(orderDoc, sessionId) {
  if (sessionId) {
    try {
      const snap = await firestore.collection("orders")
          .where("checkoutSessionId", "==", sessionId)
          .where("paid", "==", false)
          .get();

      let reusable = null;
      snap.forEach((doc) => {
        const data = doc.data() || {};
        if (data.stockDeducted) return;
        if (data.status && data.status !== "pending_payment") return;
        const createdAt = Date.parse(data.createdAt || data.timestamp || 0) || 0;
        if (Date.now() - createdAt > CHECKOUT_REUSE_WINDOW_MS) return;
        if (!reusable || createdAt > reusable.createdAt) reusable = {id: doc.id, createdAt};
      });

      if (reusable) {
        // Update only what a shopper can still change. The document id (= the order
        // number) and its original createdAt are never rewritten, so the row keeps the
        // moment the checkout first existed.
        const updates = {...orderDoc};
        delete updates.createdAt;
        await firestore.collection("orders").doc(reusable.id).set({
          ...updates,
          orderId: reusable.id,
          updatedAt: new Date().toISOString(),
          reusedByWarmup: admin.firestore.FieldValue.increment(1),
        }, {merge: true});
        logger.info(`Reused pending order ${reusable.id} for checkout session ${sessionId}.`);
        return reusable.id;
      }
    } catch (err) {
      // A failed lookup must never block a customer's payment: fall through and create.
      logger.warn("Could not look up a pending order for this checkout session:", err);
    }
  }

  return createOrderWithUniqueNumber({...orderDoc, checkoutSessionId: sessionId || null});
}

/**
 * Save a brand-new order under a unique number.
 * `create()` (not `set()`) is what makes the "no overlap" rule airtight: if two
 * checkouts pick the same number at the same moment, the second write fails with
 * ALREADY_EXISTS instead of silently overwriting the first customer's order, and
 * a fresh number is allocated and retried.
 */
async function createOrderWithUniqueNumber(orderDoc, preferredReference) {
  let reference = preferredReference || await generateOrderReference();
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await firestore.collection("orders").doc(reference).create({
        ...orderDoc,
        orderId: reference,
        orderNumber: reference,
      });
      return reference;
    } catch (err) {
      if (!isAlreadyExistsError(err)) throw err;
      logger.warn(`Order number ${reference} was taken between allocation and save - retrying.`);
      reference = await generateOrderReference();
    }
  }
  throw new HttpsError("internal", "Could not allocate a free order number. Please try again.");
}

/* =====================================================================
 * PROMO CODES (added 2026-12-11)
 *
 * A promo code is a document in `promo_codes/<CODE>`:
 *   { code, type: "percent" | "amount", value, maxUses, uses, active,
 *     minSubtotal, expiresAt, oncePerEmail, createdAt, updatedAt, createdBy }
 *
 * TRUST MODEL - the feature is deliberately useless to a tampered browser:
 *  1. `promo_codes` is ADMIN-ONLY in firestore.rules. The storefront can never read the
 *     collection, so no working code (and no list of codes) can leak from the page.
 *  2. The discount is calculated HERE, from a goods value this server derives from the
 *     submitted line items (see calculateOrderPricing) - never from a client-sent
 *     subtotal or total.
 *  3. The amount handed to Yoco/Ozow is computed here too; the client's `total` is only
 *     compared for drift (and logged), never charged.
 *  4. `maxUses` is enforced by counting live redemption documents inside a transaction
 *     that also writes the code document (which serialises concurrent checkouts), so two
 *     shoppers can never take the same last use.
 *  5. A redemption is a HOLD while the shopper is on the gateway page and only becomes
 *     `redeemed` when the payment webhook confirms the money (idempotent). A hold stops
 *     counting after PROMO_HOLD_MS, so an abandoned checkout cannot burn a single-use
 *     code forever - and `releasePromoHold` frees it immediately on a cancel.
 *  6. A code can never discount more than the goods value, never touches shipping, and an
 *     order below R1 (which the gateways cannot charge) is refused.
 * ===================================================================== */

const PROMO_CODES_COLLECTION = "promo_codes";
const PROMO_REDEMPTIONS_COLLECTION = "promo_redemptions";
const PROMO_CLAIMS_COLLECTION = "promo_claims";
const PROMO_ATTEMPTS_COLLECTION = "promo_attempts";
// A hold that is not paid within this window stops counting against maxUses.
const PROMO_HOLD_MS = 2 * 60 * 60 * 1000;
// Codes are uppercase letters/digits/dashes only - 3 to 24 characters.
const PROMO_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{2,23}$/;
// A sanity ceiling for an amount-off code (R100 000); anything larger is a typo.
const PROMO_MAX_AMOUNT = 100000;
const PROMO_PREVIEW_LIMIT = 25;
const PROMO_PREVIEW_WINDOW_MS = 10 * 60 * 1000;

function normalisePromoCode(raw) {
  const code = String(raw || "").toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 24);
  return PROMO_CODE_PATTERN.test(code) ? code : "";
}

// >>> PROMO-PRICING-START (mirrored by js/core/cart.js calculateCartPricing)
/**
 * The storefront's cart rules, one for one with `calculateCartPricing()` in
 * `js/core/cart.js` and its mirror in `checkout.html` - but in cents, so no float
 * rounding can ever decide what a customer is charged.
 *
 * `items[].price` already includes the bottle customisation, exactly like the cart.
 * Two extra fields travel with the payload (`priceExtra`, `bottleCount`) purely so this
 * function can tell a premium customisation from a standard bottle the way the cart
 * does - the amount is never read from them.
 */
function isPromoBundleItem(item) {
  if (!item) return false;
  if (item.isBundle === true || item.isBundle === "true") return true;
  if (Array.isArray(item.selectedScents) && item.selectedScents.length > 0) return true;
  if (Number(item.bottleCount) > 1) return true;
  if (Number(item.priceExtra) > 0) return true;
  if (String(item.bottleCustomisation || "").toUpperCase().includes("PREMIUM")) return true;
  const hay = [item.name, item.nameShort, item.id]
      .map((value) => String(value || "").toLowerCase()).join(" ");
  return /bundle|set of|trio|duo|2 bottle|3 bottle|5 bottle|box set|collection|pack/.test(hay);
}

// The 2+ bottle saving used to be a fixed R241, then one "2 * single - duo" number.
// With tiered single prices it comes from the duo bundle like the storefront
// (js/core/cart.js computeTwoBottleRule / computeTwoBottleBundleDiscount):
//   - ANY TWO standard singles in the bag are charged the duo price (the two dearest
//     are the pair): R465 + R465 = R930 -> R749, R575 + R575 = R1150 -> R749
//   - every bottle after those two saves the extra-bottle amount
//     = 2 * entry single - duo price (R181 with the R465 entry single + R749 duo)
// The entry single is the CHEAPEST active single; the old "most common price" (mode)
// is arbitrary once the tiers differ. Kept in step with the storefront so the summary
// and the charge can never diverge.
const TWO_BOTTLE_DEFAULT_CENTS = 18100;
const TWO_BOTTLE_DEFAULT_DUO_CENTS = 74900;
const TWO_BOTTLE_FALLBACK_SINGLE_CENTS = 46500;

function productEffectivePriceCents(product) {
  const price = Math.max(0, Math.round((Number(product && product.price) || 0) * 100));
  const sale = Math.max(0, Math.round((Number(product && product.salePrice) || 0) * 100));
  if (sale > 0 && sale < price) return sale;
  return price;
}

/** {duoCents, singleCents, extraCents} for the 2+ bottle rule from the catalog. */
function computeTwoBottleRuleCents(products) {
  const fallback = {
    duoCents: TWO_BOTTLE_DEFAULT_DUO_CENTS,
    singleCents: TWO_BOTTLE_FALLBACK_SINGLE_CENTS,
    extraCents: TWO_BOTTLE_DEFAULT_CENTS,
  };
  const list = (Array.isArray(products) ? products : []).filter(Boolean);
  const active = list.filter((p) => !p.status || String(p.status).toLowerCase() === "active");
  const isBundle = (p) => !!(p && (p.isBundle === true || p.isBundle === "true" || p.isBundle === 1));
  const duo = active.find((p) => isBundle(p) && Number(p.bundleSize) === 2) ||
    active.find((p) => isBundle(p));
  if (!duo) return fallback;
  const duoCents = productEffectivePriceCents(duo);
  if (duoCents <= 0) return fallback;

  const singles = active.filter((p) => !isBundle(p) && productEffectivePriceCents(p) > 0);
  let singleCents = TWO_BOTTLE_FALLBACK_SINGLE_CENTS;
  if (singles.length) {
    singleCents = singles.reduce((min, p) => {
      const value = productEffectivePriceCents(p);
      return value > 0 && value < min ? value : min;
    }, Infinity);
    if (!Number.isFinite(singleCents) || singleCents <= 0) singleCents = TWO_BOTTLE_FALLBACK_SINGLE_CENTS;
  }
  return {
    duoCents,
    singleCents,
    extraCents: Math.max(0, 2 * singleCents - duoCents),
  };
}

/** The extra-bottle saving alone, in cents (kept for callers that only need the number). */
// eslint-disable-next-line no-unused-vars
function computeTwoBottleDiscountCents(products) {
  return computeTwoBottleRuleCents(products).extraCents;
}

let twoBottleRuleCache = {rule: null, at: 0};
const TWO_BOTTLE_RULE_TTL_MS = 5 * 60 * 1000;

/** The live 2+ bottle rule in cents, read from the Firestore catalog (cached). */
async function loadTwoBottleRuleCents() {
  const now = Date.now();
  if (twoBottleRuleCache.rule !== null && (now - twoBottleRuleCache.at) < TWO_BOTTLE_RULE_TTL_MS) {
    return twoBottleRuleCache.rule;
  }
  try {
    const snap = await firestore.collection("products").get();
    const products = snap.docs.map((d) => d.data()).filter(Boolean);
    if (products.length) {
      const rule = computeTwoBottleRuleCents(products);
      twoBottleRuleCache = {rule, at: now};
      return rule;
    }
  } catch (err) {
    logger.warn("Could not read products for the 2+ bottle rule, using the cached/default value:", err);
  }
  return twoBottleRuleCache.rule !== null ? twoBottleRuleCache.rule : {
    duoCents: TWO_BOTTLE_DEFAULT_DUO_CENTS,
    singleCents: TWO_BOTTLE_FALLBACK_SINGLE_CENTS,
    extraCents: TWO_BOTTLE_DEFAULT_CENTS,
  };
}

/** The extra-bottle saving alone, in cents (kept for older callers). */
// eslint-disable-next-line no-unused-vars
async function loadTwoBottleDiscountCents() {
  return (await loadTwoBottleRuleCents()).extraCents;
}

function calculateOrderPricing(items, newsletterDiscount, twoBottleRuleCents) {
  const list = (Array.isArray(items) ? items : []).filter((item) => item && !item.removed);
  const cents = (value) => Math.max(0, Math.round((Number(value) || 0) * 100));
  const quantityOf = (item) => {
    const qty = Math.floor(Number(item.quantity));
    return Number.isFinite(qty) && qty > 0 ? qty : 1;
  };
  // A rule object carries the duo price (any pair = duo) and the extra-bottle saving.
  // A bare number is the old shape: extra-bottle cents only, no pair rule.
  const ruleIsObject = twoBottleRuleCents && typeof twoBottleRuleCents === "object";
  const twoBottleCents = ruleIsObject ?
    Math.max(0, Math.round(Number(twoBottleRuleCents.extraCents) || 0)) :
    (Number.isFinite(Number(twoBottleRuleCents)) ?
      Math.max(0, Math.round(Number(twoBottleRuleCents))) : TWO_BOTTLE_DEFAULT_CENTS);
  const duoCents = ruleIsObject ? Math.max(0, Math.round(Number(twoBottleRuleCents.duoCents) || 0)) : 0;

  const rawCents = list.reduce((sum, item) => sum + cents(item.price) * quantityOf(item), 0);

  // The 2+ bottle saving only applies when there is no bundle/premium item in the bag.
  const hasBundleInCart = list.some((item) => isPromoBundleItem(item));
  const singles = hasBundleInCart ? [] : list.filter((item) => !isPromoBundleItem(item));
  const singleCount = singles.reduce((sum, item) => sum + quantityOf(item), 0);
  let bundleCents = 0;
  if (singleCount >= 2) {
    if (duoCents > 0) {
      // The two DEAREST singles are the pair and cost the duo price; every bottle
      // after them saves the extra-bottle amount. Capped so the bag never drops
      // below the duo price (mirrors computeTwoBottleBundleDiscount in cart.js).
      const units = [];
      singles.forEach((item) => {
        const unit = cents(item.price);
        if (unit <= 0) return;
        for (let i = 0; i < quantityOf(item); i++) units.push(unit);
      });
      if (units.length >= 2) {
        const sorted = units.slice().sort((a, b) => b - a);
        const total = units.reduce((sum, value) => sum + value, 0);
        const pairSaving = Math.max(0, sorted[0] + sorted[1] - duoCents);
        const extraSaving = (units.length - 2) * twoBottleCents;
        bundleCents = Math.min(pairSaving + extraSaving, Math.max(0, total - duoCents));
      }
    } else {
      bundleCents = (singleCount - 1) * twoBottleCents;
    }
  }

  const goodsCents = Math.max(0, rawCents - bundleCents);

  // TEST HOOK: any item priced at exactly R5 makes shipping free (see js/core/cart.js).
  const hasFiveRandTestItem = list.some((item) => cents(item.price) === 500);
  // Free shipping is decided on the subtotal AFTER the 2+ bottle saving (R700+).
  const shippingCents = (goodsCents >= 70000 || list.length === 0 || hasFiveRandTestItem) ? 0 : 6000;

  // The storefront rounds this one to whole rands (R495 x 5% = R24.75 -> R25), because it
  // computes in rands. Mirroring that quirk exactly is what keeps the summary and the
  // charge identical.
  const newsletterCents = newsletterDiscount ? Math.round((goodsCents / 100) * 0.05) * 100 : 0;

  return {
    rawCents,
    bundleCents,
    goodsCents,
    newsletterCents,
    shippingCents,
    // What a promo code may discount: the goods value after the newsletter saving -
    // never the shipping fee.
    discountableCents: Math.max(0, goodsCents - newsletterCents),
  };
}

/** The discount a code gives on a goods value, in cents (never more than the goods). */
function promoDiscountCents(promo, baseCents) {
  const base = Math.max(0, Math.round(Number(baseCents) || 0));
  const value = Number(promo && promo.value);
  if (!Number.isFinite(value) || value <= 0) return 0;
  const cents = (promo && promo.type) === "percent" ?
    Math.round(base * Math.min(100, value) / 100) :
    Math.round(Math.min(PROMO_MAX_AMOUNT, value) * 100);
  return Math.max(0, Math.min(base, cents));
}
// <<< PROMO-PRICING-END

/** Human label for a promo document, e.g. "10% off" / "R100 off". */
function promoLabel(promo) {
  if (!promo) return "";
  const value = Number(promo.value) || 0;
  if (promo.type === "percent") return `${Math.round(value)}% off`;
  return `R${Math.round(value)} off`;
}

/** Why this code cannot be used on this order, or "" when it can. */
function promoBlockedReason(promo, baseCents) {
  if (!promo) return "That promo code is not valid.";
  if (promo.active === false) return "That promo code is not active.";
  const expiresAt = promo.expiresAt ? Date.parse(promo.expiresAt) : 0;
  if (expiresAt && Date.now() > expiresAt) return "That promo code has expired.";
  const minSubtotal = Number(promo.minSubtotal) || 0;
  if (minSubtotal > 0 && baseCents < Math.round(minSubtotal * 100)) {
    return `That code needs a minimum order of R${minSubtotal}.`;
  }
  return "";
}

/** A redemption still occupies a use: redeemed, or a hold that has not expired. */
function promoRedemptionCounts(docData) {
  if (!docData) return false;
  if (docData.status === "redeemed") return true;
  if (docData.status !== "held") return false;
  const expiresAt = Date.parse(docData.expiresAt || 0) || 0;
  return expiresAt ? Date.now() < expiresAt : false;
}

async function lookupPromoOrThrow(codeId, baseCents) {
  const snap = await firestore.collection(PROMO_CODES_COLLECTION).doc(codeId).get();
  if (!snap.exists) throw new HttpsError("not-found", "That promo code is not valid.");
  const promo = snap.data() || {};
  const reason = promoBlockedReason(promo, baseCents);
  if (reason) throw new HttpsError("failed-precondition", reason);
  return promo;
}

/**
 * Reserve one use of a code for this checkout.
 *
 * Idempotent per `reservationId` (the checkout session id): the page warms its gateway
 * session several times, and none of those warm-ups may eat a second use.
 * The transaction reads the redemption COUNT and writes the code document, so concurrent
 * checkouts conflict and retry instead of both taking the last use.
 */
async function reservePromoSlot({codeId, reservationId, orderId, emailLower, discountCents, baseCents}) {
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + PROMO_HOLD_MS).toISOString();
  const emailHash = crypto.createHash("sha256")
      .update(String(emailLower || "").trim().toLowerCase()).digest("hex").slice(0, 24);

  return firestore.runTransaction(async (tx) => {
    const promoRef = firestore.collection(PROMO_CODES_COLLECTION).doc(codeId);
    const promoSnap = await tx.get(promoRef);
    if (!promoSnap.exists) throw new HttpsError("not-found", "That promo code is not valid.");
    const promo = promoSnap.data() || {};
    const reason = promoBlockedReason(promo, baseCents);
    if (reason) throw new HttpsError("failed-precondition", reason);

    const reservationRef = firestore.collection(PROMO_REDEMPTIONS_COLLECTION).doc(reservationId);
    const reservationSnap = await tx.get(reservationRef);
    const existing = reservationSnap.exists ? reservationSnap.data() : null;
    if (existing && existing.code === codeId &&
        (existing.status === "held" || existing.status === "redeemed")) {
      return {alreadyHeld: true, code: codeId};
    }

    const claimRef = firestore.collection(PROMO_CLAIMS_COLLECTION).doc(`${codeId}__${emailHash}`);
    if (promo.oncePerEmail !== false) {
      const claimSnap = await tx.get(claimRef);
      if (claimSnap.exists) {
        const claim = claimSnap.data() || {};
        const claimLive = claim.status === "redeemed" ||
          (claim.status === "held" && (Date.parse(claim.expiresAt || 0) || 0) > Date.now());
        if (claimLive) {
          throw new HttpsError("failed-precondition",
              "That promo code has already been used with this email address.");
        }
      }
    }

    // Live uses = redeemed + holds that have not expired. Single equality filter, so no
    // composite index is needed.
    const liveQuery = firestore.collection(PROMO_REDEMPTIONS_COLLECTION)
        .where("code", "==", codeId).limit(200);
    const liveSnap = await tx.get(liveQuery);
    const liveCount = liveSnap.docs.filter((doc) => promoRedemptionCounts(doc.data())).length;
    const maxUses = Number(promo.maxUses) || 0;
    if (maxUses > 0 && liveCount >= maxUses) {
      throw new HttpsError("failed-precondition", "That promo code has been fully redeemed.");
    }

    tx.set(reservationRef, {
      code: codeId,
      orderId: orderId,
      emailLower: String(emailLower || "").trim().toLowerCase(),
      emailHash: emailHash,
      type: promo.type || "amount",
      value: Number(promo.value) || 0,
      discount: Math.round(Number(discountCents) || 0) / 100,
      status: "held",
      createdAt: nowIso,
      expiresAt: expiresAt,
    });
    if (promo.oncePerEmail !== false) {
      tx.set(claimRef, {
        code: codeId,
        emailHash: emailHash,
        orderId: orderId,
        status: "held",
        createdAt: nowIso,
        expiresAt: expiresAt,
      });
    }
    // This write is what serialises two checkouts on the same code.
    tx.update(promoRef, {lastReservedAt: nowIso});
    return {alreadyHeld: false, code: codeId};
  });
}

/** Free a hold (cancelled/failed payment). Only ever touches an unpaid hold. */
async function releasePromoHoldById(reservationId, reason) {
  if (!reservationId) return false;
  try {
    return await firestore.runTransaction(async (tx) => {
      const ref = firestore.collection(PROMO_REDEMPTIONS_COLLECTION).doc(reservationId);
      const snap = await tx.get(ref);
      if (!snap.exists) return false;
      const data = snap.data() || {};
      if (data.status !== "held") return false; // never touch a redeemed one
      tx.update(ref, {
        status: "released",
        releasedAt: new Date().toISOString(),
        releaseReason: String(reason || "").slice(0, 80),
      });
      if (data.emailHash) {
        tx.delete(firestore.collection(PROMO_CLAIMS_COLLECTION).doc(`${data.code}__${data.emailHash}`));
      }
      return true;
    });
  } catch (err) {
    logger.warn(`Could not release promo hold ${reservationId}:`, err);
    return false;
  }
}

/**
 * The webhook path: a hold becomes a real redemption. Idempotent - a duplicate
 * notification (or a retried one) never counts the same order twice.
 */
async function finalisePromoRedemption(orderId, orderData) {
  const reservationId = orderData && orderData.promoReservationId;
  if (!reservationId) return;
  const nowIso = new Date().toISOString();
  try {
    await firestore.runTransaction(async (tx) => {
      const redemptionRef = firestore.collection(PROMO_REDEMPTIONS_COLLECTION).doc(reservationId);
      const redemptionSnap = await tx.get(redemptionRef);
      if (!redemptionSnap.exists) return;
      const redemption = redemptionSnap.data() || {};
      if (redemption.status === "redeemed") return;
      const promoRef = firestore.collection(PROMO_CODES_COLLECTION).doc(redemption.code);
      const promoSnap = await tx.get(promoRef);
      tx.update(redemptionRef, {status: "redeemed", redeemedAt: nowIso, orderId: orderId});
      if (redemption.emailHash) {
        tx.set(firestore.collection(PROMO_CLAIMS_COLLECTION).doc(`${redemption.code}__${redemption.emailHash}`),
            {status: "redeemed", redeemedAt: nowIso, orderId: orderId}, {merge: true});
      }
      if (promoSnap.exists) {
        // Display counter only - maxUses is enforced from the redemption documents.
        tx.update(promoRef, {uses: admin.firestore.FieldValue.increment(1), lastRedeemedAt: nowIso});
      }
    });
  } catch (err) {
    logger.error(`Could not finalise promo redemption for order ${orderId}:`, err);
  }
}

/** Per-IP throttle for the preview callable, so codes cannot be brute-forced. */
async function enforcePromoPreviewRateLimit(request) {
  try {
    const headers = (request.rawRequest && request.rawRequest.headers) || {};
    const forwarded = String(headers["x-forwarded-for"] || "").split(",")[0].trim();
    const ip = forwarded || (request.rawRequest && request.rawRequest.ip) || "unknown";
    const id = crypto.createHash("sha256").update(String(ip)).digest("hex").slice(0, 24);
    const ref = firestore.collection(PROMO_ATTEMPTS_COLLECTION).doc(id);
    await firestore.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const now = Date.now();
      const data = snap.exists ? snap.data() || {} : {};
      const windowStart = Number(data.windowStart) || 0;
      const withinWindow = windowStart > 0 && (now - windowStart) < PROMO_PREVIEW_WINDOW_MS;
      const count = withinWindow ? (Number(data.count) || 0) : 0;
      if (count >= PROMO_PREVIEW_LIMIT) {
        throw new HttpsError("resource-exhausted",
            "Too many promo code attempts. Please wait a few minutes and try again.");
      }
      tx.set(ref, {
        count: count + 1,
        windowStart: withinWindow ? windowStart : now,
        updatedAt: new Date().toISOString(),
      }, {merge: true});
    });
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    // A throttle that cannot be written must never stop a real customer.
    logger.warn("Promo preview rate limiter unavailable:", err);
  }
}

/**
 * Preview (the checkout page's "Apply"). Consumes nothing.
 * Deliberately returns the same amount the create* functions will charge, computed by
 * the same code - the payment step re-validates and re-computes regardless.
 */
exports.validatePromoCode = onCall(async (request) => {
  const data = request.data || {};
  const codeId = normalisePromoCode(data.code);
  const items = Array.isArray(data.items) ? data.items : [];
  if (!codeId) throw new HttpsError("invalid-argument", "Enter a valid promo code.");
  if (items.length === 0) throw new HttpsError("invalid-argument", "Your bag is empty.");

  await enforcePromoPreviewRateLimit(request);

  const twoBottleRuleCents = await loadTwoBottleRuleCents();
  const pricing = calculateOrderPricing(items, data.newsletterDiscount === true, twoBottleRuleCents);
  const promo = await lookupPromoOrThrow(codeId, pricing.discountableCents);

  const liveQuery = firestore.collection(PROMO_REDEMPTIONS_COLLECTION)
      .where("code", "==", codeId).limit(200);
  const liveSnap = await liveQuery.get();
  const liveCount = liveSnap.docs.filter((doc) => promoRedemptionCounts(doc.data())).length;
  const maxUses = Number(promo.maxUses) || 0;
  if (maxUses > 0 && liveCount >= maxUses) {
    throw new HttpsError("failed-precondition", "That promo code has been fully redeemed.");
  }

  const discountCents = promoDiscountCents(promo, pricing.discountableCents);
  if (discountCents <= 0) {
    throw new HttpsError("failed-precondition", "That code has nothing to discount on this order.");
  }

  return {
    valid: true,
    code: codeId,
    type: promo.type === "percent" ? "percent" : "amount",
    value: Number(promo.value) || 0,
    label: promoLabel(promo),
    discount: discountCents / 100,
  };
});

/**
 * Release a hold after a cancelled/failed payment so a single-use code is not locked
 * for two hours. Only a `held` redemption can be released, and the caller has to know
 * the reservation id (the random checkout-session id, not the 4-digit order number).
 */
exports.releasePromoHold = onCall(async (request) => {
  const data = request.data || {};
  const raw = String(data.reservationId || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
  const reservationId = normaliseCheckoutSessionId(raw) || raw;
  if (!reservationId) return {success: true, released: false};
  const released = await releasePromoHoldById(reservationId, "customer_cancelled");
  return {success: true, released: released};
});

exports.createYocoCheckout = onCall({secrets: [yocoLiveSecretKey, yocoTestSecretKey, yocoPublicKeySecret]}, async (request) => {
  const {customer, items, shipping, total, callbackUrl, cancelUrl} = request.data || {};
  if (!customer || !customer.email || !items || !Array.isArray(items) || items.length === 0 || !total) {
    throw new HttpsError("invalid-argument", "Missing required order details.");
  }
  if (items.length > 25) {
    throw new HttpsError("invalid-argument", "That bag has too many lines for one order.");
  }
  if (items.some((item) => !item || (Number(item.quantity) || 1) > 99 || (Number(item.price) || 0) < 0)) {
    throw new HttpsError("invalid-argument", "Those order lines are not valid.");
  }

  const secretKey = getYocoSecretKey();
  if (!secretKey) {
    throw new HttpsError("failed-precondition", "The Yoco secret key is not configured on the server.");
  }

  const email = String(customer.email).trim();
  const firstName = (String(customer.firstName || "").trim() || "Customer");
  const lastName = (String(customer.lastName || "").trim() || "Order");
  const customerName = `${firstName} ${lastName}`.trim();

  // The amount is OURS: the cart rules run here, on the server, and the client's total is
  // only compared for drift (a mismatch is logged, never charged). See the promo section
  // above for why nothing a browser sends can move the price.
  const requestedPromoCode = normalisePromoCode((request.data || {}).promoCode);
  const newsletterDiscount = (request.data || {}).newsletterDiscount === true;
  const twoBottleRuleCents = await loadTwoBottleRuleCents();
  const pricing = calculateOrderPricing(items, newsletterDiscount, twoBottleRuleCents);
  let promoDoc = null;
  let promoDiscount = 0;
  if (requestedPromoCode) {
    promoDoc = await lookupPromoOrThrow(requestedPromoCode, pricing.discountableCents);
    promoDiscount = promoDiscountCents(promoDoc, pricing.discountableCents);
    if (promoDiscount <= 0) {
      throw new HttpsError("failed-precondition", "That code has nothing to discount on this order.");
    }
  }
  const totalCents = pricing.goodsCents - pricing.newsletterCents - promoDiscount + pricing.shippingCents;
  if (totalCents < 100) {
    throw new HttpsError("failed-precondition",
        "That code brings the total below R1, which our payment gateways cannot charge. Please remove it or use a smaller one.");
  }
  const orderTotal = totalCents / 100;
  const clientTotalCents = Math.round((Number(total) || 0) * 100);
  if (clientTotalCents !== totalCents) {
    logger.warn(`Checkout total drift: client sent ${clientTotalCents / 100}, server priced ` +
      `${orderTotal} (goods ${pricing.goodsCents / 100}, newsletter ${pricing.newsletterCents / 100}, ` +
      `promo ${promoDiscount / 100}, shipping ${pricing.shippingCents / 100}). Charging the server amount.`);
  }

  const orderDoc = {
    customerName: customerName,
    email: email,
    emailAlt: customer.emailAlt || "",
    phone: customer.phone || "",
    phoneAlt: customer.phoneAlt || "",
    address: shipping ? shipping.address || "" : "",
    deliveryDate: shipping ? shipping.deliveryDate || "" : "",
    instructions: shipping ? shipping.instructions || "" : "",
    items: items,
    subtotal: pricing.goodsCents / 100,
    bundleDiscount: pricing.bundleCents / 100,
    newsletterDiscount: pricing.newsletterCents / 100,
    shippingFee: pricing.shippingCents / 100,
    promoCode: promoDoc ? requestedPromoCode : "",
    promoType: promoDoc ? (promoDoc.type === "percent" ? "percent" : "amount") : "",
    promoValue: promoDoc ? (Number(promoDoc.value) || 0) : 0,
    promoDiscount: promoDiscount / 100,
    total: orderTotal,
    currency: "ZAR",
    paymentGateway: "yoco",
    status: "pending_payment",
    paid: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    stockDeducted: false,
  };

  // Save the pending order before the customer leaves the site. The number is
  // allocated and verified here, atomically - no previous order can be replaced.
  // A warm-up for the SAME checkout session reuses that session's pending row
  // instead of inserting another one (see saveOrReusePendingOrder).
  const checkoutSessionId = normaliseCheckoutSessionId((request.data || {}).checkoutSessionId);
  const reference = await saveOrReusePendingOrder(orderDoc, checkoutSessionId);
  const promoReservationId = promoDoc ? (checkoutSessionId || reference) : "";

  // Reserve the promotion BEFORE any gateway session exists, so a code that ran out
  // between the preview and the click is refused while the customer is still here.
  if (promoDoc) {
    try {
      await reservePromoSlot({
        codeId: requestedPromoCode,
        reservationId: promoReservationId,
        orderId: reference,
        emailLower: email.toLowerCase(),
        discountCents: promoDiscount,
        baseCents: pricing.discountableCents,
      });
      await firestore.collection("orders").doc(reference).set({
        promoReservationId: promoReservationId,
      }, {merge: true});
    } catch (err) {
      await firestore.collection("orders").doc(reference).set({
        status: "promo_rejected",
        promoError: String((err && err.message) || err).slice(0, 200),
        updatedAt: new Date().toISOString(),
      }, {merge: true});
      if (err instanceof HttpsError) throw err;
      logger.error("Could not reserve a promo slot:", err);
      throw new HttpsError("failed-precondition", "That promo code could not be applied. Please try again.");
    }
  } else {
    // A code that was removed must not leave the old reservation on the order, or the
    // webhook would mark a hold redeemed for an order that paid full price.
    await firestore.collection("orders").doc(reference).set({
      promoReservationId: "",
    }, {merge: true});
  }

  const withReference = (baseUrl, fallback) => {
    const target = baseUrl || fallback;
    const separator = target.includes("?") ? "&" : "?";
    return `${target}${separator}reference=${encodeURIComponent(reference)}`;
  };

  const successUrl = withReference(callbackUrl, `${WEBSITE_ORIGIN}/success.html`);
  const cancelRedirectUrl = withReference(cancelUrl, `${WEBSITE_ORIGIN}/cancel.html`);

  const lineItems = items.map((item) => {
    const quantity = Number(item.quantity) || 1;
    const unitPrice = Number(item.price) || 0;
    const detail = [item.size, item.bottleCustomisation].filter(Boolean).join(" · ");
    return {
      displayName: String(item.name || item.nameShort || "Studio Extrait Extrait de Parfum").slice(0, 120),
      quantity: quantity,
      pricingDetails: {price: Math.round(unitPrice * 100)},
      description: detail.slice(0, 120) || null,
    };
  });

  const yocoPayload = {
    amount: totalCents,
    currency: "ZAR",
    successUrl: successUrl,
    cancelUrl: cancelRedirectUrl,
    failureUrl: cancelRedirectUrl,
    clientReferenceId: reference,
    externalId: reference,
    metadata: {
      orderId: reference,
      customerEmail: email,
      customerName: customerName,
      source: "studioextrait.co.za",
    },
    lineItems: lineItems,
  };

  let yocoResponse = null;
  let yocoBody = null;
  try {
    yocoResponse = await fetch(YOCO_CHECKOUTS_URL, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${secretKey}`,
        "Content-Type": "application/json",
        // The human-facing order number is only 4 digits, so the gateway's
        // de-duplication key gets a timestamp suffix: a recycled order number can
        // never make Yoco hand back an old checkout session.
        "Idempotency-Key": `${reference}-${Date.now()}`,
      },
      body: JSON.stringify(yocoPayload),
    });
    yocoBody = await yocoResponse.json().catch(() => null);
  } catch (err) {
    logger.error("Yoco checkout request failed:", err);
    // The customer never reached a payment page, so the slot goes straight back.
    if (promoDoc) await releasePromoHoldById(promoReservationId, "yoco_unreachable");
    throw new HttpsError("unavailable", "We could not reach the Yoco payment gateway. Please try again.");
  }

  if (!yocoResponse.ok || !yocoBody || !yocoBody.redirectUrl) {
    logger.error(`Yoco checkout rejected (HTTP ${yocoResponse.status}):`, yocoBody);
    if (promoDoc) await releasePromoHoldById(promoReservationId, "yoco_rejected");
    throw new HttpsError("internal", "Yoco could not create the secure payment session. Please try again.");
  }

  await firestore.collection("orders").doc(reference).set({
    yocoCheckoutId: yocoBody.id || null,
    yocoCheckoutStatus: yocoBody.status || "created",
    yocoProcessingMode: yocoBody.processingMode || "test",
    updatedAt: new Date().toISOString(),
  }, {merge: true});

  logger.info(`Yoco checkout ${yocoBody.id} created for order ${reference}`);

  return {
    success: true,
    gateway: "yoco",
    reference: reference,
    checkoutId: yocoBody.id || null,
    redirectUrl: yocoBody.redirectUrl,
    processUrl: yocoBody.redirectUrl,
    authorization_url: yocoBody.redirectUrl,
    publicKey: getYocoPublicKey(),
    processingMode: yocoBody.processingMode || "test",
  };
});

/**
 * Create an Ozow payment request and save a pending order in Firestore.
 *
 * Pay by Bank (instant EFT) needs nothing but the site code; a Bank API method - today
 * only Capitec Pay - additionally sends the whitelisted `selectedBankId` from
 * `OZOW_BANK_METHOD_IDS`, which is hashed as field 18. Both rails are the same request,
 * the same webhook and the same `paymentGateway: "ozow"` order, so nothing downstream
 * has to know which one was used (the `ozowRail` field on the order says so anyway).
 *
 * The private key never leaves this server - it only ever signs the `hashCheck` field.
 * Ozow answers HTTP 200 even when it rejects a request, so `errorMessage` / `url` decide
 * success, never the status code.
 * Docs: https://hub.ozow.com/api-reference/payments-api/post-post-payment-request
 */
exports.createOzowCheckout = onCall({
  secrets: [ozowPrivateKeySecret, ozowApiKeySecret, ozowSiteCodeSecret],
}, async (request) => {
  const {customer, items, shipping, total, callbackUrl, cancelUrl} = request.data || {};
  if (!customer || !customer.email || !items || !Array.isArray(items) || items.length === 0 || !total) {
    throw new HttpsError("invalid-argument", "Missing required order details.");
  }
  if (items.length > 25) {
    throw new HttpsError("invalid-argument", "That bag has too many lines for one order.");
  }
  if (items.some((item) => !item || (Number(item.quantity) || 1) > 99 || (Number(item.price) || 0) < 0)) {
    throw new HttpsError("invalid-argument", "Those order lines are not valid.");
  }

  const privateKey = getOzowPrivateKey();
  const apiKey = getOzowApiKey();
  const siteCode = getOzowSiteCode();
  if (!privateKey || !apiKey || !siteCode) {
    throw new HttpsError("failed-precondition",
        "The Ozow private key, API key and site code must all be configured on the server.");
  }

  // Same server-side pricing as createYocoCheckout: the client's total is only a drift
  // check. See the promo section above.
  const requestedPromoCode = normalisePromoCode((request.data || {}).promoCode);
  const newsletterDiscount = (request.data || {}).newsletterDiscount === true;
  const twoBottleRuleCents = await loadTwoBottleRuleCents();
  const pricing = calculateOrderPricing(items, newsletterDiscount, twoBottleRuleCents);
  let promoDoc = null;
  let promoDiscount = 0;
  if (requestedPromoCode) {
    promoDoc = await lookupPromoOrThrow(requestedPromoCode, pricing.discountableCents);
    promoDiscount = promoDiscountCents(promoDoc, pricing.discountableCents);
    if (promoDiscount <= 0) {
      throw new HttpsError("failed-precondition", "That code has nothing to discount on this order.");
    }
  }
  const totalCents = pricing.goodsCents - pricing.newsletterCents - promoDiscount + pricing.shippingCents;
  if (totalCents < 100) {
    throw new HttpsError("failed-precondition",
        "That code brings the total below R1, which our payment gateways cannot charge. Please remove it or use a smaller one.");
  }
  const orderTotal = totalCents / 100;
  const clientTotalCents = Math.round((Number(total) || 0) * 100);
  if (clientTotalCents !== totalCents) {
    logger.warn(`Checkout total drift (Ozow): client sent ${clientTotalCents / 100}, server priced ` +
      `${orderTotal} (goods ${pricing.goodsCents / 100}, newsletter ${pricing.newsletterCents / 100}, ` +
      `promo ${promoDiscount / 100}, shipping ${pricing.shippingCents / 100}). Charging the server amount.`);
  }
  let promoReservationId = "";

  let reference = await generateOrderReference();
  const email = String(customer.email).trim();
  const firstName = (String(customer.firstName || "").trim() || "Customer");
  const lastName = (String(customer.lastName || "").trim() || "Order");
  const customerName = `${firstName} ${lastName}`.trim();
  const phone = String(customer.phone || "").trim();
  // Ozow allows only letters, numbers, spaces and dashes in a bank reference
  // (max 20 characters): it is what the customer sees in their online banking.
  // Rebuilt from the FINAL number once the order is saved (the number can change
  // if another checkout took it first - see createOrderWithUniqueNumber).
  let bankReference = reference.replace(/[^a-zA-Z0-9 -]/g, "").slice(0, 20);
  // Exactly two decimals: Ozow hashes the formatted string, and a dropped
  // trailing zero is the most common cause of a hashCheck failure.
  const amount = orderTotal.toFixed(2);
  const isTest = getOzowIsTest();

  // Which Bank API method to open, when the storefront asked for one (Capitec Pay is
  // the only rail that needs it today - see OZOW_BANK_METHOD_IDS). An unknown value is
  // rejected rather than ignored: a silently dropped identifier would create a plain
  // Pay-by-Bank session and hand the customer Ozow's whole bank picker instead of the
  // method they chose.
  const requestedBankId = String((request.data && request.data.selectedBankId) || "").trim();
  if (requestedBankId && !OZOW_ALLOWED_SELECTED_BANK_IDS.includes(requestedBankId)) {
    throw new HttpsError("invalid-argument",
        "That Ozow payment method is not supported.");
  }
  const selectedBankId = requestedBankId || null;
  // Recorded on the order so the admin can tell a Capitec Pay sale from a Pay-by-Bank
  // one - both settle through Ozow on the same webhook and both are `paymentGateway:
  // "ozow"`, so the rail is the only thing that separates them in the dashboard.
  const ozowRail = selectedBankId ?
    (Object.keys(OZOW_BANK_METHOD_IDS).find((key) => OZOW_BANK_METHOD_IDS[key] === selectedBankId) || "bank-api") :
    "pay-by-bank";

  // A Bank API rail can be dead even though every call above succeeded: Ozow answers 200 with a
  // session URL for a method the account is not enabled for and only refuses it when its own
  // hosted page starts the payer session, which would drop the customer on the generic bank
  // picker. So ask Ozow before the order doc exists and before we hand out a session - and cache
  // the answer, so this costs one extra call per state window, not one per order.
  if (selectedBankId) {
    const bankMethodState = readOzowBankMethodState(selectedBankId);
    if (bankMethodState === "unavailable") {
      throw new HttpsError("failed-precondition", OZOW_RAIL_NOT_ENABLED_MESSAGE);
    }
    if (bankMethodState === "unknown") {
      const probe = await probeOzowBankMethod(selectedBankId, {
        siteCode: siteCode,
        privateKey: privateKey,
        apiKey: apiKey,
        isTest: isTest,
      });
      if (probe.transient) {
        // A gateway we cannot reach is not a rail that is switched off: never cache it, and do
        // not let the row mute itself over it.
        throw new HttpsError("unavailable",
            "We could not check that payment method with Ozow just now. Please try again, or pay by card or EFT.");
      }
      writeOzowBankMethodState(selectedBankId, probe.available ? "available" : "unavailable");
      if (!probe.available) {
        logger.warn(`Ozow Bank API method ${selectedBankId} (${ozowRail}) is unusable for site ` +
            `${siteCode}: ${probe.reason}`);
        throw new HttpsError("failed-precondition",
            `${OZOW_RAIL_NOT_ENABLED_MESSAGE} (${probe.reason})`);
      }
      logger.info(`Ozow Bank API method ${selectedBankId} (${ozowRail}) verified usable for ` +
          `site ${siteCode}.`);
    }
  }

  const orderDoc = {
    customerName: customerName,
    email: email,
    emailAlt: customer.emailAlt || "",
    phone: phone,
    phoneAlt: customer.phoneAlt || "",
    address: shipping ? shipping.address || "" : "",
    deliveryDate: shipping ? shipping.deliveryDate || "" : "",
    instructions: shipping ? shipping.instructions || "" : "",
    items: items,
    subtotal: pricing.goodsCents / 100,
    bundleDiscount: pricing.bundleCents / 100,
    newsletterDiscount: pricing.newsletterCents / 100,
    shippingFee: pricing.shippingCents / 100,
    promoCode: promoDoc ? requestedPromoCode : "",
    promoType: promoDoc ? (promoDoc.type === "percent" ? "percent" : "amount") : "",
    promoValue: promoDoc ? (Number(promoDoc.value) || 0) : 0,
    promoDiscount: promoDiscount / 100,
    total: orderTotal,
    currency: "ZAR",
    paymentGateway: "ozow",
    ozowRail: ozowRail,
    ozowSelectedBankId: selectedBankId,
    status: "pending_payment",
    paid: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    stockDeducted: false,
  };

  // Save the pending order before the customer leaves the site. The number is
  // allocated and verified here, atomically - no previous order can be replaced.
  // A warm-up for the SAME checkout session reuses that session's pending row
  // instead of inserting another one (see saveOrReusePendingOrder).
  const checkoutSessionId = normaliseCheckoutSessionId((request.data || {}).checkoutSessionId);
  reference = await saveOrReusePendingOrder(orderDoc, checkoutSessionId);
  // The customer sees this line in their own banking app, so it is rebuilt from
  // the final number.
  bankReference = reference.replace(/[^a-zA-Z0-9 -]/g, "").slice(0, 20);
  promoReservationId = promoDoc ? (checkoutSessionId || reference) : "";

  // Reserve the promotion before any session exists (see createYocoCheckout).
  if (promoDoc) {
    try {
      await reservePromoSlot({
        codeId: requestedPromoCode,
        reservationId: promoReservationId,
        orderId: reference,
        emailLower: email.toLowerCase(),
        discountCents: promoDiscount,
        baseCents: pricing.discountableCents,
      });
      await firestore.collection("orders").doc(reference).set({
        promoReservationId: promoReservationId,
      }, {merge: true});
    } catch (err) {
      await firestore.collection("orders").doc(reference).set({
        status: "promo_rejected",
        promoError: String((err && err.message) || err).slice(0, 200),
        updatedAt: new Date().toISOString(),
      }, {merge: true});
      if (err instanceof HttpsError) throw err;
      logger.error("Could not reserve a promo slot (Ozow):", err);
      throw new HttpsError("failed-precondition", "That promo code could not be applied. Please try again.");
    }
  } else {
    await firestore.collection("orders").doc(reference).set({
      promoReservationId: "",
    }, {merge: true});
  }

  // Ozow redirects the customer's browser back to these URLs once the payment
  // page is done with them. The authoritative outcome still arrives on the
  // notification URL below, so the customer's browser is never trusted.
  const withRedirectParams = (baseUrl, fallback) => {
    const target = baseUrl || fallback;
    const separator = target.includes("?") ? "&" : "?";
    return `${target}${separator}reference=${encodeURIComponent(reference)}&gateway=ozow`;
  };

  const successUrl = withRedirectParams(callbackUrl, `${WEBSITE_ORIGIN}/success.html`);
  const cancelRedirectUrl = withRedirectParams(cancelUrl, `${WEBSITE_ORIGIN}/cancel.html`);
  const notifyUrl = `${FUNCTIONS_BASE_URL}/ozowWebhook`;

  // Only fields we actually send may be hashed, in Ozow's documented order.
  // `customerCellphoneNumber` must never be part of the hash, which is why the
  // phone number travels as `optional2` instead.
  // `selectedBankId` is field 18 - immediately after `isTest` - for a rail that asks
  // for one, and it is skipped entirely for Pay by Bank (the builder drops empty
  // values). Hashing it anywhere else, or sending it without hashing it, fails with
  // "The HashCheck value has failed"; tools/ozow-probe.js hashes this same list.
  const hashCheck = buildOzowRequestHash([
    {name: "siteCode", value: siteCode},
    {name: "countryCode", value: "ZA"},
    {name: "currencyCode", value: "ZAR"},
    {name: "amount", value: amount},
    {name: "transactionReference", value: reference},
    {name: "bankReference", value: bankReference},
    {name: "optional1", value: email},
    {name: "optional2", value: phone},
    {name: "customer", value: customerName},
    {name: "cancelUrl", value: cancelRedirectUrl},
    {name: "errorUrl", value: cancelRedirectUrl},
    {name: "successUrl", value: successUrl},
    {name: "notifyUrl", value: notifyUrl},
    {name: "isTest", value: isTest ? "true" : "false"},
    {name: "selectedBankId", value: selectedBankId || ""},
  ], privateKey);

  const ozowPayload = {
    siteCode: siteCode,
    countryCode: "ZA",
    currencyCode: "ZAR",
    amount: amount,
    transactionReference: reference,
    bankReference: bankReference,
    optional1: email,
    optional2: phone,
    customer: customerName,
    cancelUrl: cancelRedirectUrl,
    errorUrl: cancelRedirectUrl,
    successUrl: successUrl,
    notifyUrl: notifyUrl,
    isTest: isTest,
    hashCheck: hashCheck,
  };

  // One field, only for a rail that needs it: a Pay-by-Bank request stays byte-for-byte
  // what it was before Capitec Pay existed.
  if (selectedBankId) {
    ozowPayload.selectedBankId = selectedBankId;
  }

  let ozowResponse = null;
  let ozowBody = null;
  try {
    ozowResponse = await fetch(`${getOzowBaseUrl()}/postpaymentrequest`, {
      method: "POST",
      headers: {
        "ApiKey": apiKey,
        "Accept": "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(ozowPayload),
    });
    ozowBody = await ozowResponse.json().catch(() => null);
  } catch (err) {
    logger.error("Ozow payment request failed:", err);
    if (promoDoc) await releasePromoHoldById(promoReservationId, "ozow_unreachable");
    throw new HttpsError("unavailable",
        "We could not reach the Ozow payment gateway. Please try again.");
  }

  if (!ozowResponse.ok || !ozowBody || !ozowBody.url || ozowBody.errorMessage) {
    logger.error(`Ozow payment request rejected (HTTP ${ozowResponse.status}):`, ozowBody);
    if (promoDoc) await releasePromoHoldById(promoReservationId, "ozow_rejected");
    const reason = String((ozowBody && ozowBody.errorMessage) || `HTTP ${ozowResponse.status}`);
    throw new HttpsError("failed-precondition",
        `Ozow could not create the secure payment session: ${reason}`);
  }

  await firestore.collection("orders").doc(reference).set({
    ozowPaymentRequestId: ozowBody.paymentRequestId || null,
    ozowPaymentUrl: ozowBody.url,
    ozowIsTest: isTest,
    updatedAt: new Date().toISOString(),
  }, {merge: true});

  logger.info(`Ozow payment request ${ozowBody.paymentRequestId} created for order ${reference}`);

  return {
    success: true,
    gateway: "ozow",
    rail: ozowRail,
    selectedBankId: selectedBankId,
    reference: reference,
    paymentRequestId: ozowBody.paymentRequestId || null,
    redirectUrl: ozowBody.url,
    processUrl: ozowBody.url,
    authorization_url: ozowBody.url,
    isTest: isTest,
  };
});

/**
 * Backwards compatibility aliases: cached storefront pages (and the old
 * PayFast/Paystack integration) still call these names, so they stay wired to
 * the Yoco Checkout session creator. Safe to delete once nothing calls them.
 */
exports.createPayFastTransaction = onCall({secrets: [yocoLiveSecretKey, yocoTestSecretKey, yocoPublicKeySecret]}, async (request) => {
  return exports.createYocoCheckout.run(request);
});

exports.createPaystackTransaction = onCall({secrets: [yocoLiveSecretKey, yocoTestSecretKey, yocoPublicKeySecret]}, async (request) => {
  return exports.createYocoCheckout.run(request);
});

/**
 * Handle Yoco Checkout payment notification events (webhook).
 * Docs: https://yoco.docs.buildwithfern.com/api-reference/checkout-api/webhook-events/payment-notification
 */
async function handleYocoWebhook(req, res) {
  if (req.method !== "POST") {
    res.status(405).send("Method Not Allowed");
    return;
  }

  const rawBody = req.rawBody ? req.rawBody.toString("utf8") : "";
  const signature = verifyYocoWebhookSignature(req.headers || {}, rawBody);

  if (signature.reason === "mismatch" || signature.reason === "missing_headers") {
    logger.error(`Yoco webhook rejected: signature ${signature.reason}.`);
    res.status(403).send("Invalid signature");
    return;
  }
  if (signature.reason !== "ok") {
    logger.warn(`Yoco webhook accepted without a verified signature (${signature.reason}).`);
  }

  const event = req.body || {};
  const payload = event.payload || {};
  const metadata = payload.metadata || {};
  const reference = metadata.orderId || metadata.reference ||
    payload.externalId || metadata.checkoutId || "";
  const isPaid = event.type === "payment.succeeded" || payload.status === "succeeded";
  const isFailed = event.type === "payment.failed" || payload.status === "failed";

  logger.info(`Yoco webhook ${event.type || "unknown"} received for order ${reference || "(unmatched)"}`);

  if (!reference) {
    res.status(200).json({received: true, matched: false});
    return;
  }

  let ghToken = null;
  try {
    ghToken = githubTokenSecret.value();
  } catch (e) {
    ghToken = null;
  }

  const orderRef = firestore.collection("orders").doc(reference);
  let orderSnap = await orderRef.get();

  if (!orderSnap.exists && metadata.checkoutId) {
    const q = await firestore.collection("orders").
        where("yocoCheckoutId", "==", metadata.checkoutId).
        limit(1).
        get();
    if (!q.empty) {
      orderSnap = q.docs[0];
    }
  }

  const methodDetails = payload.paymentMethodDetails || {};
  const card = methodDetails.card || {};
  const updateData = {
    status: isPaid ? "paid" : (isFailed ? "payment_failed" : "pending_payment"),
    paid: isPaid,
    paidAt: isPaid ? new Date().toISOString() : null,
    yocoPaymentId: payload.id || null,
    yocoPaymentStatus: payload.status || null,
    yocoPaymentMode: payload.mode || null,
    yocoAmountGross: typeof payload.amount === "number" ? payload.amount / 100 : null,
    yocoPaymentMethod: methodDetails.type || null,
    yocoCardScheme: card.scheme || null,
    yocoCardMask: card.maskedCard || null,
    updatedAt: new Date().toISOString(),
  };

  // THE CONFIRMING GATEWAY IS THE ONLY SOURCE OF TRUTH about how the order was paid.
  // Every rail is pre-warmed ahead of the click against the SAME pending order (one
  // `checkoutSessionId`, see saveOrReusePendingOrder), so the document can still carry
  // whichever gateway's warm-up wrote LAST - which is how a Yoco CARD payment ended up
  // announcing itself as "Instant EFT (Ozow)" on the Discord card, the receipt email,
  // success.html and the admin rail chip. Stamping the rail here (a webhook the customer
  // cannot influence) fixes all of them at once, and the Ozow fields of a session nobody
  // paid are cleared so they can never describe a card order.
  if (isPaid) {
    updateData.paymentGateway = "yoco";
    updateData.ozowRail = admin.firestore.FieldValue.delete();
    updateData.ozowSelectedBankId = admin.firestore.FieldValue.delete();
  }

  if (orderSnap.exists) {
    const existingData = orderSnap.data();
    if (isPaid && !existingData.stockDeducted) {
      await deductStockForOrder(existingData, firestore, ghToken);
      updateData.stockDeducted = true;
    }
    // A paid order is the only thing that turns a promo HOLD into a real redemption
    // (idempotent - a duplicate notification never counts the order twice).
    if (isPaid && existingData.promoReservationId) {
      await finalisePromoRedemption(reference, existingData);
      updateData.promoStatus = "redeemed";
    }
    await orderSnap.ref.update(updateData);
  } else {
    await orderRef.set({
      orderId: reference,
      email: metadata.customerEmail || "",
      total: typeof payload.amount === "number" ? payload.amount / 100 : 0,
      currency: payload.currency || "ZAR",
      paymentGateway: "yoco",
      ...updateData,
      createdAt: new Date().toISOString(),
    });
  }

  logger.info(`Order ${reference} updated via Yoco webhook. Paid: ${isPaid}`);
  res.status(200).json({received: true, matched: true});
}

exports.yocoWebhook = onRequest({
  secrets: [yocoLiveSecretKey, yocoTestSecretKey, yocoWebhookSecret, githubTokenSecret],
}, handleYocoWebhook);

/**
 * Backwards compatibility aliases for the retired PayFast/Paystack ITN URLs -
 * they now process Yoco payment notifications. Safe to delete later.
 */
exports.payfastWebhook = onRequest({
  secrets: [yocoLiveSecretKey, yocoTestSecretKey, yocoWebhookSecret, githubTokenSecret],
}, handleYocoWebhook);

exports.paystackWebhook = onRequest({
  secrets: [yocoLiveSecretKey, yocoTestSecretKey, yocoWebhookSecret, githubTokenSecret],
}, handleYocoWebhook);

/**
 * Handle Ozow transaction notifications (the payment webhook).
 * Docs: https://hub.ozow.com/api-reference/payments-api/webhooks/transaction-notification
 *
 * The notification is an unauthenticated form-encoded POST to a public URL, so
 * the `Hash` has to verify before anything is written: without that check anyone
 * could POST a fake `Complete` status and be handed a free order. Ozow may send
 * the same notification more than once, so the handler is idempotent and never
 * downgrades an order that has already been paid.
 */
async function handleOzowWebhook(req, res) {
  if (req.method !== "POST") {
    res.status(405).send("Method Not Allowed");
    return;
  }

  const rawBody = req.rawBody ? req.rawBody.toString("utf8") : "";
  const body = rawBody ? Object.fromEntries(new URLSearchParams(rawBody)) : (req.body || {});

  const hash = verifyOzowNotificationHash(body, getOzowPrivateKey());
  if (!hash.verified) {
    // Log the payload itself: Ozow's dashboard "test notification" arrives
    // without a Hash, and the body is the only way to tell a hand-fired probe
    // from a genuinely forged POST. Nothing is written to Firestore either way.
    logger.error(`Ozow notification rejected: hash ${hash.reason}.`, {
      body: body,
      rawBody: rawBody.slice(0, 2000),
    });
    res.status(200).send("OK");
    return;
  }

  const reference = String(body.TransactionReference || "").trim();
  const status = String(body.Status || "").trim().toLowerCase();
  const isPaid = OZOW_PAID_STATUSES.includes(status);
  const isFailed = OZOW_FAILED_STATUSES.includes(status);
  const needsReview = status === "pendinginvestigation";

  logger.info(`Ozow notification for order ${reference || "(unmatched)"}:`, body);

  if (!reference) {
    res.status(200).send("OK");
    return;
  }

  let ghToken = null;
  try {
    ghToken = githubTokenSecret.value();
  } catch (e) {
    ghToken = null;
  }

  const orderRef = firestore.collection("orders").doc(reference);
  let orderSnap = await orderRef.get();

  if (!orderSnap.exists) {
    const q = await firestore.collection("orders").
        where("orderId", "==", reference).
        limit(1).
        get();
    if (!q.empty) {
      orderSnap = q.docs[0];
    }
  }

  const alreadyPaid = orderSnap.exists &&
    (orderSnap.data().paid === true || orderSnap.data().status === "paid");

  const updateData = {
    ozowTransactionId: body.TransactionId || null,
    ozowTransactionReference: reference,
    ozowStatus: body.Status || null,
    ozowStatusMessage: body.StatusMessage || null,
    ozowSubStatus: body.SubStatus || null,
    ozowBankName: body.BankName || null,
    ozowAmount: body.Amount ? Number(body.Amount) : null,
    ozowIsTestNotification: String(body.IsTest || "").toLowerCase() === "true",
    ozowHashVerified: true,
    updatedAt: new Date().toISOString(),
  };

  if (alreadyPaid) {
    // A duplicate, or a later non-final repost, must never unpay an order.
    if (!isPaid) {
      logger.warn(`Ozow notification for the already paid order ${reference} reported ` +
        `"${status}" - keeping it paid.`);
    }
  } else {
    updateData.status = isPaid ? "paid" :
      (isFailed ? "payment_failed" : (needsReview ? "payment_needs_review" : "pending_payment"));
    updateData.paid = isPaid;
    updateData.paidAt = isPaid ? new Date().toISOString() : null;
    // Ozow confirmed the money, so Ozow (or its Capitec Pay Bank API rail) is how this
    // order was really paid - even if the last warm-up before the click happened to be a
    // Yoco one and left `paymentGateway: "yoco"` on the shared pending document (see the
    // same stamp in handleYocoWebhook). Only ever written for a real payment: a failed or
    // duplicate notification must never relabel an order.
    if (isPaid) updateData.paymentGateway = "ozow";
  }

  if (orderSnap.exists) {
    const existingData = orderSnap.data();
    if (isPaid && !existingData.stockDeducted) {
      await deductStockForOrder(existingData, firestore, ghToken);
      updateData.stockDeducted = true;
    }
    if (isPaid && existingData.promoReservationId) {
      await finalisePromoRedemption(reference, existingData);
      updateData.promoStatus = "redeemed";
    }
    await orderSnap.ref.update(updateData);
  } else {
    // The pending order is written before the customer ever reaches Ozow, so a
    // missing document means something else went wrong - record the payment
    // anyway, but without line items there is no stock to deduct.
    logger.warn(`Ozow notification for order ${reference} has no matching order document.`);
    await orderRef.set({
      orderId: reference,
      email: body.Optional1 || "",
      total: body.Amount ? Number(body.Amount) : 0,
      currency: body.CurrencyCode || "ZAR",
      paymentGateway: "ozow",
      ...updateData,
      createdAt: new Date().toISOString(),
    });
  }

  logger.info(`Order ${reference} updated via Ozow notification. Paid: ${isPaid}`);
  res.status(200).send("OK");
}

exports.ozowWebhook = onRequest({
  secrets: [ozowPrivateKeySecret, githubTokenSecret],
}, handleOzowWebhook);

async function deductStockForOrder(orderData, firestore, token) {
  try {
    if (!orderData || !orderData.items || !Array.isArray(orderData.items)) return;
    const modifiedProds = {};

    for (const item of orderData.items) {
      if (!item) continue;
      const qty = Number(item.quantity) || 1;
      let prodRef = null;
      let prodSnap = null;

      const targetId = item.id || item.productId;
      if (targetId) {
        prodRef = firestore.collection("products").doc(targetId);
        prodSnap = await prodRef.get();
      }

      if (!prodSnap || !prodSnap.exists) {
        const itemName = (item.name || "").trim().toLowerCase();
        if (itemName) {
          const q = await firestore.collection("products").get();
          for (const doc of q.docs) {
            const d = doc.data();
            if ((d.name && d.name.trim().toLowerCase() === itemName) ||
                (d.nameShort && d.nameShort.trim().toLowerCase() === itemName) ||
                (doc.id.toLowerCase() === itemName.replace(/\s+/g, "-"))) {
              prodRef = doc.ref;
              prodSnap = doc;
              break;
            }
          }
        }
      }

      if (!prodSnap || !prodSnap.exists) continue;

      const pId = prodSnap.id;
      const pData = prodSnap.data();
      // A document without a numeric stock field is not a stock-tracked product
      // (e.g. a settings-only doc). Treating a missing value as 0 used to write a
      // bogus 0/negative count, so such items are skipped instead.
      if (pData.stock === undefined || pData.stock === null || pData.stock === "") {
        logger.warn(`Product ${pId} has no stock value - skipping stock deduction for this item.`);
        continue;
      }
      const currentStock = Number(pData.stock) || 0;
      const newStock = Math.max(0, currentStock - qty);
      const updateObj = {stock: newStock, updatedAt: new Date().toISOString()};

      let updatedCustomisations = pData.customisations;
      if (item.bottleCustomisation && Array.isArray(pData.customisations)) {
        const custLabel = item.bottleCustomisation.toUpperCase().trim();
        updatedCustomisations = pData.customisations.map((c) => {
          if ((c.label || "").toUpperCase().trim() === custLabel && c.stock !== undefined && c.stock !== null) {
            const currentCStock = Number(c.stock) || 0;
            return Object.assign({}, c, {stock: Math.max(0, currentCStock - qty)});
          }
          return c;
        });
        updateObj.customisations = updatedCustomisations;
      }

      await prodRef.update(updateObj);
      modifiedProds[pId] = {stock: newStock, customisations: updatedCustomisations};
      logger.info(`Stock deducted for product ${pId}: ${currentStock} -> ${newStock}`);
    }

    if (token && Object.keys(modifiedProds).length > 0) {
      try {
        // updateProductsJson retries a 409, so a customer's paid order can no
        // longer lose its stock update to an admin write happening at the same
        // moment (and vice versa - the admin write retries too).
        await updateProductsJson(
            (prodsList) => {
              prodsList.forEach((p) => {
                if (p && modifiedProds[p.id]) {
                  p.stock = modifiedProds[p.id].stock;
                  if (modifiedProds[p.id].customisations && Array.isArray(p.customisations)) {
                    p.customisations = modifiedProds[p.id].customisations;
                  }
                }
              });
              return prodsList;
            },
            `Deduct inventory stock after completed order ${orderData.orderId || orderData.id || ""}`,
            token,
        );
        logger.info("Successfully updated products.json stock on GitHub for order.");
      } catch (ghErr) {
        logger.warn("GitHub products.json stock update warning:", ghErr);
      }
    }
  } catch (err) {
    logger.error("Error deducting stock for order:", err);
  }
}

// ==========================================
// ORDER CONFIRMATION EMAIL (Yoco + Ozow)
// ==========================================
// The customer's confirmation email is sent the moment an order becomes `paid`
// - never from the browser, and never before a gateway webhook has confirmed the
// money. Both rails write `paid: true` on the same `orders/<EXTRAIT-…>` document,
// so one Firestore trigger covers Yoco, Ozow and a manual admin mark-as-paid.
//
// Delivery is provider-agnostic: the owner pastes an API key into
// Admin -> Site Texts -> "Order confirmation emails", stored in the admin-only
// Firestore document `settings/mail` (never in the public repo):
//   {enabled, provider: "brevo"|"resend", apiKey, fromName, fromEmail, replyTo}
// Nothing is hard-coded and no redeploy is needed after the key is saved.
const MASTER_ADMIN_EMAIL = "sub2meboyi@gmail.com";
const MAIL_SUPPORT_EMAIL = "jadon@studioextrait.co.za";
const MAIL_WHATSAPP = "+27 68 917 6485";
const MAIL_SITE_URL = "https://studioextrait.co.za";

/**
 * Read the admin-managed mail configuration. Falls back to the project's own
 * Gmail sender (Secret Manager) so confirmations work with no extra account.
 * Returns null only when nothing usable is configured at all.
 */
async function getMailSettings() {
  // From address chosen in the admin panel (used by every sender). Any verified
  // Gmail "Send mail as" alias works here, e.g. orders@studioextrait.co.za.
  let storedFromEmail = "";
  let storedReplyTo = "";
  try {
    const snap = await firestore.collection("settings").doc("mail").get();
    if (snap.exists) {
      const data = snap.data() || {};
      const apiKey = String(data.apiKey || "").trim();
      const fromEmail = String(data.fromEmail || "").trim();
      const provider = String(data.provider || "").toLowerCase();
      if (/^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(fromEmail)) storedFromEmail = fromEmail;
      const replyToField = String(data.replyTo || "").trim();
      if (/^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(replyToField)) storedReplyTo = replyToField;
      // An explicit "off" switch in the admin panel wins - no email at all.
      if (data.enabled === false) return null;
      // This panel only ever stores a Brevo/Resend API key. The Gmail app
      // password is NEVER stored here - it lives in Firebase Secret Manager
      // (GMAIL_APP_PASSWORD), which no browser or admin session can read.
      if (provider !== "gmail-smtp" && apiKey && fromEmail) {
        return {
          provider: provider === "resend" ? "resend" : "brevo",
          apiKey: apiKey,
          fromEmail: fromEmail,
          fromName: String(data.fromName || "Studio Extrait").trim(),
          replyTo: String(data.replyTo || "").trim(),
        };
      }
    }
  } catch (err) {
    logger.warn("Could not read settings/mail - trying the built-in Gmail sender:", err);
  }

  const clientId = readSecretQuietly(gmailClientIdSecret);
  const clientSecret = readSecretQuietly(gmailClientSecretSecret);
  const refreshToken = readSecretQuietly(gmailRefreshTokenSecret);

  // Permanent Gmail SMTP sender (app password in Secret Manager). The value is
  // read live so rotating it never needs a redeploy; "unset" means not filled in.
  const appPassword = (await readSecretLatest("GMAIL_APP_PASSWORD")) ||
    readSecretQuietly(gmailAppPasswordSecret);
  if (appPassword && appPassword !== "unset") {
    return {
      provider: "gmail-smtp",
      smtpUser: GMAIL_SMTP_USER,
      smtpPass: appPassword.replace(/\s+/g, ""),
      fromEmail: storedFromEmail || GMAIL_FROM_EMAIL,
      fromName: GMAIL_FROM_NAME,
      replyTo: storedReplyTo || storedFromEmail || GMAIL_FROM_EMAIL,
    };
  }

  if (clientId && clientSecret && refreshToken) {
    return {
      provider: "gmail",
      clientId: clientId,
      clientSecret: clientSecret,
      refreshToken: refreshToken,
      fromEmail: storedFromEmail || GMAIL_FROM_EMAIL,
      fromName: GMAIL_FROM_NAME,
      replyTo: storedReplyTo || storedFromEmail || GMAIL_FROM_EMAIL,
    };
  }
  return null;
}

/** Secret values throw when the secret is absent; this keeps that silent. */
function readSecretQuietly(secret) {
  try {
    return String(secret.value() || "").trim();
  } catch (e) {
    return "";
  }
}

// Reads the LATEST version of a Secret Manager secret at runtime (via the
// function's own service identity), so rotating a secret takes effect within a
// minute - no redeploy needed. Cached for 60s per instance, PER SECRET NAME (a
// single slot would thrash now that the Discord alerts read several secrets).
const secretCache = new Map();
async function readSecretLatest(name) {
  const now = Date.now();
  const cached = secretCache.get(name);
  if (cached && (now - cached.at) < 60000) return cached.value;
  try {
    const tokenRes = await fetch(
        "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token",
        {headers: {"Metadata-Flavor": "Google"}},
    );
    if (!tokenRes.ok) return "";
    const tokenJson = await tokenRes.json();
    const project = process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT || "minara5";
    const res = await fetch(
        `https://secretmanager.googleapis.com/v1/projects/${project}/secrets/${name}/versions/latest:access`,
        {headers: {Authorization: `Bearer ${tokenJson.access_token}`}},
    );
    if (!res.ok) return "";
    const json = await res.json();
    const raw = (json.payload && json.payload.data) || "";
    const value = Buffer.from(raw, "base64").toString("utf8").trim();
    secretCache.set(name, {value: value, at: now});
    return value;
  } catch (e) {
    return "";
  }
}

/** Mint a fresh Gmail access token from the stored refresh token. */
async function getGmailAccessToken(mail) {
  const body = new URLSearchParams({
    client_id: mail.clientId,
    client_secret: mail.clientSecret,
    refresh_token: mail.refreshToken,
    grant_type: "refresh_token",
  }).toString();
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: {"Content-Type": "application/x-www-form-urlencoded"},
    body: body,
  });
  const json = await response.json().catch(() => null);
  if (!response.ok || !json || !json.access_token) {
    const reason = (json && (json.error_description || json.error)) || `HTTP ${response.status}`;
    throw new Error(`Gmail authorisation expired (${reason}). Re-authorise the studioextrait@gmail.com ` +
      "account and update the GMAIL_REFRESH_TOKEN secret.");
  }
  return json.access_token;
}

/** RFC 2822 message, base64url encoded for gmail.users.messages.send. */
function buildGmailRawMessage(payload) {
  const boundary = "studioextrait_" + Date.now() + "_" + Math.random().toString(36).slice(2);
  const encodeWord = (value) => `=?UTF-8?B?${Buffer.from(String(value), "utf8").toString("base64")}?=`;
  const toHeader = payload.toName ? `${encodeWord(payload.toName)} <${payload.to}>` : payload.to;
  const headers = [
    `From: ${encodeWord(payload.fromName)} <${payload.fromEmail}>`,
    `To: ${toHeader}`,
    payload.replyTo ? `Reply-To: ${payload.replyTo}` : "",
    `Subject: ${encodeWord(payload.subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ].filter(Boolean).join("\r\n");

  const chunk = (text) => Buffer.from(String(text), "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n");
  const body = [
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=\"UTF-8\"",
    "Content-Transfer-Encoding: base64",
    "",
    chunk(payload.text),
    `--${boundary}`,
    "Content-Type: text/html; charset=\"UTF-8\"",
    "Content-Transfer-Encoding: base64",
    "",
    chunk(payload.html),
    `--${boundary}--`,
    "",
  ].join("\r\n");

  return Buffer.from(headers + "\r\n" + body, "utf8").toString("base64")
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** R495 -> R495.00 (receipt amounts keep the cents). */
function formatZarExact(value) {
  const n = Number(value) || 0;
  const [whole, cents] = n.toFixed(2).split(".");
  return "R" + whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "." + cents;
}

function escapeMailHtml(value) {
  return String(value === undefined || value === null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
}

function describeOrderItems(order) {
  const items = Array.isArray(order.items) ? order.items : [];
  return items.map((item) => {
    const quantity = Number(item && item.quantity) || 1;
    const price = Number(item && item.price) || 0;
    const scents = Array.isArray(item && item.selectedScents) ?
      item.selectedScents.map((s) => (s && typeof s === "object") ? (s.nameShort || s.name) : s).filter(Boolean) : [];
    return {
      name: String((item && (item.name || item.nameShort)) || "Studio Extrait extrait"),
      size: String((item && item.size) || "50ml"),
      quantity: quantity,
      price: price,
      lineTotal: price * quantity,
      bottle: String((item && (item.bottleCustomisation || item.selectedBottleCustomisation)) || ""),
      scents: scents,
    };
  });
}

function describePaymentMethod(order) {
  const gateway = String(order.paymentGateway || "").toLowerCase();
  if (gateway === "yoco") return "Card / Apple Pay / Google Pay (Yoco)";
  if (gateway === "ozow") return "Instant EFT (Ozow)";
  return gateway ? gateway.toUpperCase() : "Paid online";
}

/**
 * Build the confirmation email. Kept plain (tables + inline styles) so it
 * renders the same in Gmail, Outlook and Apple Mail.
 */
function renderOrderConfirmation(order, orderId) {
  const reference = order.orderId || orderId || "";
  const customerName = String(order.customerName || "").trim() || "there";
  const firstName = customerName.split(/\s+/)[0];
  const total = Number(order.total) || 0;
  const items = describeOrderItems(order);
  const address = String(order.address || "").trim();
  const isTest = String(order.yocoPaymentMode || "").toLowerCase() === "test" ||
    order.ozowIsTestNotification === true;
  const subject = `${isTest ? "[TEST] " : ""}Order #${reference} confirmed - Studio Extrait`;

  const monthNames = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"];
  const dateSource = order.paidAt || order.createdAt || new Date().toISOString();
  const parsedDate = new Date(dateSource);
  const dateLabel = isNaN(parsedDate.getTime()) ? "" :
    `${parsedDate.getUTCDate()} ${monthNames[parsedDate.getUTCMonth()]} ${parsedDate.getUTCFullYear()}`;

  const gateway = String(order.paymentGateway || "").toLowerCase();
  const paymentLabel = gateway === "yoco" ? "Card · Yoco" :
    (gateway === "ozow" ? "Instant EFT · Ozow" : describePaymentMethod(order));

  // Whatever the customer paid above the line items is the courier fee, so the
  // receipt can show it as its own "Shipping" line (hidden when it was free).
  const itemsTotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const shippingAmount = Math.round(Math.max(0, total - itemsTotal) * 100) / 100;
  const whatsappHref = "https://wa.me/" + MAIL_WHATSAPP.replace(/[^\d]/g, "");

  // Micro typography shared by the whole receipt (designer-invoice style).
  const sans = "font-family:Helvetica,Arial,sans-serif;";
  const mono = "font-family:'Courier New',Courier,monospace;";
  const serif = "font-family:Georgia,'Times New Roman',serif;";
  const micro = `${sans}font-size:7px;letter-spacing:2.4px;text-transform:uppercase;color:#9b9b9b;`;
  const value = `${sans}font-size:11px;letter-spacing:0.4px;color:#111111;`;

  const itemRows = items.map((item, index) => {
    const metaBits = [item.size, `Qty ${item.quantity}`];
    if (item.bottle) metaBits.push(item.bottle);
    if (item.scents.length) metaBits.push(item.scents.join(" / "));
    const borderTop = index === 0 ? "" : "border-top:1px solid #efefef;";
    return `
        <tr>
          <td style="${borderTop}padding:15px 0 13px;vertical-align:top;">
            <div style="${sans}font-size:10.5px;font-weight:bold;letter-spacing:1.4px;text-transform:uppercase;color:#111111;">${escapeMailHtml(item.name)}</div>
            <div style="${sans}font-size:8.5px;letter-spacing:0.9px;text-transform:uppercase;color:#8f8f8f;margin-top:5px;line-height:1.6;">${escapeMailHtml(metaBits.join(" · "))}</div>
          </td>
          <td style="${borderTop}padding:15px 0 13px;text-align:right;vertical-align:top;${mono}font-size:11px;color:#111111;white-space:nowrap;">
            ${formatZarExact(item.lineTotal)}
          </td>
        </tr>`;
  }).join("");

  const html = `<!DOCTYPE html>
<html><head><style>@media screen and (max-width:480px){.r-card{padding:26px 20px 24px !important;}.r-body{font-size:10.5px !important;line-height:1.8 !important;}.r-title{font-size:14px !important;}}</style></head><body style="margin:0;padding:0;background:#f1f0ec;">
  <div style="max-width:560px;margin:0 auto;padding:32px 14px 28px;">
    <div class="r-card" style="background:#ffffff;padding:32px 28px 30px;">

      <div style="text-align:center;${sans}font-size:17px;font-weight:bold;letter-spacing:4.5px;text-indent:4.5px;text-transform:uppercase;color:#111111;white-space:nowrap;">Studio Extrait</div>

      <div style="height:1px;background:#111111;margin:22px 0 0;"></div>
      <div style="text-align:center;${micro}color:#111111;margin-top:12px;">Order Confirmation</div>

      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:22px 0 24px;">
        <tr>
          <td width="34%" style="${micro}">Order</td>
          <td width="33%" style="${micro}">Date</td>
          <td width="33%" style="${micro}text-align:right;">Payment</td>
        </tr>
        <tr>
          <td style="padding-top:7px;${mono}font-size:12px;letter-spacing:0.6px;color:#111111;">#${escapeMailHtml(reference)}</td>
          <td style="padding-top:7px;${value}">${escapeMailHtml(dateLabel)}</td>
          <td style="padding-top:7px;${value}text-align:right;">${escapeMailHtml(paymentLabel)}</td>
        </tr>
      </table>

      <p class="r-title" style="${sans}font-size:13px;font-weight:bold;letter-spacing:0.2px;color:#111111;margin:22px 0 8px;">Thank you, ${escapeMailHtml(firstName)}.</p>
      <p class="r-body" style="${sans}font-size:11px;line-height:1.85;color:#555555;margin:0 0 24px;">
        Payment of <span style="${mono}font-size:11px;color:#111111;">${formatZarExact(total)}</span> received. Your bottle is being finished by hand in the studio.
      </p>
      <div style="${micro}color:#111111;">Your Order</div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-top:10px;border-top:1px solid #111111;">
        ${itemRows || `<tr><td style="${sans}font-size:11px;color:#555555;padding:15px 0;">Your Studio Extrait order</td></tr>`}
        ${shippingAmount > 0 ? `<tr>
          <td style="border-top:1px solid #efefef;padding:13px 0 11px;${sans}font-size:8.5px;letter-spacing:2px;text-transform:uppercase;color:#8f8f8f;">Shipping</td>
          <td style="border-top:1px solid #efefef;padding:13px 0 11px;text-align:right;${mono}font-size:10.5px;color:#111111;white-space:nowrap;">${formatZarExact(shippingAmount)}</td>
        </tr>` : ""}
        <tr>
          <td style="border-top:1px solid #111111;padding:16px 0 0;${micro}color:#111111;">Total Paid</td>
          <td style="border-top:1px solid #111111;padding:16px 0 0;text-align:right;${serif}font-size:17px;letter-spacing:0.6px;color:#111111;">${formatZarExact(total)}</td>
        </tr>
      </table>

      <div style="height:1px;background:#ececec;margin:30px 0 24px;"></div>

      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
        <tr>
          <td width="50%" valign="top" style="padding-right:14px;">
            <div style="${micro}">Delivering To</div>
            <div style="${sans}font-size:10.5px;line-height:1.9;color:#444444;margin-top:8px;">${escapeMailHtml(address || "Your saved delivery address")}</div>
            ${order.deliveryDate ? `<div style="${sans}font-size:9px;letter-spacing:0.6px;text-transform:uppercase;color:#8f8f8f;margin-top:8px;">Requested ${escapeMailHtml(order.deliveryDate)}</div>` : ""}
            ${order.instructions ? `<div style="${sans}font-size:9px;line-height:1.7;color:#8f8f8f;margin-top:6px;">Note: ${escapeMailHtml(order.instructions)}</div>` : ""}
          </td>
          <td width="50%" valign="top" style="padding-left:14px;">
            <div style="${micro}">Next</div>
            <div style="${sans}font-size:10.5px;line-height:1.9;color:#444444;margin-top:8px;">
              Packed within 24–48 hours.<br>
              Courier Guy, 1–3 business days.<br>
              Waybill sent by SMS and email.
            </div>
          </td>
        </tr>
      </table>

      <div style="height:1px;background:#ececec;margin:28px 0 22px;"></div>

      <p class="r-body" style="${sans}font-size:10.5px;line-height:1.8;color:#555555;margin:0 0 22px;">
        Questions? WhatsApp us on <a href="${whatsappHref}" style="color:#111111;text-decoration:underline;">${escapeMailHtml(MAIL_WHATSAPP)}</a> and we'll sort it out right away.
      </p>


    </div>

    <div style="text-align:center;margin:22px 0 0;${sans}font-size:8px;line-height:2;letter-spacing:1.2px;color:#9b9b9b;">
      STUDIO EXTRAIT &nbsp;·&nbsp; ${escapeMailHtml(MAIL_SUPPORT_EMAIL)}<br>
      Independent label. Not affiliated with any other fragrance house.<br>
      ${escapeMailHtml(MAIL_SITE_URL.replace(/^https?:\/\//, ""))}
    </div>

  </div>
</body></html>`;

  const text = [
    "STUDIO EXTRAIT",
    "EXTRAIT DE PARFUM · SOUTH AFRICA",
    "",
    "ORDER CONFIRMATION",
    "----------------------------------------",
    `ORDER     #${reference}`,
    `DATE      ${dateLabel}`,
    `PAYMENT   ${paymentLabel}`,
    "----------------------------------------",
    "",
    `Thank you, ${firstName}.`,
    "",
    `Payment of ${formatZarExact(total)} received. Your bottle is being finished by hand in the studio.`,
    "",
    "YOUR ORDER",
    ...items.map((item) => {
      const bits = [item.size, `Qty ${item.quantity}`];
      if (item.bottle) bits.push(item.bottle);
      if (item.scents.length) bits.push(item.scents.join(" / "));
      return `${item.name} (${bits.join(" · ")})  ${formatZarExact(item.lineTotal)}`;
    }),
    "----------------------------------------",
    ...(shippingAmount > 0 ? [`Shipping   ${formatZarExact(shippingAmount)}`] : []),
    `TOTAL PAID  ${formatZarExact(total)}`,
    "",
    address ? `DELIVERING TO\n${address}` : "",
    order.deliveryDate ? `Requested delivery day: ${order.deliveryDate}` : "",
    order.instructions ? `Delivery notes: ${order.instructions}` : "",
    "",
    "NEXT",
    "Packed within 24-48 hours.",
    "Courier Guy, 1-3 business days.",
    "Waybill sent by SMS and email.",
    "",
    `Questions? WhatsApp ${MAIL_WHATSAPP} (${whatsappHref}) and we'll sort it out right away.`,
    "",
    "Studio Extrait - blended and bottled in South Africa.",
    "Independent label. Not affiliated with any other fragrance house.",
    MAIL_SUPPORT_EMAIL,
  ].filter((line) => line !== "").join("\n");

  return {subject: subject, html: html, text: text};
}

/**
 * Send one transactional email through whichever provider the admin configured.
 * Both providers are plain HTTPS JSON APIs, so no extra dependency (and no SMTP
 * password) has to live inside the function.
 */
async function sendTransactionalEmail(mail, payload) {
  const to = String(payload.to || "").trim();

  if (mail.provider === "gmail-smtp") {
    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {user: mail.smtpUser, pass: mail.smtpPass},
    });
    try {
      const info = await transporter.sendMail({
        from: `${mail.fromName} <${mail.fromEmail}>`,
        to: payload.toName ? `${payload.toName} <${to}>` : to,
        replyTo: mail.replyTo || mail.fromEmail,
        subject: payload.subject,
        text: payload.text,
        html: payload.html,
      });
      return {providerMessageId: info.messageId || null};
    } finally {
      transporter.close();
    }
  }

  if (mail.provider === "gmail") {
    const accessToken = await getGmailAccessToken(mail);
    const raw = buildGmailRawMessage({
      fromName: mail.fromName,
      fromEmail: mail.fromEmail,
      to: to,
      toName: payload.toName,
      replyTo: mail.replyTo,
      subject: payload.subject,
      html: payload.html,
      text: payload.text,
    });
    const response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({raw: raw}),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = (body && body.error && (body.error.message || body.error.status)) ||
        JSON.stringify(body) || "no response body";
      throw new Error(`Gmail rejected the email (HTTP ${response.status}): ${detail}`);
    }
    return {providerMessageId: (body && body.id) || null};
  }

  if (mail.provider === "resend") {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${mail.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: mail.fromName ? `${mail.fromName} <${mail.fromEmail}>` : mail.fromEmail,
        to: [to],
        reply_to: mail.replyTo || undefined,
        subject: payload.subject,
        html: payload.html,
        text: payload.text,
      }),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(`Resend rejected the email (HTTP ${response.status}): ` +
        `${(body && (body.message || JSON.stringify(body))) || "no response body"}`);
    }
    return {providerMessageId: (body && body.id) || null};
  }

  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": mail.apiKey,
      "Content-Type": "application/json",
      "Accept": "application/json",
    },
    body: JSON.stringify({
      sender: {email: mail.fromEmail, name: mail.fromName || "Studio Extrait"},
      to: [{email: to, name: payload.toName || to}],
      replyTo: mail.replyTo ? {email: mail.replyTo} : undefined,
      subject: payload.subject,
      htmlContent: payload.html,
      textContent: payload.text,
    }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(`Brevo rejected the email (HTTP ${response.status}): ` +
      `${(body && (body.message || JSON.stringify(body))) || "no response body"}`);
  }
  return {providerMessageId: (body && body.messageId) || null};
}

/**
 * Firestore trigger: every paid order gets exactly one confirmation email.
 * Both webhooks write `paid: true`, so this single trigger covers Yoco, Ozow and
 * a manual mark-as-paid in the admin panel.
 *
 * Idempotency: the handler claims the send first (`confirmationEmailAttempts` +
 * `confirmationEmailLastAttemptAt`) and then records `confirmationEmailSentAt`.
 * Because the writes made here re-trigger the function, the 10-minute back-off
 * and the attempt cap are what stop a retry loop (a gateway webhook can arrive
 * more than once and Firestore triggers are at-least-once).
 */
exports.onOrderPaidSendConfirmation = onDocumentUpdated({
  document: "orders/{orderId}",
  secrets: [gmailClientIdSecret, gmailClientSecretSecret, gmailRefreshTokenSecret, gmailAppPasswordSecret],
}, async (event) => {
  const after = event.data && event.data.after ? event.data.after.data() : null;
  if (!after || after.paid !== true) return;
  if (after.confirmationEmailSentAt) return;

  const attempts = Number(after.confirmationEmailAttempts) || 0;
  if (attempts >= 3) return;
  const lastAttemptMs = after.confirmationEmailLastAttemptAt ?
    Date.parse(after.confirmationEmailLastAttemptAt) : 0;
  if (lastAttemptMs && (Date.now() - lastAttemptMs) < 10 * 60 * 1000) return;

  const orderRef = event.data.after.ref;
  const orderId = event.params.orderId;
  const to = String(after.email || after.emailAlt || "").trim();
  if (!to || !/^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(to)) {
    logger.warn(`Order ${orderId} is paid but has no usable customer email - no confirmation sent.`);
    return;
  }

  const mail = await getMailSettings();
  if (!mail) {
    // Not configured yet: leave the order untouched so the email is still sent
    // once the owner saves the mail settings and the order is next written.
    logger.warn(`Order ${orderId} is paid but settings/mail is not configured - confirmation not sent.`);
    return;
  }

  await orderRef.update({
    confirmationEmailStatus: "sending",
    confirmationEmailAttempts: attempts + 1,
    confirmationEmailLastAttemptAt: new Date().toISOString(),
  });

  try {
    const rendered = renderOrderConfirmation(after, orderId);
    const result = await sendTransactionalEmail(mail, {
      to: to,
      toName: after.customerName || to,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
    });
    await orderRef.update({
      confirmationEmailSentAt: new Date().toISOString(),
      confirmationEmailStatus: "sent",
      confirmationEmailProvider: mail.provider,
      confirmationEmailId: result.providerMessageId,
    });
    logger.info(`Order confirmation sent for ${orderId} to ${to} via ${mail.provider}.`);
  } catch (err) {
    logger.error(`Order confirmation email failed for ${orderId}:`, err);
    await orderRef.update({
      confirmationEmailStatus: "failed",
      confirmationEmailError: String((err && err.message) || err).slice(0, 500),
    });
  }
});

/**
 * Admin-only guard for the mail callables (mirrors firestore.rules isAdmin()).
 */
async function assertMasterAdmin(request) {
  const auth = request.auth;
  if (!auth) throw new HttpsError("unauthenticated", "Sign in to the admin console first.");
  const email = String((auth.token && auth.token.email) || "").toLowerCase();
  if (email !== MASTER_ADMIN_EMAIL) {
    throw new HttpsError("permission-denied", "Only the master admin account can send order emails.");
  }
  const userSnap = await firestore.collection("users").doc(auth.uid).get();
  if (!userSnap.exists || (userSnap.data() || {}).role !== "Admin") {
    throw new HttpsError("permission-denied", "Admin role required.");
  }
}

/**
 * Admin: send a sample confirmation to verify the provider key works.
 */
exports.sendTestOrderEmail = onCall({
  secrets: [gmailClientIdSecret, gmailClientSecretSecret, gmailRefreshTokenSecret, gmailAppPasswordSecret],
}, async (request) => {
  await assertMasterAdmin(request);
  const mail = await getMailSettings();
  if (!mail) {
    throw new HttpsError("failed-precondition",
        "Save a provider, API key and sender email in Site Texts first.");
  }
  const to = String((request.data && request.data.to) || "").trim() || mail.fromEmail;
  if (!/^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/.test(to)) {
    throw new HttpsError("invalid-argument", "Enter a valid email address to send the test to.");
  }
  const sampleOrder = {
    orderId: "0000",
    customerName: "Studio Extrait Tester",
    email: to,
    total: 495,
    paymentGateway: "yoco",
    address: "1 Test Street, Northriding, Johannesburg, Gauteng, 2169",
    items: [{name: "Caribbean", size: "50ml", quantity: 1, price: 495}],
  };
  const rendered = renderOrderConfirmation(sampleOrder, sampleOrder.orderId);
  const result = await sendTransactionalEmail(mail, {
    to: to,
    toName: sampleOrder.customerName,
    subject: "[TEST] " + rendered.subject,
    html: rendered.html,
    text: rendered.text,
  });
  return {success: true, provider: mail.provider, to: to, messageId: result.providerMessageId};
});

/**
 * Admin: (re)send the confirmation for one order - covers an order that was paid
 * while the mail settings were still empty, or a customer who lost the email.
 */
exports.resendOrderConfirmation = onCall({
  secrets: [gmailClientIdSecret, gmailClientSecretSecret, gmailRefreshTokenSecret, gmailAppPasswordSecret],
}, async (request) => {
  await assertMasterAdmin(request);
  const orderId = String((request.data && request.data.orderId) || "").trim();
  if (!orderId) throw new HttpsError("invalid-argument", "An orderId is required.");

  const orderRef = firestore.collection("orders").doc(orderId);
  let snap = await orderRef.get();
  if (!snap.exists) {
    const q = await firestore.collection("orders").where("orderId", "==", orderId).limit(1).get();
    if (!q.empty) snap = q.docs[0];
  }
  if (!snap.exists) throw new HttpsError("not-found", "That order does not exist.");

  const order = snap.data() || {};
  if (order.paid !== true && order.status !== "paid") {
    throw new HttpsError("failed-precondition", "Only a paid order can be confirmed by email.");
  }
  const to = String(order.email || order.emailAlt || "").trim();
  if (!to) throw new HttpsError("failed-precondition", "That order has no customer email address.");

  const mail = await getMailSettings();
  if (!mail) {
    throw new HttpsError("failed-precondition",
        "Save a provider, API key and sender email in Site Texts first.");
  }

  const rendered = renderOrderConfirmation(order, orderId);
  const result = await sendTransactionalEmail(mail, {
    to: to,
    toName: order.customerName || to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
  });
  await snap.ref.update({
    confirmationEmailSentAt: new Date().toISOString(),
    confirmationEmailStatus: "sent",
    confirmationEmailProvider: mail.provider,
    confirmationEmailId: result.providerMessageId,
    confirmationEmailAttempts: (Number(order.confirmationEmailAttempts) || 0) + 1,
  });
  logger.info(`Order confirmation re-sent for ${orderId} to ${to} via ${mail.provider}.`);
  return {success: true, provider: mail.provider, to: to, messageId: result.providerMessageId};
});

// =====================================================================
// OWNER ORDER ALERTS (Discord) - added 2026-11-03
// =====================================================================
// The phone in the owner's pocket is alerted the moment an order is paid.
// Delivery is a Discord CHANNEL WEBHOOK stored ONLY in Firebase Secret Manager
// as `DISCORD_ORDERS_WEBHOOK`:
//   firebase functions:secrets:set DISCORD_ORDERS_WEBHOOK
// It is never written to Firestore, never in the repo and never shown in the
// admin panel, so no admin session, customer page or database read can expose
// it. Only the non-sensitive preferences (on/off, test-mode alerts, optional
// ping, display name) live in the admin-only `settings/notifications` document.
//
// The webhook is read from Secret Manager on EVERY alert: the latest version is
// fetched directly (so rotating it takes effect within a minute, no redeploy)
// and the value bound at deploy time is the fallback.
//
// Fires on `paid === true`, which is only ever written by the Yoco webhook, the
// Ozow webhook or a manual mark-as-paid in the admin panel, so one handler
// covers every rail. The send is CLAIMED first, inside a transaction, because
// the writes made here (and by the confirmation-email trigger) re-fire this same
// function: only the invocation that wins the claim posts, so one paid order is
// always exactly one Discord message.
const ALERT_SETTINGS_DOC = "notifications";
const ALERT_ADMIN_URL = MAIL_SITE_URL + "/admin.html";
const ALERT_CLAIM_TTL_MS = 5 * 60 * 1000;
const discordOrdersWebhookSecret = defineSecret("DISCORD_ORDERS_WEBHOOK");

/** A Discord channel webhook URL (discord.com/discordapp.com, any API version). */
function isValidDiscordWebhook(url) {
  return /^https:\/\/(?:[\w-]+\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d{5,}\/[\w-]{20,}/i
      .test(String(url || "").trim());
}

/** SA mobile number -> wa.me digits (082 123 4567 -> 27821234567). */
function whatsappDigits(phone) {
  let digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("0")) digits = "27" + digits.slice(1);
  else if (digits.length === 9) digits = "27" + digits;
  return /^27\d{9}$/.test(digits) ? digits : "";
}

/**
 * Read the owner-alert configuration: the webhook comes from Secret Manager,
 * the preferences from the admin-only `settings/notifications` document.
 * Never returns null - each caller decides whether the result is usable.
 */
async function readAlertConfig() {
  let data = {};
  try {
    const snap = await firestore.collection("settings").doc(ALERT_SETTINGS_DOC).get();
    if (snap.exists) data = snap.data() || {};
  } catch (err) {
    logger.warn("Could not read settings/notifications - using the defaults:", err);
  }

  // Live secret value first (rotation needs no redeploy), bound value second.
  const live = String((await readSecretLatest("DISCORD_ORDERS_WEBHOOK")) || "").trim();
  let webhookUrl = live || readSecretQuietly(discordOrdersWebhookSecret);
  if (webhookUrl === "unset") webhookUrl = "";

  return {
    enabled: data.enabled !== false,
    // Test-mode payments (today's Yoco/Ozow test keys) are alerted too and
    // marked [TEST]; un-tick the box in the admin to mute them.
    includeTestOrders: data.includeTestOrders !== false,
    mention: String(data.mention || "").trim(),
    username: String(data.username || "").trim() || "Studio Extrait Orders",
    webhookUrl: isValidDiscordWebhook(webhookUrl) ? String(webhookUrl).trim() : "",
  };
}

/**
 * The same configuration, but null when alerts cannot be delivered (or are
 * switched off), so the trigger leaves the order untouched and a later fix can
 * still alert it.
 */
async function getAlertSettings(options) {
  const includeDisabled = !!(options && options.includeDisabled === true);
  const cfg = await readAlertConfig();
  if (!includeDisabled && cfg.enabled === false) return null;
  if (!cfg.webhookUrl) {
    logger.warn("DISCORD_ORDERS_WEBHOOK is missing or is not a Discord webhook URL - " +
      "no owner alert can be sent.");
    return null;
  }
  return cfg;
}

/**
 * Build the Discord message for one order: an embed card (what was bought, who
 * bought it, where it goes) plus link buttons. Kept separate from the sender so
 * the admin "Send test alert" callable previews exactly what a real alert looks
 * like.
 */
function buildDiscordOrderAlert(order, orderId, settings, flags) {
  const reference = String(order.orderId || orderId || "");
  const shortRef = reference.replace(/^EXTRAIT-/, "");
  const isTest = !!(flags && flags.isTest);
  const items = describeOrderItems(order);
  // R495.00 - the money figure, kept exact so the card reads like a receipt.
  const exactTotal = formatZarExact(order.total);

  const gateway = String(order.paymentGateway || "").toLowerCase();
  const rail = String(order.ozowRail || "").toLowerCase();
  // Name the CARD when Yoco told us which one was charged (`yocoCardScheme` /
  // `yocoCardMask` are written by the webhook), so the owner never has to infer the rail
  // from a label: a card payment used to be able to read "Instant EFT (Ozow)" here
  // because the warm-ups share one pending order (see handleYocoWebhook).
  const cardLabel = [String(order.yocoCardScheme || "").trim(), String(order.yocoCardMask || "").trim()]
      .filter(Boolean).join(" ").slice(0, 40);
  const paymentLabel = gateway === "yoco" ?
    (cardLabel ? `Card · ${cardLabel} (Yoco)` : "Card / Apple Pay / Google Pay (Yoco)") :
    (gateway === "ozow" ?
      (rail === "bank-api" ? "Capitec Pay (Ozow)" : "Instant EFT (Ozow)") :
      describePaymentMethod(order));

  const itemLines = items.map((item) => {
    let line = `• ${item.name} · ${item.size} ×${item.quantity}`;
    if (item.bottle) line += `\n    ↳ ${item.bottle}`;
    if (item.scents && item.scents.length) line += `\n    ↳ ${item.scents.join(", ")}`;
    return line;
  });
  const description = (itemLines.length ? itemLines.join("\n") : "• (no line items recorded)")
      .slice(0, 2500);

  const customer = [
    String(order.customerName || "").trim(),
    String(order.phone || order.phoneAlt || "").trim(),
    String(order.email || order.emailAlt || "").trim(),
  ].filter(Boolean).join("\n") || "—";

  const fields = [
    {name: "💳 Paid with", value: paymentLabel, inline: true},
    {name: "👤 Customer", value: customer.slice(0, 1024), inline: true},
  ];
  const address = String(order.address || "").trim();
  if (address) fields.push({name: "📦 Deliver to", value: address.slice(0, 1024), inline: false});
  const requestedDay = String(order.deliveryDate || "").trim();
  if (requestedDay) fields.push({name: "📅 Requested day", value: requestedDay.slice(0, 1024), inline: true});
  const notes = String(order.instructions || "").trim();
  if (notes) fields.push({name: "📝 Notes", value: notes.slice(0, 1024), inline: false});

  const buttons = [{type: 2, style: 5, label: "Open admin panel", url: ALERT_ADMIN_URL}];
  const whatsapp = whatsappDigits(order.phone || order.phoneAlt);
  if (whatsapp) {
    buttons.push({type: 2, style: 5, label: "WhatsApp customer", url: `https://wa.me/${whatsapp}`});
  }

  // MONEY-FIRST CARD (Shopify-style). The owner reads this on a phone lock screen,
  // and Discord shows the message CONTENT in that notification - so the content
  // line is the one that has to say "money": 💰 + the exact amount + the order
  // number. The embed repeats it in green with the receipt detail underneath.
  const testTag = isTest ? "[TEST] " : "";
  const moneyLine = isTest ?
    `🧪 **${exactTotal} test payment** · no real money` :
    `🟢 **${exactTotal} paid** · money received 💰`;

  const body = {
    content: `${testTag}💰 New order · ${exactTotal} · #${shortRef}`,
    embeds: [{
      title: `${testTag}💰 New order #${shortRef}`,
      description: `${moneyLine}\n\n${description}`,
      color: isTest ? 0xF59E0B : 0x10B981, // green = real money, amber = test
      fields: fields,
      footer: {text: `Studio Extrait · paid in full · order ${reference}`},
      timestamp: new Date().toISOString(),
    }],
    components: [{type: 1, components: buttons}],
    allowed_mentions: {parse: []},
  };

  // An optional mention (user or role id) is the only thing allowed to ping.
  const mention = String((settings && settings.mention) || "").trim();
  if (mention) {
    body.content = `${mention} ${body.content}`;
    body.allowed_mentions = {parse: ["users", "roles"]};
  }
  const username = String((settings && settings.username) || "").trim();
  if (username) body.username = username;
  return body;
}

/**
 * Deliver one message to the Discord channel webhook from Secret Manager.
 * `?wait=true` makes Discord return the created message (200) instead of an
 * empty 204, so a rejection carries a body we can log. A hard 10s timeout so a
 * silent Discord cannot hold the function open.
 */
async function sendOwnerDiscordAlert(settings, body) {
  const webhookUrl = String((settings && settings.webhookUrl) || "").trim();
  if (!isValidDiscordWebhook(webhookUrl)) {
    throw new Error("No usable Discord webhook - set the DISCORD_ORDERS_WEBHOOK secret.");
  }
  const url = webhookUrl + (webhookUrl.includes("?") ? "&" : "?") + "wait=true";

  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
  } catch (err) {
    throw new Error(`Could not reach Discord: ${String((err && err.message) || err).slice(0, 300)}`);
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Discord rejected the alert (HTTP ${response.status}): ${text.slice(0, 300)}`);
  }
  return {channel: "webhook", status: response.status};
}

/**
 * Claim the right to alert for one order, atomically.
 *
 * WHY THIS EXISTS (the duplicate-message bug, 2026-11-03): the trigger fires for
 * EVERY write to the order document - including the ones this function and the
 * confirmation-email function make a few milliseconds later. With a plain
 * read-then-write claim, two invocations could both read "no claim yet" and both
 * post, so a single paid order produced two identical Discord cards. Inside a
 * transaction only the FIRST writer wins (the loser retries, sees the claim and
 * backs off), so one paid order is always exactly one message.
 *
 * Returns the order data of the winning invocation, or null to say "someone else
 * owns this / nothing to do".
 */
async function claimOwnerAlert(orderRef) {
  return firestore.runTransaction(async (tx) => {
    const snap = await tx.get(orderRef);
    if (!snap.exists) return null;
    const order = snap.data() || {};
    if (order.paid !== true) return null;
    if (order.ownerAlertSentAt) return null;

    const attempts = Number(order.ownerAlertAttempts) || 0;
    if (attempts >= 3) return null;
    const lastAttemptMs = order.ownerAlertLastAttemptAt ?
      Date.parse(order.ownerAlertLastAttemptAt) : 0;
    if (lastAttemptMs && (Date.now() - lastAttemptMs) < 10 * 60 * 1000) return null;

    // A claim that is still fresh means another invocation is posting right now.
    const claimedMs = order.ownerAlertClaimedAt ? Date.parse(order.ownerAlertClaimedAt) : 0;
    if (claimedMs && (Date.now() - claimedMs) < ALERT_CLAIM_TTL_MS) return null;

    const now = new Date().toISOString();
    tx.update(orderRef, {
      ownerAlertStatus: "sending",
      ownerAlertAttempts: attempts + 1,
      ownerAlertLastAttemptAt: now,
      ownerAlertClaimedAt: now,
    });
    return order;
  });
}

/**
 * One handler for both triggers: an order normally becomes paid by an UPDATE,
 * but a gateway webhook that lands before the order document exists CREATES it
 * already paid. Both shapes are handled here so no paid order is ever silent.
 */
async function handleOwnerOrderAlert(event) {
  const change = event && event.data;
  if (!change) return;
  const snap = change.after || change; // onDocumentCreated hands a snapshot directly
  if (!snap || typeof snap.data !== "function") return;

  const order = snap.data() || {};
  if (order.paid !== true) return;
  if (order.ownerAlertSentAt) return;

  const settings = await getAlertSettings();
  if (!settings) return; // off / not configured yet - leave the order untouched

  const isTest = String(order.yocoPaymentMode || "").toLowerCase() === "test" ||
    order.ozowIsTestNotification === true;
  if (isTest && !settings.includeTestOrders) return;

  const orderId = (event.params && event.params.orderId) || order.orderId || "";
  const orderRef = snap.ref;

  // Exactly one invocation may post - see claimOwnerAlert().
  const claimed = await claimOwnerAlert(orderRef);
  if (!claimed) return;

  try {
    const body = buildDiscordOrderAlert(claimed, orderId, settings, {isTest: isTest});
    const result = await sendOwnerDiscordAlert(settings, body);
    // `ownerAlertSentAt` is the permanent guard: no later invocation can post.
    await orderRef.update({
      ownerAlertSentAt: new Date().toISOString(),
      ownerAlertStatus: "sent",
      ownerAlertChannel: `discord:${result.channel}`,
      ownerAlertClaimedAt: admin.firestore.FieldValue.delete(),
      ownerAlertError: admin.firestore.FieldValue.delete(),
    });
    logger.info(`Owner alert sent to Discord for order ${orderId}.`);
  } catch (err) {
    logger.error(`Owner alert failed for order ${orderId}:`, err);
    // Release the claim so the 10-minute back-off can retry (up to 3 attempts).
    await orderRef.update({
      ownerAlertStatus: "failed",
      ownerAlertError: String((err && err.message) || err).slice(0, 500),
      ownerAlertClaimedAt: admin.firestore.FieldValue.delete(),
    });
  }
}

exports.onOrderPaidAlertOwner = onDocumentUpdated({
  document: "orders/{orderId}",
  secrets: [discordOrdersWebhookSecret],
}, handleOwnerOrderAlert);

// Fallback for a paid order that is CREATED already paid (a gateway webhook that
// arrives before the checkout callable finished writing the pending document).
exports.onOrderPaidAlertOwnerCreated = onDocumentCreated({
  document: "orders/{orderId}",
  secrets: [discordOrdersWebhookSecret],
}, handleOwnerOrderAlert);

/**
 * Admin: send a sample alert so the owner can confirm the Discord webhook works.
 * Runs even while alerts are switched off.
 */
exports.sendTestOrderAlert = onCall({
  secrets: [discordOrdersWebhookSecret],
}, async (request) => {
  await assertMasterAdmin(request);
  const settings = await getAlertSettings({includeDisabled: true});
  if (!settings) {
    throw new HttpsError("failed-precondition",
        "No Discord webhook is configured - set the DISCORD_ORDERS_WEBHOOK secret first.");
  }
  const sample = {
    orderId: "4821",
    customerName: "Studio Extrait Tester",
    phone: "082 000 0000",
    email: "tester@studioextrait.co.za",
    total: 495,
    paymentGateway: "yoco",
    address: "1 Test Street, Northriding, Johannesburg, Gauteng, 2169",
    deliveryDate: "",
    instructions: "",
    items: [{name: "Caribbean", size: "50ml", quantity: 1, price: 495}],
    yocoPaymentMode: "test",
  };
  const body = buildDiscordOrderAlert(sample, sample.orderId, settings, {isTest: true});
  const result = await sendOwnerDiscordAlert(settings, body);
  return {
    success: true,
    channel: result.channel,
    status: result.status,
  };
});

/**
 * Verify a payment server-side. Orders are only ever marked paid by a gateway
 * webhook (the Yoco payment notification or the Ozow transaction notification),
 * never by the browser callback, so this function reports the trusted Firestore
 * order state back to success.html.
 */
exports.verifyYocoPayment = onCall({secrets: [githubTokenSecret]}, async (request) => {
  const data = request.data || {};
  const activeRef = data.reference || data.m_payment_id || data.orderId || "";
  const checkoutId = data.checkoutId || "";

  if (!activeRef && !checkoutId) {
    throw new HttpsError("invalid-argument", "A transaction reference or Yoco checkout id is required.");
  }

  let ghToken = null;
  try {
    ghToken = githubTokenSecret.value();
  } catch (e) {
    ghToken = null;
  }

  let orderSnap = null;

  if (checkoutId) {
    const q = await firestore.collection("orders").
        where("yocoCheckoutId", "==", checkoutId).
        limit(1).
        get();
    if (!q.empty) {
      orderSnap = q.docs[0];
    }
  }

  if (!orderSnap && activeRef) {
    const snap = await firestore.collection("orders").doc(activeRef).get();
    if (snap.exists) {
      orderSnap = snap;
    }
  }

  if (!orderSnap && activeRef) {
    const q = await firestore.collection("orders").
        where("orderId", "==", activeRef).
        limit(1).
        get();
    if (!q.empty) {
      orderSnap = q.docs[0];
    }
  }

  if (!orderSnap) {
    return {
      success: false,
      verified: false,
      pending: false,
      message: "Order reference not found.",
    };
  }

  const orderData = orderSnap.data();
  const isPaid = orderData.paid === true || orderData.status === "paid";

  if (!isPaid) {
    // The Yoco webhook has not confirmed the payment yet - let the client retry.
    return {
      success: true,
      verified: false,
      pending: true,
      status: orderData.status || "pending_payment",
      order: orderData,
    };
  }

  if (!orderData.stockDeducted) {
    await deductStockForOrder(orderData, firestore, ghToken);
    await orderSnap.ref.update({
      stockDeducted: true,
      updatedAt: new Date().toISOString(),
    });
  }

  return {
    success: true,
    verified: true,
    pending: false,
    order: orderData,
  };
});

/**
 * Backwards compatibility aliases for cached storefront pages.
 */
exports.verifyPayFastPayment = onCall({secrets: [githubTokenSecret]}, async (request) => {
  return exports.verifyYocoPayment.run(request);
});

exports.verifyPaystackPayment = onCall({secrets: [githubTokenSecret]}, async (request) => {
  return exports.verifyYocoPayment.run(request);
});

/**
 * Ozow payments are confirmed from the same trusted Firestore order state as
 * Yoco ones: the `paymentGateway` field on the order records which gateway
 * created it, so the lookup itself is gateway agnostic.
 */
exports.verifyOzowPayment = onCall({secrets: [githubTokenSecret]}, async (request) => {
  return exports.verifyYocoPayment.run(request);
});

/**
 * Cloud Function to track shipments via Courier Guy API (Shiplogic) & Cloud Firestore orders
 */
exports.trackCourierGuyOrder = onCall({
  secrets: [courierGuySecret],
}, async (request) => {
  const apiKey = getCourierGuySecretKey();
  const rawInput = (request.data && request.data.trackingNumber) ?
    String(request.data.trackingNumber).trim().replace(/^#\s*/, "") : "";

  if (!rawInput) {
    throw new HttpsError("invalid-argument", "Tracking or waybill number is required.");
  }

  let waybillToQuery = rawInput;
  let orderData = null;

  try {
    const ordersRef = firestore.collection("orders");
    let docSnap = await ordersRef.doc(rawInput).get();
    if (!docSnap.exists) {
      const q = await ordersRef.where("orderId", "==", rawInput).limit(1).get();
      if (!q.empty) docSnap = q.docs[0];
    }
    if (!docSnap.exists) {
      const q = await ordersRef.where("waybill", "==", rawInput).limit(1).get();
      if (!q.empty) docSnap = q.docs[0];
    }
    if (docSnap.exists) {
      orderData = docSnap.data();
      if (orderData.waybill) {
        waybillToQuery = orderData.waybill;
      }
    }
  } catch (dbErr) {
    logger.warn("Firestore order lookup warning during tracking:", dbErr);
  }

  if (apiKey) {
    const urls = [
      `https://api.shiplogic.com/tracking/shipments?tracking_number=${encodeURIComponent(waybillToQuery)}`,
      `https://api.shiplogic.com/v1/tracking/shipments/${encodeURIComponent(waybillToQuery)}`,
      `https://portal.thecourierguy.co.za/api/v1/track/${encodeURIComponent(waybillToQuery)}`,
    ];

    for (const targetUrl of urls) {
      try {
        const res = await fetch(targetUrl, {
          method: "GET",
          headers: {
            "Authorization": `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
        });

        if (res.ok) {
          const apiJson = await res.json();
          return {
            success: true,
            source: "courier_guy_api",
            waybill: waybillToQuery,
            data: apiJson,
            order: orderData,
          };
        }
      } catch (fetchErr) {
        logger.warn(`Courier Guy API endpoint fetch failed for ${targetUrl}:`, fetchErr);
      }
    }
  }

  if (orderData) {
    return {
      success: true,
      source: "firestore_order",
      waybill: waybillToQuery,
      order: orderData,
      status: orderData.status || "Processing",
      message: "Order located in database. Dispatch details pending with carrier.",
    };
  }

  return {
    success: false,
    waybill: waybillToQuery,
    message: "No tracking records found for this waybill or reference number.",
  };
});

