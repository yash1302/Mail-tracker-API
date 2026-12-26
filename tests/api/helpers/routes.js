import {
  addonRoutesConstants,
  routesConstants as prefix,
} from "../../../constants/routes.constants.js";
import { MISSING_ID } from "./data.js";

const routers = {
  [prefix.AUTH]: "auth",
  [prefix.GMAIL]: "gmail",
  [prefix.DRAFT]: "draft",
  [prefix.FOLLOWUP]: "followup",
  [prefix.AI_REPLY]: "ai",
  [prefix.SCHEDULE]: "scheduledEmail",
  [prefix.PERSONALIZE]: "personalization",
  [prefix.CONTACTS]: "contact",
  [prefix.ADDON]: "addon",
};

// Meant to work without our login token.
const PUBLIC = new Set([
  "GET /api/auth/googleSignin",
  "GET /api/auth/oauth/callback",
  "POST /api/auth/refresh",
  "GET /api/gmail/connect", // takes the login token in ?token=
  "GET /api/gmail/oauth/callback", // takes a signed state
  "GET /api/gmail/t/open/:trackingId", // both are opened by email recipients
  "GET /api/gmail/t/click/:trackingId",
  `POST ${prefix.ADDON}${addonRoutesConstants.GMAIL_MESSAGE}`, // Google's token
]);

/** Every route the app registers, read from the routers themselves. */
export const allRoutes = [];
for (const [base, file] of Object.entries(routers)) {
  const router = (await import(`../../../app/routes/${file}.routes.js`)).default;
  for (const { route } of router.stack.filter((layer) => layer.route)) {
    for (const method of Object.keys(route.methods)) {
      const pattern = base + (route.path === "/" ? "" : route.path);
      const name = `${method.toUpperCase()} ${pattern}`;
      allRoutes.push({
        name,
        method: method.toUpperCase(),
        url: pattern.replace(/:\w+/g, MISSING_ID),
        isPublic: PUBLIC.has(name),
      });
    }
  }
}
export const protectedRoutes = allRoutes.filter((r) => !r.isPublic);
export const publicNames = PUBLIC;
