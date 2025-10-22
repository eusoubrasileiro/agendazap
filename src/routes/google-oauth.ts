import type { Express, Request } from "express";
import { google, type Auth, type calendar_v3 } from "googleapis";
import { logger } from "logger";

/**
 * Scopes describe which Google APIs we want to access.
 * `calendar` scope grants full read & write so the agent can create/update events.
 */
const GOOGLE_SCOPES = ["https://www.googleapis.com/auth/calendar"];

/**
 * GoogleToken store keeps OAuth credentials in-memory for each user.
 * Replace with persistent storage (database/redis) in production.
 */
const googleTokenStore = new Map<string, Auth.Credentials>();

/**
 * Builds the redirect URI that Google will call once the user authorises.
 * Must match what you configure in the Google Cloud console.
 */
const getRedirectUri = () =>
  process.env.GOOGLE_REDIRECT_URI ?? "http://localhost:3000/api/google/callback";

const getFrontendBaseUrl = () =>
  process.env.FRONTEND_BASE_URL ??
  process.env.BASE_URL ??
  `http://localhost:${process.env.FRONTEND_PORT ?? "3001"}`;

/**
 * Generates an OAuth client pre-configured with our app credentials.
 */
const createOAuthClient = () => {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = process.env;

  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
    throw new Error(
      "Missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET environment variables."
    );
  }

  return new google.auth.OAuth2(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, getRedirectUri());
};

/**
 * Merge newly received tokens with those we stored previously.
 * Google will often send a refresh_token only on the very first authorisation.
 */
const mergeTokens = (
  existing: Auth.Credentials | undefined,
  incoming: Auth.Credentials
): Auth.Credentials => ({
  ...existing,
  ...incoming,
  refresh_token: incoming.refresh_token ?? existing?.refresh_token,
});

/**
 * Builds an authenticated Calendar client for the requested user.
 * Throws if the user has not completed the OAuth flow yet.
 */
export const getGoogleCalendarClient = (
  userId: string,
): calendar_v3.Calendar => {
  const credentials = googleTokenStore.get(userId);

  if (!credentials) {
    throw new Error(`No stored Google credentials for user ${userId}`);
  }

  const oauth2Client = createOAuthClient();
  oauth2Client.setCredentials(credentials);

  return google.calendar({ version: "v3", auth: oauth2Client });
};

/**
 * Registers the OAuth flow endpoints on the shared Express app.
 *
 * Routes exported:
 * - GET /api/google/connect  -> starts the OAuth consent flow
 * - GET /api/google/callback -> handles Google redirect with authorisation code
 */
export function registerGoogleOAuthRoutes(app: Express): void {
  /**
   * Step 1: Frontend hits /connect, we redirect to Google's consent screen.
   */
  app.get("/api/google/connect", (req, res) => {
    try {
      const oauth2Client = createOAuthClient();
      // get userId from query param set by frontend
      const userId = req.query.userId as string;

      const url = oauth2Client.generateAuthUrl({
        access_type: "offline",
        prompt: "consent",
        scope: GOOGLE_SCOPES,
        state: userId, // state echoes back in the callback so we know the user
      });

      res.redirect(url); // redirect user to Google's consent screen
    } catch (error) {
      logger.error(`Failed to start Google OAuth flow: ${(error as Error).message}`, {
        error,
      });
      res.status(500).json({ error: "Google OAuth configuration error" });
    }
  });

  /**
   * Step 2: Google redirects the user back with a short-lived authorisation code.
   * We exchange it for tokens (access + refresh) and store them for later use.
   */
  app.get("/api/google/callback", async (req, res) => {
    const code = typeof req.query.code === "string" ? req.query.code : undefined;

    if (!code) {
      return res.status(400).json({ error: "Missing authorization code" });
    }

    // Get the user ID who is connecting their Google account from state param
    // from above route /connect
    const userId = req.query.state.toString();

    try {
      const oauth2Client = createOAuthClient();
      const { tokens } = await oauth2Client.getToken(code);
      const mergedTokens = mergeTokens(googleTokenStore.get(userId), tokens);

      // Store the tokens for this user on our in-memory token store
      // to move to a database or persistent storage in production
      googleTokenStore.set(userId, mergedTokens);
      // Set the credentials on the OAuth2 client
      // should serialize it for persistent use?
      oauth2Client.setCredentials(mergedTokens);
      logger.info(`Google account connected for user ${userId}`);
    
      // report sucess on res
      res.status(200).json({ success: true, message: "Google account connected successfully" });

    } catch (error) {
      logger.error(`Google OAuth callback failed: ${(error as Error).message}`, {
        error,
        userId,
      });
        res.status(500).json({ error: "Google OAuth callback error" });    
    }
  });

  /**
   * Step 3: Lists calendars on the user's calendar list.
   * Requires that the user has already completed the OAuth flow.
   */
  app.get("/api/google/calendar", async (req, res) =>  {
    const userId = req.query.userId as string;
    if (!userId) {
      return res.status(400).json({ error: "Missing userId parameter" });
    }

    type CalendarLite = { id: string; name: string; primary?: boolean };
    const out: CalendarLite[] = [];
    let pageToken: string | undefined;

    const calendar = getGoogleCalendarClient(userId);

    const { data } = await calendar.calendarList.list({
      maxResults: 20,
    } satisfies calendar_v3.Params$Resource$Calendarlist$List);

    for (const it of data.items ?? []) {
      if (!it?.id) continue;
      out.push({
        id: it.id,
        name: it.summary ?? "",
        primary: it.primary ?? undefined,
      });
    }

    res.status(200).json(out);
  });

  //
  // utility endpoint to get stored google oauth credentials for a user
  // never exposed in production
  // used for debugging and testing only
  //
  app.get("/api/google/credentials", (req, res) => {
    const userId = req.query.userId;

    if (typeof userId !== "string" || userId.trim() === "") {
      return res.status(400).json({ error: "Missing userId parameter" });
    }

    const credentials = googleTokenStore.get(userId);
    if (!credentials) {
      return res.status(404).json({ error: "No stored credentials for this user" });
    }

    const { access_token, refresh_token, expiry_date, token_type, scope } = credentials;

    res.status(200).json({
      access_token: access_token ?? null,
      refresh_token: refresh_token ?? null,
      expiry_date: expiry_date ?? null,
      token_type: token_type ?? null,
      scope: scope ?? null,
    });
  });

}
