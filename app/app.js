import express from "express";
import cors from "cors";
import authRoutes from "./routes/auth.routes.js";
import { mongoConnection } from "./connection.js";
import gmailRoutes from "./routes/gmail.routes.js";
import { routesConstants } from "../constants/routes.constants.js";
import draftRoutes from "./routes/draft.routes.js";
import followUpRoutes from "./routes/followup.routes.js";
import aiRouter from "./routes/ai.routes.js";
import scheduleRoutes from "./routes/scheduledEmail.routes.js";
import personalizeRoutes from "./routes/personalization.routes.js";
import contactRoutes from "./routes/contact.routes.js";
import addonRoutes from "./routes/addon.routes.js";
const {
  AUTH,
  GMAIL,
  DRAFT,
  FOLLOWUP,
  AI_REPLY,
  SCHEDULE,
  PERSONALIZE,
  CONTACTS,
  ADDON,
} = routesConstants;

mongoConnection();

const app = express();

app.use(cors());
// large enough for 500 contacts, the most one import allows
app.use(express.json({ limit: "1mb" }));
app.use((req, res, next) => {
  req.body ??= {}; // no body was sent
  next();
});

app.get("/", (req, res) => {
  res.send("API running ");
});

app.get("/api/test", (req, res) => {
  res.send("Test route working ");
});
const routes = [
  { path: AUTH, route: authRoutes },
  { path: GMAIL, route: gmailRoutes },
  { path: DRAFT, route: draftRoutes },
  { path: FOLLOWUP, route: followUpRoutes },
  { path: AI_REPLY, route: aiRouter },
  { path: SCHEDULE, route: scheduleRoutes },
  { path: PERSONALIZE, route: personalizeRoutes },
  { path: CONTACTS, route: contactRoutes },
  { path: ADDON, route: addonRoutes },
];

routes.forEach(({ path, route }) => {
  app.use(path, route);
});

// Database and unexpected errors must not show their details to the caller.
const describeError = (error) => {
  if (error.statusCode) return error;
  if (error.name === "CastError") {
    return { statusCode: 400, message: `${error.path} is not valid` };
  }
  if (error.name === "ValidationError") {
    const fields = Object.keys(error.errors).join(", ");
    return { statusCode: 400, message: `Not valid: ${fields}` };
  }
  if (error.code === 11000) {
    return { statusCode: 409, message: "This already exists" };
  }
  return { statusCode: 500, message: "Something went wrong" };
};

app.use((error, req, res, next) => {
  console.error("Global error:", error);

  if (res.headersSent) {
    return next(error);
  }

  const { statusCode, message } = describeError(error);
  return res.status(statusCode).json({
    success: false,
    message,
    // structured info, e.g. which recipients are missing which variables
    ...(error.details !== undefined && { details: error.details }),
  });
});

export default app;
